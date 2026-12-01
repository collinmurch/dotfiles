import type { ExcalidrawElement, ExcalidrawScene } from "./excalidraw-scene.ts";

export type Point = { x: number; y: number };
export type Bounds = { left: number; top: number; right: number; bottom: number };
export type CardinalSide = "left" | "right" | "top" | "bottom";

export type GeometryObstacle = {
  id: string;
  element: ExcalidrawElement;
  padding: number;
  bounds: Bounds;
  xGuides: number[];
  yGuides: number[];
  localOutline: Point[];
  outlineEdges: [Point, Point][];
  outlineError: number;
};

export type ObstacleIndex = {
  obstacles: GeometryObstacle[];
  byLeft: GeometryObstacle[];
};

export const activeElements = (scene: ExcalidrawScene) =>
  scene.elements.filter((element) => !element.isDeleted);

export const isLinearElement = (element: ExcalidrawElement) =>
  element.type === "arrow" || element.type === "line";

export const isCanvasBackgroundElement = (element: ExcalidrawElement) =>
  element.customData?.diagramsSkill?.role === "canvas-background";

export const isBindableElement = (element: ExcalidrawElement) => [
  "rectangle",
  "diamond",
  "ellipse",
  "text",
  "image",
  "iframe",
  "embeddable",
  "frame",
  "magicframe",
].includes(element.type)
  && !(element.type === "text" && element.containerId)
  && !isCanvasBackgroundElement(element);

export const collisionElements = (elements: ExcalidrawElement[]) => {
  const byId = new Map(elements.map((element) => [element.id, element]));
  return elements.filter((element) => {
    if (isCanvasBackgroundElement(element) || isLinearElement(element)
      || element.type === "frame" || element.type === "magicframe") {
      return false;
    }
    if (element.type === "text" && element.containerId) {
      const container = byId.get(String(element.containerId));
      return Boolean(container && isLinearElement(container));
    }
    return numberValue(element.width) > 0 && numberValue(element.height) > 0;
  });
};

export const elementCenter = (element: ExcalidrawElement | undefined): Point | undefined => element ? ({
  x: numberValue(element.x) + numberValue(element.width) / 2,
  y: numberValue(element.y) + numberValue(element.height) / 2,
}) : undefined;

export const elementAngle = (element: ExcalidrawElement) => numberValue(element.angle);

export const rotateAround = (point: Point, origin: Point, angle: number): Point => {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const dx = point.x - origin.x;
  const dy = point.y - origin.y;
  return {
    x: origin.x + dx * cosine - dy * sine,
    y: origin.y + dx * sine + dy * cosine,
  };
};

export const absoluteLinearPoints = (element: ExcalidrawElement): Point[] => {
  const points = (Array.isArray(element.points) ? element.points : [])
    .filter((point): point is [number, number] => Array.isArray(point) && point.length >= 2)
    .map((point) => ({
      x: numberValue(element.x) + numberValue(point[0]),
      y: numberValue(element.y) + numberValue(point[1]),
    }));
  const angle = elementAngle(element);
  if (nearlyEqual(angle, 0) || points.length === 0) {
    return points;
  }
  const center = elementCenter(element)!;
  return points.map((point) => rotateAround(point, center, angle));
};

export const setLinearPoints = (element: ExcalidrawElement, points: Point[]) => {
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

export const fixedPointForSide = (
  target: ExcalidrawElement,
  side: CardinalSide,
  offset: number,
): [number, number] => {
  const shifted = clamp(0.5 + offset, 0.05, 0.95);
  if (target.type === "ellipse") {
    const delta = shifted - 0.5;
    const curve = 0.5 * Math.sqrt(Math.max(0, 1 - (delta / 0.5) ** 2));
    if (side === "left" || side === "right") {
      return [0.5 + (side === "right" ? curve : -curve), shifted];
    }
    return [shifted, 0.5 + (side === "bottom" ? curve : -curve)];
  }
  if (target.type === "diamond") {
    const curve = 0.5 - Math.abs(shifted - 0.5);
    if (side === "left" || side === "right") {
      return [0.5 + (side === "right" ? curve : -curve), shifted];
    }
    return [shifted, 0.5 + (side === "bottom" ? curve : -curve)];
  }
  if (side === "left" || side === "right") {
    return [side === "right" ? 1 : 0, shifted];
  }
  return [shifted, side === "bottom" ? 1 : 0];
};

export const boundaryIntersection = (target: ExcalidrawElement, toward: Point): [number, number] => {
  const center = elementCenter(target)!;
  const width = Math.max(numberValue(target.width), 1);
  const height = Math.max(numberValue(target.height), 1);
  const localToward = rotateAround(toward, center, -elementAngle(target));
  const dx = localToward.x - center.x;
  const dy = localToward.y - center.y;
  if (nearlyEqual(dx, 0) && nearlyEqual(dy, 0)) {
    return [1, 0.5];
  }
  const nx = dx / width;
  const ny = dy / height;
  const scale = target.type === "ellipse"
    ? 0.5 / Math.sqrt(nx ** 2 + ny ** 2)
    : target.type === "diamond"
      ? 0.5 / (Math.abs(nx) + Math.abs(ny))
      : 0.5 / Math.max(Math.abs(nx), Math.abs(ny));
  return [clamp(0.5 + nx * scale, 0, 1), clamp(0.5 + ny * scale, 0, 1)];
};

export const pointForFixedPoint = (element: ExcalidrawElement, point: [number, number]): Point =>
  rotateAround({
    x: numberValue(element.x) + numberValue(element.width) * point[0],
    y: numberValue(element.y) + numberValue(element.height) * point[1],
  }, elementCenter(element)!, elementAngle(element));

export const normalizedPoint = (element: ExcalidrawElement, point: Point): [number, number] => {
  const localPoint = rotateAround(point, elementCenter(element)!, -elementAngle(element));
  return [
    clamp((localPoint.x - numberValue(element.x)) / Math.max(numberValue(element.width), 1), 0, 1),
    clamp((localPoint.y - numberValue(element.y)) / Math.max(numberValue(element.height), 1), 0, 1),
  ];
};

export const sideForFixedPoint = (point: [number, number]): CardinalSide => {
  const distances = [
    { side: "left" as const, value: point[0] },
    { side: "right" as const, value: 1 - point[0] },
    { side: "top" as const, value: point[1] },
    { side: "bottom" as const, value: 1 - point[1] },
  ];
  distances.sort((left, right) => left.value - right.value);
  return distances[0].side;
};

export const pointInsideElement = (point: Point, element: ExcalidrawElement, inset = 0) => {
  const localPoint = rotateAround(point, elementCenter(element)!, -elementAngle(element));
  const x = numberValue(element.x);
  const y = numberValue(element.y);
  const width = numberValue(element.width);
  const height = numberValue(element.height);
  if (width <= inset * 2 || height <= inset * 2) {
    return false;
  }
  if (element.type === "ellipse") {
    const radiusX = Math.max(width / 2 - inset, 0.01);
    const radiusY = Math.max(height / 2 - inset, 0.01);
    return ((localPoint.x - x - width / 2) / radiusX) ** 2
      + ((localPoint.y - y - height / 2) / radiusY) ** 2 < 1;
  }
  const polygon = unrotatedPolygon(element);
  if (!pointInPolygon(localPoint, polygon)) {
    return false;
  }
  return inset <= 0 || distanceToPolygon(localPoint, polygon) > inset;
};

export const rotatedElementBounds = (element: ExcalidrawElement): Bounds => {
  const center = elementCenter(element)!;
  const x = numberValue(element.x);
  const y = numberValue(element.y);
  const width = numberValue(element.width);
  const height = numberValue(element.height);
  const angle = elementAngle(element);
  if (element.type === "ellipse") {
    const halfWidth = width / 2;
    const halfHeight = height / 2;
    const extentX = Math.sqrt((halfWidth * Math.cos(angle)) ** 2 + (halfHeight * Math.sin(angle)) ** 2);
    const extentY = Math.sqrt((halfWidth * Math.sin(angle)) ** 2 + (halfHeight * Math.cos(angle)) ** 2);
    return {
      left: center.x - extentX,
      top: center.y - extentY,
      right: center.x + extentX,
      bottom: center.y + extentY,
    };
  }
  const points = unrotatedPolygon(element).map((point) => rotateAround(point, center, angle));
  return boundsForPoints(points);
};

export const createGeometryObstacle = (element: ExcalidrawElement, padding: number): GeometryObstacle => {
  const rawBounds = rotatedElementBounds(element);
  const ellipseSamples = element.type === "ellipse" ? ellipseSampleCount(element) : 0;
  const localOutline = element.type === "ellipse" ? unrotatedEllipse(element, ellipseSamples) : unrotatedPolygon(element);
  const center = elementCenter(element)!;
  const worldOutline = localOutline.map((point) => rotateAround(point, center, elementAngle(element)));
  const xGuides = uniqueSorted([
    rawBounds.left - padding,
    rawBounds.right + padding,
    ...worldOutline.map((point) => point.x),
  ]);
  const yGuides = uniqueSorted([
    rawBounds.top - padding,
    rawBounds.bottom + padding,
    ...worldOutline.map((point) => point.y),
  ]);
  return {
    id: element.id,
    element,
    padding,
    bounds: {
      left: rawBounds.left - padding,
      top: rawBounds.top - padding,
      right: rawBounds.right + padding,
      bottom: rawBounds.bottom + padding,
    },
    xGuides,
    yGuides,
    localOutline,
    outlineEdges: polygonEdges(localOutline),
    outlineError: element.type === "ellipse"
      ? Math.max(numberValue(element.width), numberValue(element.height)) / 2 * (1 - Math.cos(Math.PI / ellipseSamples))
      : 0,
  };
};

const ellipseSampleCount = (element: ExcalidrawElement) => {
  const radius = Math.max(numberValue(element.width), numberValue(element.height)) / 2;
  const targetError = 0.25;
  const estimated = radius > targetError
    ? Math.ceil(Math.PI / Math.acos(1 - targetError / radius))
    : 16;
  return clamp(Math.ceil(estimated / 4) * 4, 16, 128);
};

export const createObstacleIndex = (obstacles: GeometryObstacle[]): ObstacleIndex => ({
  obstacles,
  byLeft: [...obstacles].sort((left, right) => left.bounds.left - right.bounds.left),
});

export const queryObstacles = (index: ObstacleIndex, bounds: Bounds, ignore?: Set<string>) => {
  const result: GeometryObstacle[] = [];
  for (const obstacle of index.byLeft) {
    if (obstacle.bounds.left > bounds.right) {
      break;
    }
    if (ignore?.has(obstacle.id)
      || obstacle.bounds.right < bounds.left
      || obstacle.bounds.bottom < bounds.top
      || obstacle.bounds.top > bounds.bottom) {
      continue;
    }
    result.push(obstacle);
  }
  return result;
};

export const pointInsideObstacle = (point: Point, obstacle: GeometryObstacle) => {
  if (!pointInsideBounds(point, obstacle.bounds)) {
    return false;
  }
  const element = obstacle.element;
  const localPoint = rotateAround(point, elementCenter(element)!, -elementAngle(element));
  if (element.type === "ellipse") {
    const center = elementCenter(element)!;
    const radiusX = Math.max(numberValue(element.width) / 2, 0.01);
    const radiusY = Math.max(numberValue(element.height) / 2, 0.01);
    const inside = ((localPoint.x - center.x) / radiusX) ** 2 + ((localPoint.y - center.y) / radiusY) ** 2 < 1;
    return inside || (obstacle.padding > 0
      && distanceToEdges(localPoint, obstacle.outlineEdges) < obstacle.padding + obstacle.outlineError - 0.01);
  }
  const polygon = obstacle.localOutline;
  return pointInPolygon(localPoint, polygon) || distanceToPolygon(localPoint, polygon) < obstacle.padding;
};

export const segmentBlockedByObstacle = (start: Point, end: Point, obstacle: GeometryObstacle) => {
  const segmentBounds = boundsForPoints([start, end]);
  if (!boundsOverlap(segmentBounds, obstacle.bounds)) {
    return false;
  }
  const element = obstacle.element;
  const center = elementCenter(element)!;
  const localStart = rotateAround(start, center, -elementAngle(element));
  const localEnd = rotateAround(end, center, -elementAngle(element));
  if (element.type === "ellipse") {
    if (segmentIntersectsExpandedEllipse(localStart, localEnd, element, 0)) {
      return true;
    }
    if (obstacle.padding <= 0) {
      return false;
    }
    const threshold = obstacle.padding + obstacle.outlineError - 0.01;
    return obstacle.outlineEdges.some(([edgeStart, edgeEnd]) =>
      segmentDistance(localStart, localEnd, edgeStart, edgeEnd) < threshold);
  }
  const polygon = obstacle.localOutline;
  if (pointInPolygon(localStart, polygon) || pointInPolygon(localEnd, polygon)) {
    return true;
  }
  const threshold = obstacle.padding > 0 ? Math.max(obstacle.padding - 0.01, 0) : 0.01;
  return polygonEdges(polygon).some(([edgeStart, edgeEnd]) =>
    segmentDistance(localStart, localEnd, edgeStart, edgeEnd) < threshold);
};

export const pointBlockedByIndex = (
  point: Point,
  index: ObstacleIndex,
  ignore?: Set<string>,
) => queryObstacles(index, { left: point.x, top: point.y, right: point.x, bottom: point.y }, ignore)
  .some((obstacle) => pointInsideObstacle(point, obstacle));

export const segmentBlockedByIndex = (
  start: Point,
  end: Point,
  index: ObstacleIndex,
  ignore?: Set<string>,
) => queryObstacles(index, boundsForPoints([start, end]), ignore)
  .some((obstacle) => segmentBlockedByObstacle(start, end, obstacle));

export const polylineCrossesElement = (points: Point[], element: ExcalidrawElement) => {
  const obstacle = createGeometryObstacle(element, 0);
  for (let index = 1; index < points.length; index += 1) {
    if (segmentBlockedByObstacle(points[index - 1], points[index], obstacle)) {
      return true;
    }
  }
  return false;
};

const unrotatedPolygon = (element: ExcalidrawElement): Point[] => {
  const x = numberValue(element.x);
  const y = numberValue(element.y);
  const width = numberValue(element.width);
  const height = numberValue(element.height);
  if (element.type === "diamond") {
    return [
      { x: x + width / 2, y },
      { x: x + width, y: y + height / 2 },
      { x: x + width / 2, y: y + height },
      { x, y: y + height / 2 },
    ];
  }
  return [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ];
};

const unrotatedEllipse = (element: ExcalidrawElement, samples: number) => {
  const center = elementCenter(element)!;
  const radiusX = numberValue(element.width) / 2;
  const radiusY = numberValue(element.height) / 2;
  return Array.from({ length: samples }, (_, index) => {
    const theta = (index / samples) * Math.PI * 2;
    return {
      x: center.x + Math.cos(theta) * radiusX,
      y: center.y + Math.sin(theta) * radiusY,
    };
  });
};

const segmentIntersectsExpandedEllipse = (
  start: Point,
  end: Point,
  element: ExcalidrawElement,
  padding: number,
) => {
  const center = elementCenter(element)!;
  const radiusX = Math.max(numberValue(element.width) / 2 + padding, 0.01);
  const radiusY = Math.max(numberValue(element.height) / 2 + padding, 0.01);
  const startX = (start.x - center.x) / radiusX;
  const startY = (start.y - center.y) / radiusY;
  const dx = (end.x - start.x) / radiusX;
  const dy = (end.y - start.y) / radiusY;
  const a = dx * dx + dy * dy;
  const b = 2 * (startX * dx + startY * dy);
  const c = startX * startX + startY * startY - 1;
  if (c < 0) {
    return true;
  }
  if (a <= 1e-9) {
    return false;
  }
  const discriminant = b * b - 4 * a * c;
  if (discriminant <= 1e-6) {
    return false;
  }
  const root = Math.sqrt(discriminant);
  const first = (-b - root) / (2 * a);
  const second = (-b + root) / (2 * a);
  return (first >= 0 && first <= 1) || (second >= 0 && second <= 1);
};

const pointInPolygon = (point: Point, polygon: Point[]) => {
  let sign = 0;
  for (const [start, end] of polygonEdges(polygon)) {
    const value = cross(
      { x: end.x - start.x, y: end.y - start.y },
      { x: point.x - start.x, y: point.y - start.y },
    );
    if (Math.abs(value) <= 0.01) {
      continue;
    }
    const nextSign = Math.sign(value);
    if (sign !== 0 && nextSign !== sign) {
      return false;
    }
    sign = nextSign;
  }
  return true;
};

const polygonEdges = (polygon: Point[]): [Point, Point][] =>
  polygon.map((point, index) => [point, polygon[(index + 1) % polygon.length]]);

const distanceToPolygon = (point: Point, polygon: Point[]) =>
  distanceToEdges(point, polygonEdges(polygon));

const distanceToEdges = (point: Point, edges: [Point, Point][]) =>
  Math.min(...edges.map(([start, end]) => pointSegmentDistance(point, start, end)));

const pointSegmentDistance = (point: Point, start: Point, end: Point) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared <= 1e-9) {
    return Math.hypot(point.x - start.x, point.y - start.y);
  }
  const progress = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1);
  return Math.hypot(point.x - (start.x + progress * dx), point.y - (start.y + progress * dy));
};

const segmentDistance = (a: Point, b: Point, c: Point, d: Point) => {
  if (segmentsIntersect(a, b, c, d)) {
    return 0;
  }
  return Math.min(
    pointSegmentDistance(a, c, d),
    pointSegmentDistance(b, c, d),
    pointSegmentDistance(c, a, b),
    pointSegmentDistance(d, a, b),
  );
};

const segmentsIntersect = (a: Point, b: Point, c: Point, d: Point) => {
  const abC = orientation(a, b, c);
  const abD = orientation(a, b, d);
  const cdA = orientation(c, d, a);
  const cdB = orientation(c, d, b);
  if (abC * abD < 0 && cdA * cdB < 0) {
    return true;
  }
  return (nearlyEqual(abC, 0) && onSegment(a, b, c))
    || (nearlyEqual(abD, 0) && onSegment(a, b, d))
    || (nearlyEqual(cdA, 0) && onSegment(c, d, a))
    || (nearlyEqual(cdB, 0) && onSegment(c, d, b));
};

const orientation = (a: Point, b: Point, c: Point) =>
  cross({ x: b.x - a.x, y: b.y - a.y }, { x: c.x - a.x, y: c.y - a.y });

const onSegment = (start: Point, end: Point, point: Point) =>
  point.x >= Math.min(start.x, end.x) - 0.01
  && point.x <= Math.max(start.x, end.x) + 0.01
  && point.y >= Math.min(start.y, end.y) - 0.01
  && point.y <= Math.max(start.y, end.y) + 0.01;

const boundsForPoints = (points: Point[]): Bounds => ({
  left: Math.min(...points.map((point) => point.x)),
  top: Math.min(...points.map((point) => point.y)),
  right: Math.max(...points.map((point) => point.x)),
  bottom: Math.max(...points.map((point) => point.y)),
});

const boundsOverlap = (left: Bounds, right: Bounds) =>
  left.left <= right.right && left.right >= right.left && left.top <= right.bottom && left.bottom >= right.top;

const pointInsideBounds = (point: Point, bounds: Bounds) =>
  point.x >= bounds.left && point.x <= bounds.right && point.y >= bounds.top && point.y <= bounds.bottom;

const uniqueSorted = (values: number[]) => [...new Set(values.map(round))].sort((left, right) => left - right);
const cross = (left: Point, right: Point) => left.x * right.y - left.y * right.x;
export const numberValue = (value: unknown, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const nearlyEqual = (left: number, right: number) => Math.abs(left - right) <= 0.01;
export const round = (value: number) => Math.round(value * 100) / 100;
