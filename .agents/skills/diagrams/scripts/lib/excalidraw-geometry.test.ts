import { describe, expect, test } from "bun:test";
import {
  boundaryIntersection,
  createGeometryObstacle,
  createObstacleIndex,
  pointBlockedByIndex,
  pointForFixedPoint,
  pointInsideElement,
  pointInsideObstacle,
  polylineCrossesElement,
  segmentBlockedByIndex,
  segmentBlockedByObstacle,
} from "./excalidraw-geometry.ts";
import type { ExcalidrawElement } from "./excalidraw-scene.ts";

const shape = (type: string, overrides: Record<string, unknown> = {}) => ({
  id: String(overrides.id ?? type),
  type,
  x: 0,
  y: 0,
  width: 100,
  height: 60,
  angle: 0,
  ...overrides,
}) as ExcalidrawElement;

describe("shared Excalidraw geometry", () => {
  test("does not treat empty corners of a rotated bounding box as solid", () => {
    const rectangle = shape("rectangle", { width: 100, height: 20, angle: Math.PI / 4 });
    const obstacle = createGeometryObstacle(rectangle, 0);
    const point = { x: 10, y: -25 };

    expect(point.x).toBeGreaterThan(obstacle.bounds.left);
    expect(point.y).toBeGreaterThan(obstacle.bounds.top);
    expect(pointInsideObstacle(point, obstacle)).toBe(false);
  });

  test("blocks a segment through a rotated rectangle", () => {
    const rectangle = shape("rectangle", { width: 100, height: 20, angle: Math.PI / 4 });
    const obstacle = createGeometryObstacle(rectangle, 0);

    expect(segmentBlockedByObstacle({ x: 0, y: 10 }, { x: 100, y: 10 }, obstacle)).toBe(true);
  });

  test("allows a segment tangent to padded polygon clearance", () => {
    const obstacle = createGeometryObstacle(shape("rectangle"), 16);

    expect(segmentBlockedByObstacle({ x: -20, y: -16 }, { x: 120, y: -16 }, obstacle)).toBe(false);
  });

  test("detects a segment through an ellipse analytically", () => {
    const obstacle = createGeometryObstacle(shape("ellipse"), 0);

    expect(segmentBlockedByObstacle({ x: -20, y: 30 }, { x: 120, y: 30 }, obstacle)).toBe(true);
  });

  test("allows a segment tangent to an ellipse", () => {
    const obstacle = createGeometryObstacle(shape("ellipse"), 0);

    expect(segmentBlockedByObstacle({ x: -20, y: 0 }, { x: 120, y: 0 }, obstacle)).toBe(false);
  });

  test("honors Euclidean padding around an eccentric ellipse", () => {
    const ellipse = shape("ellipse", { width: 100, height: 20 });
    const obstacle = createGeometryObstacle(ellipse, 16);
    const theta = Math.PI / 4;
    const boundary = {
      x: 50 + Math.cos(theta) * 50,
      y: 10 + Math.sin(theta) * 10,
    };
    const normalLength = Math.hypot(Math.cos(theta) / 50, Math.sin(theta) / 10);
    const normal = {
      x: Math.cos(theta) / 50 / normalLength,
      y: Math.sin(theta) / 10 / normalLength,
    };
    const near = { x: boundary.x + normal.x * 15, y: boundary.y + normal.y * 15 };
    const far = { x: boundary.x + normal.x * 17, y: boundary.y + normal.y * 17 };

    expect(pointInsideObstacle(near, obstacle)).toBe(true);
    expect(pointInsideObstacle(far, obstacle)).toBe(false);
    expect(segmentBlockedByObstacle(near, near, obstacle)).toBe(true);
    expect(segmentBlockedByObstacle(far, far, obstacle)).toBe(false);
  });

  test("uses diamond boundaries instead of rectangular corners", () => {
    const diamond = shape("diamond");

    expect(pointInsideElement({ x: 5, y: 5 }, diamond)).toBe(false);
    expect(polylineCrossesElement([{ x: -10, y: 5 }, { x: 20, y: 5 }], diamond)).toBe(false);
  });

  test("round-trips a rotated boundary intersection", () => {
    const rectangle = shape("rectangle", { angle: Math.PI / 6 });
    const fixedPoint = boundaryIntersection(rectangle, { x: 240, y: 30 });
    const world = pointForFixedPoint(rectangle, fixedPoint);

    expect(pointInsideElement(world, rectangle, 0.5)).toBe(false);
    expect(fixedPoint[0] === 1 || fixedPoint[1] === 0 || fixedPoint[1] === 1).toBe(true);
  });

  test("spatial queries honor ignored obstacle ids", () => {
    const obstacle = createGeometryObstacle(shape("rectangle", { id: "ignored" }), 8);
    const index = createObstacleIndex([obstacle]);

    expect(pointBlockedByIndex({ x: 50, y: 30 }, index)).toBe(true);
    expect(pointBlockedByIndex({ x: 50, y: 30 }, index, new Set(["ignored"]))).toBe(false);
  });

  test("indexed segment checks preserve shape-aware collision", () => {
    const rectangle = shape("rectangle", { id: "rotated", width: 100, height: 20, angle: Math.PI / 4 });
    const index = createObstacleIndex([createGeometryObstacle(rectangle, 0)]);

    expect(segmentBlockedByIndex({ x: 0, y: 10 }, { x: 100, y: 10 }, index)).toBe(true);
    expect(segmentBlockedByIndex({ x: 8, y: -25 }, { x: 12, y: -25 }, index)).toBe(false);
  });
});
