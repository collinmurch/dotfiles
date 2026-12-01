import {
  absoluteLinearPoints,
  clamp,
  elementAngle,
  elementCenter,
  normalizedPoint,
  rotateAround,
  type Point,
} from "./excalidraw-geometry.ts";
import type { ExcalidrawElement, ExcalidrawScene } from "./excalidraw-scene.ts";

type JsonObject = Record<string, any>;

const nativeArrowheads = new Set([
  "arrow",
  "bar",
  "dot",
  "triangle",
  "triangle_outline",
  "diamond",
  "diamond_outline",
  "circle",
  "circle_outline",
  "crowfoot_one",
  "crowfoot_many",
  "crowfoot_one_or_many",
]);

export const isNativeArrowhead = (value: unknown) => value === null || value === undefined || nativeArrowheads.has(String(value));

export const normalizeBoundConnectorSkeletons = (input: unknown[]) => input.map((candidate) => {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return candidate;
  }
  const element = candidate as JsonObject;
  if (element.type !== "line" || (!compactBinding(element.start) && !compactBinding(element.end)
    && !pointBinding(element.startBinding) && !pointBinding(element.endBinding))) {
    return element;
  }
  return {
    ...element,
    type: "arrow",
    startArrowhead: element.startArrowhead ?? null,
    endArrowhead: element.endArrowhead ?? null,
  };
});

export const applyNativeConnectorBindings = (
  element: ExcalidrawElement,
  targets: { start?: ExcalidrawElement; end?: ExcalidrawElement },
) => {
  if (element.type !== "arrow") {
    return;
  }
  const points = absoluteLinearPoints(element);
  if (points.length < 2) {
    return;
  }
  applyNativePointBinding(element, "startBinding", targets.start, points[0], points[1]);
  applyNativePointBinding(element, "endBinding", targets.end, points.at(-1)!, points.at(-2)!);
};

const applyNativePointBinding = (
  element: ExcalidrawElement,
  field: "startBinding" | "endBinding",
  target: ExcalidrawElement | undefined,
  endpoint: Point,
  adjacent: Point,
) => {
  const binding = element[field];
  if (!binding || !target) {
    return;
  }
  if (element.elbowed) {
    binding.fixedPoint = normalizedPoint(target, endpoint);
    binding.mode ??= "inside";
    binding.focus = 0;
    binding.gap = 0;
    return;
  }
  delete binding.fixedPoint;
  delete binding.mode;
  binding.focus = nativeBindingFocus(target, adjacent, endpoint);
  binding.gap = 1;
};

export const nativeBindingFocus = (
  element: ExcalidrawElement,
  adjacentPoint: Point,
  edgePoint: Point,
) => {
  const center = elementCenter(element)!;
  if (samePoint(adjacentPoint, edgePoint)) {
    return 0;
  }
  const adjacent = rotateAround(adjacentPoint, center, -elementAngle(element));
  const edge = rotateAround(edgePoint, center, -elementAngle(element));
  const direction = normalize({ x: edge.x - adjacent.x, y: edge.y - adjacent.y });
  const length = Math.max(Number(element.width) * 2, Number(element.height) * 2, 1);
  const interceptorEnd = { x: edge.x + direction.x * length, y: edge.y + direction.y * length };
  const sign = Math.sign(cross(
    { x: adjacent.x - edge.x, y: adjacent.y - edge.y },
    { x: center.x - edge.x, y: center.y - edge.y },
  )) * -1;
  const x = Number(element.x);
  const y = Number(element.y);
  const width = Number(element.width);
  const height = Number(element.height);
  const interceptees: [Point, Point][] = element.type === "diamond"
    ? [
        [{ x: x + width / 2, y: y - height }, { x: x + width / 2, y: y + height * 2 }],
        [{ x: x - width, y: y + height / 2 }, { x: x + width * 2, y: y + height / 2 }],
      ]
    : [
        [{ x: x - width, y: y - height }, { x: x + width * 2, y: y + height * 2 }],
        [{ x: x + width * 2, y: y - height }, { x: x - width, y: y + height * 2 }],
      ];
  const ratios = interceptees.flatMap(([start, end], index) => {
    const point = segmentIntersection(edge, interceptorEnd, start, end);
    if (!point) {
      return [];
    }
    const denominator = element.type === "diamond"
      ? (index === 0 ? height : width) / 2
      : Math.hypot(width, height) / 2;
    return denominator > 0 ? [sign * Math.hypot(point.x - center.x, point.y - center.y) / denominator] : [];
  }).sort((left, right) => Math.abs(left) - Math.abs(right));
  const focus = clamp(ratios[0] ?? 0, -1, 1);
  return Math.abs(focus) <= 1e-9 ? 0 : focus;
};

export const sampleNativeCurve = (points: Point[], samplesPerSpan = 12): Point[] => {
  if (points.length < 3) {
    return points;
  }
  const padded = [points[0], ...points, points.at(-1)!];
  const sampled: Point[] = [points[0]];
  for (let index = 1; index + 2 < padded.length; index += 1) {
    const p0 = padded[index - 1];
    const p1 = padded[index];
    const p2 = padded[index + 1];
    const p3 = padded[index + 2];
    const first = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
    const second = { x: p2.x + (p1.x - p3.x) / 6, y: p2.y + (p1.y - p3.y) / 6 };
    for (let step = 1; step <= samplesPerSpan; step += 1) {
      sampled.push(cubicPoint(p1, first, second, p2, step / samplesPerSpan));
    }
  }
  return sampled;
};

export const nativeBoundTextPosition = (owner: ExcalidrawElement, label: ExcalidrawElement) => {
  const points = absoluteLinearPoints(owner);
  if (points.length < 2) {
    return { x: Number(label.x), y: Number(label.y) };
  }
  const anchor = points.length % 2 === 1
    ? points[Math.floor(points.length / 2)]
    : midpoint(points[points.length / 2 - 1], points[points.length / 2]);
  return { x: anchor.x - Number(label.width) / 2, y: anchor.y - Number(label.height) / 2 };
};

export const nativeBoundTextHostLength = (owner: ExcalidrawElement) => {
  const points = absoluteLinearPoints(owner);
  if (points.length < 2) {
    return 0;
  }
  if (points.length % 2 === 0) {
    const index = points.length / 2 - 1;
    return distance(points[index], points[index + 1]);
  }
  const index = Math.floor(points.length / 2);
  return Math.max(distance(points[index - 1], points[index]), distance(points[index], points[index + 1]));
};

const persistentElementFields = [
  "id", "type", "x", "y", "width", "height", "angle", "points", "startBinding", "endBinding",
  "boundElements", "elbowed", "fixedSegments", "startIsSpecial", "endIsSpecial", "startArrowhead", "endArrowhead",
  "frameId", "groupIds", "containerId", "locked", "link", "name", "roundness", "seed", "text", "originalText",
  "fontSize", "fontFamily", "lineHeight", "textAlign", "verticalAlign", "autoResize", "strokeColor", "backgroundColor",
  "fillStyle", "strokeWidth", "strokeStyle", "roughness", "opacity", "fileId", "status", "scale", "crop",
  "pressures", "simulatePressure", "lastCommittedPoint", "customData", "isDeleted",
] as const;

export const nativeElementFingerprint = (element: ExcalidrawElement) => Object.fromEntries(
  persistentElementFields.map((field) => [field, canonicalElementField(field, element[field])]),
);

export const nativeSceneFingerprint = (
  scene: ExcalidrawScene,
  options: { target?: "local" | "plus" } = {},
) => ({
  elements: scene.elements.map(nativeElementFingerprint),
  appState: Object.fromEntries([
    ...(options.target === "plus" ? [] : ["theme", "frameRendering", "name"]),
    "viewBackgroundColor", "gridSize", "gridStep", "gridModeEnabled",
  ].map((field) => [field, canonicalAppStateField(field, scene.appState?.[field])])),
  files: canonicalValue(scene.files ?? {}),
});

const compactBinding = (value: unknown) => Boolean(value && typeof value === "object" && !Array.isArray(value) && (value as JsonObject).id);
const pointBinding = (value: unknown) => Boolean(value && typeof value === "object" && !Array.isArray(value) && (value as JsonObject).elementId);
const midpoint = (left: Point, right: Point): Point => ({ x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 });
const distance = (left: Point, right: Point) => Math.hypot(right.x - left.x, right.y - left.y);
const normalize = (point: Point): Point => {
  const length = Math.max(Math.hypot(point.x, point.y), 1e-9);
  return { x: point.x / length, y: point.y / length };
};
const cross = (left: Point, right: Point) => left.x * right.y - left.y * right.x;
const samePoint = (left: Point, right: Point) => Math.hypot(left.x - right.x, left.y - right.y) <= 0.01;
const segmentIntersection = (a: Point, b: Point, c: Point, d: Point): Point | undefined => {
  const first = { x: b.x - a.x, y: b.y - a.y };
  const second = { x: d.x - c.x, y: d.y - c.y };
  const denominator = cross(first, second);
  if (Math.abs(denominator) <= 1e-9) {
    return undefined;
  }
  const between = { x: c.x - a.x, y: c.y - a.y };
  const progress = cross(between, second) / denominator;
  const otherProgress = cross(between, first) / denominator;
  if (progress < 0 || progress > 1 || otherProgress < 0 || otherProgress > 1) {
    return undefined;
  }
  return { x: a.x + first.x * progress, y: a.y + first.y * progress };
};
const cubicPoint = (start: Point, first: Point, second: Point, end: Point, progress: number): Point => {
  const inverse = 1 - progress;
  return {
    x: inverse ** 3 * start.x + 3 * inverse ** 2 * progress * first.x
      + 3 * inverse * progress ** 2 * second.x + progress ** 3 * end.x,
    y: inverse ** 3 * start.y + 3 * inverse ** 2 * progress * first.y
      + 3 * inverse * progress ** 2 * second.y + progress ** 3 * end.y,
  };
};
const canonicalValue = (value: unknown): unknown => {
  if (value === undefined || value === null) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }
  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value as JsonObject)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalValue(entry)]));
  }
  if (typeof value === "number") {
    const rounded = Math.round(value * 1_000) / 1_000;
    return Object.is(rounded, -0) ? 0 : rounded;
  }
  return value;
};

const canonicalElementField = (field: string, value: unknown) => {
  if (field === "boundElements") {
    const bindings = Array.isArray(value) ? [...value] : [];
    bindings.sort((left, right) =>
      `${left?.type ?? ""}:${left?.id ?? ""}`.localeCompare(`${right?.type ?? ""}:${right?.id ?? ""}`));
    return canonicalValue(bindings);
  }
  if (field === "groupIds") {
    return canonicalValue(Array.isArray(value) ? value : []);
  }
  return canonicalValue(value);
};

const canonicalAppStateField = (field: string, value: unknown) => {
  if (field === "theme") {
    return canonicalValue(value ?? "light");
  }
  if (field === "gridSize") {
    return canonicalValue(value ?? 20);
  }
  if (field === "gridStep") {
    return canonicalValue(value ?? 5);
  }
  if (field === "gridModeEnabled") {
    return canonicalValue(value ?? false);
  }
  if (field === "frameRendering") {
    return canonicalValue(value ?? { clip: true, enabled: true, name: true, outline: true });
  }
  return canonicalValue(value);
};
