import ELK from "elkjs/lib/elk-api.js";
import { runInBrowser } from "../mermaid-to-excalidraw.ts";
import {
  materializeSkeletonSceneInPage,
  restoreAndValidateSceneInPage,
  type SkeletonScene,
} from "./excalidraw-compose.ts";
import type { ExcalidrawScene } from "./excalidraw-scene.ts";
import { extractSceneSemantics, prepareGeneratedScene } from "./excalidraw-quality.ts";
import {
  paletteFor,
  type ElementStyle,
  type ExcalidrawPaletteName,
  type FlowPalette as Palette,
} from "./excalidraw-styles.ts";
import { sanitizeId } from "./ids.ts";

export type FlowSpec = {
  title?: string;
  lanes?: string[];
  style?: FlowStyle;
  styles?: Record<string, ElementStyle>;
  nodes: Record<string, {
    lane?: string;
    type?: string;
    text: string;
    label?: { kind?: "code"; padding?: number };
    style?: string | ElementStyle;
  }>;
  edges?: { from: string; to: string; label?: string; style?: string | ElementStyle }[];
};

type FlowStyle = {
  palette?: ExcalidrawPaletteName;
  title?: ElementStyle;
  lanes?: ElementStyle;
  edges?: ElementStyle;
  edgeLabels?: ElementStyle;
  nodes?: Record<string, ElementStyle> & { default?: ElementStyle };
};

type ElkPoint = { x: number; y: number };
type ElkNode = { id: string; x?: number; y?: number; width?: number; height?: number };
type ElkEdge = {
  id: string;
  sections?: { startPoint: ElkPoint; bendPoints?: ElkPoint[]; endPoint: ElkPoint }[];
};
type ElkGraph = { id: string; children?: ElkNode[]; edges?: ElkEdge[]; [key: string]: unknown };

export type FlowSkeletonResult = {
  skeleton: SkeletonScene;
  added: Record<string, string>;
};

export type MaterializedFlowResult = FlowSkeletonResult & {
  scene: ExcalidrawScene;
};

const laneGap = 56;
const lanePadding = 40;
const minLaneWidth = 260;
const contentTop = 110;
const frameTop = 78;
const minFrameHeight = 360;
const maxNodeHeight = 110;

export const materializeFlowSpec = async (
  spec: FlowSpec,
  occupiedIds: Iterable<string> = [],
): Promise<MaterializedFlowResult> => {
  const result = await flowSpecToSkeletonScene(spec, occupiedIds);
  return runInBrowser(async (page) => {
    const scene = await materializeSkeletonSceneInPage(page, result.skeleton, { prepare: false });
    detachCrossLaneArrows(scene);
    const prepared = prepareGeneratedScene(scene, {
      semantics: extractSceneSemantics(result.skeleton.elements),
      strict: true,
    });
    return { ...result, scene: await restoreAndValidateSceneInPage(page, prepared.scene) };
  });
};

export const layoutFlowSpec = async (
  spec: FlowSpec,
  occupiedIds: Iterable<string> = [],
): Promise<FlowSkeletonResult> => flowSpecToSkeletonScene(spec, occupiedIds);

export const flowSpecToSkeletonScene = async (
  spec: FlowSpec,
  occupiedIds: Iterable<string> = [],
): Promise<FlowSkeletonResult> => {
  const prepared = prepareFlow(spec, occupiedIds);
  const layout = await layoutGraph(prepared.graph);
  return buildSkeletonScene(spec, prepared, layout);
};

const layoutGraph = async (graph: ElkGraph): Promise<ElkGraph> => {
  const elk = new ELK({
    workerFactory: () => new Worker(import.meta.resolve("elkjs/lib/elk-worker.min.js")),
  });
  try {
    return (await elk.layout(graph as any)) as ElkGraph;
  } finally {
    elk.terminateWorker();
  }
};

export const parseFlowSpec = (text: string): FlowSpec => {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }
  return parseYamlSubset(text) as FlowSpec;
};

const prepareFlow = (spec: FlowSpec, occupiedIds: Iterable<string>) => {
  const lanes = spec.lanes?.length ? [...spec.lanes] : ["Flow"];
  const nodeEntries = Object.entries(spec.nodes ?? {});
  const used = new Set(occupiedIds);
  const added: Record<string, string> = {};
  const laneIds = lanes.map((_, index) => allocateId(`lane_${index}`, used));
  const titleId = spec.title ? allocateId("title", used) : undefined;
  laneIds.forEach((id, index) => {
    added[`lane_${index}`] = id;
  });
  if (titleId) {
    added.title = titleId;
  }
  const nodeIds = new Map<string, string>();
  const nodeSizes = new Map<string, { width: number; height: number }>();

  for (const [logicalId, node] of nodeEntries) {
    const id = allocateId(logicalId, used);
    nodeIds.set(logicalId, id);
    added[logicalId] = id;
    nodeSizes.set(logicalId, sizeForNode(spec, node));
  }

  const edgeIds = (spec.edges ?? []).map((edge, index) => {
    const from = nodeIds.get(edge.from);
    const to = nodeIds.get(edge.to);
    if (!from || !to) {
      throw new Error(`Flow edge ${index} references missing node "${from ? edge.to : edge.from}".`);
    }
    const id = allocateId(`edge_${index}`, used);
    added[`edge_${index}`] = id;
    return id;
  });

  const graph: ElkGraph = {
    id: "flow",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "DOWN",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.spacing.nodeNode": "64",
      "elk.spacing.edgeEdge": "18",
      "elk.spacing.edgeNode": "28",
      "elk.layered.spacing.nodeNodeBetweenLayers": "90",
      "elk.layered.mergeEdges": "false",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.layered.cycleBreaking.strategy": "MODEL_ORDER",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.randomSeed": "1",
    },
    children: nodeEntries.map(([logicalId]) => ({
      id: nodeIds.get(logicalId)!,
      ...nodeSizes.get(logicalId)!,
    })),
    edges: (spec.edges ?? []).map((edge, index) => ({
      id: edgeIds[index],
      sources: [nodeIds.get(edge.from)!],
      targets: [nodeIds.get(edge.to)!],
    })) as ElkEdge[],
  };

  return { lanes, nodeEntries, nodeIds, nodeSizes, edgeIds, laneIds, titleId, added, graph, used };
};

const buildSkeletonScene = (
  spec: FlowSpec,
  prepared: ReturnType<typeof prepareFlow>,
  layout: ElkGraph,
): FlowSkeletonResult => {
  const palette = paletteFor(spec.style?.palette);
  const layoutNodes = new Map((layout.children ?? []).map((node) => [node.id, node]));
  const layoutEdges = new Map((layout.edges ?? []).map((edge) => [edge.id, edge]));
  const laneNodes = new Map(prepared.lanes.map((lane) => [lane, [] as ElkNode[]]));

  for (const [logicalId, node] of prepared.nodeEntries) {
    const lane = laneFor(node.lane, prepared.lanes);
    const laidOut = layoutNodes.get(prepared.nodeIds.get(logicalId)!);
    if (!laidOut) {
      throw new Error(`ELK did not return layout for flow node "${logicalId}".`);
    }
    laneNodes.get(lane)!.push(laidOut);
  }

  const laneGeometry = new Map<string, { x: number; width: number; minLayoutX: number }>();
  let nextLaneX = 40;
  for (const lane of prepared.lanes) {
    const nodes = laneNodes.get(lane)!;
    const minLayoutX = nodes.length ? Math.min(...nodes.map((node) => Number(node.x ?? 0))) : 0;
    const maxLayoutRight = nodes.length
      ? Math.max(...nodes.map((node) => Number(node.x ?? 0) + Number(node.width ?? 0)))
      : 0;
    const width = Math.max(minLaneWidth, maxLayoutRight - minLayoutX + lanePadding * 2);
    laneGeometry.set(lane, { x: nextLaneX, width, minLayoutX });
    nextLaneX += width + laneGap;
  }

  const finalNodes = new Map<string, { x: number; y: number; width: number; height: number; layout: ElkNode }>();
  for (const [logicalId, node] of prepared.nodeEntries) {
    const id = prepared.nodeIds.get(logicalId)!;
    const laidOut = layoutNodes.get(id)!;
    const lane = laneFor(node.lane, prepared.lanes);
    const geometry = laneGeometry.get(lane)!;
    finalNodes.set(id, {
      x: geometry.x + lanePadding + Number(laidOut.x ?? 0) - geometry.minLayoutX,
      y: contentTop + Number(laidOut.y ?? 0),
      width: Number(laidOut.width ?? prepared.nodeSizes.get(logicalId)?.width ?? 190),
      height: Number(laidOut.height ?? prepared.nodeSizes.get(logicalId)?.height ?? 82),
      layout: laidOut,
    });
  }

  const maxBottom = Math.max(contentTop + maxNodeHeight, ...[...finalNodes.values()].map((node) => node.y + node.height));
  const frameHeight = Math.max(minFrameHeight, maxBottom - frameTop + 44);
  const elements: Record<string, unknown>[] = [];

  for (const [index, lane] of prepared.lanes.entries()) {
    const geometry = laneGeometry.get(lane)!;
    const children = prepared.nodeEntries
      .filter(([, node]) => laneFor(node.lane, prepared.lanes) === lane)
      .map(([logicalId]) => prepared.nodeIds.get(logicalId)!);
    elements.push({
      id: prepared.laneIds[index],
      type: "frame",
      x: geometry.x,
      y: frameTop,
      width: geometry.width,
      height: frameHeight,
      name: lane,
      children,
      ...palette.lane,
      ...cleanStyle(spec.style?.lanes),
    });
  }

  if (spec.title && prepared.titleId) {
    elements.push({
      id: prepared.titleId,
      type: "text",
      x: (40 + nextLaneX - laneGap) / 2,
      y: 24,
      text: spec.title,
      ...palette.title,
      ...cleanStyle(spec.style?.title),
    });
  }

  for (const [logicalId, node] of prepared.nodeEntries) {
    const id = prepared.nodeIds.get(logicalId)!;
    const position = finalNodes.get(id)!;
    elements.push({
      id,
      type: shapeFor(node.type),
      x: position.x,
      y: position.y,
      width: position.width,
      height: position.height,
      ...styleForNode(spec, palette, node.type, node.style),
      label: {
        id: allocateId(`${id}_label`, prepared.used),
        text: node.text,
        fontFamily: 5,
        ...(node.label ?? {}),
      },
    });
  }

  for (const [index, edge] of (spec.edges ?? []).entries()) {
    const id = prepared.edgeIds[index];
    const fromId = prepared.nodeIds.get(edge.from)!;
    const toId = prepared.nodeIds.get(edge.to)!;
    const points = routePoints(layoutEdges.get(id), finalNodes.get(fromId)!, finalNodes.get(toId)!);
    const origin = points[0];
    const relative = points.map((point) => [round(point.x - origin.x), round(point.y - origin.y)]);
    elements.push({
      id,
      type: "arrow",
      x: round(origin.x),
      y: round(origin.y),
      width: relative.at(-1)![0],
      height: relative.at(-1)![1],
      points: relative,
      frameId: null,
      start: { id: fromId },
      end: { id: toId },
      ...palette.edge,
      ...cleanStyle(spec.style?.edges),
      ...resolveStyle(spec, edge.style),
      customData: { diagramsSkill: { source: "flow-spec" } },
      ...(edge.label
        ? {
            label: {
              id: allocateId(`${id}_label`, prepared.used),
              text: edge.label,
              fontFamily: 5,
              fontSize: 16,
              ...palette.edgeLabel,
              ...cleanStyle(spec.style?.edgeLabels),
            },
          }
        : {}),
    });
  }

  return {
    skeleton: { elements, appState: { viewBackgroundColor: "#ffffff" }, files: {} },
    added: prepared.added,
  };
};

const routePoints = (
  edge: ElkEdge | undefined,
  from: { x: number; y: number; width: number; height: number; layout: ElkNode },
  to: { x: number; y: number; width: number; height: number; layout: ElkNode },
): ElkPoint[] => {
  const sections = edge?.sections ?? [];
  const raw = sections.flatMap((section, index) => [
    ...(index === 0 ? [section.startPoint] : []),
    ...(section.bendPoints ?? []),
    section.endPoint,
  ]);
  if (raw.length < 2) {
    return fallbackRoute(from, to);
  }
  const sourceDelta = from.x - Number(from.layout.x ?? 0);
  const targetDelta = to.x - Number(to.layout.x ?? 0);
  const startY = raw[0].y;
  const endY = raw.at(-1)!.y;
  const transformed = dedupePoints(
    raw.map((point) => {
      const progress = startY === endY ? 0 : clamp((point.y - startY) / (endY - startY), 0, 1);
      return {
        x: point.x + sourceDelta * (1 - progress) + targetDelta * progress,
        y: point.y + contentTop,
      };
    }),
  );
  if (transformed.length === 2 && transformed[0].x !== transformed[1].x && transformed[0].y !== transformed[1].y) {
    const middleY = (transformed[0].y + transformed[1].y) / 2;
    return [
      transformed[0],
      { x: transformed[0].x, y: middleY },
      { x: transformed[1].x, y: middleY },
      transformed[1],
    ];
  }
  return transformed;
};

const detachCrossLaneArrows = (scene: ExcalidrawScene) => {
  const byId = new Map(scene.elements.map((element) => [element.id, element]));
  const detached = new Set<string>();
  for (const element of scene.elements) {
    if (element.type !== "arrow") {
      continue;
    }
    const start = element.startBinding?.elementId ? byId.get(String(element.startBinding.elementId)) : undefined;
    const end = element.endBinding?.elementId ? byId.get(String(element.endBinding.elementId)) : undefined;
    if (start?.frameId !== end?.frameId) {
      element.frameId = null;
      detached.add(element.id);
    }
  }
  for (const element of scene.elements) {
    if (element.type === "text" && element.containerId && detached.has(String(element.containerId))) {
      element.frameId = null;
    }
  }
};

const fallbackRoute = (
  from: { x: number; y: number; width: number; height: number },
  to: { x: number; y: number; width: number; height: number },
) => {
  if (from === to || (from.x === to.x && from.y === to.y && from.width === to.width && from.height === to.height)) {
    const x = from.x + from.width;
    const y = from.y + from.height / 2;
    return [
      { x, y },
      { x: x + 72, y: y - 44 },
      { x: x + 72, y: y + 44 },
      { x, y: y + 8 },
    ];
  }
  const start = { x: from.x + from.width / 2, y: from.y + from.height };
  const end = { x: to.x + to.width / 2, y: to.y };
  const middle = (start.y + end.y) / 2;
  return dedupePoints([start, { x: start.x, y: middle }, { x: end.x, y: middle }, end]);
};

const allocateId = (preferred: string, used: Set<string>) => {
  const base = sanitizeId(preferred) || "element";
  let id = base;
  let suffix = 2;
  while (used.has(id)) {
    id = `${base.slice(0, 55)}_${suffix}`;
    suffix += 1;
  }
  used.add(id);
  return id;
};

const dedupePoints = (points: ElkPoint[]) =>
  points.filter((point, index) => index === 0 || point.x !== points[index - 1].x || point.y !== points[index - 1].y);

const round = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const laneFor = (lane: string | undefined, lanes: string[]) => (lane && lanes.includes(lane) ? lane : lanes[0]);

const sizeFor = (type?: string) =>
  type === "decision" ? { width: 210, height: maxNodeHeight } : { width: 190, height: 82 };

const sizeForNode = (
  spec: FlowSpec,
  node: FlowSpec["nodes"][string],
) => {
  const base = node.label?.kind === "code" ? { width: 300, height: 130 } : sizeFor(node.type);
  const key = node.type === "end" ? "start" : node.type ?? "process";
  const style = {
    ...cleanStyle(spec.style?.nodes?.default),
    ...cleanStyle(spec.style?.nodes?.[key]),
    ...resolveStyle(spec, node.style),
  };
  return {
    width: positiveSize(style.width, base.width),
    height: positiveSize(style.height, base.height),
  };
};

const positiveSize = (value: unknown, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const shapeFor = (type?: string) => {
  if (type === "decision") {
    return "diamond";
  }
  if (type === "start" || type === "end") {
    return "ellipse";
  }
  return "rectangle";
};

const styleForNode = (spec: FlowSpec, palette: Palette, type = "process", override?: string | ElementStyle) => {
  const key = type === "end" ? "start" : type;
  return {
    ...(palette.node.default ?? {}),
    ...(palette.node[key] ?? palette.node.process ?? {}),
    ...cleanStyle(spec.style?.nodes?.default),
    ...cleanStyle(spec.style?.nodes?.[key]),
    ...resolveStyle(spec, override),
  };
};

const resolveStyle = (spec: FlowSpec, style?: string | ElementStyle) => {
  if (!style) {
    return {};
  }
  if (typeof style === "string") {
    return cleanStyle(spec.styles?.[style]);
  }
  return cleanStyle(style);
};

const cleanStyle = (style?: ElementStyle) => {
  const result: ElementStyle = {};
  for (const [key, value] of Object.entries(style ?? {})) {
    if (value !== undefined && value !== null) {
      result[key] = value;
    }
  }
  return result;
};

const parseYamlSubset = (text: string) => {
  const root: Record<string, any> = {};
  const lines = text
    .split(/\r?\n/)
    .map((raw) => ({ raw, indent: raw.match(/^\s*/)?.[0].length ?? 0, line: raw.trim() }))
    .filter((entry) => entry.line && !entry.line.startsWith("#"));
  const stack: { indent: number; value: any }[] = [{ indent: -1, value: root }];

  for (let index = 0; index < lines.length; index += 1) {
    const { indent, line } = lines[index];
    while (indent <= stack[stack.length - 1].indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1].value;
    if (line.startsWith("- ")) {
      if (!Array.isArray(parent)) {
        throw new Error(`Unexpected list item in flow spec line: ${line}`);
      }
      const rest = line.slice(2).trim();
      if (looksLikePair(rest)) {
        const item: Record<string, any> = {};
        const [key, value] = splitPair(rest);
        item[key] = parseScalar(value);
        parent.push(item);
        stack.push({ indent, value: item });
      } else {
        parent.push(parseScalar(rest));
      }
      continue;
    }
    const [key, value] = splitPair(line);
    if (value === "") {
      const next = lines[index + 1];
      const container: any = next && next.indent > indent && next.line.startsWith("- ") ? [] : {};
      parent[key] = container;
      stack.push({ indent, value: container });
      continue;
    }
    parent[key] = parseScalar(value);
  }
  return root;
};

const looksLikePair = (line: string) => /^[^:]+:(?:\s|$)/.test(line);

const splitPair = (line: string) => {
  const index = line.indexOf(":");
  if (index < 0) {
    throw new Error(`Expected "key: value" in flow spec line: ${line}`);
  }
  return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
};

const parseScalar = (value: string): any => {
  const trimmed = value.trim();
  if (trimmed === "true") {
    return true;
  }
  if (trimmed === "false") {
    return false;
  }
  if (trimmed === "null") {
    return null;
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  return trimmed.replace(/^["']|["']$/g, "");
};
