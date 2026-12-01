import { describe, expect, test } from "bun:test";
import {
  compileNativeSegmentLocks,
  inspectConnectorGeometry,
  markConnectorControl,
  parseConnectorControl,
  routeBoundConnectors,
} from "./excalidraw-routing.ts";
import { sampleNativeCurve } from "./excalidraw-native.ts";
import type { ExcalidrawElement, ExcalidrawScene } from "./excalidraw-scene.ts";

const scene = (elements: ExcalidrawElement[]): ExcalidrawScene => ({
  type: "excalidraw",
  version: 2,
  source: "test",
  appState: {},
  elements,
  files: {},
});

const box = (id: string, x: number, y: number, width = 100, height = 80) => ({
  id,
  type: "rectangle",
  x,
  y,
  width,
  height,
  boundElements: [],
}) as ExcalidrawElement;

const arrow = (id: string, points: [number, number][], startId: string, endId: string) => ({
  id,
  type: "arrow",
  x: 0,
  y: 0,
  width: points.at(-1)![0],
  height: points.at(-1)![1],
  points,
  startBinding: { elementId: startId },
  endBinding: { elementId: endId },
}) as ExcalidrawElement;

const absolutePoints = (element: ExcalidrawElement) => element.points.map((point: [number, number]) => [
  Number(element.x) + point[0],
  Number(element.y) + point[1],
]);

describe("freeform connector routing", () => {
  test("replaces center-authored endpoints with shape-boundary endpoints", () => {
    const edge = arrow("edge", [[50, 40], [350, 40]], "a", "b");
    markConnectorControl(edge, {});
    const input = scene([box("a", 0, 0), box("b", 300, 0), edge]);

    routeBoundConnectors(input);

    expect(absolutePoints(edge)).toEqual([[100, 40], [300, 40]]);
    expect(edge.startBinding.fixedPoint).toEqual([1, 0.5]);
    expect(edge.endBinding.fixedPoint).toEqual([0, 0.5]);
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("honors explicit sides and normalized fan-out offsets", () => {
    const edge = arrow("edge", [[50, 40], [350, 240]], "a", "b");
    markConnectorControl(edge, {
      start: { side: "right", offset: 0.25 },
      end: { side: "top", offset: -0.25 },
      routing: "straight",
    });
    const input = scene([box("a", 0, 0), box("b", 300, 200), edge]);

    routeBoundConnectors(input);

    expect(absolutePoints(edge)).toEqual([[100, 60], [325, 200]]);
    expect(edge.startBinding.fixedPoint).toBeUndefined();
    expect(edge.endBinding.fixedPoint).toBeUndefined();
    expect(edge.startBinding).toMatchObject({ gap: 1 });
    expect(Number.isFinite(edge.startBinding.focus)).toBe(true);
  });

  test("places offset ellipse ports on the curved boundary", () => {
    const ellipse = { ...box("a", 0, 0), type: "ellipse" } as ExcalidrawElement;
    const edge = arrow("edge", [[50, 40], [350, 40]], "a", "b");
    markConnectorControl(edge, { start: { side: "right", offset: 0.25 }, routing: "straight" });
    const input = scene([ellipse, box("b", 300, 0), edge]);

    routeBoundConnectors(input);

    expect(absolutePoints(edge)[0][0]).toBeCloseTo(93.3, 1);
    expect(absolutePoints(edge)[0][1]).toBe(60);
    expect(edge.startBinding.fixedPoint).toBeUndefined();
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("places offset diamond ports on the sloped boundary", () => {
    const diamond = { ...box("a", 0, 0), type: "diamond" } as ExcalidrawElement;
    const edge = arrow("edge", [[50, 40], [350, 40]], "a", "b");
    markConnectorControl(edge, { start: { side: "top", offset: 0.2 }, routing: "straight" });
    const input = scene([diamond, box("b", 300, 0), edge]);

    routeBoundConnectors(input);

    expect(absolutePoints(edge)[0][0]).toBeCloseTo(70, 6);
    expect(absolutePoints(edge)[0][1]).toBeCloseTo(16, 6);
    expect(edge.startBinding.fixedPoint).toBeUndefined();
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("treats absolute waypoints as intermediate points only", () => {
    const edge = arrow("edge", [[50, 40], [350, 240]], "a", "b");
    markConnectorControl(edge, {
      start: { side: "bottom" },
      end: { side: "left" },
      routing: "straight",
      waypoints: [{ x: 140, y: 160 }, { x: 260, y: 160 }],
    });
    const input = scene([box("a", 0, 0), box("b", 300, 200), edge]);

    routeBoundConnectors(input);

    expect(absolutePoints(edge)).toEqual([[50, 80], [140, 160], [260, 160], [300, 240]]);
  });

  test("keeps an explicitly authored collinear waypoint", () => {
    const edge = arrow("edge", [[50, 40], [350, 40]], "a", "b");
    markConnectorControl(edge, {
      start: { side: "right" },
      end: { side: "left" },
      routing: "orthogonal",
      waypoints: [{ x: 200, y: 40 }],
    });
    const input = scene([box("a", 0, 0), box("b", 300, 0), edge]);

    routeBoundConnectors(input);

    expect(absolutePoints(edge)).toEqual([[100, 40], [200, 40], [300, 40]]);
  });

  test("uses the minimum clean transit for unobstructed facing ports", () => {
    const edge = arrow("edge", [[50, 40], [350, 240]], "a", "b");
    markConnectorControl(edge, {
      start: { side: "right" },
      end: { side: "left" },
      routing: "orthogonal",
    });
    const input = scene([box("a", 0, 0), box("b", 300, 200), edge]);

    routeBoundConnectors(input);

    expect(absolutePoints(edge)).toEqual([[100, 40], [200, 40], [200, 240], [300, 240]]);
  });

  test("uses one bend for compatible perpendicular ports", () => {
    const edge = arrow("edge", [[50, 40], [350, 240]], "a", "b");
    markConnectorControl(edge, {
      start: { side: "right" },
      end: { side: "top" },
      routing: "orthogonal",
    });
    const input = scene([box("a", 0, 0), box("b", 300, 200), edge]);

    routeBoundConnectors(input);

    expect(absolutePoints(edge)).toEqual([[100, 40], [350, 40], [350, 200]]);
  });

  test("routes orthogonally around an unrelated box", () => {
    const edge = arrow("edge", [[50, 40], [410, 40]], "a", "b");
    markConnectorControl(edge, {});
    const input = scene([
      box("a", 0, 0),
      box("obstacle", 180, -20, 100, 120),
      box("b", 360, 0),
      edge,
    ]);

    routeBoundConnectors(input);

    expect(absolutePoints(edge).some((point: number[]) => point[1] < -20 || point[1] > 100)).toBe(true);
    expect(inspectConnectorGeometry(input).map((diagnostic) => diagnostic.code)).not.toContain("connector-crosses-element");
  });

  test("fans parallel connectors onto distinct boundary ports", () => {
    const first = arrow("first", [[50, 40], [350, 40]], "a", "b");
    const second = arrow("second", [[50, 40], [350, 40]], "a", "b");
    markConnectorControl(first, {});
    markConnectorControl(second, {});
    const input = scene([box("a", 0, 0), box("b", 300, 0), first, second]);

    routeBoundConnectors(input);

    expect(first.startBinding.fixedPoint).not.toEqual(second.startBinding.fixedPoint);
    expect(first.endBinding.fixedPoint).not.toEqual(second.endBinding.fixedPoint);
  });

  test("keeps large parallel groups on distinct ports", () => {
    const edges = Array.from({ length: 20 }, (_, index) => {
      const edge = arrow(`edge_${index}`, [[50, 40], [350, 40]], "a", "b");
      markConnectorControl(edge, {});
      return edge;
    });
    const input = scene([box("a", 0, 0), box("b", 300, 0), ...edges]);

    routeBoundConnectors(input);

    expect(new Set(edges.map((edge) => JSON.stringify(edge.startBinding.fixedPoint))).size).toBe(20);
    expect(new Set(edges.map((edge) => JSON.stringify(edge.endBinding.fixedPoint))).size).toBe(20);
  });

  test("builds a visible native elbow self-loop", () => {
    const edge = arrow("loop", [[50, 40], [50, 40]], "a", "a");
    markConnectorControl(edge, {});
    const input = scene([box("a", 0, 0), edge]);

    routeBoundConnectors(input);

    const points = absolutePoints(edge);
    expect(new Set(points.map((point: number[]) => point.join(","))).size).toBeGreaterThan(3);
    expect(edge.startBinding.fixedPoint).not.toEqual(edge.endBinding.fixedPoint);
    expect(edge.elbowed).toBe(true);
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("honors an explicit shared self-loop port without collapsing", () => {
    const edge = arrow("loop", [[50, 40], [50, 40]], "a", "a");
    markConnectorControl(edge, {
      start: { side: "right", offset: 0 },
      end: { side: "right", offset: 0 },
    });
    const input = scene([box("a", 0, 0), edge]);

    routeBoundConnectors(input);

    expect(new Set(absolutePoints(edge).map((point: number[]) => point.join(","))).size).toBeGreaterThan(3);
    expect(edge.startBinding.fixedPoint).toEqual([1, 0.5]);
    expect(edge.endBinding.fixedPoint).toEqual([1, 0.5]);
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("uses native elbow fields for orthogonal arrows", () => {
    const edge = arrow("edge", [[50, 40], [350, 240]], "a", "b");
    Object.assign(edge, {
      angle: 0.7,
      startArrowhead: "circle_outline",
      endArrowhead: "crowfoot_many",
      strokeStyle: "dashed",
    });
    markConnectorControl(edge, {});
    const input = scene([box("a", 0, 0), box("b", 300, 200), edge]);

    routeBoundConnectors(input);

    expect(edge.angle).toBe(0);
    expect(edge.elbowed).toBe(true);
    expect(edge.fixedSegments).toBeNull();
    expect(edge.startIsSpecial).toBe(false);
    expect(edge.endIsSpecial).toBe(false);
    expect(edge.startArrowhead).toBe("circle_outline");
    expect(edge.endArrowhead).toBe("crowfoot_many");
    expect(edge.strokeStyle).toBe("dashed");
    expect(edge.startBinding).toMatchObject({ focus: 0, gap: 0 });
    expect(edge.endBinding).toMatchObject({ focus: 0, gap: 0 });
  });

  test("keeps intentional straight arrows non-elbowed", () => {
    const edge = arrow("edge", [[50, 40], [350, 240]], "a", "b");
    markConnectorControl(edge, { routing: "straight" });
    const input = scene([box("a", 0, 0), box("b", 300, 200), edge]);

    routeBoundConnectors(input);

    expect(edge.elbowed).toBe(false);
    expect(edge.startIsSpecial).toBeUndefined();
    expect(edge.endIsSpecial).toBeUndefined();
    expect(edge.fixedSegments).toBeUndefined();
  });

  test("keeps an unobstructed diagonal direct", () => {
    const edge = arrow("edge", [[50, 40], [350, 240]], "a", "b");
    markConnectorControl(edge, { routing: "diagonal" });
    const input = scene([box("a", 0, 0), box("b", 300, 200), edge]);

    routeBoundConnectors(input);

    const points = absolutePoints(edge);
    expect(points).toHaveLength(2);
    expect(points[0][0]).toBe(100);
    expect(points[0][1]).toBeCloseTo(73.33, 2);
    expect(points[1][0]).toBe(300);
    expect(points[1][1]).toBeCloseTo(206.66, 2);
    expect(edge.elbowed).toBe(false);
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("routes a diagonal around an unrelated box", () => {
    const edge = arrow("edge", [[50, 40], [410, 240]], "a", "b");
    markConnectorControl(edge, { routing: "diagonal" });
    const input = scene([
      box("a", 0, 0),
      box("obstacle", 180, 60, 100, 120),
      box("b", 360, 200),
      edge,
    ]);

    routeBoundConnectors(input);

    expect(absolutePoints(edge).length).toBeGreaterThan(2);
    expect(edge.elbowed).toBe(false);
    expect(inspectConnectorGeometry(input).map((diagnostic) => diagnostic.code)).not.toContain("connector-crosses-element");
  });

  test("gives a diagonal self-binding a visible obstacle-free loop", () => {
    const edge = arrow("loop", [[50, 40], [50, 40]], "a", "a");
    markConnectorControl(edge, { routing: "diagonal" });
    const input = scene([box("a", 0, 0), edge]);

    routeBoundConnectors(input);

    expect(new Set(absolutePoints(edge).map((point: number[]) => point.join(","))).size).toBeGreaterThan(3);
    expect(edge.elbowed).toBe(false);
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("routes around a blocker attached to the preferred port", () => {
    const edge = arrow("edge", [[50, 40], [370, 40]], "a", "b");
    markConnectorControl(edge, {});
    const input = scene([
      box("a", 0, 0),
      box("blocker", 104, 0),
      box("b", 320, 0),
      edge,
    ]);

    routeBoundConnectors(input);

    expect(edge.startBinding.fixedPoint).not.toEqual([1, 0.5]);
    expect(inspectConnectorGeometry(input).map((diagnostic) => diagnostic.code)).not.toContain("connector-crosses-element");
  });

  test("binds to rotated rectangles in world coordinates", () => {
    const rotated = { ...box("a", 0, 0), angle: Math.PI / 2 } as ExcalidrawElement;
    const edge = arrow("edge", [[50, 40], [350, 40]], "a", "b");
    markConnectorControl(edge, { start: { side: "right" }, routing: "straight" });
    const input = scene([rotated, box("b", 300, 0), edge]);

    routeBoundConnectors(input);

    expect(absolutePoints(edge)[0][0]).toBeCloseTo(50, 6);
    expect(absolutePoints(edge)[0][1]).toBeCloseTo(90, 6);
    expect(edge.startBinding.fixedPoint).toBeUndefined();
    expect(Number.isFinite(edge.startBinding.focus)).toBe(true);
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("reports managed connector segment overlaps", () => {
    const first = arrow("first", [[100, 40], [300, 40]], "a", "b");
    const second = arrow("second", [[100, 40], [300, 40]], "a", "b");
    markConnectorControl(first, { routing: "straight", start: { side: "right", offset: 0 }, end: { side: "left", offset: 0 } });
    markConnectorControl(second, { routing: "straight", start: { side: "right", offset: 0 }, end: { side: "left", offset: 0 } });
    const input = scene([box("a", 0, 0), box("b", 300, 0), first, second]);

    routeBoundConnectors(input);

    expect(inspectConnectorGeometry(input).map((diagnostic) => diagnostic.code)).toContain("connector-segment-overlap");
  });

  test("reports managed connector crossings", () => {
    const horizontal = arrow("horizontal", [[100, 140], [300, 140]], "left", "right");
    const vertical = arrow("vertical", [[200, 80], [200, 200]], "top", "bottom");
    markConnectorControl(horizontal, { routing: "straight" });
    markConnectorControl(vertical, { routing: "straight" });
    const input = scene([
      box("left", 0, 100),
      box("right", 300, 100),
      box("top", 150, 0),
      box("bottom", 150, 200),
      horizontal,
      vertical,
    ]);

    routeBoundConnectors(input);

    expect(inspectConnectorGeometry(input).map((diagnostic) => diagnostic.code)).toContain("connector-crossing");
  });

  test("reports diagonal managed connector crossings", () => {
    const descending = arrow("descending", [[100, 40], [300, 240]], "top_left", "bottom_right");
    const ascending = arrow("ascending", [[100, 240], [300, 40]], "bottom_left", "top_right");
    markConnectorControl(descending, { routing: "straight" });
    markConnectorControl(ascending, { routing: "straight" });
    const input = scene([
      box("top_left", 0, 0),
      box("top_right", 300, 0),
      box("bottom_left", 0, 200),
      box("bottom_right", 300, 200),
      descending,
      ascending,
    ]);

    routeBoundConnectors(input);

    expect(inspectConnectorGeometry(input).map((diagnostic) => diagnostic.code)).toContain("connector-crossing");
  });

  test("supports every Excalidraw bindable element family", () => {
    const types = ["rectangle", "diamond", "ellipse", "text", "image", "iframe", "embeddable", "frame", "magicframe"];
    for (const type of types) {
      const start = { ...box("start", 0, 0), type } as ExcalidrawElement;
      const end = { ...box("end", 300, 0), type } as ExcalidrawElement;
      const edge = arrow("edge", [[50, 40], [350, 40]], "start", "end");
      markConnectorControl(edge, {});
      const input = scene([start, end, edge]);

      routeBoundConnectors(input);

      expect(inspectConnectorGeometry(input)).toEqual([]);
      expect(Array.isArray(edge.startBinding.fixedPoint)).toBe(true);
      expect(Array.isArray(edge.endBinding.fixedPoint)).toBe(true);
    }
  });

  test("is deterministic across repeated dense routing", () => {
    const elements: ExcalidrawElement[] = [];
    for (let row = 0; row < 5; row += 1) {
      for (let column = 0; column < 5; column += 1) {
        elements.push(box(`node_${row}_${column}`, column * 180, row * 130));
      }
    }
    for (let row = 0; row < 5; row += 1) {
      for (let column = 0; column < 4; column += 1) {
        const edge = arrow(
          `edge_${row}_${column}`,
          [[column * 180 + 50, row * 130 + 40], [(column + 1) * 180 + 50, row * 130 + 40]],
          `node_${row}_${column}`,
          `node_${row}_${column + 1}`,
        );
        markConnectorControl(edge, {});
        elements.push(edge);
      }
    }
    const first = scene(structuredClone(elements));
    const second = scene(structuredClone(elements));

    routeBoundConnectors(first);
    routeBoundConnectors(second);

    expect(first.elements).toEqual(second.elements);
    expect(inspectConnectorGeometry(first)).toEqual([]);
  });

  test("routes a 100-node scene within a bounded time", () => {
    const elements: ExcalidrawElement[] = [];
    for (let row = 0; row < 10; row += 1) {
      for (let column = 0; column < 10; column += 1) {
        elements.push(box(`node_${row}_${column}`, column * 160, row * 110, 90, 60));
      }
    }
    let edgeIndex = 0;
    for (let row = 0; row < 10; row += 1) {
      for (let column = 0; column < 10; column += 1) {
        for (const [nextRow, nextColumn] of [[row, column + 1], [row + 1, column]]) {
          if (nextRow >= 10 || nextColumn >= 10) {
            continue;
          }
          const edge = arrow(
            `edge_${edgeIndex}`,
            [[column * 160 + 45, row * 110 + 30], [nextColumn * 160 + 45, nextRow * 110 + 30]],
            `node_${row}_${column}`,
            `node_${nextRow}_${nextColumn}`,
          );
          edgeIndex += 1;
          markConnectorControl(edge, {});
          elements.push(edge);
        }
      }
    }
    const input = scene(elements);
    const started = performance.now();

    routeBoundConnectors(input);

    expect(performance.now() - started).toBeLessThan(5_000);
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("routes a 300-node assist scene within a bounded time", () => {
    const elements: ExcalidrawElement[] = [];
    for (let row = 0; row < 15; row += 1) {
      for (let column = 0; column < 20; column += 1) {
        elements.push(box(`node_${row}_${column}`, column * 150, row * 105, 86, 58));
      }
    }
    let edgeIndex = 0;
    for (let row = 0; row < 15; row += 1) {
      for (let column = 0; column < 20; column += 1) {
        for (const [nextRow, nextColumn] of [[row, column + 1], [row + 1, column]]) {
          if (nextRow >= 15 || nextColumn >= 20) {
            continue;
          }
          const edge = arrow(
            `edge_${edgeIndex}`,
            [[column * 150 + 43, row * 105 + 29], [nextColumn * 150 + 43, nextRow * 105 + 29]],
            `node_${row}_${column}`,
            `node_${nextRow}_${nextColumn}`,
          );
          edgeIndex += 1;
          markConnectorControl(edge, {});
          elements.push(edge);
        }
      }
    }
    const input = scene(elements);
    const started = performance.now();

    routeBoundConnectors(input, { policy: { mode: "assist", maxPasses: 1 } });

    expect(performance.now() - started).toBeLessThan(5_000);
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("routes a 600-node preserve scene within a bounded time", () => {
    const elements: ExcalidrawElement[] = [];
    for (let row = 0; row < 20; row += 1) {
      for (let column = 0; column < 30; column += 1) {
        elements.push(box(`node_${row}_${column}`, column * 150, row * 105, 86, 58));
      }
    }
    let edgeIndex = 0;
    for (let row = 0; row < 20; row += 1) {
      for (let column = 0; column < 30; column += 1) {
        for (const [nextRow, nextColumn] of [[row, column + 1], [row + 1, column]]) {
          if (nextRow >= 20 || nextColumn >= 30) {
            continue;
          }
          const edge = arrow(
            `edge_${edgeIndex}`,
            [[column * 150 + 43, row * 105 + 29], [nextColumn * 150 + 43, nextRow * 105 + 29]],
            `node_${row}_${column}`,
            `node_${nextRow}_${nextColumn}`,
          );
          edgeIndex += 1;
          markConnectorControl(edge, {});
          elements.push(edge);
        }
      }
    }
    const input = scene(elements);
    const started = performance.now();

    routeBoundConnectors(input);

    expect(performance.now() - started).toBeLessThan(5_000);
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("assist routing is independent of connector array order", () => {
    const nodes = [
      box("left_top", 0, 0),
      box("left_middle", 0, 140),
      box("left_bottom", 0, 280),
      box("right_top", 500, 0),
      box("right_middle", 500, 140),
      box("right_bottom", 500, 280),
    ];
    const edges = [
      arrow("edge_a", [[100, 40], [500, 320]], "left_top", "right_bottom"),
      arrow("edge_b", [[100, 180], [500, 180]], "left_middle", "right_middle"),
      arrow("edge_c", [[100, 320], [500, 40]], "left_bottom", "right_top"),
    ];
    edges.forEach((edge) => markConnectorControl(edge, {}));
    const first = scene([...structuredClone(nodes), ...structuredClone(edges)]);
    const second = scene([...structuredClone(nodes), ...structuredClone(edges).reverse()]);

    routeBoundConnectors(first, { policy: { mode: "assist", maxPasses: 2 } });
    routeBoundConnectors(second, { policy: { mode: "assist", maxPasses: 2 } });

    const connectorState = (input: ExcalidrawScene) => input.elements
      .filter((element) => element.type === "arrow")
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((element) => ({
        id: element.id,
        x: element.x,
        y: element.y,
        points: element.points,
        startBinding: element.startBinding,
        endBinding: element.endBinding,
      }));
    expect(connectorState(first)).toEqual(connectorState(second));
  });

  test("assist routing does not increase adversarial connector conflicts", () => {
    const nodes = [
      box("left_top", 0, 0),
      box("left_middle", 0, 140),
      box("left_bottom", 0, 280),
      box("right_top", 500, 0),
      box("right_middle", 500, 140),
      box("right_bottom", 500, 280),
    ];
    const edges = [
      arrow("edge_a", [[100, 40], [500, 320]], "left_top", "right_bottom"),
      arrow("edge_b", [[100, 180], [500, 180]], "left_middle", "right_middle"),
      arrow("edge_c", [[100, 320], [500, 40]], "left_bottom", "right_top"),
    ];
    edges.forEach((edge) => markConnectorControl(edge, {}));
    const preserved = scene([...structuredClone(nodes), ...structuredClone(edges)]);
    const assisted = scene([...structuredClone(nodes), ...structuredClone(edges)]);

    routeBoundConnectors(preserved);
    routeBoundConnectors(assisted, { policy: { mode: "assist", maxPasses: 2 } });

    const conflictCount = (input: ExcalidrawScene) => inspectConnectorGeometry(input)
      .filter((diagnostic) => diagnostic.code === "connector-crossing" || diagnostic.code === "connector-segment-overlap")
      .length;
    expect(conflictCount(assisted)).toBeLessThanOrEqual(conflictCount(preserved));
  });

  test("survives deterministic randomized obstacle fields", () => {
    let state = 0x5eed1234;
    const random = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x1_0000_0000;
    };
    for (let iteration = 0; iteration < 25; iteration += 1) {
      const start = {
        ...box("start", 0, 0, 110, 80),
        type: (["rectangle", "ellipse", "diamond"] as const)[iteration % 3],
        angle: (random() - 0.5) * 0.8,
      } as ExcalidrawElement;
      const end = {
        ...box("end", 800, 0, 110, 80),
        type: (["diamond", "rectangle", "ellipse"] as const)[iteration % 3],
        angle: (random() - 0.5) * 0.8,
      } as ExcalidrawElement;
      const obstacles = Array.from({ length: 10 }, (_, index) => ({
        ...box(
          `obstacle_${index}`,
          150 + random() * 500,
          -220 + random() * 440,
          45 + random() * 80,
          35 + random() * 70,
        ),
        type: (["rectangle", "ellipse", "diamond"] as const)[index % 3],
        angle: (random() - 0.5) * 1.2,
      } as ExcalidrawElement));
      const edge = arrow("edge", [[55, 40], [855, 40]], "start", "end");
      markConnectorControl(edge, {});
      const input = scene([start, end, ...obstacles, edge]);

      routeBoundConnectors(input);

      expect(edge.points.flat().every(Number.isFinite)).toBe(true);
      expect(inspectConnectorGeometry(input)).toEqual([]);
    }
  });

  test("reports persisted endpoints that remain inside their boxes", () => {
    const edge = arrow("edge", [[50, 40], [350, 40]], "a", "b");
    edge.startBinding = { elementId: "a", mode: "inside", fixedPoint: [1, 0.5] };
    edge.endBinding = { elementId: "b", mode: "inside", fixedPoint: [0, 0.5] };
    const input = scene([box("a", 0, 0), box("b", 300, 0), edge]);

    const diagnostics = inspectConnectorGeometry(input);

    expect(diagnostics.filter((diagnostic) => diagnostic.code === "bound-endpoint-inside")).toHaveLength(2);
    expect(diagnostics.filter((diagnostic) => diagnostic.code === "binding-geometry-mismatch")).toHaveLength(2);
  });

  test("reports connectors that cross unrelated labels", () => {
    const edge = arrow("edge", [[100, 40], [300, 40]], "a", "b");
    edge.startBinding = { elementId: "a", mode: "inside", fixedPoint: [1, 0.5] };
    edge.endBinding = { elementId: "b", mode: "inside", fixedPoint: [0, 0.5] };
    const label = { id: "note", type: "text", x: 170, y: 25, width: 60, height: 30 } as ExcalidrawElement;
    const input = scene([box("a", 0, 0), box("b", 300, 0), label, edge]);

    expect(inspectConnectorGeometry(input).map((diagnostic) => diagnostic.code)).toContain("connector-crosses-label");
  });

  test("reports connectors that cross another arrow's bound label", () => {
    const edge = arrow("edge", [[100, 40], [300, 40]], "a", "b");
    edge.startBinding = { elementId: "a", mode: "inside", fixedPoint: [1, 0.5] };
    edge.endBinding = { elementId: "b", mode: "inside", fixedPoint: [0, 0.5] };
    const other = { id: "other", type: "arrow", x: 200, y: 100, points: [[0, 0], [80, 0]] } as ExcalidrawElement;
    const label = {
      id: "other_label",
      type: "text",
      x: 170,
      y: 25,
      width: 60,
      height: 30,
      containerId: "other",
    } as ExcalidrawElement;
    const input = scene([box("a", 0, 0), box("b", 300, 0), other, label, edge]);

    expect(inspectConnectorGeometry(input).map((diagnostic) => diagnostic.code)).toContain("connector-crosses-label");
  });

  test("accepts low-level binding ports and removes their authoring-only fields", () => {
    const edge = arrow("edge", [[50, 40], [350, 40]], "a", "b");
    edge.startBinding.side = "right";
    edge.startBinding.offset = -0.2;
    edge.endBinding.side = "left";
    const input = scene([box("a", 0, 0), box("b", 300, 0), edge]);

    routeBoundConnectors(input, { force: true });

    expect(edge.startBinding.fixedPoint).toEqual([1, 0.3]);
    expect(edge.startBinding.side).toBeUndefined();
    expect(edge.startBinding.offset).toBeUndefined();
  });

  test("rejects invalid port and waypoint controls", () => {
    expect(() => parseConnectorControl({ start: { side: "center" } }, "edge", true)).toThrow("edge.start.side");
    expect(() => parseConnectorControl({ waypoints: [[1]] }, "edge", true)).toThrow("waypoint 0");
  });

  test("creates a native curved arrow with durable regular bindings", () => {
    const edge = arrow("curve", [[50, 40], [350, 40]], "a", "b");
    markConnectorControl(edge, { routing: "curved", bend: 60 });
    const input = scene([box("a", 0, 0), box("b", 300, 0), edge]);

    routeBoundConnectors(input);

    expect(edge.elbowed).toBe(false);
    expect(edge.roundness).toEqual({ type: 2 });
    expect(edge.points.length).toBe(3);
    expect(edge.fixedSegments).toBeUndefined();
    expect(edge.startBinding).toMatchObject({ gap: 1 });
    expect(edge.startBinding.fixedPoint).toBeUndefined();
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("curved self-loops terminate at both declared ports", () => {
    const edge = arrow("curve", [[50, 40], [50, 40]], "a", "a");
    markConnectorControl(edge, {
      routing: "curved",
      start: { side: "top" },
      end: { side: "bottom" },
    });
    const input = scene([box("a", 100, 100), edge]);

    routeBoundConnectors(input);
    const points = absolutePoints(edge);

    expect(points[0]).toEqual([150, 100]);
    expect(points.at(-1)).toEqual([150, 180]);
    expect(inspectConnectorGeometry(input)).toEqual([]);
  });

  test("native curve sampling passes through a three-point waypoint", () => {
    const sampled = sampleNativeCurve([
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { x: 200, y: 0 },
    ]);

    expect(sampled.some((point) => Math.abs(point.x - 100) < 0.01 && Math.abs(point.y - 100) < 0.01)).toBe(true);
    expect(sampled.at(-1)).toEqual({ x: 200, y: 0 });
  });

  test("rerouting a managed connector discards obsolete generated bends", () => {
    const movedEdge = arrow("edge", [[50, 40], [350, 40]], "a", "b");
    markConnectorControl(movedEdge, {});
    const movedB = box("b", 300, 0);
    const movedScene = scene([box("a", 0, 0), movedB, movedEdge]);
    routeBoundConnectors(movedScene);
    movedB.y = 300;
    routeBoundConnectors(movedScene);

    const freshEdge = arrow("edge", [[50, 40], [350, 340]], "a", "b");
    markConnectorControl(freshEdge, {});
    const freshScene = scene([box("a", 0, 0), box("b", 300, 300), freshEdge]);
    routeBoundConnectors(freshScene);

    expect(absolutePoints(movedEdge)).toEqual(absolutePoints(freshEdge));
  });

  test("reverse directed edges receive distinct native ports", () => {
    const forward = arrow("forward", [[50, 40], [350, 40]], "a", "b");
    const reverse = arrow("reverse", [[350, 40], [50, 40]], "b", "a");
    markConnectorControl(forward, {});
    markConnectorControl(reverse, {});
    const input = scene([box("a", 0, 0), box("b", 300, 0), forward, reverse]);

    routeBoundConnectors(input);

    expect(forward.startBinding.fixedPoint).not.toEqual(reverse.endBinding.fixedPoint);
    expect(inspectConnectorGeometry(input).map((diagnostic) => diagnostic.code)).not.toContain("connector-segment-overlap");
  });

  test("compiles semantic locks into native fixed segments", () => {
    const edge = arrow("edge", [[100, 40], [120, 40], [120, 140], [300, 140]], "a", "b");
    edge.elbowed = true;
    markConnectorControl(edge, { locks: [{ axis: "x", value: 120 }] });
    const input = scene([box("a", 0, 0), box("b", 300, 100), edge]);

    const result = compileNativeSegmentLocks(input);

    expect(result.diagnostics).toEqual([]);
    expect(edge.fixedSegments).toEqual([{ index: 2, start: [120, 40], end: [120, 140] }]);
  });

  test("routes through declared semantic segment locks", () => {
    const edge = arrow("edge", [[50, 40], [350, 240]], "a", "b");
    markConnectorControl(edge, { locks: [{ axis: "x", value: 200, near: { x: 200, y: 140 } }] });
    const input = scene([box("a", 0, 0), box("b", 300, 200), edge]);

    routeBoundConnectors(input);
    const compilation = compileNativeSegmentLocks(input);

    expect(compilation.diagnostics).toEqual([]);
    expect(edge.fixedSegments.some((segment: { start: number[]; end: number[] }) =>
      segment.start[0] + Number(edge.x) === 200 && segment.end[0] + Number(edge.x) === 200)).toBe(true);
  });

  test("reports an unresolved semantic segment lock", () => {
    const edge = arrow("edge", [[100, 40], [300, 40]], "a", "b");
    edge.elbowed = true;
    markConnectorControl(edge, { locks: [{ axis: "x", value: 999 }] });
    const input = scene([box("a", 0, 0), box("b", 300, 0), edge]);

    expect(compileNativeSegmentLocks(input).diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["unresolved-segment-lock"]);
  });

  test("detects intersections between managed line connectors", () => {
    const first = {
      id: "first",
      type: "line",
      x: 0,
      y: 0,
      points: [[0, 0], [100, 100]],
      customData: { diagramsSkill: { routeRepaired: true } },
    } as ExcalidrawElement;
    const second = {
      id: "second",
      type: "line",
      x: 0,
      y: 0,
      points: [[0, 100], [100, 0]],
      customData: { diagramsSkill: { routeRepaired: true } },
    } as ExcalidrawElement;

    expect(inspectConnectorGeometry(scene([first, second])).map((diagnostic) => diagnostic.code)).toContain("connector-crossing");
  });
});
