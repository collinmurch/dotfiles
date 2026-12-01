import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { composeSkeletonScene, parseSkeletonScene } from "./excalidraw-compose.ts";
import { renderSceneOutputs } from "./excalidraw-render.ts";
import type { ExcalidrawScene } from "./excalidraw-scene.ts";

describe("compose input", () => {
  test("accepts a compact element array", () => {
    const input = parseSkeletonScene([{ type: "rectangle", id: "box", x: 0, y: 0 }]);

    expect(input.elements).toHaveLength(1);
    expect(input.appState).toEqual({});
    expect(input.files).toEqual({});
  });

  test("preserves scene appState and files", () => {
    const input = parseSkeletonScene({
      elements: [],
      appState: { viewBackgroundColor: "#f8fafc" },
      files: { image: { id: "image" } },
    });

    expect(input.appState.viewBackgroundColor).toBe("#f8fafc");
    expect(input.files).toHaveProperty("image");
  });

  test("rejects an object without elements", () => {
    expect(() => parseSkeletonScene({ appState: {} })).toThrow(/elements array/);
  });

  test("rejects non-object appState", () => {
    expect(() => parseSkeletonScene({ elements: [], appState: [] })).toThrow(/appState must be a JSON object/);
  });

  test("rejects an unknown compose palette", () => {
    expect(() => parseSkeletonScene({ elements: [], style: { palette: "neon" } })).toThrow(/style.palette/);
  });
});

describe("official skeleton materialization", () => {
  let scene: ExcalidrawScene;
  let directory: string;
  let lightPng: Buffer;
  let darkPng: Buffer;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "diagrams-compose-test-"));
    const input = parseSkeletonScene({
      appState: { viewBackgroundColor: "#f1f5f9" },
      files: {},
      style: { palette: "jewel" },
      elements: [
        { type: "rectangle", id: "source", x: 40, y: 60, width: 180, height: 90, label: { text: "Source" } },
        { type: "rectangle", id: "target", x: 380, y: 60, width: 180, height: 90, label: { text: "Target" } },
        {
          type: "arrow",
          id: "edge",
          x: 220,
          y: 105,
          width: 160,
          height: 0,
          points: [[0, 0], [160, 0]],
          start: { id: "source" },
          end: { id: "target" },
          label: { text: "Continue" },
        },
        {
          type: "frame",
          id: "lane",
          x: 20,
          y: 20,
          width: 560,
          height: 180,
          name: "Lane",
          children: ["source", "target", "edge"],
        },
        {
          type: "rectangle",
          id: "code_panel",
          x: 40,
          y: 240,
          width: 300,
          height: 130,
          label: { text: "const value = request.id;\nreturn value;", kind: "code", padding: 16 },
        },
        {
          type: "rectangle",
          id: "free_source",
          x: 40,
          y: 420,
          width: 120,
          height: 80,
          style: "card",
          label: { text: "Source" },
        },
        {
          type: "rectangle",
          id: "free_target",
          x: 420,
          y: 420,
          width: 120,
          height: 80,
          style: ["card", { backgroundColor: "#fee2e2", label: { strokeColor: "#991b1b" } }],
          label: { text: "Target" },
        },
        {
          type: "arrow",
          id: "free_edge",
          start: { id: "free_source", side: "right", offset: 0.2 },
          end: { id: "free_target", side: "left", offset: -0.2 },
          routing: "orthogonal",
          startArrowhead: "circle_outline",
          endArrowhead: "crowfoot_many",
          style: "edge",
        },
        {
          type: "rectangle",
          id: "loop_node",
          x: 700,
          y: 420,
          width: 140,
          height: 80,
          label: { text: "Retry" },
        },
        {
          type: "arrow",
          id: "self_loop",
          start: { id: "loop_node" },
          end: { id: "loop_node" },
          routing: "orthogonal",
          label: { text: "again" },
        },
      ],
    });
    const lightPath = join(directory, "routing-light.png");
    const darkPath = join(directory, "routing-dark.png");
    scene = (await composeSkeletonScene(input, {
      out: join(directory, "scene.excalidraw"),
      png: lightPath,
      background: "#ffffff",
    })).scene;
    await renderSceneOutputs(scene, { png: darkPath, background: "#111827", dark: true });
    lightPng = readFileSync(lightPath);
    darkPng = readFileSync(darkPath);
  });

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  test("keeps caller-provided element ids stable", () => {
    expect(scene.elements.some((element) => element.id === "source")).toBe(true);
    expect(scene.elements.some((element) => element.id === "target")).toBe(true);
    expect(scene.elements.some((element) => element.id === "edge")).toBe(true);
    expect(scene.elements.some((element) => element.id === "lane")).toBe(true);
  });

  test("creates shape-owned bound labels", () => {
    const source = scene.elements.find((element) => element.id === "source")!;
    const label = scene.elements.find((element) => element.type === "text" && element.containerId === "source");

    expect(label?.text).toBe("Source");
    expect(label?.width).toBeGreaterThan(0);
    expect(source.boundElements?.some((bound) => bound.type === "text" && bound.id === label?.id)).toBe(true);
  });

  test("creates arrow labels and synchronized bindings", () => {
    const edge = scene.elements.find((element) => element.id === "edge")!;
    const label = scene.elements.find((element) => element.type === "text" && element.containerId === "edge");
    const source = scene.elements.find((element) => element.id === "source")!;
    const target = scene.elements.find((element) => element.id === "target")!;

    expect(label?.text).toBe("Continue");
    expect(edge.startBinding?.elementId).toBe("source");
    expect(edge.endBinding?.elementId).toBe("target");
    expect(source.boundElements?.some((bound) => bound.id === "edge")).toBe(true);
    expect(target.boundElements?.some((bound) => bound.id === "edge")).toBe(true);
  });

  test("assigns frame membership from frame children", () => {
    expect(scene.elements.find((element) => element.id === "source")?.frameId).toBe("lane");
    expect(scene.elements.find((element) => element.id === "target")?.frameId).toBe("lane");
    expect(scene.elements.find((element) => element.id === "edge")?.frameId).toBe("lane");
  });

  test("places frames behind their materialized children", () => {
    const frameIndex = scene.elements.findIndex((element) => element.id === "lane");
    const sourceIndex = scene.elements.findIndex((element) => element.id === "source");
    const edgeIndex = scene.elements.findIndex((element) => element.id === "edge");

    expect(frameIndex).toBeLessThan(sourceIndex);
    expect(frameIndex).toBeLessThan(edgeIndex);
  });

  test("preserves scene appState", () => {
    expect(scene.appState.viewBackgroundColor).toBe("#f1f5f9");
  });

  test("materializes code as padded, top-left-aligned monospace text", () => {
    const panel = scene.elements.find((element) => element.id === "code_panel")!;
    const code = scene.elements.find((element) => element.type === "text" && element.containerId === panel.id)!;

    expect(code.fontFamily).toBe(3);
    expect(code.textAlign).toBe("left");
    expect(code.verticalAlign).toBe("top");
    expect(code.autoResize).toBe(false);
    expect(String(code.text).split("\n").length).toBeGreaterThan(2);
    expect(code.originalText).toBe("const value = request.id;\nreturn value;");
    expect(code.x).toBe(Number(panel.x) + 16);
    expect(code.y).toBe(Number(panel.y) + 16);
    expect(Number(code.x) + Number(code.width)).toBeLessThanOrEqual(Number(panel.x) + Number(panel.width) - 16);
    expect(Number(code.y) + Number(code.height)).toBeLessThanOrEqual(Number(panel.y) + Number(panel.height) - 16);
  });

  test("derives freeform connector endpoints from declared boundary ports", () => {
    const edge = scene.elements.find((element) => element.id === "free_edge")!;
    const points = edge.points.map((point: [number, number]) => [Number(edge.x) + point[0], Number(edge.y) + point[1]]);

    expect(points[0]).toEqual([160, 476]);
    expect(points.at(-1)).toEqual([420, 444]);
    expect(edge.startBinding.fixedPoint).toEqual([1, 0.7]);
    expect(edge.endBinding.fixedPoint).toEqual([0, 0.3]);
    expect(edge.startBinding).toMatchObject({ focus: 0, gap: 0 });
    expect(edge.endBinding).toMatchObject({ focus: 0, gap: 0 });
    expect(edge.elbowed).toBe(true);
    expect(edge.startArrowhead).toBe("circle_outline");
    expect(edge.endArrowhead).toBe("crowfoot_many");
  });

  test("materializes self-loops as visible native elbow arrows", () => {
    const edge = scene.elements.find((element) => element.id === "self_loop")!;
    const points = edge.points.map((point: [number, number]) => [Number(edge.x) + point[0], Number(edge.y) + point[1]]);

    expect(edge.elbowed).toBe(true);
    expect(new Set(points.map((point: number[]) => point.join(","))).size).toBeGreaterThan(3);
    expect(edge.startBinding.fixedPoint).not.toEqual(edge.endBinding.fixedPoint);
  });

  test("applies reusable palette roles before official materialization", () => {
    const source = scene.elements.find((element) => element.id === "free_source")!;
    const target = scene.elements.find((element) => element.id === "free_target")!;
    const targetLabel = scene.elements.find((element) => element.type === "text" && element.containerId === target.id)!;
    const edge = scene.elements.find((element) => element.id === "free_edge")!;

    expect(source.backgroundColor).toBe("#dbeafe");
    expect(source.strokeColor).toBe("#2563eb");
    expect(target.backgroundColor).toBe("#fee2e2");
    expect(targetLabel.strokeColor).toBe("#991b1b");
    expect(edge.strokeColor).toBe("#334155");
  });

  test("renders the boundary-routing regression fixture in light and dark modes", () => {
    expect(lightPng.subarray(1, 4).toString()).toBe("PNG");
    expect(darkPng.subarray(1, 4).toString()).toBe("PNG");
    expect(lightPng.byteLength).toBeGreaterThan(10_000);
    expect(darkPng.byteLength).toBeGreaterThan(10_000);
    expect(lightPng.equals(darkPng)).toBe(false);
  });
});

describe("native connector and layout round-trip", () => {
  let scene: ExcalidrawScene;

  beforeAll(async () => {
    scene = (await composeSkeletonScene(parseSkeletonScene({
      layout: { mode: "auto", direction: "right", pinned: ["a", "c", "d"] },
      elements: [
        { type: "rectangle", id: "a", x: 0, y: 0, width: 120, height: 80, label: { text: "A" } },
        { type: "rectangle", id: "b", x: 0, y: 0, width: 120, height: 80, label: { text: "B" } },
        {
          type: "line",
          id: "headless",
          start: { id: "a", side: "right" },
          end: { id: "b", side: "left" },
          locks: [{ axis: "x", value: 180, near: [180, 40] }],
        },
        { type: "rectangle", id: "c", x: 0, y: 300, width: 120, height: 80, label: { text: "C" } },
        { type: "rectangle", id: "d", x: 400, y: 300, width: 120, height: 80, label: { text: "D" } },
        {
          type: "arrow",
          id: "curve",
          start: { id: "c", side: "right", offset: 0.2 },
          end: { id: "d", side: "left", offset: -0.2 },
          routing: "curved",
          bend: 70,
        },
        {
          type: "arrow",
          id: "curve_loop",
          start: { id: "d", side: "top" },
          end: { id: "d", side: "bottom" },
          routing: "curved",
        },
      ],
    }))).scene;
  });

  test("auto layout preserves pinned nodes and separates movable nodes", () => {
    const a = scene.elements.find((element) => element.id === "a")!;
    const b = scene.elements.find((element) => element.id === "b")!;

    expect({ x: a.x, y: a.y }).toEqual({ x: 0, y: 0 });
    expect(Number(b.x)).toBeGreaterThanOrEqual(120);
  });

  test("bound lines compile to native headless elbow arrows", () => {
    const edge = scene.elements.find((element) => element.id === "headless")!;

    expect(edge.type).toBe("arrow");
    expect(edge.startArrowhead).toBeNull();
    expect(edge.endArrowhead).toBeNull();
    expect(edge.elbowed).toBe(true);
    expect(edge.fixedSegments?.length).toBeGreaterThan(0);
  });

  test("curved bindings survive the real repairBindings load path", () => {
    const edge = scene.elements.find((element) => element.id === "curve")!;

    expect(edge.elbowed).toBe(false);
    expect(edge.roundness).toEqual({ type: 2 });
    expect(edge.startBinding).toMatchObject({ gap: 1 });
    expect(edge.startBinding.fixedPoint).toBeUndefined();
  });

  test("curved self-loop retains distinct visible endpoints", () => {
    const edge = scene.elements.find((element) => element.id === "curve_loop")!;
    const points = edge.points.map((point: [number, number]) => [Number(edge.x) + point[0], Number(edge.y) + point[1]]);

    expect(points[0]).not.toEqual(points.at(-1));
    expect(edge.startBinding.focus).not.toBeUndefined();
    expect(edge.endBinding.focus).not.toBeUndefined();
  });
});
