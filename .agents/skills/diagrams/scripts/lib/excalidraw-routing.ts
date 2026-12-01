import type { ExcalidrawElement, ExcalidrawScene } from "./excalidraw-scene.ts";
import {
  absoluteLinearPoints,
  activeElements,
  boundaryIntersection,
  clamp,
  collisionElements,
  createGeometryObstacle,
  createObstacleIndex,
  elementAngle,
  elementCenter,
  fixedPointForSide,
  isLinearElement,
  nearlyEqual,
  normalizedPoint,
  numberValue,
  pointBlockedByIndex,
  pointForFixedPoint,
  pointInsideElement,
  polylineCrossesElement,
  queryObstacles,
  rotateAround,
  rotatedElementBounds,
  round,
  segmentBlockedByIndex,
  setLinearPoints,
  sideForFixedPoint,
  type ObstacleIndex,
  type Point,
} from "./excalidraw-geometry.ts";
import { applyNativeConnectorBindings, sampleNativeCurve } from "./excalidraw-native.ts";

export { absoluteLinearPoints, polylineCrossesElement } from "./excalidraw-geometry.ts";

type JsonObject = Record<string, any>;
type Port = {
  point: Point;
  fixedPoint: [number, number] | undefined;
  side: Exclude<PortSide, "auto"> | undefined;
  target?: ExcalidrawElement;
};
type OrthogonalRoute = { points: Point[]; complete: boolean };
type SearchItem = { key: string; direction: "h" | "v" | null; cost: number; priority: number; order: number };
type RouteSegment = { start: Point; end: Point; connectorId: string };
type RoutingContext = {
  clearance: number;
  index: ObstacleIndex;
  xGuides: number[];
  yGuides: number[];
};
type RouteCandidate = {
  element: ExcalidrawElement;
  control: ConnectorControl;
  storedControl: boolean;
  startTarget: ExcalidrawElement | undefined;
  endTarget: ExcalidrawElement | undefined;
  parallelOffset: number;
  originalOrder: number;
};

export type PortSide = "left" | "right" | "top" | "bottom" | "auto";
export type ConnectorRouting = "orthogonal" | "straight" | "diagonal" | "curved";

export type SegmentLockControl = {
  axis: "x" | "y";
  value: number;
  near?: Point;
};

export type RoutingPolicy = {
  mode?: "preserve" | "assist" | "auto";
  crossingPenalty?: number;
  maxPasses?: number;
};

export type ConnectorEndpointControl = {
  side?: PortSide;
  offset?: number;
};

export type ConnectorControl = {
  start?: ConnectorEndpointControl;
  end?: ConnectorEndpointControl;
  routing?: ConnectorRouting;
  waypoints?: Point[];
  clearance?: number;
  bend?: number;
  priority?: number;
  locks?: SegmentLockControl[];
};

export type ConnectorRouteFix = {
  code: string;
  message: string;
  elementIds: string[];
};

export type ConnectorGeometryDiagnostic = {
  severity: "error" | "warning";
  code: string;
  message: string;
  elementIds: string[];
};

export type SegmentLockCompilation = {
  fixes: ConnectorRouteFix[];
  diagnostics: ConnectorGeometryDiagnostic[];
};

export const parseConnectorControl = (
  input: JsonObject,
  id: string,
  includeDefault = false,
): ConnectorControl | undefined => {
  const startBinding = objectValue(input.startBinding);
  const endBinding = objectValue(input.endBinding);
  const start = parseEndpointControl(startBinding.side === undefined && startBinding.offset === undefined
    ? input.start
    : input.startBinding, `${id}.start`);
  const end = parseEndpointControl(endBinding.side === undefined && endBinding.offset === undefined
    ? input.end
    : input.endBinding, `${id}.end`);
  const routing = input.routing;
  if (routing !== undefined && routing !== "orthogonal" && routing !== "straight" && routing !== "diagonal" && routing !== "curved") {
    throw new Error(`Connector "${id}" routing must be "orthogonal", "straight", "diagonal", or "curved".`);
  }
  let waypoints: Point[] | undefined;
  if (input.waypoints !== undefined) {
    if (!Array.isArray(input.waypoints)) {
      throw new Error(`Connector "${id}" waypoints must be an array of absolute [x, y] pairs.`);
    }
    waypoints = input.waypoints.map((point: unknown, index: number) => {
      if (!Array.isArray(point) || point.length !== 2 || point.some((part) => !Number.isFinite(Number(part)))) {
        throw new Error(`Connector "${id}" waypoint ${index} must be an absolute [x, y] pair.`);
      }
      return { x: Number(point[0]), y: Number(point[1]) };
    });
  }
  const clearance = input.clearance;
  if (clearance !== undefined && (!Number.isFinite(Number(clearance)) || Number(clearance) < 4 || Number(clearance) > 80)) {
    throw new Error(`Connector "${id}" clearance must be between 4 and 80.`);
  }
  const bend = input.bend;
  if (bend !== undefined && (!Number.isFinite(Number(bend)) || Math.abs(Number(bend)) > 500)) {
    throw new Error(`Connector "${id}" bend must be between -500 and 500.`);
  }
  const priority = input.priority;
  if (priority !== undefined && (!Number.isFinite(Number(priority)) || Number(priority) < -100 || Number(priority) > 100)) {
    throw new Error(`Connector "${id}" priority must be between -100 and 100.`);
  }
  const locks = parseSegmentLocks(input.locks, id);
  if (locks && routing !== undefined && routing !== "orthogonal") {
    throw new Error(`Connector "${id}" locks require orthogonal routing.`);
  }
  if (!includeDefault && !start && !end && routing === undefined && waypoints === undefined && clearance === undefined
    && bend === undefined && priority === undefined && locks === undefined) {
    return undefined;
  }
  return {
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
    ...(routing ? { routing } : {}),
    ...(waypoints ? { waypoints } : {}),
    ...(clearance === undefined ? {} : { clearance: Number(clearance) }),
    ...(bend === undefined ? {} : { bend: Number(bend) }),
    ...(priority === undefined ? {} : { priority: Number(priority) }),
    ...(locks ? { locks } : {}),
  };
};

export const markConnectorControl = (element: ExcalidrawElement, control: ConnectorControl) => {
  const customData = objectValue(element.customData);
  const skillData = objectValue(customData.diagramsSkill);
  element.customData = {
    ...customData,
    diagramsSkill: {
      ...skillData,
      managed: true,
      connector: control,
    },
  };
};

export const routeBoundConnectors = (
  scene: ExcalidrawScene,
  options: { scopeIds?: Iterable<string>; force?: boolean; policy?: RoutingPolicy } = {},
): ConnectorRouteFix[] => {
  const fixes: ConnectorRouteFix[] = [];
  const scope = options.scopeIds ? new Set(options.scopeIds) : undefined;
  const elements = activeElements(scene);
  const byId = new Map(elements.map((element) => [element.id, element]));
  const parallelOffsets = automaticParallelOffsets(elements);
  const candidates: RouteCandidate[] = [];
  for (const [originalOrder, element] of elements.entries()) {
    if (!isLinearElement(element) || (scope && !scope.has(element.id))) {
      continue;
    }
    if (element.type === "line" && (element.startBinding || element.endBinding)) {
      continue;
    }
    const axis = objectValue(objectValue(element.customData).diagramsSkill).axis;
    if (axis === "horizontal" || axis === "vertical") {
      continue;
    }
    const storedControl = connectorControl(element);
    const control = storedControl ?? parseConnectorControl(element, element.id);
    if (!control && !options.force) {
      continue;
    }
    const startTarget = bindingTarget(element.startBinding, byId);
    const endTarget = bindingTarget(element.endBinding, byId);
    if (!startTarget && !endTarget) {
      continue;
    }
    let before = absolutePoints(element);
    if (before.length < 2) {
      before = fallbackLinearPoints(element, startTarget, endTarget);
      if (before.length < 2) {
        continue;
      }
      setLinearPoints(element, before);
    }
    candidates.push({
      element,
      control: control ?? {},
      storedControl: Boolean(storedControl),
      startTarget,
      endTarget,
      parallelOffset: parallelOffsets.get(element.id) ?? 0,
      originalOrder,
    });
  }

  const mode = options.policy?.mode ?? "preserve";
  const crossingPenalty = finiteRange(options.policy?.crossingPenalty, 480, 0, 10_000);
  const maxPasses = Math.round(finiteRange(options.policy?.maxPasses, mode === "preserve" ? 0 : 2, 0, 8));
  const contexts = new Map<number, RoutingContext>();
  const contextFor = (clearance: number) => {
    const key = round(clearance);
    let context = contexts.get(key);
    if (!context) {
      context = createRoutingContext(elements, key);
      contexts.set(key, context);
    }
    return context;
  };
  const ordered = [...candidates].sort((left, right) => mode === "preserve"
    ? left.originalOrder - right.originalOrder
    : numberValue(right.control.priority) - numberValue(left.control.priority)
      || left.element.id.localeCompare(right.element.id));
  const managedIds = new Set(candidates.map((candidate) => candidate.element.id));
  const baseOccupied = mode === "preserve" ? [] : elements
    .filter((element) => isLinearElement(element) && !managedIds.has(element.id))
    .flatMap((element) => routeSegments(element.id, sampledConnectorPoints(element)));
  const occupied = [...baseOccupied];

  for (const candidate of ordered) {
    const before = absolutePoints(candidate.element);
    const clearance = finiteRange(candidate.control.clearance, 16, 4, 80);
    const routed = routeConnector(
      candidate.element,
      candidate.startTarget,
      candidate.endTarget,
      candidate.control,
      contextFor(clearance),
      candidate.parallelOffset,
      !candidate.storedControl,
      occupied,
      mode === "preserve" ? 0 : crossingPenalty,
    );
    if (routed.length < 2) {
      continue;
    }
    finalizeRoutedConnector(candidate.element, candidate.control, routed);
    applyNativeConnectorBindings(candidate.element, { start: candidate.startTarget, end: candidate.endTarget });
    if (mode !== "preserve") {
      occupied.push(...routeSegments(candidate.element.id, sampledConnectorPoints(candidate.element)));
    }
    if (!samePointList(before, routed)) {
      fixes.push({
        code: "bound-connector-routed",
        message: `Bound connector "${candidate.element.id}" was routed from shape boundaries.`,
        elementIds: [
          candidate.element.id,
          ...[candidate.startTarget?.id, candidate.endTarget?.id].filter((id): id is string => Boolean(id)),
        ],
      });
    }
  }

  if (mode !== "preserve" && maxPasses > 0) {
    improveBatchRoutes(ordered, contextFor, crossingPenalty, maxPasses, baseOccupied);
  }
  return fixes;
};

const fallbackLinearPoints = (
  element: ExcalidrawElement,
  startTarget: ExcalidrawElement | undefined,
  endTarget: ExcalidrawElement | undefined,
) => {
  const existing = absolutePoints(element)[0];
  const origin = existing ?? { x: numberValue(element.x), y: numberValue(element.y) };
  const extent = {
    x: numberValue(element.x) + (Math.abs(numberValue(element.width)) > 0.01 ? numberValue(element.width) : 120),
    y: numberValue(element.y) + numberValue(element.height),
  };
  const start = elementCenter(startTarget) ?? origin;
  let end = elementCenter(endTarget) ?? (existing && !startTarget ? extent : existing ?? extent);
  if (samePoint(start, end) && startTarget?.id !== endTarget?.id) {
    end = startTarget && !endTarget
      ? { x: start.x + 120, y: start.y }
      : { x: start.x - 120, y: start.y };
  }
  return [start, end];
};

const finalizeRoutedConnector = (
  element: ExcalidrawElement,
  control: ConnectorControl,
  routed: Point[],
) => {
  setLinearPoints(element, routed);
  element.angle = 0;
  const routing = control.routing ?? "orthogonal";
  element.roundness = routing === "curved" ? { type: 2 } : null;
  if (element.type === "arrow") {
    element.elbowed = routing === "orthogonal";
    if (routing === "orthogonal") {
      element.fixedSegments = null;
      element.startIsSpecial = false;
      element.endIsSpecial = false;
    } else {
      delete element.fixedSegments;
      delete element.startIsSpecial;
      delete element.endIsSpecial;
    }
  }
  delete element.routing;
  delete element.waypoints;
  delete element.clearance;
  delete element.bend;
  delete element.priority;
  delete element.locks;
  if (element.startBinding) {
    delete element.startBinding.side;
    delete element.startBinding.offset;
  }
  if (element.endBinding) {
    delete element.endBinding.side;
    delete element.endBinding.offset;
  }
  const customData = objectValue(element.customData);
  const skillData = objectValue(customData.diagramsSkill);
  element.customData = {
    ...customData,
    diagramsSkill: { ...skillData, managed: true, routeRepaired: true },
  };
};

const improveBatchRoutes = (
  candidates: RouteCandidate[],
  contextFor: (clearance: number) => RoutingContext,
  crossingPenalty: number,
  maxPasses: number,
  baseOccupied: RouteSegment[],
) => {
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let changed = false;
    const conflictCounts = new Map(candidates.map((candidate) => [
      candidate.element.id,
      connectorConflictCount(candidate.element, candidates),
    ]));
    const ordered = [...candidates].sort((left, right) =>
      numberValue(conflictCounts.get(right.element.id)) - numberValue(conflictCounts.get(left.element.id))
      || numberValue(right.control.priority) - numberValue(left.control.priority)
      || left.element.id.localeCompare(right.element.id));
    for (const candidate of ordered) {
      if ((candidate.control.routing ?? "orthogonal") !== "orthogonal") {
        continue;
      }
      const oldPoints = absolutePoints(candidate.element);
      const occupied = [
        ...baseOccupied,
        ...candidates
          .filter((other) => other.element.id !== candidate.element.id)
          .flatMap((other) => routeSegments(other.element.id, sampledConnectorPoints(other.element))),
      ];
      const oldScore = routeScore(sampledConnectorPoints(candidate.element), occupied, candidate.element.id, crossingPenalty);
      const trial = structuredClone(candidate.element);
      const clearance = finiteRange(candidate.control.clearance, 16, 4, 80);
      const routed = routeConnector(
        trial,
        candidate.startTarget,
        candidate.endTarget,
        candidate.control,
        contextFor(clearance),
        candidate.parallelOffset,
        !candidate.storedControl,
        occupied,
        crossingPenalty,
      );
      if (routed.length < 2) {
        continue;
      }
      finalizeRoutedConnector(trial, candidate.control, routed);
      applyNativeConnectorBindings(trial, { start: candidate.startTarget, end: candidate.endTarget });
      const newScore = routeScore(sampledConnectorPoints(trial), occupied, trial.id, crossingPenalty);
      if (newScore + 0.01 >= oldScore || samePointList(oldPoints, routed)) {
        continue;
      }
      candidate.element.startBinding = trial.startBinding;
      candidate.element.endBinding = trial.endBinding;
      finalizeRoutedConnector(candidate.element, candidate.control, routed);
      applyNativeConnectorBindings(candidate.element, { start: candidate.startTarget, end: candidate.endTarget });
      changed = true;
    }
    if (!changed) {
      return;
    }
  }
};

const connectorConflictCount = (element: ExcalidrawElement, candidates: RouteCandidate[]) => {
  const points = sampledConnectorPoints(element);
  let count = 0;
  for (const candidate of candidates) {
    if (candidate.element.id === element.id) {
      continue;
    }
    if (connectorPairIntersection(points, sampledConnectorPoints(candidate.element))) {
      count += 1;
    }
  }
  return count;
};

const routeSegments = (connectorId: string, points: Point[]): RouteSegment[] =>
  points.slice(1).map((end, index) => ({ start: points[index], end, connectorId }));

const sampledConnectorPoints = (element: ExcalidrawElement, points = absolutePoints(element)): Point[] => {
  if (!element.roundness || element.elbowed || points.length < 3) {
    return points;
  }
  return sampleNativeCurve(points);
};

const routeScore = (
  points: Point[],
  occupied: RouteSegment[],
  connectorId: string,
  crossingPenalty: number,
) => {
  let score = 0;
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    score += manhattan(start, end);
    if (index > 1) {
      score += 24;
    }
    score += segmentOccupancyCost(start, end, occupied, connectorId, crossingPenalty);
  }
  return score;
};

const segmentOccupancyCost = (
  start: Point,
  end: Point,
  occupied: RouteSegment[],
  connectorId: string,
  crossingPenalty: number,
) => occupied.reduce((cost, segment) => {
  if (segment.connectorId === connectorId) {
    return cost;
  }
  const relation = segmentRelation(start, end, segment.start, segment.end);
  if (relation === "overlap") {
    return cost + crossingPenalty * 2;
  }
  if (relation === "crossing") {
    return cost + crossingPenalty;
  }
  return cost;
}, 0);

export const inspectConnectorGeometry = (
  scene: ExcalidrawScene,
  scopeIds?: Iterable<string>,
): ConnectorGeometryDiagnostic[] => {
  const diagnostics: ConnectorGeometryDiagnostic[] = [];
  const scope = scopeIds ? new Set(scopeIds) : undefined;
  const elements = activeElements(scene);
  const byId = new Map(elements.map((element) => [element.id, element]));
  const obstacles = collisionElements(elements);
  const obstacleIndex = createObstacleIndex(obstacles.map((element) => createGeometryObstacle(element, 0)));

  for (const element of elements) {
    if (!isLinearElement(element) || (scope && !scope.has(element.id))) {
      continue;
    }
    const persistedPoints = absolutePoints(element);
    const points = sampledConnectorPoints(element, persistedPoints);
    if (points.length < 2) {
      continue;
    }
    if (samePointList(points, points.map(() => points[0]))) {
      diagnostics.push({
        severity: "error",
        code: "degenerate-connector",
        message: `Connector "${element.id}" has no visible length.`,
        elementIds: [element.id],
      });
    }
    if (element.type === "arrow" && element.elbowed && hasDiagonalSegment(persistedPoints)) {
      diagnostics.push({
        severity: "error",
        code: "invalid-elbow-route",
        message: `Elbow connector "${element.id}" contains a diagonal segment.`,
        elementIds: [element.id],
      });
    }
    if (objectValue(objectValue(element.customData).diagramsSkill).routeIncomplete) {
      diagnostics.push({
        severity: "error",
        code: "route-not-found",
        message: `Connector "${element.id}" could not find a complete obstacle-free route.`,
        elementIds: [element.id],
      });
    }
    const targets = new Set<string>();
    const endpointLintExempt = isSequenceMessage(element);
    for (const [side, point] of [
      ["startBinding", persistedPoints[0]],
      ["endBinding", persistedPoints.at(-1)!],
    ] as const) {
      const binding = element[side];
      const target = bindingTarget(binding, byId);
      if (!target) {
        continue;
      }
      targets.add(target.id);
      if (!endpointLintExempt && pointInsideElement(point, target, 0.5)) {
        diagnostics.push({
          severity: "error",
          code: "bound-endpoint-inside",
          message: `${element.id}.${side} visibly terminates inside bound element "${target.id}".`,
          elementIds: [element.id, target.id],
        });
      }
      const fixedPoint = normalizedPoint(target, point);
      if (!endpointLintExempt && validFixedPoint(binding?.fixedPoint) && !sameNormalizedPoint(binding.fixedPoint, fixedPoint)) {
        diagnostics.push({
          severity: "error",
          code: "binding-geometry-mismatch",
          message: `${element.id}.${side} fixedPoint does not match its visible endpoint on "${target.id}".`,
          elementIds: [element.id, target.id],
        });
      }
    }

    const pointBounds = {
      left: Math.min(...points.map((point) => point.x)),
      top: Math.min(...points.map((point) => point.y)),
      right: Math.max(...points.map((point) => point.x)),
      bottom: Math.max(...points.map((point) => point.y)),
    };
    for (const candidate of queryObstacles(obstacleIndex, pointBounds)) {
      const obstacle = candidate.element;
      if (targets.has(obstacle.id) || obstacle.id === element.id || obstacle.containerId === element.id) {
        continue;
      }
      if (!polylineCrossesElement(points, obstacle)) {
        continue;
      }
      const isText = obstacle.type === "text";
      diagnostics.push({
        severity: "warning",
        code: isText ? "connector-crosses-label" : "connector-crosses-element",
        message: `Connector "${element.id}" crosses unrelated ${isText ? "text" : "element"} "${obstacle.id}".`,
        elementIds: [element.id, obstacle.id],
      });
    }
  }
  diagnostics.push(...inspectManagedConnectorIntersections(elements, scope));
  return diagnostics;
};

export const compileNativeSegmentLocks = (scene: ExcalidrawScene): SegmentLockCompilation => {
  const fixes: ConnectorRouteFix[] = [];
  const diagnostics: ConnectorGeometryDiagnostic[] = [];
  for (const element of activeElements(scene)) {
    const locks = connectorControl(element)?.locks;
    if (!locks || locks.length === 0) {
      continue;
    }
    if (element.type !== "arrow" || !element.elbowed) {
      diagnostics.push({
        severity: "error",
        code: "segment-lock-requires-elbow",
        message: `Connector "${element.id}" declares segment locks but is not a native elbow arrow.`,
        elementIds: [element.id],
      });
      continue;
    }
    const points = absolutePoints(element);
    const matched = new Set<number>();
    for (const lock of locks) {
      const candidates = points.slice(1).flatMap((end, index) => {
        const start = points[index];
        const segmentIndex = index + 1;
        const matches = lock.axis === "x"
          ? nearlyEqual(start.x, end.x) && Math.abs(start.x - lock.value) <= 0.05
          : nearlyEqual(start.y, end.y) && Math.abs(start.y - lock.value) <= 0.05;
        if (!matches) {
          return [];
        }
        const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
        const distance = lock.near ? Math.hypot(midpoint.x - lock.near.x, midpoint.y - lock.near.y) : segmentIndex;
        return [{ segmentIndex, distance }];
      }).sort((left, right) => left.distance - right.distance || left.segmentIndex - right.segmentIndex);
      const candidate = candidates[0];
      if (!candidate) {
        diagnostics.push({
          severity: "error",
          code: "unresolved-segment-lock",
          message: `Connector "${element.id}" has no ${lock.axis}-axis segment at ${lock.value}.`,
          elementIds: [element.id],
        });
        continue;
      }
      matched.add(candidate.segmentIndex);
    }
    if (diagnostics.some((diagnostic) => diagnostic.elementIds.includes(element.id))) {
      continue;
    }
    const localPoints = Array.isArray(element.points) ? element.points : [];
    element.fixedSegments = [...matched].sort((left, right) => left - right).map((index) => ({
      index,
      start: localPoints[index - 1],
      end: localPoints[index],
    }));
    fixes.push({
      code: "segment-locks-compiled",
      message: `Compiled ${matched.size} semantic segment lock${matched.size === 1 ? "" : "s"} for connector "${element.id}".`,
      elementIds: [element.id],
    });
  }
  return { fixes, diagnostics };
};

const routeConnector = (
  element: ExcalidrawElement,
  startTarget: ExcalidrawElement | undefined,
  endTarget: ExcalidrawElement | undefined,
  control: ConnectorControl,
  context: RoutingContext,
  parallelOffset: number,
  preserveBindingPorts: boolean,
  occupied: RouteSegment[],
  crossingPenalty: number,
) => {
  const original = absolutePoints(element);
  const explicitWaypoints = control.waypoints;
  const authoredWaypoints = explicitWaypoints ?? (preserveBindingPorts ? original.slice(1, -1) : []);
  const startHint = authoredWaypoints[0] ?? elementCenter(endTarget) ?? original.at(-1)!;
  const endHint = authoredWaypoints.at(-1) ?? elementCenter(startTarget) ?? original[0];
  const selfLoop = Boolean(startTarget && endTarget && startTarget.id === endTarget.id);
  const selfControls = selfLoop ? controlsForSelfLoop(control, parallelOffset) : control;
  const persistedStart = preserveBindingPorts ? element.startBinding?.fixedPoint : undefined;
  const persistedEnd = preserveBindingPorts ? element.endBinding?.fixedPoint : undefined;
  let startPort = startTarget
    ? portFor(startTarget, selfControls.start, startHint, parallelOffset, persistedStart)
    : unboundPort(original[0]);
  let endPort = endTarget
    ? portFor(endTarget, selfControls.end, endHint, parallelOffset, persistedEnd)
    : unboundPort(original.at(-1)!);
  const waypoints = explicitWaypoints ?? (control.locks?.length
    ? semanticLockWaypoints(startPort.point, endPort.point, control.locks, context.clearance)
    : authoredWaypoints);

  const routing = control.routing ?? "orthogonal";
  let routed: Point[];
  if (routing === "straight") {
    routed = dedupePoints([startPort.point, ...waypoints, endPort.point]);
    markIncompleteRoute(element, false);
  } else if (routing === "diagonal") {
    const direct = dedupePoints([startPort.point, ...waypoints, endPort.point]);
    const ignore = new Set([startTarget?.id, endTarget?.id].filter((id): id is string => Boolean(id)));
    if (!selfLoop && direct.length >= 2 && routeSegmentsClear(direct, context, ignore, occupied, element.id)) {
      routed = direct;
      markIncompleteRoute(element, false);
    } else {
      const result = routeOrthogonally(
        startPort,
        endPort,
        waypoints,
        context,
        context.clearance,
        selfLoop,
        element.id,
        occupied,
        crossingPenalty,
      );
      routed = result.points;
      markIncompleteRoute(element, !result.complete);
    }
  } else if (routing === "curved") {
    routed = curvedRoute(startPort, endPort, waypoints, control.bend, selfLoop, context.clearance);
    markIncompleteRoute(element, false);
  } else {
    const clearance = context.clearance;
    let result = routeOrthogonally(
      startPort,
      endPort,
      waypoints,
      context,
      clearance,
      selfLoop,
      element.id,
      occupied,
      crossingPenalty,
    );
    if (!result.complete && !selfLoop) {
      const alternatives = alternativePorts(
        startTarget,
        endTarget,
        startPort,
        endPort,
        selfControls,
        startHint,
        endHint,
        parallelOffset,
        persistedStart,
        persistedEnd,
      );
      for (const alternative of alternatives) {
        const candidate = routeOrthogonally(
          alternative.start,
          alternative.end,
          waypoints,
          context,
          clearance,
          false,
          element.id,
          occupied,
          crossingPenalty,
        );
        if (candidate.complete) {
          startPort = alternative.start;
          endPort = alternative.end;
          result = candidate;
          break;
        }
      }
    }
    routed = result.points;
    markIncompleteRoute(element, !result.complete);
  }

  return routed;
};

const semanticLockWaypoints = (
  start: Point,
  end: Point,
  locks: SegmentLockControl[],
  clearance: number,
) => locks.flatMap((lock, index) => {
  const progress = (index + 1) / (locks.length + 1);
  const span = Math.max(clearance, 12);
  if (lock.axis === "x") {
    const center = lock.near?.y ?? start.y + (end.y - start.y) * progress;
    const direction = end.y >= start.y ? 1 : -1;
    return [
      { x: lock.value, y: center - direction * span / 2 },
      { x: lock.value, y: center + direction * span / 2 },
    ];
  }
  const center = lock.near?.x ?? start.x + (end.x - start.x) * progress;
  const direction = end.x >= start.x ? 1 : -1;
  return [
    { x: center - direction * span / 2, y: lock.value },
    { x: center + direction * span / 2, y: lock.value },
  ];
});

const markIncompleteRoute = (element: ExcalidrawElement, incomplete: boolean) => {
  const customData = objectValue(element.customData);
  const skillData = objectValue(customData.diagramsSkill);
  const nextSkillData = { ...skillData };
  if (incomplete) {
    nextSkillData.routeIncomplete = true;
  } else {
    delete nextSkillData.routeIncomplete;
  }
  element.customData = { ...customData, diagramsSkill: nextSkillData };
};

const routeOrthogonally = (
  startPort: Port,
  endPort: Port,
  waypoints: Point[],
  context: RoutingContext,
  clearance: number,
  selfLoop: boolean,
  connectorId: string,
  occupied: RouteSegment[],
  crossingPenalty: number,
): OrthogonalRoute => {
  const startStub = movePortOutward(startPort, clearance);
  const endStub = movePortOutward(endPort, clearance);
  if (selfLoop && waypoints.length === 0 && samePoint(startStub, endStub)) {
    return {
      points: selfLoopAtOnePort(startPort, startStub, clearance),
      complete: true,
    };
  }
  if (!selfLoop && waypoints.length === 0) {
    const canonical = canonicalOrthogonalRoute(startPort, endPort, startStub, endStub, context, connectorId, occupied);
    if (canonical) {
      return { points: simplifyPoints(canonical), complete: true };
    }
  }
  const anchors = [startStub, ...waypoints, endStub];
  const routed: Point[] = [];
  let complete = true;
  for (let index = 1; index < anchors.length; index += 1) {
    const found = findOrthogonalPath(
      anchors[index - 1],
      anchors[index],
      context,
      connectorId,
      occupied,
      crossingPenalty,
    );
    const part = found ?? fallbackOrthogonalPath(anchors[index - 1], anchors[index]);
    complete &&= Boolean(found);
    routed.push(...(routed.length === 0 ? part : part.slice(1)));
  }
  return {
    points: simplifyPoints([startPort.point, ...routed, endPort.point], waypoints),
    complete,
  };
};

const canonicalOrthogonalRoute = (
  startPort: Port,
  endPort: Port,
  startStub: Point,
  endStub: Point,
  context: RoutingContext,
  connectorId: string,
  occupied: RouteSegment[],
) => {
  const candidates: Point[][] = [];
  if ((nearlyEqual(startStub.x, endStub.x) || nearlyEqual(startStub.y, endStub.y))
    && continuesFromPort(startPort.side, startStub, endStub)
    && approachesPort(endPort.side, startStub, endStub)) {
    candidates.push([startPort.point, startStub, endStub, endPort.point]);
  }
  if (horizontalSide(startPort.side) && horizontalSide(endPort.side) && facingHorizontally(startPort, endPort, startStub, endStub)) {
    const transitX = (startStub.x + endStub.x) / 2;
    candidates.push([
      startPort.point,
      startStub,
      { x: transitX, y: startStub.y },
      { x: transitX, y: endStub.y },
      endStub,
      endPort.point,
    ]);
  }
  if (verticalSide(startPort.side) && verticalSide(endPort.side) && facingVertically(startPort, endPort, startStub, endStub)) {
    const transitY = (startStub.y + endStub.y) / 2;
    candidates.push([
      startPort.point,
      startStub,
      { x: startStub.x, y: transitY },
      { x: endStub.x, y: transitY },
      endStub,
      endPort.point,
    ]);
  }
  if (horizontalSide(startPort.side) && verticalSide(endPort.side)) {
    const corner = { x: endStub.x, y: startStub.y };
    if (continuesFromPort(startPort.side, startStub, corner) && approachesPort(endPort.side, corner, endStub)) {
      candidates.push([startPort.point, startStub, corner, endStub, endPort.point]);
    }
  }
  if (verticalSide(startPort.side) && horizontalSide(endPort.side)) {
    const corner = { x: startStub.x, y: endStub.y };
    if (continuesFromPort(startPort.side, startStub, corner) && approachesPort(endPort.side, corner, endStub)) {
      candidates.push([startPort.point, startStub, corner, endStub, endPort.point]);
    }
  }
  const ignore = new Set([startPort.target?.id, endPort.target?.id].filter((id): id is string => Boolean(id)));
  return candidates
    .map((candidate) => simplifyPoints(candidate))
    .find((candidate) => candidate.length >= 2 && routeSegmentsClear(candidate, context, ignore, occupied, connectorId));
};

const routeSegmentsClear = (
  points: Point[],
  context: RoutingContext,
  ignore: Set<string>,
  occupied: RouteSegment[],
  connectorId: string,
) => points.slice(1).every((end, index) => {
  const start = points[index];
  if (segmentBlockedByIndex(start, end, context.index, ignore)) {
    return false;
  }
  return occupied.every((segment) => segment.connectorId === connectorId
    || segmentRelation(start, end, segment.start, segment.end) === undefined);
});

const horizontalSide = (side: Port["side"]) => side === "left" || side === "right";
const verticalSide = (side: Port["side"]) => side === "top" || side === "bottom";
const facingHorizontally = (start: Port, end: Port, startStub: Point, endStub: Point) =>
  (start.side === "right" && end.side === "left" && startStub.x <= endStub.x)
  || (start.side === "left" && end.side === "right" && startStub.x >= endStub.x);
const facingVertically = (start: Port, end: Port, startStub: Point, endStub: Point) =>
  (start.side === "bottom" && end.side === "top" && startStub.y <= endStub.y)
  || (start.side === "top" && end.side === "bottom" && startStub.y >= endStub.y);
const continuesFromPort = (side: Port["side"], start: Point, end: Point) =>
  side === "left" ? end.x <= start.x
    : side === "right" ? end.x >= start.x
      : side === "top" ? end.y <= start.y
        : side === "bottom" ? end.y >= start.y
          : true;
const approachesPort = (side: Port["side"], start: Point, end: Point) =>
  side === "left" ? start.x <= end.x
    : side === "right" ? start.x >= end.x
      : side === "top" ? start.y <= end.y
        : side === "bottom" ? start.y >= end.y
          : true;

const curvedRoute = (
  startPort: Port,
  endPort: Port,
  waypoints: Point[],
  bendValue: number | undefined,
  selfLoop: boolean,
  clearance: number,
) => {
  if (selfLoop && waypoints.length === 0) {
    const startStub = movePortOutward(startPort, clearance);
    const endStub = movePortOutward(endPort, clearance);
    return curvedSelfLoop(startPort, endPort, startStub, endStub, clearance);
  }
  if (waypoints.length > 0) {
    return dedupePoints([startPort.point, ...waypoints, endPort.point]);
  }
  const dx = endPort.point.x - startPort.point.x;
  const dy = endPort.point.y - startPort.point.y;
  const length = Math.max(Math.hypot(dx, dy), 1);
  const bend = bendValue ?? Math.min(80, Math.max(32, length * 0.18));
  return dedupePoints([
    startPort.point,
    {
      x: (startPort.point.x + endPort.point.x) / 2 - (dy / length) * bend,
      y: (startPort.point.y + endPort.point.y) / 2 + (dx / length) * bend,
    },
    endPort.point,
  ]);
};

const controlsForSelfLoop = (control: ConnectorControl, parallelOffset: number): ConnectorControl => {
  const startIsAuto = !control.start || !control.start.side || control.start.side === "auto";
  const endIsAuto = !control.end || !control.end.side || control.end.side === "auto";
  if (!startIsAuto && !endIsAuto) {
    return control;
  }
  const side = !startIsAuto
    ? control.start!.side as Exclude<PortSide, "auto">
    : !endIsAuto
      ? control.end!.side as Exclude<PortSide, "auto">
      : "right";
  const centerOffset = clamp(parallelOffset, -0.2, 0.2);
  return {
    ...control,
    start: startIsAuto
      ? { side, offset: clamp(centerOffset - 0.2, -0.45, 0.45) }
      : control.start,
    end: endIsAuto
      ? { side, offset: clamp(centerOffset + 0.2, -0.45, 0.45) }
      : control.end,
  };
};

const selfLoopAtOnePort = (port: Port, stub: Point, clearance: number) => {
  const side = port.side ?? "right";
  const outer = moveOutward(stub, side, clearance);
  const cross = clearance * 2;
  const shiftedOuter = {
    x: outer.x + (side === "top" || side === "bottom" ? cross : 0),
    y: outer.y + (side === "left" || side === "right" ? cross : 0),
  };
  const shiftedStub = {
    x: stub.x + (side === "top" || side === "bottom" ? cross : 0),
    y: stub.y + (side === "left" || side === "right" ? cross : 0),
  };
  return simplifyPoints([port.point, stub, outer, shiftedOuter, shiftedStub, stub, port.point]);
};

const curvedSelfLoop = (
  startPort: Port,
  endPort: Port,
  startStub: Point,
  endStub: Point,
  clearance: number,
) => {
  if (samePoint(startPort.point, endPort.point)) {
    return selfLoopAtOnePort(startPort, startStub, clearance);
  }
  const target = startPort.target ?? endPort.target;
  if (!target) {
    return [startPort.point, startStub, endStub, endPort.point];
  }
  const bounds = rotatedElementBounds(target);
  const distance = clearance * 2.5;
  const startSide = startPort.side ?? "right";
  const endSide = endPort.side ?? "right";
  const startOuter = outerLoopPoint(startStub, startSide, bounds, distance);
  const endOuter = outerLoopPoint(endStub, endSide, bounds, distance);
  const middle: Point[] = [];
  if (startSide === endSide) {
    const tangential = clearance * 2;
    middle.push(
      startSide === "left" || startSide === "right"
        ? { x: startOuter.x, y: startOuter.y - tangential }
        : { x: startOuter.x - tangential, y: startOuter.y },
      startSide === "left" || startSide === "right"
        ? { x: endOuter.x, y: endOuter.y + tangential }
        : { x: endOuter.x + tangential, y: endOuter.y },
    );
  } else if ((startSide === "top" && endSide === "bottom") || (startSide === "bottom" && endSide === "top")) {
    const x = bounds.right + distance;
    middle.push({ x, y: startOuter.y }, { x, y: endOuter.y });
  } else if ((startSide === "left" && endSide === "right") || (startSide === "right" && endSide === "left")) {
    const y = bounds.top - distance;
    middle.push({ x: startOuter.x, y }, { x: endOuter.x, y });
  } else {
    middle.push({
      x: startSide === "left" || startSide === "right" ? startOuter.x : endOuter.x,
      y: startSide === "top" || startSide === "bottom" ? startOuter.y : endOuter.y,
    });
  }
  return dedupePoints([startPort.point, startStub, startOuter, ...middle, endOuter, endStub, endPort.point]);
};

const outerLoopPoint = (
  point: Point,
  side: Exclude<PortSide, "auto">,
  bounds: { left: number; top: number; right: number; bottom: number },
  distance: number,
): Point => side === "left"
  ? { x: bounds.left - distance, y: point.y }
  : side === "right"
    ? { x: bounds.right + distance, y: point.y }
    : side === "top"
      ? { x: point.x, y: bounds.top - distance }
      : { x: point.x, y: bounds.bottom + distance };

const alternativePorts = (
  startTarget: ExcalidrawElement | undefined,
  endTarget: ExcalidrawElement | undefined,
  currentStart: Port,
  currentEnd: Port,
  control: ConnectorControl,
  startHint: Point,
  endHint: Point,
  parallelOffset: number,
  persistedStart: unknown,
  persistedEnd: unknown,
) => {
  const starts = portCandidates(startTarget, currentStart, control.start, startHint, parallelOffset, persistedStart);
  const ends = portCandidates(endTarget, currentEnd, control.end, endHint, parallelOffset, persistedEnd);
  return starts.flatMap((start) => ends.map((end) => ({ start, end })));
};

const portCandidates = (
  target: ExcalidrawElement | undefined,
  current: Port,
  control: ConnectorEndpointControl | undefined,
  toward: Point,
  automaticOffset: number,
  persistedFixedPoint: unknown,
): Port[] => {
  if (!target) {
    return [current];
  }
  if ((!control || control.side === undefined || control.side === "auto") && !validFixedPoint(persistedFixedPoint)) {
    const preferred = sideForFixedPoint(boundaryIntersection(target, toward));
    const sides = [preferred, ...(["left", "right", "top", "bottom"] as const).filter((side) => side !== preferred)];
    return sides.map((side) => portFor(target, { ...control, side }, toward, automaticOffset, undefined));
  }
  return [portFor(target, control, toward, automaticOffset, persistedFixedPoint)];
};

const unboundPort = (point: Point): Port => ({ point, fixedPoint: undefined, side: undefined });

const portFor = (
  target: ExcalidrawElement,
  control: ConnectorEndpointControl | undefined,
  toward: Point,
  automaticOffset: number,
  persistedFixedPoint: unknown,
) => {
  if (!control && validFixedPoint(persistedFixedPoint)) {
    const authored: [number, number] = [Number(persistedFixedPoint[0]), Number(persistedFixedPoint[1])];
    const side = sideForFixedPoint(authored);
    const offset = (side === "left" || side === "right" ? authored[1] : authored[0]) - 0.5;
    const fixedPoint = fixedPointForSide(target, side, clamp(offset, -0.45, 0.45));
    return {
      point: pointForFixedPoint(target, fixedPoint),
      fixedPoint,
      side: escapeSide(target, pointForFixedPoint(target, fixedPoint), side),
      target,
    };
  }
  const requestedSide = control?.side ?? "auto";
  const offset = finiteRange(control?.offset, automaticOffset, -0.45, 0.45);
  if (requestedSide !== "auto") {
    const fixedPoint = fixedPointForSide(target, requestedSide, offset);
    const point = pointForFixedPoint(target, fixedPoint);
    return { point, fixedPoint, side: escapeSide(target, point, requestedSide), target };
  }
  const automaticPoint = boundaryIntersection(target, toward);
  const semanticSide = sideForFixedPoint(automaticPoint);
  const fixedPoint = nearlyEqual(offset, 0) ? automaticPoint : fixedPointForSide(target, semanticSide, offset);
  const point = pointForFixedPoint(target, fixedPoint);
  return {
    point,
    fixedPoint,
    side: escapeSide(target, point, semanticSide),
    target,
  };
};

const parseEndpointControl = (value: unknown, field: string): ConnectorEndpointControl | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const endpoint = value as JsonObject;
  if (endpoint.side === undefined && endpoint.offset === undefined) {
    return undefined;
  }
  const side = endpoint.side ?? "auto";
  if (!(["left", "right", "top", "bottom", "auto"] as unknown[]).includes(side)) {
    throw new Error(`${field}.side must be left, right, top, bottom, or auto.`);
  }
  const offset = endpoint.offset;
  if (offset !== undefined && (!Number.isFinite(Number(offset)) || Number(offset) < -0.45 || Number(offset) > 0.45)) {
    throw new Error(`${field}.offset must be between -0.45 and 0.45.`);
  }
  return {
    side: side as PortSide,
    ...(offset === undefined ? {} : { offset: Number(offset) }),
  };
};

const parseSegmentLocks = (value: unknown, id: string): SegmentLockControl[] | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new Error(`Connector "${id}" locks must be an array.`);
  }
  return value.map((candidate, index) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new Error(`Connector "${id}" lock ${index} must be an object.`);
    }
    const lock = candidate as JsonObject;
    if (lock.axis !== "x" && lock.axis !== "y") {
      throw new Error(`Connector "${id}" lock ${index}.axis must be "x" or "y".`);
    }
    if (!Number.isFinite(Number(lock.value))) {
      throw new Error(`Connector "${id}" lock ${index}.value must be a number.`);
    }
    let near: Point | undefined;
    if (lock.near !== undefined) {
      if (!Array.isArray(lock.near) || lock.near.length !== 2 || lock.near.some((part: unknown) => !Number.isFinite(Number(part)))) {
        throw new Error(`Connector "${id}" lock ${index}.near must be an absolute [x, y] pair.`);
      }
      near = { x: Number(lock.near[0]), y: Number(lock.near[1]) };
    }
    return { axis: lock.axis, value: Number(lock.value), ...(near ? { near } : {}) };
  });
};

const automaticParallelOffsets = (elements: ExcalidrawElement[]) => {
  const groups = new Map<string, ExcalidrawElement[]>();
  for (const element of elements) {
    if (!isLinearElement(element)) {
      continue;
    }
    const start = String(element.startBinding?.elementId ?? "");
    const end = String(element.endBinding?.elementId ?? "");
    if (!start || !end) {
      continue;
    }
    const key = [start, end].sort().join("\n");
    groups.set(key, [...(groups.get(key) ?? []), element]);
  }
  const offsets = new Map<string, number>();
  for (const group of groups.values()) {
    group.sort((left, right) => left.id.localeCompare(right.id));
    const step = group.length <= 1 ? 0 : Math.min(0.14, 0.84 / (group.length - 1));
    group.forEach((element, index) => {
      offsets.set(element.id, (index - (group.length - 1) / 2) * step);
    });
  }
  return offsets;
};

const createRoutingContext = (elements: ExcalidrawElement[], clearance: number): RoutingContext => {
  const obstacles = collisionElements(elements).map((element) => createGeometryObstacle(element, clearance / 2));
  return {
    clearance,
    index: createObstacleIndex(obstacles),
    xGuides: thinGuides(obstacles.flatMap((obstacle) => obstacle.xGuides), 420),
    yGuides: thinGuides(obstacles.flatMap((obstacle) => obstacle.yGuides), 420),
  };
};

const findOrthogonalPath = (
  start: Point,
  end: Point,
  context: RoutingContext,
  connectorId: string,
  occupied: RouteSegment[],
  crossingPenalty: number,
): Point[] | undefined => {
  // Obstacle boundaries form a rectilinear visibility grid; direction is part
  // of the search state so bend penalties prefer simpler routes at equal length.
  const xValues = uniqueSorted([start.x, end.x, ...context.xGuides]);
  const yValues = uniqueSorted([start.y, end.y, ...context.yGuides]);
  const ignore = new Set(context.index.obstacles
    .filter((obstacle) => obstacle.element.containerId === connectorId)
    .map((obstacle) => obstacle.id));
  const startKey = pointKey(start);
  const endKey = pointKey(end);
  const nodes = new Map<string, Point>([[startKey, start], [endKey, end]]);
  const queue: SearchItem[] = [];
  let insertionOrder = 0;
  pushSearchItem(queue, { key: startKey, direction: null, cost: 0, priority: manhattan(start, end), order: insertionOrder });
  const distanceByState = new Map<string, number>([[`${startKey}|`, 0]]);
  const previous = new Map<string, string>();
  let finalState: string | undefined;
  const xIndices = new Map(xValues.map((value, index) => [value, index]));
  const yIndices = new Map(yValues.map((value, index) => [value, index]));

  let explored = 0;
  while (queue.length > 0 && explored < 50_000) {
    const current = popSearchItem(queue)!;
    const stateKey = `${current.key}|${current.direction ?? ""}`;
    if (current.cost !== distanceByState.get(stateKey)) {
      continue;
    }
    if (current.key === endKey) {
      finalState = stateKey;
      break;
    }
    explored += 1;
    const point = nodes.get(current.key)!;
    for (const neighbor of lazyGridNeighbors(point, xValues, yValues, xIndices, yIndices, context.index, ignore)) {
      if (segmentBlockedByIndex(point, neighbor.point, context.index, ignore)) {
        continue;
      }
      nodes.set(neighbor.key, neighbor.point);
      const bend = current.direction && current.direction !== neighbor.direction ? 24 : 0;
      const occupancy = segmentOccupancyCost(point, neighbor.point, occupied, connectorId, crossingPenalty);
      const cost = current.cost + manhattan(point, neighbor.point) + bend + occupancy;
      const neighborState = `${neighbor.key}|${neighbor.direction}`;
      if (cost >= (distanceByState.get(neighborState) ?? Number.POSITIVE_INFINITY)) {
        continue;
      }
      distanceByState.set(neighborState, cost);
      previous.set(neighborState, stateKey);
      insertionOrder += 1;
      pushSearchItem(queue, {
        key: neighbor.key,
        direction: neighbor.direction,
        cost,
        priority: cost + manhattan(neighbor.point, end),
        order: insertionOrder,
      });
    }
  }
  if (!finalState) {
    return undefined;
  }
  const reversed: Point[] = [];
  let state: string | undefined = finalState;
  while (state) {
    const separator = state.lastIndexOf("|");
    const key = state.slice(0, separator);
    reversed.push(nodes.get(key)!);
    state = previous.get(state);
  }
  return simplifyPoints(reversed.reverse());
};

const thinGuides = (values: number[], limit: number) => {
  const unique = uniqueSorted(values);
  if (unique.length <= limit) {
    return unique;
  }
  const selected = new Set<number>([unique[0], unique.at(-1)!]);
  const step = (unique.length - 1) / (limit - 1);
  for (let index = 1; index < limit - 1; index += 1) {
    selected.add(unique[Math.round(index * step)]);
  }
  return [...selected].sort((left, right) => left - right);
};

const lazyGridNeighbors = (
  point: Point,
  xValues: number[],
  yValues: number[],
  xIndices: Map<number, number>,
  yIndices: Map<number, number>,
  index: ObstacleIndex,
  ignore: Set<string>,
) => {
  const xIndex = xIndices.get(point.x) ?? -1;
  const yIndex = yIndices.get(point.y) ?? -1;
  const candidates = [
    nearestAvailableGridNode(point, "h", -1, xValues, xIndex, yIndex, index, ignore),
    nearestAvailableGridNode(point, "h", 1, xValues, xIndex, yIndex, index, ignore),
    nearestAvailableGridNode(point, "v", -1, yValues, xIndex, yIndex, index, ignore),
    nearestAvailableGridNode(point, "v", 1, yValues, xIndex, yIndex, index, ignore),
  ];
  return candidates.filter((candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate));
};

const nearestAvailableGridNode = (
  point: Point,
  direction: "h" | "v",
  step: -1 | 1,
  values: number[],
  xIndex: number,
  yIndex: number,
  obstacleIndex: ObstacleIndex,
  ignore: Set<string>,
) => {
  let index = (direction === "h" ? xIndex : yIndex) + step;
  while (index >= 0 && index < values.length) {
    const candidate = direction === "h"
      ? { x: values[index], y: point.y }
      : { x: point.x, y: values[index] };
    const key = pointKey(candidate);
    if (!pointBlockedByIndex(candidate, obstacleIndex, ignore)) {
      return { point: candidate, direction, key };
    }
    index += step;
  }
  return undefined;
};

const moveOutward = (point: Point, side: Exclude<PortSide, "auto">, amount: number): Point => ({
  x: point.x + (side === "left" ? -amount : side === "right" ? amount : 0),
  y: point.y + (side === "top" ? -amount : side === "bottom" ? amount : 0),
});

const movePortOutward = (port: Port, amount: number) => {
  if (!port.side) {
    return port.point;
  }
  if (!port.target) {
    return moveOutward(port.point, port.side, amount);
  }
  const bounds = rotatedElementBounds(port.target);
  if (port.side === "left") {
    return { x: Math.min(port.point.x - amount, bounds.left - amount), y: port.point.y };
  }
  if (port.side === "right") {
    return { x: Math.max(port.point.x + amount, bounds.right + amount), y: port.point.y };
  }
  if (port.side === "top") {
    return { x: port.point.x, y: Math.min(port.point.y - amount, bounds.top - amount) };
  }
  return { x: port.point.x, y: Math.max(port.point.y + amount, bounds.bottom + amount) };
};

const escapeSide = (
  target: ExcalidrawElement,
  point: Point,
  semanticSide: Exclude<PortSide, "auto">,
) => {
  const localVector = semanticSide === "left"
    ? { x: -1, y: 0 }
    : semanticSide === "right"
      ? { x: 1, y: 0 }
      : semanticSide === "top"
        ? { x: 0, y: -1 }
        : { x: 0, y: 1 };
  const worldVector = rotateAround(localVector, { x: 0, y: 0 }, elementAngle(target));
  const sides = (["left", "right", "top", "bottom"] as const)
    .filter((side) => !pointInsideElement(moveOutward(point, side, 1), target, 0))
    .map((side) => ({
      side,
      score: side === "left"
        ? -worldVector.x
        : side === "right"
          ? worldVector.x
          : side === "top"
            ? -worldVector.y
            : worldVector.y,
    }))
    .sort((left, right) => right.score - left.score);
  return sides[0]?.side ?? sideForWorldPoint(target, point);
};

const sideForWorldPoint = (target: ExcalidrawElement, point: Point): Exclude<PortSide, "auto"> => {
  const targetCenter = elementCenter(target)!;
  const dx = point.x - targetCenter.x;
  const dy = point.y - targetCenter.y;
  return Math.abs(dx) >= Math.abs(dy)
    ? dx >= 0 ? "right" : "left"
    : dy >= 0 ? "bottom" : "top";
};

const fallbackOrthogonalPath = (start: Point, end: Point) => {
  if (nearlyEqual(start.x, end.x) || nearlyEqual(start.y, end.y)) {
    return [start, end];
  }
  const horizontalFirst = Math.abs(end.x - start.x) >= Math.abs(end.y - start.y);
  return horizontalFirst
    ? [start, { x: end.x, y: start.y }, end]
    : [start, { x: start.x, y: end.y }, end];
};

const simplifyPoints = (points: Point[], protectedPoints: Point[] = []) => {
  const deduped = dedupePoints(points).map((point) => ({ ...point }));
  const simplified: Point[] = [];
  for (const point of deduped) {
    const previous = simplified.at(-1);
    if (previous) {
      const dx = Math.abs(point.x - previous.x);
      const dy = Math.abs(point.y - previous.y);
      if (dx <= 0.05 && dy > 0.05) {
        point.x = previous.x;
      } else if (dy <= 0.05 && dx > 0.05) {
        point.y = previous.y;
      }
    }
    const beforePrevious = simplified.at(-2);
    if (
      beforePrevious && previous
      && ((nearlyEqual(beforePrevious.x, previous.x) && nearlyEqual(previous.x, point.x))
        || (nearlyEqual(beforePrevious.y, previous.y) && nearlyEqual(previous.y, point.y)))
    ) {
      if (protectedPoints.some((protectedPoint) => samePoint(protectedPoint, previous))) {
        simplified.push(point);
      } else {
        simplified[simplified.length - 1] = point;
      }
    } else {
      simplified.push(point);
    }
  }
  return simplified;
};

const inspectManagedConnectorIntersections = (
  elements: ExcalidrawElement[],
  scope: Set<string> | undefined,
): ConnectorGeometryDiagnostic[] => {
  const arrows = elements.filter((element) => isLinearElement(element) && lintManagedConnectorIntersections(element));
  const diagnostics: ConnectorGeometryDiagnostic[] = [];
  let omitted = 0;
  for (let leftIndex = 0; leftIndex < arrows.length; leftIndex += 1) {
    const left = arrows[leftIndex];
    const leftPoints = sampledConnectorPoints(left);
    for (let rightIndex = leftIndex + 1; rightIndex < arrows.length; rightIndex += 1) {
      const right = arrows[rightIndex];
      if (scope && !scope.has(left.id) && !scope.has(right.id)) {
        continue;
      }
      const intersection = connectorPairIntersection(leftPoints, sampledConnectorPoints(right));
      if (!intersection) {
        continue;
      }
      if (diagnostics.length >= 100) {
        omitted += 1;
        continue;
      }
      diagnostics.push({
        severity: "warning",
        code: intersection === "overlap" ? "connector-segment-overlap" : "connector-crossing",
        message: intersection === "overlap"
          ? `Managed connectors "${left.id}" and "${right.id}" share a visible segment; use ports or waypoints to separate them.`
          : `Managed connectors "${left.id}" and "${right.id}" cross away from their endpoints; use ports or waypoints to separate them.`,
        elementIds: [left.id, right.id],
      });
    }
  }
  if (omitted > 0) {
    diagnostics.push({
      severity: "warning",
      code: "connector-intersection-summary",
      message: `${omitted} additional managed connector intersections were omitted from lint output.`,
      elementIds: [],
    });
  }
  return diagnostics;
};

const connectorPairIntersection = (left: Point[], right: Point[]): "overlap" | "crossing" | undefined => {
  let crossing = false;
  for (let leftIndex = 1; leftIndex < left.length; leftIndex += 1) {
    for (let rightIndex = 1; rightIndex < right.length; rightIndex += 1) {
      const relation = segmentRelation(
        left[leftIndex - 1],
        left[leftIndex],
        right[rightIndex - 1],
        right[rightIndex],
      );
      if (relation === "overlap") {
        return relation;
      }
      crossing ||= relation === "crossing";
    }
  }
  return crossing ? "crossing" : undefined;
};

const segmentRelation = (
  firstStart: Point,
  firstEnd: Point,
  secondStart: Point,
  secondEnd: Point,
): "overlap" | "crossing" | undefined => {
  const firstVector = { x: firstEnd.x - firstStart.x, y: firstEnd.y - firstStart.y };
  const secondVector = { x: secondEnd.x - secondStart.x, y: secondEnd.y - secondStart.y };
  const betweenStarts = { x: secondStart.x - firstStart.x, y: secondStart.y - firstStart.y };
  const denominator = cross(firstVector, secondVector);
  if (Math.abs(denominator) <= 0.01) {
    if (Math.abs(cross(betweenStarts, firstVector)) > 0.01) {
      return undefined;
    }
    const firstLength = Math.hypot(firstVector.x, firstVector.y);
    if (firstLength <= 0.01) {
      return undefined;
    }
    const useX = Math.abs(firstVector.x) >= Math.abs(firstVector.y);
    const overlap = useX
      ? intervalsOverlap(firstStart.x, firstEnd.x, secondStart.x, secondEnd.x)
      : intervalsOverlap(firstStart.y, firstEnd.y, secondStart.y, secondEnd.y);
    return overlap > 1 ? "overlap" : undefined;
  }
  const firstProgress = cross(betweenStarts, secondVector) / denominator;
  const secondProgress = cross(betweenStarts, firstVector) / denominator;
  return firstProgress > 0.001 && firstProgress < 0.999 && secondProgress > 0.001 && secondProgress < 0.999
    ? "crossing"
    : undefined;
};

const intervalsOverlap = (a: number, b: number, c: number, d: number) =>
  Math.min(Math.max(a, b), Math.max(c, d)) - Math.max(Math.min(a, b), Math.min(c, d));

const cross = (left: Point, right: Point) => left.x * right.y - left.y * right.x;

const connectorControl = (element: ExcalidrawElement): ConnectorControl | undefined => {
  const value = objectValue(objectValue(element.customData).diagramsSkill).connector;
  return value && typeof value === "object" && !Array.isArray(value) ? value as ConnectorControl : undefined;
};

const connectorSource = (element: ExcalidrawElement) =>
  objectValue(objectValue(element.customData).diagramsSkill).source;

const lintManagedConnectorIntersections = (element: ExcalidrawElement) => {
  const skillData = objectValue(objectValue(element.customData).diagramsSkill);
  return connectorSource(element) !== "flow-spec" && Boolean(connectorControl(element) || skillData.routeRepaired);
};

const isSequenceMessage = (element: ExcalidrawElement) => {
  const skillData = objectValue(objectValue(element.customData).diagramsSkill);
  return skillData.source === "mermaid-to-excalidraw"
    && typeof skillData.diagramType === "string"
    && skillData.diagramType.includes("sequence");
};

const bindingTarget = (binding: JsonObject | null | undefined, byId: Map<string, ExcalidrawElement>) =>
  binding?.elementId ? byId.get(String(binding.elementId)) : undefined;
const absolutePoints = absoluteLinearPoints;
const uniqueSorted = (values: number[]) => [...new Set(values.map(round))].sort((left, right) => left - right);
const pointKey = (point: Point) => `${round(point.x)},${round(point.y)}`;
const manhattan = (left: Point, right: Point) => Math.abs(right.x - left.x) + Math.abs(right.y - left.y);
const dedupePoints = (points: Point[]) => points.filter((point, index) => index === 0 || !samePoint(point, points[index - 1]));
const samePointList = (left: Point[], right: Point[]) => left.length === right.length && left.every((point, index) => samePoint(point, right[index]));
const samePoint = (left: Point, right: Point) => nearlyEqual(left.x, right.x) && nearlyEqual(left.y, right.y);
const sameNormalizedPoint = (left: [number, number], right: [number, number]) =>
  Math.abs(Number(left[0]) - right[0]) <= 0.02 && Math.abs(Number(left[1]) - right[1]) <= 0.02;
const validFixedPoint = (value: unknown): value is [number, number] =>
  Array.isArray(value)
  && value.length === 2
  && value.every((part) => Number.isFinite(Number(part)) && Number(part) >= 0 && Number(part) <= 1);
const objectValue = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const finiteRange = (value: unknown, fallback: number, min: number, max: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? clamp(parsed, min, max) : fallback;
};
const hasDiagonalSegment = (points: Point[]) => points.slice(1).some((point, index) =>
  !nearlyEqual(points[index].x, point.x) && !nearlyEqual(points[index].y, point.y));

const searchItemBefore = (left: SearchItem, right: SearchItem) =>
  left.priority < right.priority
  || (left.priority === right.priority && (left.cost < right.cost || (left.cost === right.cost && left.order < right.order)));

const pushSearchItem = (heap: SearchItem[], item: SearchItem) => {
  heap.push(item);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    if (searchItemBefore(heap[parent], heap[index])) {
      break;
    }
    [heap[parent], heap[index]] = [heap[index], heap[parent]];
    index = parent;
  }
};

const popSearchItem = (heap: SearchItem[]) => {
  const first = heap[0];
  const last = heap.pop();
  if (!last || heap.length === 0) {
    return first;
  }
  heap[0] = last;
  let index = 0;
  while (true) {
    const left = index * 2 + 1;
    const right = left + 1;
    let next = index;
    if (left < heap.length && searchItemBefore(heap[left], heap[next])) {
      next = left;
    }
    if (right < heap.length && searchItemBefore(heap[right], heap[next])) {
      next = right;
    }
    if (next === index) {
      break;
    }
    [heap[index], heap[next]] = [heap[next], heap[index]];
    index = next;
  }
  return first;
};
