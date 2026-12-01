import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import type { ExcalidrawElement, ExcalidrawScene } from "./excalidraw-scene.ts";
import {
  absoluteLinearPoints as absolutePoints,
  inspectConnectorGeometry,
  markConnectorControl,
  parseConnectorControl,
  polylineCrossesElement,
  routeBoundConnectors,
  type ConnectorControl,
  type RoutingPolicy,
} from "./excalidraw-routing.ts";
import {
  isCanvasBackgroundElement,
  isBindableElement as isNativeBindableElement,
  rotatedElementBounds,
} from "./excalidraw-geometry.ts";
import {
  applyNativeConnectorBindings,
  isNativeArrowhead,
  nativeBoundTextHostLength,
  nativeBoundTextPosition,
  nativeElementFingerprint,
  nativeSceneFingerprint,
} from "./excalidraw-native.ts";

type JsonObject = Record<string, any>;

export type SceneTarget = "local" | "plus";

export type SceneDiagnostic = {
  severity: "error" | "warning";
  code: string;
  message: string;
  elementIds: string[];
};

export type SceneFix = {
  code: string;
  message: string;
  elementIds: string[];
};

export type LabelSemantics = {
  kind: "code";
  padding?: number;
};

export type SceneSemantics = {
  labels?: Record<string, LabelSemantics>;
  axes?: Record<string, "horizontal" | "vertical">;
  connectors?: Record<string, ConnectorControl>;
  explicitFrameIds?: Record<string, string | null>;
  routingPolicy?: RoutingPolicy;
};

export type SceneQualityResult = {
  scene: ExcalidrawScene;
  diagnostics: SceneDiagnostic[];
  fixes: SceneFix[];
};

export type SceneLintOptions = {
  target: SceneTarget;
  scopeIds?: Iterable<string>;
};

export class SceneQualityError extends Error {
  readonly stage = "validate";

  constructor(readonly diagnostics: SceneDiagnostic[]) {
    super(`Scene failed strict visual lint: ${diagnostics.map((diagnostic) => diagnostic.message).join(" ")}`);
  }
}

export const prepareGeneratedScene = (
  input: ExcalidrawScene,
  options: { semantics?: SceneSemantics; strict?: boolean; allowEmpty?: boolean },
): SceneQualityResult => {
  const scene = structuredClone(input);
  const fixes: SceneFix[] = [];
  applySemantics(scene, options.semantics);
  repairManagedFlowchartRoutes(scene, fixes);
  repairExplicitAxes(scene, fixes);
  fixes.push(...routeBoundConnectors(scene, { policy: options.semantics?.routingPolicy }));
  fixes.push(...repairSceneBindings(scene));
  applyCodeLabelGeometry(scene);
  positionRepairedArrowLabels(scene);
  detachOversizedArrowLabels(scene, fixes);
  normalizeGeneratedFrames(scene, fixes);
  assignFractionalIndices(scene.elements);
  const diagnostics = lintScene(scene, { target: "local" });
  if (!options.allowEmpty && activeElements(scene).length === 0) {
    diagnostics.unshift({
      severity: "error",
      code: "empty-scene",
      message: "Generated scene contains no visible elements.",
      elementIds: [],
    });
  }
  if (options.strict && diagnostics.length > 0) {
    throw new SceneQualityError(diagnostics);
  }
  return { scene, diagnostics, fixes };
};

export const lintScene = (scene: ExcalidrawScene, options: SceneLintOptions): SceneDiagnostic[] => {
  const diagnostics: SceneDiagnostic[] = [];
  const scope = options.scopeIds ? new Set(options.scopeIds) : undefined;
  const elements = activeElements(scene);
  const byId = new Map(elements.map((element) => [element.id, element]));
  const byPublishId = new Map(elements.map((element) => [publishId(element), element]));
  const labelsByContainer = new Map(elements
    .filter((element) => element.type === "text" && element.containerId)
    .map((element) => [String(element.containerId), element]));
  const seenIds = new Set<string>();

  for (const element of elements) {
    if (seenIds.has(element.id) && inScope(element.id, scope)) {
      diagnostics.push({
        severity: "error",
        code: "duplicate-id",
        message: `Element id "${element.id}" is duplicated.`,
        elementIds: [element.id],
      });
    }
    seenIds.add(element.id);
  }
  if (options.target === "plus") {
    const publishIds = new Set<string>();
    for (const element of elements) {
      const publishIdentity = publishId(element);
      if (publishIds.has(publishIdentity)) {
        diagnostics.push({
          severity: "error",
          code: "duplicate-publish-id",
          message: `Publication identity "${publishIdentity}" is duplicated.`,
          elementIds: [publishIdentity],
        });
      }
      publishIds.add(publishIdentity);
    }
  }

  if (!scope) {
    lintIndices(scene.elements, diagnostics);
    lintCanvasBackgrounds(elements, diagnostics);
  }
  for (const element of elements) {
    const scoped = inScope(element.id, scope);
    if (scoped) {
      lintReferences(element, byId, diagnostics);
      lintImageFile(element, scene.files ?? {}, diagnostics);
      lintBoundElements(element, byId, diagnostics);
      lintArrowheads(element, diagnostics);
      lintSkillReferences(element, options.target === "plus" ? byPublishId : byId, diagnostics);
    }
    if (isLinearElement(element)) {
      if (scoped) {
        lintBindings(element, byId, diagnostics, options.target);
        lintUnexpectedDiagonal(element, byId, diagnostics);
      }
      const label = labelsByContainer.get(element.id);
      if (scoped || (label && inScope(label.id, scope))) {
        lintArrowLabel(element, elements, diagnostics);
      }
    }
    if (scoped && element.type === "text" && codeLabelSemantics(element)) {
      lintCodeLabel(element, byId, diagnostics);
    }
  }
  lintFrameClipping(scene, scope, diagnostics);
  diagnostics.push(...inspectConnectorGeometry(scene, scope));
  return diagnostics;
};

const lintSkillReferences = (
  element: ExcalidrawElement,
  targets: Map<string, ExcalidrawElement>,
  diagnostics: SceneDiagnostic[],
) => {
  const annotationFor = objectValue(objectValue(element.customData).diagramsSkill).annotationFor;
  if (typeof annotationFor === "string" && !targets.has(annotationFor)) {
    diagnostics.push({
      severity: "error",
      code: "missing-annotation-owner",
      message: `Annotation "${element.id}" references missing connector "${annotationFor}".`,
      elementIds: [element.id, annotationFor],
    });
  }
};

export const assignFractionalIndices = (elements: ExcalidrawElement[]) => {
  const indices = generateNKeysBetween(null, null, elements.length);
  elements.forEach((element, index) => {
    element.index = indices[index];
  });
};

export const assignAppendedFractionalIndices = (
  existing: ExcalidrawElement[],
  additions: ExcalidrawElement[],
) => {
  let lastIndex: string | null = null;
  for (const element of existing) {
    const candidate = typeof element.index === "string" ? element.index : null;
    if (candidate && isValidFractionalIndex(candidate) && (lastIndex === null || candidate > lastIndex)) {
      lastIndex = candidate;
    }
  }
  const indices = generateNKeysBetween(lastIndex, null, additions.length);
  additions.forEach((element, index) => {
    element.index = indices[index];
  });
};

export const isValidFractionalIndex = (index: string) => {
  try {
    generateKeyBetween(index, null);
    return true;
  } catch {
    return false;
  }
};

export const extractSceneSemantics = (skeletons: unknown[]): SceneSemantics => {
  const labels: Record<string, LabelSemantics> = {};
  const axes: Record<string, "horizontal" | "vertical"> = {};
  const connectors: Record<string, ConnectorControl> = {};
  const explicitFrameIds: Record<string, string | null> = {};
  for (const candidate of skeletons) {
    if (!candidate || typeof candidate !== "object") {
      continue;
    }
    const skeleton = candidate as JsonObject;
    const id = typeof skeleton.id === "string" ? skeleton.id : undefined;
    const label = skeleton.label && typeof skeleton.label === "object" ? skeleton.label as JsonObject : undefined;
    if (id && label?.kind === "code") {
      labels[id] = {
        kind: "code",
        ...(label.padding === undefined ? {} : { padding: positivePadding(label.padding, id) }),
      };
    } else if (label?.kind !== undefined) {
      throw new Error(`Element "${id ?? "unknown"}" uses unsupported label.kind "${String(label.kind)}".`);
    }
    if (id && (skeleton.axis === "horizontal" || skeleton.axis === "vertical")) {
      axes[id] = skeleton.axis;
    } else if (skeleton.axis !== undefined) {
      throw new Error(`Element "${id ?? "unknown"}" uses unsupported axis "${String(skeleton.axis)}".`);
    }
    if (id && (skeleton.type === "arrow" || skeleton.type === "line")) {
      connectors[id] = parseConnectorControl(skeleton, id, true)!;
      if (Object.prototype.hasOwnProperty.call(skeleton, "frameId")) {
        explicitFrameIds[id] = skeleton.frameId == null ? null : String(skeleton.frameId);
      }
    }
  }
  return { labels, axes, connectors, explicitFrameIds };
};

export const stripSceneSemantics = (skeletons: unknown[]) =>
  structuredClone(skeletons).map((candidate) => {
    if (!candidate || typeof candidate !== "object") {
      return candidate;
    }
    const skeleton = candidate as JsonObject;
    delete skeleton.axis;
    delete skeleton.routing;
    delete skeleton.waypoints;
    delete skeleton.clearance;
    delete skeleton.bend;
    delete skeleton.priority;
    delete skeleton.locks;
    for (const endpoint of [skeleton.start, skeleton.end]) {
      if (endpoint && typeof endpoint === "object" && !Array.isArray(endpoint)) {
        delete endpoint.side;
        delete endpoint.offset;
      }
    }
    if (skeleton.label && typeof skeleton.label === "object") {
      delete skeleton.label.kind;
      delete skeleton.label.padding;
    }
    return skeleton;
  });

export const markCodeLabel = (element: ExcalidrawElement, padding = 16) => {
  const customData = objectValue(element.customData);
  const skillData = objectValue(customData.diagramsSkill);
  element.customData = {
    ...customData,
    diagramsSkill: {
      ...skillData,
      managed: true,
      labelKind: "code",
      padding,
    },
  };
};

export const hasCodeLabelSemantics = (element: ExcalidrawElement) => Boolean(codeLabelSemantics(element));

export const applyCodeLabelBox = (element: ExcalidrawElement, container: ExcalidrawElement) => {
  const semantics = codeLabelSemantics(element);
  if (!semantics) {
    return;
  }
  const padding = semantics.padding;
  const innerWidth = Math.max(1, numberValue(container.width) - padding * 2);
  const innerHeight = Math.max(1, numberValue(container.height) - padding * 2);
  const originalText = String(element.originalText ?? element.text ?? "");
  const wrappedText = wrapCodeText(originalText, innerWidth, numberValue(element.fontSize, 20));
  const requiredHeight = estimateTextHeight(
    wrappedText,
    innerWidth,
    numberValue(element.fontSize, 20),
    numberValue(element.lineHeight, 1.25),
    false,
  );
  element.originalText = originalText;
  element.text = wrappedText;
  element.fontFamily = 3;
  element.textAlign = "left";
  element.verticalAlign = "top";
  element.autoResize = false;
  element.x = numberValue(container.x) + padding;
  element.y = numberValue(container.y) + padding;
  element.width = innerWidth;
  element.height = Math.min(requiredHeight, innerHeight);
};

export type SceneReadbackComparison = {
  ok: boolean;
  diagnostics: SceneDiagnostic[];
  expectedElements: number;
  actualElements: number;
};

export const comparePublishedScene = (
  expected: ExcalidrawScene,
  actual: ExcalidrawScene,
  options: {
    scopeIds?: Iterable<string>;
    target?: SceneTarget;
    identity?: "native" | "publish";
  } = {},
): SceneReadbackComparison => {
  const target = options.target ?? "local";
  const identity = options.identity ?? "native";
  const scope = options.scopeIds ? new Set(options.scopeIds) : undefined;
  const expectedElements = activeElements(expected);
  const actualElements = activeElements(actual);
  const expectedIds = comparisonIds(expectedElements, identity);
  const actualIds = comparisonIds(actualElements, identity);
  const actualById = new Map(actualElements.map((element) => [actualIds.get(element.id)!, element]));
  const actualScope = scope
    ? new Set(actualElements
      .filter((element) => scope.has(actualIds.get(element.id)!))
      .map((element) => element.id))
    : undefined;
  const diagnostics = lintScene(actual, { target, scopeIds: actualScope });
  lintComparisonIdentity(expectedElements, expectedIds, "expected", diagnostics);
  lintComparisonIdentity(actualElements, actualIds, "fetched", diagnostics);

  for (const element of expectedElements) {
    const comparisonId = expectedIds.get(element.id)!;
    const fetched = actualById.get(comparisonId);
    if (!fetched) {
      diagnostics.push({
        severity: "error",
        code: "readback-missing-element",
        message: `Published scene is missing expected element "${comparisonId}".`,
        elementIds: [comparisonId],
      });
      continue;
    }
    if (scope && !scope.has(comparisonId)) {
      continue;
    }
    if (fetched.type !== element.type) {
      diagnostics.push({
        severity: "error",
        code: "readback-type-mismatch",
        message: `Published element "${comparisonId}" changed type from "${element.type}" to "${fetched.type}".`,
        elementIds: [comparisonId],
      });
    }
    if (!sameBounds(element, fetched)) {
      diagnostics.push({
        severity: "error",
        code: "readback-bounds-mismatch",
        message: `Published element "${comparisonId}" geometry changed from ${formatGeometry(element)} to ${formatGeometry(fetched)}.`,
        elementIds: [comparisonId],
      });
    }
    if (!nearlyEqual(numberValue(element.angle), numberValue(fetched.angle))) {
      diagnostics.push({
        severity: "error",
        code: "readback-angle-mismatch",
        message: `Published element "${comparisonId}" changed rotation.`,
        elementIds: [comparisonId],
      });
    }
    if (!sameNativeSemantics(element, fetched, expectedIds, actualIds)) {
      diagnostics.push({
        severity: "error",
        code: "readback-semantics-mismatch",
        message: `Published element "${comparisonId}" changed native bindings, membership, style, text, or lock metadata.`,
        elementIds: [comparisonId],
      });
    }
  }
  const expectedComparisonIds = new Set(expectedIds.values());
  const unexpected = actualElements.filter((element) => !expectedComparisonIds.has(actualIds.get(element.id)!));
  for (const element of unexpected) {
    const comparisonId = actualIds.get(element.id)!;
    diagnostics.push({
      severity: "error",
      code: "readback-unexpected-element",
      message: `Published scene contains unexpected element "${comparisonId}".`,
      elementIds: [comparisonId],
    });
  }
  const expectedOrder = expectedElements.map((element) => expectedIds.get(element.id));
  const actualOrder = actualElements.map((element) => actualIds.get(element.id));
  if (JSON.stringify(expectedOrder) !== JSON.stringify(actualOrder)) {
    diagnostics.push({
      severity: "error",
      code: "readback-order-mismatch",
      message: "Published scene changed the relative element order.",
      elementIds: [],
    });
  }
  const expectedFingerprint = nativeSceneFingerprint(expected, { target });
  const actualFingerprint = nativeSceneFingerprint(actual, { target });
  if (JSON.stringify(expectedFingerprint.files) !== JSON.stringify(actualFingerprint.files)) {
    diagnostics.push({
      severity: "error",
      code: "readback-files-mismatch",
      message: "Published scene files differ from the validated scene.",
      elementIds: [],
    });
  }
  if (JSON.stringify(expectedFingerprint.appState) !== JSON.stringify(actualFingerprint.appState)) {
    diagnostics.push({
      severity: "error",
      code: "readback-app-state-mismatch",
      message: "Published scene changed persistent canvas settings.",
      elementIds: [],
    });
  }
  return {
    ok: diagnostics.length === 0,
    diagnostics,
    expectedElements: expectedElements.length,
    actualElements: actualElements.length,
  };
};

const applySemantics = (scene: ExcalidrawScene, semantics?: SceneSemantics) => {
  for (const [ownerId, labelSemantics] of Object.entries(semantics?.labels ?? {})) {
    const label = scene.elements.find((element) => element.type === "text" && (element.id === ownerId || element.containerId === ownerId));
    if (label && labelSemantics.kind === "code") {
      markCodeLabel(label, labelSemantics.padding ?? 16);
    }
  }
  for (const [elementId, axis] of Object.entries(semantics?.axes ?? {})) {
    const element = scene.elements.find((candidate) => candidate.id === elementId);
    if (!element) {
      continue;
    }
    const customData = objectValue(element.customData);
    const skillData = objectValue(customData.diagramsSkill);
    element.customData = {
      ...customData,
      diagramsSkill: { ...skillData, managed: true, axis },
    };
  }
  for (const [elementId, connector] of Object.entries(semantics?.connectors ?? {})) {
    const element = scene.elements.find((candidate) => candidate.id === elementId);
    if (element) {
      markConnectorControl(element, connector);
    }
  }
  for (const [elementId, frameId] of Object.entries(semantics?.explicitFrameIds ?? {})) {
    const element = scene.elements.find((candidate) => candidate.id === elementId);
    if (!element) {
      continue;
    }
    const customData = objectValue(element.customData);
    const skillData = objectValue(customData.diagramsSkill);
    element.customData = {
      ...customData,
      diagramsSkill: { ...skillData, explicitFrameId: frameId },
    };
  }
};

const repairExplicitAxes = (scene: ExcalidrawScene, fixes: SceneFix[]) => {
  const byId = new Map(scene.elements.map((element) => [element.id, element]));
  for (const element of activeElements(scene)) {
    const axis = explicitAxis(element);
    if (!axis || !isLinearElement(element)) {
      continue;
    }
    const points = absolutePoints(element);
    if (points.length < 2) {
      continue;
    }
    const startTarget = bindingTarget(element.startBinding, byId);
    const endTarget = bindingTarget(element.endBinding, byId);
    const start = axisEndpoint(axis, "start", startTarget, endTarget, points[0]);
    const end = axisEndpoint(axis, "end", endTarget, startTarget, points.at(-1)!);
    if (axis === "vertical") {
      const x = startTarget && endTarget ? (center(startTarget).x + center(endTarget).x) / 2 : start.x;
      start.x = x;
      end.x = x;
    } else {
      const y = startTarget && endTarget ? (center(startTarget).y + center(endTarget).y) / 2 : start.y;
      start.y = y;
      end.y = y;
    }
    setLinearPoints(element, [start, end]);
    element.angle = 0;
    element.roundness = null;
    if (element.startBinding) {
      delete element.startBinding.fixedPoint;
    }
    if (element.endBinding) {
      delete element.endBinding.fixedPoint;
    }
    const customData = objectValue(element.customData);
    const skillData = objectValue(customData.diagramsSkill);
    element.customData = {
      ...customData,
      diagramsSkill: { ...skillData, managed: true, axis, routeRepaired: true },
    };
    fixes.push({
      code: "axis-repaired",
      message: `Linear element "${element.id}" was made explicitly ${axis}.`,
      elementIds: [element.id],
    });
  }
};

const repairManagedFlowchartRoutes = (scene: ExcalidrawScene, fixes: SceneFix[]) => {
  const byId = new Map(scene.elements.map((element) => [element.id, element]));
  for (const element of activeElements(scene)) {
    if (!isLinearElement(element) || !isManagedFlowchartElement(element)) {
      continue;
    }
    const startTarget = bindingTarget(element.startBinding, byId);
    const endTarget = bindingTarget(element.endBinding, byId);
    if (!startTarget || !endTarget || startTarget.id === endTarget.id) {
      continue;
    }
    const from = center(startTarget);
    const to = center(endTarget);
    const axis = Math.abs(to.x - from.x) >= Math.abs(to.y - from.y) ? "horizontal" : "vertical";
    const start = axisEndpoint(axis, "start", startTarget, endTarget, from);
    const end = axisEndpoint(axis, "end", endTarget, startTarget, to);
    const points = orthogonalRoute(start, end, axis);
    setLinearPoints(element, points);
    element.angle = 0;
    element.roundness = null;
    if (element.startBinding) {
      delete element.startBinding.fixedPoint;
    }
    if (element.endBinding) {
      delete element.endBinding.fixedPoint;
    }
    const customData = objectValue(element.customData);
    const skillData = objectValue(customData.diagramsSkill);
    element.customData = {
      ...customData,
      diagramsSkill: { ...skillData, managed: true, routeRepaired: true },
    };
    fixes.push({
      code: "flowchart-route-repaired",
      message: `Managed flowchart connector "${element.id}" was rebuilt with orthogonal points.`,
      elementIds: [element.id, startTarget.id, endTarget.id],
    });
  }
};

export const repairSceneBindings = (scene: ExcalidrawScene, scopeIds?: Iterable<string>): SceneFix[] => {
  const fixes: SceneFix[] = [];
  const scope = scopeIds ? new Set(scopeIds) : undefined;
  const elements = activeElements(scene);
  const byId = new Map(elements.map((element) => [element.id, element]));
  for (const element of elements) {
    if (element.type !== "arrow" || !inScope(element.id, scope)) {
      continue;
    }
    const startTarget = bindingTarget(element.startBinding, byId);
    const endTarget = bindingTarget(element.endBinding, byId);
    const beforeBindings = JSON.stringify([element.startBinding, element.endBinding]);
    applyNativeConnectorBindings(element, { start: startTarget, end: endTarget });
    const nativeBindingsChanged = beforeBindings !== JSON.stringify([element.startBinding, element.endBinding]);
    for (const side of ["startBinding", "endBinding"] as const) {
      const binding = element[side];
      if (!binding?.elementId) {
        continue;
      }
      const target = byId.get(String(binding.elementId));
      if (!target) {
        continue;
      }
      let repaired = nativeBindingsChanged;
      const recalculate = managedBindingNeedsRepair(element);
      if (element.type === "arrow" && element.elbowed) {
        if (!binding.mode) {
          binding.mode = "inside";
          repaired = true;
        }
        if (!validFixedPoint(binding.fixedPoint) || recalculate) {
          binding.fixedPoint = anchorPoint(element, side, target, byId);
          repaired = true;
        }
      }
      if (attachBoundElement(target, "arrow", element.id)) {
        repaired = true;
      }
      if (repaired) {
        fixes.push({
          code: "binding-repaired",
          message: `Binding ${element.id}.${side} was completed for target "${target.id}".`,
          elementIds: [element.id, target.id],
        });
      }
    }
  }
  return fixes;
};

const applyCodeLabelGeometry = (scene: ExcalidrawScene) => {
  const byId = new Map(scene.elements.map((element) => [element.id, element]));
  for (const element of activeElements(scene)) {
    if (element.type !== "text" || !codeLabelSemantics(element)) {
      continue;
    }
    const container = element.containerId ? byId.get(String(element.containerId)) : undefined;
    if (container) {
      applyCodeLabelBox(element, container);
    }
  }
};

const positionRepairedArrowLabels = (scene: ExcalidrawScene) => {
  const elements = activeElements(scene);
  const byId = new Map(elements.map((element) => [element.id, element]));
  for (const label of elements) {
    if (label.type !== "text" || !label.containerId) {
      continue;
    }
    const arrow = byId.get(String(label.containerId));
    if (!arrow || !isLinearElement(arrow) || !routeWasRepaired(arrow)) {
      continue;
    }
    const position = nativeBoundTextPosition(arrow, label);
    label.x = position.x;
    label.y = position.y;
  }
};

const detachOversizedArrowLabels = (scene: ExcalidrawScene, fixes: SceneFix[]) => {
  const byId = new Map(scene.elements.map((element) => [element.id, element]));
  const elements = activeElements(scene);
  for (const label of elements) {
    if (label.type !== "text" || !label.containerId) {
      continue;
    }
    const arrow = byId.get(String(label.containerId));
    if (!arrow || !isLinearElement(arrow) || arrowLabelFits(arrow, label)) {
      continue;
    }
    const segment = longestSegment(absolutePoints(arrow));
    const fontSize = numberValue(label.fontSize, 20);
    const lineHeight = numberValue(label.lineHeight, 1.25);
    const width = Math.max(numberValue(label.width), estimateTextWidth(String(label.text ?? ""), fontSize));
    const height = Math.max(numberValue(label.height), estimateTextHeight(String(label.text ?? ""), width, fontSize, lineHeight, false));
    const midpoint = segment
      ? { x: (segment.start.x + segment.end.x) / 2, y: (segment.start.y + segment.end.y) / 2 }
      : { x: numberValue(arrow.x), y: numberValue(arrow.y) };
    const vertical = segment ? Math.abs(segment.end.y - segment.start.y) > Math.abs(segment.end.x - segment.start.x) : false;
    const startTarget = bindingTarget(arrow.startBinding, byId);
    const endTarget = bindingTarget(arrow.endBinding, byId);
    const targets = [startTarget, endTarget].filter((target): target is ExcalidrawElement => Boolean(target));
    const targetTop = targets.length > 0 ? Math.min(...targets.map((target) => numberValue(target.y))) : undefined;
    const targetRight = targets.length > 0
      ? Math.max(...targets.map((target) => numberValue(target.x) + numberValue(target.width)))
      : undefined;
    const targetLeft = targets.length > 0 ? Math.min(...targets.map((target) => numberValue(target.x))) : undefined;
    const targetBottom = targets.length > 0
      ? Math.max(...targets.map((target) => numberValue(target.y) + numberValue(target.height)))
      : undefined;
    const targetCenter = targets.length > 0
      ? {
          x: targets.reduce((sum, target) => sum + center(target).x, 0) / targets.length,
          y: targets.reduce((sum, target) => sum + center(target).y, 0) / targets.length,
        }
      : midpoint;
    label.containerId = null;
    label.frameId = null;
    label.autoResize = true;
    label.textAlign = vertical ? "left" : "center";
    label.verticalAlign = "top";
    label.width = width;
    label.height = height;
    const preferred = vertical
      ? { x: (targetRight ?? midpoint.x) + 16, y: midpoint.y - height / 2 }
      : { x: midpoint.x - width / 2, y: (targetTop ?? midpoint.y) - height - 16 };
    const position = bestAnnotationPosition(label, arrow, elements, preferred, {
      left: targetLeft ?? midpoint.x,
      top: targetTop ?? midpoint.y,
      right: targetRight ?? midpoint.x,
      bottom: targetBottom ?? midpoint.y,
      center: targetCenter,
    });
    label.x = position.x;
    label.y = position.y;
    arrow.boundElements = (arrow.boundElements ?? []).filter((bound) => bound.id !== label.id);
    const customData = objectValue(label.customData);
    const skillData = objectValue(customData.diagramsSkill);
    label.customData = {
      ...customData,
      diagramsSkill: { ...skillData, managed: true, annotationFor: arrow.id },
    };
    fixes.push({
      code: "arrow-label-detached",
      message: `Oversized label "${label.id}" was moved beside short connector "${arrow.id}".`,
      elementIds: [arrow.id, label.id],
    });
  }
};

const normalizeGeneratedFrames = (scene: ExcalidrawScene, fixes: SceneFix[]) => {
  const elements = activeElements(scene);
  const byId = new Map(elements.map((element) => [element.id, element]));
  for (const connector of elements.filter((element) => element.type === "arrow")) {
    const start = bindingTarget(connector.startBinding, byId);
    const end = bindingTarget(connector.endBinding, byId);
    const startFrame = start?.frameId ?? null;
    const endFrame = end?.frameId ?? null;
    const skillData = objectValue(objectValue(connector.customData).diagramsSkill);
    if (start && end && startFrame !== endFrame && !("explicitFrameId" in skillData) && connector.frameId != null) {
      connector.frameId = null;
      const label = elements.find((element) => element.type === "text" && element.containerId === connector.id);
      if (label) {
        label.frameId = null;
      }
      fixes.push({
        code: "cross-frame-connector-promoted",
        message: `Cross-frame connector "${connector.id}" was promoted above frame clipping.`,
        elementIds: [connector.id],
      });
    }
  }

  for (const frame of elements.filter((element) => element.type === "frame" || element.type === "magicframe")) {
    if (frame.locked) {
      continue;
    }
    const children = elements.filter((element) => element.frameId === frame.id);
    if (children.length === 0) {
      continue;
    }
    const bounds = unionVisualBounds(children);
    const padding = 16;
    const left = Math.min(numberValue(frame.x), bounds.left - padding);
    const top = Math.min(numberValue(frame.y), bounds.top - padding);
    const right = Math.max(numberValue(frame.x) + numberValue(frame.width), bounds.right + padding);
    const bottom = Math.max(numberValue(frame.y) + numberValue(frame.height), bounds.bottom + padding);
    if (nearlyEqual(left, numberValue(frame.x)) && nearlyEqual(top, numberValue(frame.y))
      && nearlyEqual(right, numberValue(frame.x) + numberValue(frame.width))
      && nearlyEqual(bottom, numberValue(frame.y) + numberValue(frame.height))) {
      continue;
    }
    frame.x = left;
    frame.y = top;
    frame.width = right - left;
    frame.height = bottom - top;
    fixes.push({
      code: "frame-grown-to-content",
      message: `Frame "${frame.id}" was grown to prevent generated content from being clipped.`,
      elementIds: [frame.id, ...children.map((child) => child.id)],
    });
  }
};

const lintFrameClipping = (
  scene: ExcalidrawScene,
  scope: Set<string> | undefined,
  diagnostics: SceneDiagnostic[],
) => {
  if (scene.appState?.frameRendering?.clip === false) {
    return;
  }
  const elements = activeElements(scene);
  const byId = new Map(elements.map((element) => [element.id, element]));
  for (const element of elements) {
    if (!element.frameId || !inScope(element.id, scope)) {
      continue;
    }
    const frame = byId.get(String(element.frameId));
    if (!frame || (frame.type !== "frame" && frame.type !== "magicframe")) {
      continue;
    }
    const child = visualBounds(element);
    const bounds = visualBounds(frame);
    if (child.left >= bounds.left - 0.5 && child.top >= bounds.top - 0.5
      && child.right <= bounds.right + 0.5 && child.bottom <= bounds.bottom + 0.5) {
      continue;
    }
    diagnostics.push({
      severity: "warning",
      code: "frame-content-clipped",
      message: `Element "${element.id}" extends outside clipping frame "${frame.id}".`,
      elementIds: [element.id, frame.id],
    });
  }
};

const unionVisualBounds = (elements: ExcalidrawElement[]) => {
  const bounds = elements.map(visualBounds);
  return {
    left: Math.min(...bounds.map((value) => value.left)),
    top: Math.min(...bounds.map((value) => value.top)),
    right: Math.max(...bounds.map((value) => value.right)),
    bottom: Math.max(...bounds.map((value) => value.bottom)),
  };
};

const visualBounds = (element: ExcalidrawElement) => {
  if (!isLinearElement(element)) {
    return rotatedElementBounds(element);
  }
  const points = absolutePoints(element);
  return {
    left: Math.min(...points.map((point) => point.x)),
    top: Math.min(...points.map((point) => point.y)),
    right: Math.max(...points.map((point) => point.x)),
    bottom: Math.max(...points.map((point) => point.y)),
  };
};

const bestAnnotationPosition = (
  label: ExcalidrawElement,
  owner: ExcalidrawElement,
  elements: ExcalidrawElement[],
  preferred: { x: number; y: number },
  target: { left: number; top: number; right: number; bottom: number; center: { x: number; y: number } },
) => {
  const width = numberValue(label.width);
  const height = numberValue(label.height);
  const gap = 16;
  const candidates = [
    preferred,
    { x: target.center.x - width / 2, y: target.top - height - gap },
    { x: target.center.x - width / 2, y: target.bottom + gap },
    { x: target.right + gap, y: target.center.y - height / 2 },
    { x: target.left - width - gap, y: target.center.y - height / 2 },
  ];
  let best = candidates[0];
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const candidateLabel = { ...label, x: candidate.x, y: candidate.y };
    let score = 0;
    for (const element of elements) {
      if (element.id === label.id || isCanvasBackgroundElement(element)) {
        continue;
      }
      if (isLinearElement(element)) {
        if (polylineCrossesElement(absolutePoints(element), candidateLabel)) {
          score += element.id === owner.id ? 30 : 100;
        }
        continue;
      }
      if (element.type !== "frame" && element.type !== "magicframe" && rectanglesOverlap(candidateLabel, element)) {
        score += 20;
      }
    }
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
};

const rectanglesOverlap = (left: ExcalidrawElement, right: ExcalidrawElement) =>
  numberValue(left.x) < numberValue(right.x) + numberValue(right.width)
  && numberValue(left.x) + numberValue(left.width) > numberValue(right.x)
  && numberValue(left.y) < numberValue(right.y) + numberValue(right.height)
  && numberValue(left.y) + numberValue(left.height) > numberValue(right.y);

const lintIndices = (
  elements: ExcalidrawElement[],
  diagnostics: SceneDiagnostic[],
  scope?: Set<string>,
) => {
  let previous: string | null = null;
  const seen = new Set<string>();
  for (const element of elements) {
    const index = typeof element.index === "string" ? element.index : "";
    if (!index || !isValidFractionalIndex(index)) {
      if (inScope(element.id, scope)) {
        diagnostics.push({
          severity: "error",
          code: "invalid-index",
          message: `Element "${element.id}" has an invalid fractional index.`,
          elementIds: [element.id],
        });
      }
      continue;
    }
    if ((seen.has(index) || (previous !== null && index <= previous)) && inScope(element.id, scope)) {
      diagnostics.push({
        severity: "error",
        code: "index-order",
        message: `Element "${element.id}" has a duplicate or non-increasing index "${index}".`,
        elementIds: [element.id],
      });
    }
    seen.add(index);
    previous = index;
  }
};

const lintReferences = (
  element: ExcalidrawElement,
  byId: Map<string, ExcalidrawElement>,
  diagnostics: SceneDiagnostic[],
) => {
  if (element.frameId && !byId.has(String(element.frameId))) {
    diagnostics.push({
      severity: "error",
      code: "missing-frame",
      message: `Element "${element.id}" references missing frame "${element.frameId}".`,
      elementIds: [element.id, String(element.frameId)],
    });
  }
  if (element.frameId) {
    const frame = byId.get(String(element.frameId));
    if (frame && frame.type !== "frame" && frame.type !== "magicframe") {
      diagnostics.push({
        severity: "error",
        code: "invalid-frame-target",
        message: `Element "${element.id}" frameId references non-frame element "${frame.id}".`,
        elementIds: [element.id, frame.id],
      });
    }
  }
  if (element.containerId && !byId.has(String(element.containerId))) {
    diagnostics.push({
      severity: "error",
      code: "missing-container",
      message: `Text "${element.id}" references missing container "${element.containerId}".`,
      elementIds: [element.id, String(element.containerId)],
    });
  }
};

const lintImageFile = (
  element: ExcalidrawElement,
  files: Record<string, unknown>,
  diagnostics: SceneDiagnostic[],
) => {
  if (element.type !== "image") {
    return;
  }
  const file = element.fileId ? files[String(element.fileId)] as Record<string, unknown> | undefined : undefined;
  if (typeof file?.dataURL !== "string" || !file.dataURL.startsWith("data:")) {
    diagnostics.push({
      severity: "error",
      code: "missing-image-file",
      message: `Image "${element.id}" references file "${String(element.fileId ?? "")}" with no embedded data.`,
      elementIds: [element.id],
    });
  }
};

const lintBoundElements = (
  target: ExcalidrawElement,
  byId: Map<string, ExcalidrawElement>,
  diagnostics: SceneDiagnostic[],
) => {
  if (target.boundElements == null) {
    return;
  }
  if (!Array.isArray(target.boundElements)) {
    diagnostics.push({
      severity: "error",
      code: "invalid-reverse-bindings",
      message: `Element "${target.id}" boundElements must be an array or null.`,
      elementIds: [target.id],
    });
    return;
  }
  const seen = new Set<string>();
  for (const binding of target.boundElements) {
    if (!binding || typeof binding !== "object" || typeof binding.id !== "string"
      || (binding.type !== "arrow" && binding.type !== "text")) {
      diagnostics.push({
        severity: "error",
        code: "invalid-reverse-binding",
        message: `Element "${target.id}" contains a malformed reverse binding.`,
        elementIds: [target.id],
      });
      continue;
    }
    const key = `${binding.type}:${binding.id}`;
    if (seen.has(key)) {
      diagnostics.push({
        severity: "error",
        code: "duplicate-reverse-binding",
        message: `Element "${target.id}" lists reverse binding "${binding.id}" more than once.`,
        elementIds: [target.id, binding.id],
      });
      continue;
    }
    seen.add(key);
    const owner = byId.get(binding.id);
    const valid = binding.type === "text"
      ? owner?.type === "text" && owner.containerId === target.id
      : owner?.type === "arrow"
        && (owner.startBinding?.elementId === target.id || owner.endBinding?.elementId === target.id);
    if (!valid) {
      diagnostics.push({
        severity: "error",
        code: "stale-reverse-binding",
        message: `Element "${target.id}" lists reverse binding "${binding.id}" that does not bind back to it.`,
        elementIds: [target.id, binding.id],
      });
    }
  }
};

const lintArrowheads = (element: ExcalidrawElement, diagnostics: SceneDiagnostic[]) => {
  if (element.type !== "arrow") {
    return;
  }
  for (const field of ["startArrowhead", "endArrowhead"] as const) {
    if (!isNativeArrowhead(element[field])) {
      diagnostics.push({
        severity: "error",
        code: "invalid-arrowhead",
        message: `Arrow "${element.id}" has unsupported ${field} value "${element[field]}".`,
        elementIds: [element.id],
      });
    }
  }
};

const lintBindings = (
  element: ExcalidrawElement,
  byId: Map<string, ExcalidrawElement>,
  diagnostics: SceneDiagnostic[],
  targetKind: SceneTarget,
) => {
  if (element.type === "line" && (element.startBinding || element.endBinding)) {
    diagnostics.push({
      severity: "error",
      code: "unsupported-line-binding",
      message: `Line "${element.id}" cannot retain native bindings; use an arrow with null arrowheads.`,
      elementIds: [element.id],
    });
    return;
  }
  for (const side of ["startBinding", "endBinding"] as const) {
    const binding = element[side];
    if (!binding?.elementId) {
      continue;
    }
    const target = byId.get(String(binding.elementId));
    if (!target) {
      diagnostics.push({
        severity: "error",
        code: "missing-binding-target",
        message: `${element.id}.${side} references missing element "${binding.elementId}".`,
        elementIds: [element.id, String(binding.elementId)],
      });
      continue;
    }
    if (!isNativeBindableElement(target)) {
      diagnostics.push({
        severity: "error",
        code: "invalid-binding-target",
        message: `${element.id}.${side} references non-bindable element "${target.id}".`,
        elementIds: [element.id, target.id],
      });
      continue;
    }
    const complete = targetKind === "plus" || element.elbowed
      ? Boolean(binding.mode) && validFixedPoint(binding.fixedPoint)
      : Number.isFinite(Number(binding.focus)) && Number.isFinite(Number(binding.gap)) && Number(binding.gap) >= 0;
    if (!complete) {
      diagnostics.push({
        severity: "error",
        code: "incomplete-binding",
        message: targetKind === "plus"
          ? `${element.id}.${side} is missing Plus fixedPoint or mode metadata.`
          : element.elbowed
            ? `${element.id}.${side} is missing native elbow fixedPoint metadata.`
          : `${element.id}.${side} is missing native focus or gap metadata.`,
        elementIds: [element.id, target.id],
      });
    }
    if (!(target.boundElements ?? []).some((bound) => bound.id === element.id)) {
      diagnostics.push({
        severity: "error",
        code: "missing-reverse-binding",
        message: `Binding target "${target.id}" does not list linear element "${element.id}".`,
        elementIds: [element.id, target.id],
      });
    }
  }
};

const lintCanvasBackgrounds = (
  elements: ExcalidrawElement[],
  diagnostics: SceneDiagnostic[],
) => {
  const backgrounds = elements.filter(isCanvasBackgroundElement);
  if (backgrounds.length > 1) {
    diagnostics.push({
      severity: "error",
      code: "duplicate-canvas-background",
      message: "A scene may contain only one diagrams-skill canvas background.",
      elementIds: backgrounds.map((element) => element.id),
    });
  }
  for (const background of backgrounds) {
    const valid = (background.type === "rectangle" || background.type === "image")
      && background.locked === true
      && background.frameId == null
      && (background.groupIds ?? []).length === 0
      && (background.boundElements ?? []).length === 0;
    if (!valid) {
      diagnostics.push({
        severity: "error",
        code: "invalid-canvas-background",
        message: `Canvas background "${background.id}" must be one locked, root-level, unbound rectangle or image.`,
        elementIds: [background.id],
      });
    }
    if (elements[0]?.id !== background.id) {
      diagnostics.push({
        severity: "error",
        code: "canvas-background-order",
        message: `Canvas background "${background.id}" must be the first visible element.`,
        elementIds: [background.id],
      });
    }
    const content = elements.filter((element) => element.id !== background.id);
    if (content.length > 0) {
      const backgroundBounds = visualBounds(background);
      const contentBounds = unionVisualBounds(content);
      if (contentBounds.left < backgroundBounds.left - 0.5 || contentBounds.top < backgroundBounds.top - 0.5
        || contentBounds.right > backgroundBounds.right + 0.5 || contentBounds.bottom > backgroundBounds.bottom + 0.5) {
        diagnostics.push({
          severity: "error",
          code: "canvas-background-coverage",
          message: `Canvas background "${background.id}" does not cover all visible scene content.`,
          elementIds: [background.id],
        });
      }
    }
  }
};

const lintArrowLabel = (
  arrow: ExcalidrawElement,
  elements: ExcalidrawElement[],
  diagnostics: SceneDiagnostic[],
) => {
  const label = elements.find((element) => element.type === "text" && element.containerId === arrow.id);
  if (!label || arrowLabelFits(arrow, label)) {
    return;
  }
  diagnostics.push({
    severity: "warning",
    code: "oversized-arrow-label",
    message: `Bound label "${label.id}" is too wide for connector "${arrow.id}"; use a standalone annotation.`,
    elementIds: [arrow.id, label.id],
  });
};

const lintUnexpectedDiagonal = (
  arrow: ExcalidrawElement,
  byId: Map<string, ExcalidrawElement>,
  diagnostics: SceneDiagnostic[],
) => {
  const routing = objectValue(objectValue(objectValue(arrow.customData).diagramsSkill).connector).routing;
  if (routing === "straight" || routing === "diagonal" || routing === "curved") {
    return;
  }
  const start = bindingTarget(arrow.startBinding, byId);
  const end = bindingTarget(arrow.endBinding, byId);
  if (!start || !end) {
    return;
  }
  const startCenter = center(start);
  const endCenter = center(end);
  const aligned = Math.abs(startCenter.x - endCenter.x) <= 2 || Math.abs(startCenter.y - endCenter.y) <= 2;
  if (!aligned || !hasDiagonalSegment(absolutePoints(arrow))) {
    return;
  }
  diagnostics.push({
    severity: "warning",
    code: "unexpected-diagonal",
    message: `Connector "${arrow.id}" has a diagonal segment between axis-aligned nodes; declare axis or use orthogonal points.`,
    elementIds: [arrow.id, start.id, end.id],
  });
};

const lintCodeLabel = (
  label: ExcalidrawElement,
  byId: Map<string, ExcalidrawElement>,
  diagnostics: SceneDiagnostic[],
) => {
  const container = label.containerId ? byId.get(String(label.containerId)) : undefined;
  if (!container || container.type !== "rectangle") {
    diagnostics.push({
      severity: "error",
      code: "invalid-code-container",
      message: `Code label "${label.id}" must be bound to a rectangle.`,
      elementIds: [label.id, ...(container ? [container.id] : [])],
    });
    return;
  }
  const semantics = codeLabelSemantics(label)!;
  const innerWidth = numberValue(container.width) - semantics.padding * 2;
  const innerHeight = numberValue(container.height) - semantics.padding * 2;
  const originalText = String(label.originalText ?? label.text ?? "");
  const wrappedText = wrapCodeText(originalText, innerWidth, numberValue(label.fontSize, 20));
  const requiredHeight = estimateTextHeight(
    wrappedText,
    innerWidth,
    numberValue(label.fontSize, 20),
    numberValue(label.lineHeight, 1.25),
    false,
  );
  const expectedX = numberValue(container.x) + semantics.padding;
  const expectedY = numberValue(container.y) + semantics.padding;
  const geometryMatches =
    label.fontFamily === 3 &&
    label.textAlign === "left" &&
    label.verticalAlign === "top" &&
    label.autoResize === false &&
    label.text === wrappedText &&
    nearlyEqual(numberValue(label.x), expectedX) &&
    nearlyEqual(numberValue(label.y), expectedY) &&
    numberValue(label.width) <= innerWidth + 0.01;
  if (!geometryMatches) {
    diagnostics.push({
      severity: "error",
      code: "code-label-geometry",
      message: `Code label "${label.id}" is not left/top aligned inside its padded container.`,
      elementIds: [label.id, container.id],
    });
  }
  if (innerWidth <= 0 || innerHeight <= 0 || requiredHeight > innerHeight + 0.01) {
    diagnostics.push({
      severity: "error",
      code: "code-label-overflow",
      message: `Code label "${label.id}" does not fit inside rectangle "${container.id}" with ${semantics.padding}px padding.`,
      elementIds: [label.id, container.id],
    });
  }
};

const arrowLabelFits = (arrow: ExcalidrawElement, label: ExcalidrawElement) => {
  const points = absolutePoints(arrow);
  const endpointSpan = points.length >= 2 ? distance(points[0], points.at(-1)!) : 0;
  const usableLength = Math.max(nativeBoundTextHostLength(arrow), endpointSpan);
  const requiredWidth = Math.max(
    numberValue(label.width),
    estimateTextWidth(String(label.text ?? ""), numberValue(label.fontSize, 20)),
  );
  return requiredWidth + 16 <= usableLength;
};

const longestSegment = (points: { x: number; y: number }[]) => {
  let best: { start: { x: number; y: number }; end: { x: number; y: number }; length: number } | undefined;
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    const length = distance(start, end);
    if (!best || length > best.length) {
      best = { start, end, length };
    }
  }
  return best;
};

const axisEndpoint = (
  axis: "horizontal" | "vertical",
  side: "start" | "end",
  target: ExcalidrawElement | undefined,
  other: ExcalidrawElement | undefined,
  fallback: { x: number; y: number },
) => {
  if (!target || !other) {
    return { ...fallback };
  }
  const targetCenter = center(target);
  const otherCenter = center(other);
  if (axis === "vertical") {
    const towardPositive = otherCenter.y >= targetCenter.y;
    return {
      x: targetCenter.x,
      y: numberValue(target.y) + (towardPositive ? numberValue(target.height) : 0),
    };
  }
  const towardPositive = otherCenter.x >= targetCenter.x;
  return {
    x: numberValue(target.x) + (towardPositive ? numberValue(target.width) : 0),
    y: targetCenter.y,
  };
};

const anchorPoint = (
  arrow: ExcalidrawElement,
  side: "startBinding" | "endBinding",
  target: ExcalidrawElement,
  byId: Map<string, ExcalidrawElement>,
): [number, number] => {
  const otherBinding = side === "startBinding" ? arrow.endBinding : arrow.startBinding;
  const otherTarget = bindingTarget(otherBinding, byId);
  if (otherTarget && otherTarget.id !== target.id) {
    const targetCenter = center(target);
    const otherCenter = center(otherTarget);
    const dx = otherCenter.x - targetCenter.x;
    const dy = otherCenter.y - targetCenter.y;
    return Math.abs(dx) >= Math.abs(dy)
      ? [dx >= 0 ? 1 : 0, 0.5]
      : [0.5, dy >= 0 ? 1 : 0];
  }
  const points = Array.isArray(arrow.points) ? arrow.points : [];
  const point = side === "startBinding" ? points[0] : points[points.length - 1];
  const width = numberValue(target.width);
  const height = numberValue(target.height);
  if (!Array.isArray(point) || width <= 0 || height <= 0) {
    return [0.5, 0.5];
  }
  const x = numberValue(arrow.x) + numberValue(point[0]);
  const y = numberValue(arrow.y) + numberValue(point[1]);
  const du = clamp((x - numberValue(target.x)) / width, 0, 1) - 0.5;
  const dv = clamp((y - numberValue(target.y)) / height, 0, 1) - 0.5;
  if (du === 0 && dv === 0) {
    return [0.5, 0.5];
  }
  return Math.abs(du) >= Math.abs(dv)
    ? [du >= 0 ? 1 : 0, 0.5]
    : [0.5, dv >= 0 ? 1 : 0];
};

const attachBoundElement = (element: ExcalidrawElement, type: string, id: string) => {
  const bound = Array.isArray(element.boundElements) ? element.boundElements : [];
  if (bound.some((entry) => entry.id === id)) {
    return false;
  }
  element.boundElements = [...bound, { type, id }];
  return true;
};

const codeLabelSemantics = (element: ExcalidrawElement): { padding: number } | undefined => {
  const skillData = objectValue(objectValue(element.customData).diagramsSkill);
  if (skillData.labelKind !== "code") {
    return undefined;
  }
  return { padding: positivePadding(skillData.padding ?? 16, element.id) };
};

const explicitAxis = (element: ExcalidrawElement) => {
  const axis = objectValue(objectValue(element.customData).diagramsSkill).axis;
  return axis === "horizontal" || axis === "vertical" ? axis : undefined;
};

const isManagedFlowchartElement = (element: ExcalidrawElement) => {
  const diagramType = objectValue(objectValue(element.customData).diagramsSkill).diagramType;
  return diagramType === "flowchart" || diagramType === "graph";
};

const routeWasRepaired = (element: ExcalidrawElement) =>
  objectValue(objectValue(element.customData).diagramsSkill).routeRepaired === true;

const managedBindingNeedsRepair = (element: ExcalidrawElement) => {
  const skillData = objectValue(objectValue(element.customData).diagramsSkill);
  return skillData.source === "mermaid-to-excalidraw" || skillData.axis === "horizontal" || skillData.axis === "vertical";
};

const orthogonalRoute = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  axis: "horizontal" | "vertical",
) => {
  if (axis === "vertical" && nearlyEqual(start.x, end.x)) {
    return [start, end];
  }
  if (axis === "horizontal" && nearlyEqual(start.y, end.y)) {
    return [start, end];
  }
  if (axis === "vertical") {
    const middle = (start.y + end.y) / 2;
    return [start, { x: start.x, y: middle }, { x: end.x, y: middle }, end];
  }
  const middle = (start.x + end.x) / 2;
  return [start, { x: middle, y: start.y }, { x: middle, y: end.y }, end];
};

const setLinearPoints = (element: ExcalidrawElement, points: { x: number; y: number }[]) => {
  const minX = Math.min(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y));
  const maxX = Math.max(...points.map((point) => point.x));
  const maxY = Math.max(...points.map((point) => point.y));
  element.x = round(minX);
  element.y = round(minY);
  element.width = round(maxX - minX);
  element.height = round(maxY - minY);
  element.points = points.map((point) => [round(point.x - minX), round(point.y - minY)]);
};

const bindingTarget = (
  binding: JsonObject | null | undefined,
  byId: Map<string, ExcalidrawElement>,
) => binding?.elementId ? byId.get(String(binding.elementId)) : undefined;

const activeElements = (scene: ExcalidrawScene) => scene.elements.filter((element) => !element.isDeleted);
const isLinearElement = (element: ExcalidrawElement) => element.type === "arrow" || element.type === "line";
const inScope = (id: string, scope?: Set<string>) => !scope || scope.has(id);
const center = (element: ExcalidrawElement) => ({
  x: numberValue(element.x) + numberValue(element.width) / 2,
  y: numberValue(element.y) + numberValue(element.height) / 2,
});
const hasDiagonalSegment = (points: { x: number; y: number }[]) => points.some((point, index) => {
  if (index === 0) {
    return false;
  }
  const previous = points[index - 1];
  return Math.abs(point.x - previous.x) > 1 && Math.abs(point.y - previous.y) > 1;
});
const validFixedPoint = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every((part) => Number.isFinite(Number(part)) && Number(part) >= 0 && Number(part) <= 1);
const objectValue = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const numberValue = (value: unknown, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const positivePadding = (value: unknown, id: string) => {
  const padding = Number(value);
  if (!Number.isFinite(padding) || padding < 0) {
    throw new Error(`Code label "${id}" padding must be a non-negative number.`);
  }
  return padding;
};
const estimateTextWidth = (text: string, fontSize: number) =>
  Math.ceil(Math.max(1, ...text.split(/\r?\n/).map((line) => line.length)) * fontSize * 0.62 + 2);
const estimateTextHeight = (
  text: string,
  width: number,
  fontSize: number,
  lineHeight: number,
  wrap: boolean,
) => {
  const charsPerLine = Math.max(1, Math.floor(Math.max(1, width) / Math.max(1, fontSize * 0.62)));
  const lines = text.split(/\r?\n/).reduce(
    (count, line) => count + (wrap ? Math.max(1, Math.ceil(line.length / charsPerLine)) : 1),
    0,
  );
  return Math.ceil(lines * fontSize * lineHeight + 2);
};
const wrapCodeText = (text: string, width: number, fontSize: number) => {
  const charsPerLine = Math.max(1, Math.floor(Math.max(1, width - 4) / Math.max(1, fontSize * 0.62)));
  return text.split(/\r?\n/).flatMap((line) => wrapCodeLine(line, charsPerLine)).join("\n");
};
const wrapCodeLine = (line: string, charsPerLine: number) => {
  if (line.length <= charsPerLine) {
    return [line];
  }
  const lines: string[] = [];
  let remaining = line;
  while (remaining.length > charsPerLine) {
    const candidate = remaining.slice(0, charsPerLine + 1);
    const whitespace = Math.max(candidate.lastIndexOf(" "), candidate.lastIndexOf("\t"));
    const splitAt = whitespace > 0 ? whitespace : charsPerLine;
    lines.push(remaining.slice(0, splitAt).trimEnd());
    remaining = remaining.slice(splitAt).trimStart();
  }
  lines.push(remaining);
  return lines;
};
const sameBounds = (left: ExcalidrawElement, right: ExcalidrawElement) => {
  if (isLinearElement(left) && isLinearElement(right)) {
    const leftPoints = absolutePoints(left);
    const rightPoints = absolutePoints(right);
    return leftPoints.length === rightPoints.length && leftPoints.every((point, index) =>
      nearlyEqual(point.x, rightPoints[index].x) && nearlyEqual(point.y, rightPoints[index].y));
  }
  return ["x", "y", "width", "height"].every((field) => nearlyEqual(numberValue(left[field]), numberValue(right[field])));
};
const sameNativeSemantics = (
  left: ExcalidrawElement,
  right: ExcalidrawElement,
  leftIds: Map<string, string>,
  rightIds: Map<string, string>,
) => {
  const leftFingerprint = comparisonElementFingerprint(left, leftIds);
  const rightFingerprint = comparisonElementFingerprint(right, rightIds);
  for (const field of ["x", "y", "width", "height", "points", "angle"]) {
    delete leftFingerprint[field];
    delete rightFingerprint[field];
  }
  return JSON.stringify(leftFingerprint) === JSON.stringify(rightFingerprint);
};
const comparisonIds = (elements: ExcalidrawElement[], identity: "native" | "publish") =>
  new Map(elements.map((element) => [element.id, identity === "publish" ? publishId(element) : element.id]));
const lintComparisonIdentity = (
  elements: ExcalidrawElement[],
  ids: Map<string, string>,
  source: "expected" | "fetched",
  diagnostics: SceneDiagnostic[],
) => {
  const seen = new Set<string>();
  for (const element of elements) {
    const id = ids.get(element.id)!;
    if (seen.has(id)) {
      diagnostics.push({
        severity: "error",
        code: "duplicate-publish-id",
        message: `The ${source} scene contains duplicate publication identity "${id}".`,
        elementIds: [id],
      });
    }
    seen.add(id);
  }
};
const publishId = (element: ExcalidrawElement) => {
  const value = objectValue(objectValue(element.customData).diagramsSkill).publishId;
  return typeof value === "string" && value ? value : element.id;
};
const comparisonElementFingerprint = (element: ExcalidrawElement, ids: Map<string, string>) => {
  const fingerprint = nativeElementFingerprint(element) as JsonObject;
  fingerprint.id = ids.get(element.id) ?? element.id;
  for (const field of ["startBinding", "endBinding"] as const) {
    const binding = fingerprint[field];
    if (binding?.elementId) {
      binding.elementId = ids.get(String(binding.elementId)) ?? binding.elementId;
    }
  }
  if (Array.isArray(fingerprint.boundElements)) {
    fingerprint.boundElements = fingerprint.boundElements
      .map((binding: JsonObject) => ({ ...binding, id: ids.get(String(binding.id)) ?? binding.id }))
      .sort((left: JsonObject, right: JsonObject) =>
        `${left.type ?? ""}:${left.id ?? ""}`.localeCompare(`${right.type ?? ""}:${right.id ?? ""}`));
  }
  for (const field of ["containerId", "frameId"] as const) {
    if (typeof fingerprint[field] === "string") {
      fingerprint[field] = ids.get(fingerprint[field]) ?? fingerprint[field];
    }
  }
  return fingerprint;
};
const formatGeometry = (element: ExcalidrawElement) => isLinearElement(element)
  ? JSON.stringify(absolutePoints(element).map((point) => [round(point.x), round(point.y)]))
  : `[${[element.x, element.y, element.width, element.height].map((value) => round(numberValue(value))).join(", ")}]`;
const nearlyEqual = (left: number, right: number) => Math.abs(left - right) <= 0.01;
const distance = (left: { x: number; y: number }, right: { x: number; y: number }) => Math.hypot(right.x - left.x, right.y - left.y);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round = (value: number) => Math.round(value * 100) / 100;
