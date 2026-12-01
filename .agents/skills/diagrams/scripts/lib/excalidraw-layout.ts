import ELK from "elkjs/lib/elk-api.js";
import { ScriptError } from "../mermaid-to-excalidraw.ts";
import type { RoutingPolicy } from "./excalidraw-routing.ts";

type JsonObject = Record<string, any>;

export type LayoutControl = RoutingPolicy & {
  direction?: "right" | "down";
  nodeSpacing?: number;
  layerSpacing?: number;
  padding?: number;
  pinned?: string[];
};

type ElkNode = { id: string; x?: number; y?: number; width?: number; height?: number };
type ElkGraph = {
  id: string;
  width?: number;
  height?: number;
  children?: ElkNode[];
  edges?: { id: string; sources: string[]; targets: string[] }[];
  layoutOptions?: Record<string, string>;
};
type LayoutUnit = JsonObject & {
  id: string;
  memberIds: string[];
  nodeIds: string[];
  frameId: string;
  pinned: boolean;
  originalX: number;
  originalY: number;
};

export const parseLayoutControl = (value: unknown): LayoutControl => {
  if (value === undefined) {
    return {};
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ScriptError("Compose layout must be a JSON object.", "args");
  }
  const input = value as JsonObject;
  const mode = input.mode ?? "preserve";
  if (!(["preserve", "assist", "auto"] as unknown[]).includes(mode)) {
    throw new ScriptError('Compose layout.mode must be "preserve", "assist", or "auto".', "args");
  }
  const direction = input.direction ?? "right";
  if (direction !== "right" && direction !== "down") {
    throw new ScriptError('Compose layout.direction must be "right" or "down".', "args");
  }
  const pinned = input.pinned;
  if (pinned !== undefined && (!Array.isArray(pinned) || pinned.some((id) => typeof id !== "string" || !id))) {
    throw new ScriptError("Compose layout.pinned must be an array of element IDs.", "args");
  }
  return {
    mode,
    direction,
    nodeSpacing: numberInRange(input.nodeSpacing, 48, 16, 240, "layout.nodeSpacing"),
    layerSpacing: numberInRange(input.layerSpacing, 96, 32, 400, "layout.layerSpacing"),
    padding: numberInRange(input.padding, 32, 0, 160, "layout.padding"),
    crossingPenalty: numberInRange(input.crossingPenalty, 480, 0, 10_000, "layout.crossingPenalty"),
    maxPasses: Math.round(numberInRange(input.maxPasses, 2, 0, 8, "layout.maxPasses")),
    pinned: pinned ? [...pinned] : [],
  };
};

export const layoutSkeletonElements = async (
  input: unknown[],
  control: LayoutControl,
): Promise<unknown[]> => {
  const elements = structuredClone(input) as JsonObject[];
  if (control.mode !== "auto") {
    return elements;
  }
  const nodes = elements.filter(isLayoutNode);
  if (nodes.length < 2) {
    return elements;
  }
  const byId = new Map(elements.filter(hasId).map((element) => [String(element.id), element]));
  const membership = frameMembership(elements);
  const pinnedIds = new Set(control.pinned ?? []);
  const units = createLayoutUnits(elements, nodes, membership, pinnedIds);
  const unitByNodeId = new Map(units.flatMap((unit) => unit.nodeIds.map((id) => [id, unit] as const)));
  const groups = new Map<string, LayoutUnit[]>();
  for (const unit of units) {
    groups.set(unit.frameId, [...(groups.get(unit.frameId) ?? []), unit]);
  }
  const elk = new ELK({
    workerFactory: () => new Worker(import.meta.resolve("elkjs/lib/elk-worker.min.js")),
  });
  try {
    for (const [frameId, groupUnits] of groups) {
      const frame = frameId ? byId.get(frameId) : undefined;
      if (frame && (frame.locked || pinnedIds.has(frameId))) {
        assertFrameContains(frame, elements.filter((element) => membership.get(String(element.id)) === frameId));
        continue;
      }
      assertPinnedUnitsDoNotOverlap(groupUnits);
      if (groupUnits.length < 2) {
        continue;
      }
      const groupIds = new Set(groupUnits.map((unit) => unit.id));
      const edges = elements.filter(isConnectorSkeleton).flatMap((element, index) => {
        const sourceNode = endpointId(element.start, element.startBinding);
        const targetNode = endpointId(element.end, element.endBinding);
        const source = sourceNode ? unitByNodeId.get(sourceNode)?.id : undefined;
        const target = targetNode ? unitByNodeId.get(targetNode)?.id : undefined;
        return source && target && groupIds.has(source) && groupIds.has(target)
          && source !== target
          ? [{ id: String(element.id ?? `edge-${frameId}-${index}`), sources: [source], targets: [target] }]
          : [];
      });
      const graph = await elk.layout({
      id: `compose-${frameId || "root"}`,
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": control.direction === "down" ? "DOWN" : "RIGHT",
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.spacing.nodeNode": String(control.nodeSpacing ?? 48),
        "elk.layered.spacing.nodeNodeBetweenLayers": String(control.layerSpacing ?? 96),
        "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
        "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
        "elk.layered.nodePlacement.favorStraightEdges": "true",
        "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
        "elk.padding": `[top=${control.padding ?? 32},left=${control.padding ?? 32},bottom=${control.padding ?? 32},right=${control.padding ?? 32}]`,
      },
        children: groupUnits.map((unit) => ({
          id: unit.id,
          width: positiveNumber(unit.width, 180),
          height: positiveNumber(unit.height, 80),
        })),
        edges,
      } as ElkGraph) as ElkGraph;
      const origin = layoutOrigin(frame, groupUnits, control);
      const minX = Math.min(...(graph.children ?? []).map((node) => numberValue(node.x)));
      const minY = Math.min(...(graph.children ?? []).map((node) => numberValue(node.y)));
      for (const output of graph.children ?? []) {
        const unit = groupUnits.find((candidate) => candidate.id === output.id);
        if (!unit) {
          continue;
        }
        if (unit.pinned) {
          unit.x = unit.originalX;
          unit.y = unit.originalY;
        } else {
          unit.x = origin.x + numberValue(output.x) - minX;
          unit.y = origin.y + numberValue(output.y) - minY;
        }
      }
      resolveUnitOverlaps(groupUnits, control);
      if (!frameId) {
        resolveExternalObstacles(groupUnits, elements.filter(isFrame), control);
      }
      shiftUnitMembers(groupUnits, byId);
      if (frame) {
        growFrameToChildren(frame, elements.filter((element) => membership.get(String(element.id)) === frameId), control.padding ?? 32);
      }
    }
  } finally {
    elk.terminateWorker();
  }
  return elements;
};

const createLayoutUnits = (
  elements: JsonObject[],
  nodes: JsonObject[],
  membership: Map<string, string>,
  pinnedIds: Set<string>,
): LayoutUnit[] => {
  const assigned = new Set<string>();
  const units: LayoutUnit[] = [];
  for (const node of nodes) {
    if (assigned.has(String(node.id))) {
      continue;
    }
    const groupId = outerGroupId(node);
    const members = groupId
      ? elements.filter((element) => Array.isArray(element.groupIds) && element.groupIds.includes(groupId))
      : [node];
    const unitNodes = members.filter(isLayoutNode);
    for (const memberNode of unitNodes) {
      assigned.add(String(memberNode.id));
    }
    const frameIds = new Set(unitNodes.map((memberNode) => membership.get(String(memberNode.id)) ?? ""));
    if (frameIds.size > 1) {
      throw new ScriptError(`Compose auto layout cannot move group "${groupId}" across frame boundaries.`, "args");
    }
    const bounds = memberBounds(members);
    const id = String(unitNodes[0].id);
    units.push({
      id,
      memberIds: members.filter(hasId).map((member) => String(member.id)),
      nodeIds: unitNodes.map((memberNode) => String(memberNode.id)),
      frameId: [...frameIds][0] ?? "",
      pinned: members.some((member) => member.locked || pinnedIds.has(String(member.id)))
        || Boolean(groupId && pinnedIds.has(groupId)),
      originalX: bounds.x,
      originalY: bounds.y,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    });
  }
  return units;
};

const memberBounds = (members: JsonObject[]) => {
  const left = Math.min(...members.map((element) => numberValue(element.x)));
  const top = Math.min(...members.map((element) => numberValue(element.y)));
  const right = Math.max(...members.map((element) => numberValue(element.x) + positiveNumber(element.width, 0)));
  const bottom = Math.max(...members.map((element) => numberValue(element.y) + positiveNumber(element.height, 0)));
  return { x: left, y: top, width: right - left, height: bottom - top };
};

const shiftUnitMembers = (units: LayoutUnit[], byId: Map<string, JsonObject>) => {
  for (const unit of units) {
    const dx = numberValue(unit.x) - unit.originalX;
    const dy = numberValue(unit.y) - unit.originalY;
    for (const id of unit.memberIds) {
      const member = byId.get(id);
      if (!member) {
        continue;
      }
      member.x = numberValue(member.x) + dx;
      member.y = numberValue(member.y) + dy;
    }
  }
};

const growFrameToChildren = (frame: JsonObject, children: JsonObject[], padding: number) => {
  if (children.length === 0) {
    return;
  }
  const bounds = memberBounds(children);
  const left = Math.min(numberValue(frame.x), bounds.x - padding);
  const top = Math.min(numberValue(frame.y), bounds.y - padding);
  const right = Math.max(numberValue(frame.x) + positiveNumber(frame.width, 0), bounds.x + bounds.width + padding);
  const bottom = Math.max(numberValue(frame.y) + positiveNumber(frame.height, 0), bounds.y + bounds.height + padding);
  frame.x = left;
  frame.y = top;
  frame.width = right - left;
  frame.height = bottom - top;
};

const assertFrameContains = (frame: JsonObject, children: JsonObject[]) => {
  if (children.some((child) => !rectangleContains(frame, child))) {
    throw new ScriptError(`Locked or pinned frame "${frame.id}" does not contain all of its children.`, "args");
  }
};

const assertPinnedUnitsDoNotOverlap = (units: LayoutUnit[]) => {
  const pinned = units.filter((unit) => unit.pinned);
  for (let index = 0; index < pinned.length; index += 1) {
    for (let other = index + 1; other < pinned.length; other += 1) {
      if (rectanglesOverlap(pinned[index], pinned[other])) {
        throw new ScriptError(`Pinned layout units "${pinned[index].id}" and "${pinned[other].id}" overlap.`, "args");
      }
    }
  }
};

const resolveUnitOverlaps = (units: LayoutUnit[], control: LayoutControl) => {
  const placed = units.filter((unit) => unit.pinned);
  for (const unit of units.filter((candidate) => !candidate.pinned)) {
    shiftPastObstacles(unit, placed, control);
    placed.push(unit);
  }
};

const resolveExternalObstacles = (units: LayoutUnit[], obstacles: JsonObject[], control: LayoutControl) => {
  for (const unit of units) {
    if (unit.pinned && obstacles.some((obstacle) => rectanglesOverlap(unit, obstacle))) {
      throw new ScriptError(`Pinned layout unit "${unit.id}" overlaps a frame boundary.`, "args");
    }
    if (!unit.pinned) {
      shiftPastObstacles(unit, obstacles, control);
    }
  }
};

const shiftPastObstacles = (unit: JsonObject, obstacles: JsonObject[], control: LayoutControl) => {
  let attempts = 0;
  while (obstacles.some((obstacle) => rectanglesOverlap(unit, obstacle)) && attempts < obstacles.length * 4 + 4) {
    if (control.direction === "down") {
      unit.x = numberValue(unit.x) + positiveNumber(unit.width, 180) + (control.nodeSpacing ?? 48);
    } else {
      unit.y = numberValue(unit.y) + positiveNumber(unit.height, 80) + (control.nodeSpacing ?? 48);
    }
    attempts += 1;
  }
};

const rectangleContains = (outer: JsonObject, inner: JsonObject) =>
  numberValue(inner.x) >= numberValue(outer.x)
  && numberValue(inner.y) >= numberValue(outer.y)
  && numberValue(inner.x) + positiveNumber(inner.width, 0) <= numberValue(outer.x) + positiveNumber(outer.width, 0)
  && numberValue(inner.y) + positiveNumber(inner.height, 0) <= numberValue(outer.y) + positiveNumber(outer.height, 0);

const outerGroupId = (element: JsonObject) => Array.isArray(element.groupIds) && element.groupIds.length > 0
  ? String(element.groupIds.at(-1))
  : undefined;

const isFrame = (element: JsonObject) => element.type === "frame" || element.type === "magicframe";

const frameMembership = (elements: JsonObject[]) => {
  const membership = new Map<string, string>();
  for (const element of elements) {
    if (element.frameId) {
      membership.set(String(element.id), String(element.frameId));
    }
    if ((element.type === "frame" || element.type === "magicframe") && Array.isArray(element.children)) {
      for (const child of element.children) {
        membership.set(String(child), String(element.id));
      }
    }
  }
  return membership;
};

const layoutOrigin = (
  frame: JsonObject | undefined,
  nodes: JsonObject[],
  control: LayoutControl,
) => frame
  ? { x: numberValue(frame.x) + (control.padding ?? 32), y: numberValue(frame.y) + (control.padding ?? 32) + 24 }
  : {
      x: Math.min(...nodes.map((node) => numberValue(node.x))),
      y: Math.min(...nodes.map((node) => numberValue(node.y))),
    };

const rectanglesOverlap = (left: JsonObject, right: JsonObject) =>
  numberValue(left.x) < numberValue(right.x) + positiveNumber(right.width, 0)
  && numberValue(left.x) + positiveNumber(left.width, 0) > numberValue(right.x)
  && numberValue(left.y) < numberValue(right.y) + positiveNumber(right.height, 0)
  && numberValue(left.y) + positiveNumber(left.height, 0) > numberValue(right.y);

const isLayoutNode = (value: unknown): value is JsonObject => Boolean(
  value && typeof value === "object" && !Array.isArray(value)
  && ["rectangle", "diamond", "ellipse"].includes(String((value as JsonObject).type))
  && (value as JsonObject).customData?.diagramsSkill?.role !== "canvas-background"
  && hasId(value as JsonObject),
);

const isConnectorSkeleton = (value: unknown): value is JsonObject => Boolean(
  value && typeof value === "object" && !Array.isArray(value)
  && ((value as JsonObject).type === "arrow" || (value as JsonObject).type === "line"),
);

const endpointId = (compact: unknown, binding: unknown) => {
  const value = objectValue(compact);
  if (value.id) {
    return String(value.id);
  }
  const bound = objectValue(binding);
  return bound.elementId ? String(bound.elementId) : undefined;
};

const hasId = (element: JsonObject) => typeof element.id === "string" && element.id.length > 0;
const objectValue = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const numberValue = (value: unknown, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const positiveNumber = (value: unknown, fallback: number) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const numberInRange = (value: unknown, fallback: number, min: number, max: number, field: string) => {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new ScriptError(`Compose ${field} must be between ${min} and ${max}.`, "args");
  }
  return parsed;
};
