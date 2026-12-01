import { describe, expect, test } from "bun:test";
import {
  comparePublishedScene,
  isValidFractionalIndex,
  lintScene,
  markCodeLabel,
  prepareGeneratedScene,
  repairSceneBindings,
  SceneQualityError,
} from "./excalidraw-quality.ts";
import type { ExcalidrawElement, ExcalidrawScene } from "./excalidraw-scene.ts";

const scene = (elements: ExcalidrawElement[]): ExcalidrawScene => ({
  type: "excalidraw",
  version: 2,
  source: "test",
  appState: {},
  elements,
  files: {},
});

describe("generated scene preparation", () => {
  test("places code at the padded top-left of its container", () => {
    const box = {
      id: "box",
      type: "rectangle",
      x: 40,
      y: 50,
      width: 240,
      height: 120,
      boundElements: [{ type: "text", id: "code" }],
    } as ExcalidrawElement;
    const code = {
      id: "code",
      type: "text",
      text: "const value = 1;\nreturn value;",
      fontSize: 16,
      lineHeight: 1.25,
      containerId: "box",
    } as ExcalidrawElement;
    markCodeLabel(code, 16);

    const result = prepareGeneratedScene(scene([box, code]), { strict: true });
    const prepared = result.scene.elements.find((element) => element.id === "code")!;

    expect(prepared.fontFamily).toBe(3);
    expect(prepared.textAlign).toBe("left");
    expect(prepared.verticalAlign).toBe("top");
    expect(prepared.autoResize).toBe(false);
    expect(prepared.x).toBe(56);
    expect(prepared.y).toBe(66);
    expect(prepared.width).toBe(208);
    expect(Number(prepared.y) + Number(prepared.height)).toBeLessThanOrEqual(154);
  });

  test("rejects code that cannot fit inside the padded container", () => {
    const box = {
      id: "box",
      type: "rectangle",
      x: 0,
      y: 0,
      width: 100,
      height: 50,
      boundElements: [{ type: "text", id: "code" }],
    } as ExcalidrawElement;
    const code = {
      id: "code",
      type: "text",
      text: "line one\nline two\nline three",
      fontSize: 16,
      lineHeight: 1.25,
      containerId: "box",
    } as ExcalidrawElement;
    markCodeLabel(code, 16);

    expect(() => prepareGeneratedScene(scene([box, code]), { strict: true })).toThrow(SceneQualityError);
    try {
      prepareGeneratedScene(scene([box, code]), { strict: true });
    } catch (error) {
      expect((error as SceneQualityError).diagnostics.map((diagnostic) => diagnostic.code)).toContain("code-label-overflow");
    }
  });

  test("moves a long bound label away from a short connector", () => {
    const arrow = {
      id: "edge",
      type: "arrow",
      x: 20,
      y: 80,
      width: 65,
      height: 0,
      points: [[0, 0], [65, 0]],
      startBinding: { elementId: "a" },
      endBinding: { elementId: "b" },
      boundElements: [{ type: "text", id: "edge_label" }],
    } as ExcalidrawElement;
    const label = {
      id: "edge_label",
      type: "text",
      text: "This label is much longer than the edge",
      fontSize: 16,
      lineHeight: 1.25,
      width: 40,
      height: 20,
      containerId: "edge",
    } as ExcalidrawElement;

    const result = prepareGeneratedScene(scene([
      { id: "a", type: "rectangle", x: -80, y: 45, width: 100, height: 70 } as ExcalidrawElement,
      { id: "b", type: "rectangle", x: 85, y: 45, width: 100, height: 70 } as ExcalidrawElement,
      arrow,
      label,
    ]), { strict: true });
    const preparedArrow = result.scene.elements.find((element) => element.id === "edge")!;
    const preparedLabel = result.scene.elements.find((element) => element.id === "edge_label")!;

    expect(preparedLabel.containerId).toBeNull();
    expect(Number(preparedLabel.y) + Number(preparedLabel.height)).toBeLessThanOrEqual(29);
    expect(preparedArrow.boundElements).toEqual([]);
    expect(result.fixes.map((fix) => fix.code)).toContain("arrow-label-detached");
  });

  test("keeps a short label bound across a tiny middle routing jog", () => {
    const arrow = {
      id: "edge",
      type: "arrow",
      x: 20,
      y: 80,
      width: 95,
      height: 4,
      points: [[0, 0], [45, 0], [45, -4], [95, -4]],
      boundElements: [{ type: "text", id: "edge_label" }],
      customData: { diagramsSkill: { routeRepaired: true } },
    } as ExcalidrawElement;
    const label = {
      id: "edge_label",
      type: "text",
      text: "Yes",
      fontSize: 16,
      lineHeight: 1.25,
      width: 28,
      height: 20,
      containerId: "edge",
    } as ExcalidrawElement;

    const result = prepareGeneratedScene(scene([arrow, label]), { strict: true });
    const preparedLabel = result.scene.elements.find((element) => element.id === "edge_label")!;

    expect(preparedLabel.containerId).toBe("edge");
    expect(result.fixes.map((fix) => fix.code)).not.toContain("arrow-label-detached");
  });

  test("repairs explicit vertical connectors between aligned nodes", () => {
    const input = scene([
      {
        id: "a",
        type: "rectangle",
        x: 0,
        y: 0,
        width: 100,
        height: 80,
        boundElements: [{ type: "arrow", id: "edge" }],
      },
      {
        id: "b",
        type: "rectangle",
        x: 0,
        y: 200,
        width: 100,
        height: 80,
        boundElements: [{ type: "arrow", id: "edge" }],
      },
      {
        id: "edge",
        type: "arrow",
        x: 50,
        y: 80,
        width: 10,
        height: 120,
        points: [[0, 0], [10, 120]],
        startBinding: { elementId: "a", mode: "inside", fixedPoint: [0.5, 1] },
        endBinding: { elementId: "b", mode: "inside", fixedPoint: [0.5, 0] },
        boundElements: [{ type: "text", id: "edge_label" }],
      },
      {
        id: "edge_label",
        type: "text",
        x: 35,
        y: 130,
        width: 30,
        height: 20,
        fontSize: 20,
        text: "Go",
        originalText: "Go",
        containerId: "edge",
      },
    ] as ExcalidrawElement[]);

    const result = prepareGeneratedScene(input, {
      semantics: { axes: { edge: "vertical" } },
      strict: true,
    });
    const edge = result.scene.elements.find((element) => element.id === "edge")!;
    const label = result.scene.elements.find((element) => element.id === "edge_label")!;

    expect(edge.points).toEqual([[0, 0], [0, 120]]);
    expect(edge.startBinding).toMatchObject({ focus: 0, gap: 1 });
    expect(edge.endBinding).toMatchObject({ focus: 0, gap: 1 });
    expect(label.x).toBe(35);
    expect(label.y).toBe(130);
  });

  test("repairs bindings and reverse bound-element entries", () => {
    const input = scene([
      { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 80 },
      { id: "b", type: "rectangle", x: 240, y: 0, width: 100, height: 80 },
      {
        id: "edge",
        type: "arrow",
        x: 100,
        y: 40,
        points: [[0, 0], [140, 0]],
        startBinding: { elementId: "a" },
        endBinding: { elementId: "b" },
      },
    ] as ExcalidrawElement[]);

    const result = prepareGeneratedScene(input, { strict: true });
    const edge = result.scene.elements.find((element) => element.id === "edge")!;
    const a = result.scene.elements.find((element) => element.id === "a")!;
    const b = result.scene.elements.find((element) => element.id === "b")!;

    expect(edge.startBinding).toMatchObject({ focus: 0, gap: 1 });
    expect(edge.endBinding).toMatchObject({ focus: 0, gap: 1 });
    expect(a.boundElements).toContainEqual({ type: "arrow", id: "edge" });
    expect(b.boundElements).toContainEqual({ type: "arrow", id: "edge" });
  });

  test("rebuilds managed Mermaid flowchart connectors from node geometry", () => {
    const input = scene([
      { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 80 },
      { id: "b", type: "rectangle", x: 0, y: 200, width: 100, height: 80 },
      {
        id: "edge",
        type: "arrow",
        x: 50,
        y: 200,
        width: 1,
        height: 1,
        points: [[0.5, 0.5], [0.2, -0.4]],
        startBinding: { elementId: "a", fixedPoint: [0.5, 1] },
        endBinding: { elementId: "b", fixedPoint: [0.5, 1] },
        customData: { diagramsSkill: { managed: true, source: "mermaid-to-excalidraw", diagramType: "flowchart" } },
      },
    ] as ExcalidrawElement[]);

    const result = prepareGeneratedScene(input, { strict: true });
    const edge = result.scene.elements.find((element) => element.id === "edge")!;

    expect(edge.x).toBe(50);
    expect(edge.y).toBe(80);
    expect(edge.points).toEqual([[0, 0], [0, 120]]);
    expect(edge.startBinding).toMatchObject({ focus: 0, gap: 1 });
    expect(edge.endBinding).toMatchObject({ focus: 0, gap: 1 });
  });

  test("replaces hand-built ordering keys with valid fractional indexes", () => {
    const input = scene([
      { id: "a", type: "rectangle", index: "a0000" },
      { id: "b", type: "rectangle", index: "a0001" },
    ] as ExcalidrawElement[]);

    const result = prepareGeneratedScene(input, { strict: true });
    const indices = result.scene.elements.map((element) => String(element.index));

    expect(indices).toEqual(["a0", "a1"]);
    expect(indices.every(isValidFractionalIndex)).toBe(true);
  });
});

describe("read-only scene lint", () => {
  test("reports a missing managed annotation owner", () => {
    const input = scene([{
      id: "note",
      type: "text",
      text: "Detached note",
      customData: { diagramsSkill: { annotationFor: "missing-edge" } },
    }] as ExcalidrawElement[]);

    expect(lintScene(input, { target: "local" }).map((diagnostic) => diagnostic.code))
      .toContain("missing-annotation-owner");
  });

  test("warns about a diagonal connector between vertically aligned nodes", () => {
    const input = scene([
      { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 80, index: "a0" },
      { id: "b", type: "rectangle", x: 0, y: 200, width: 100, height: 80, index: "a1" },
      {
        id: "edge",
        type: "arrow",
        x: 50,
        y: 80,
        points: [[0, 0], [10, 120]],
        startBinding: { elementId: "a", mode: "inside", fixedPoint: [0.5, 1] },
        endBinding: { elementId: "b", mode: "inside", fixedPoint: [0.5, 0] },
        index: "a2",
      },
    ] as ExcalidrawElement[]);
    const before = structuredClone(input);

    const diagnostics = lintScene(input, { target: "local" });

    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain("unexpected-diagonal");
    expect(input).toEqual(before);
  });

  test("reports invalid indexes without rewriting an existing scene", () => {
    const input = scene([{ id: "a", type: "rectangle", index: "a0000" }] as ExcalidrawElement[]);
    const before = structuredClone(input);

    const diagnostics = lintScene(input, { target: "plus" });

    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain("invalid-index");
    expect(input).toEqual(before);
  });

  test("rejects frameId references to ordinary shapes", () => {
    const input = scene([
      { id: "container", type: "rectangle", index: "a0" },
      { id: "child", type: "rectangle", frameId: "container", index: "a1" },
    ] as ExcalidrawElement[]);

    expect(lintScene(input, { target: "local" }).map((diagnostic) => diagnostic.code)).toContain("invalid-frame-target");
  });

  test("rejects bindings to non-bindable linear elements", () => {
    const input = scene([
      {
        id: "line",
        type: "line",
        x: 0,
        y: 0,
        width: 100,
        height: 0,
        points: [[0, 0], [100, 0]],
        boundElements: [{ type: "arrow", id: "edge" }],
        index: "a0",
      },
      {
        id: "edge",
        type: "arrow",
        x: 0,
        y: 0,
        width: 100,
        height: 0,
        points: [[0, 0], [100, 0]],
        startBinding: { elementId: "line", mode: "inside", fixedPoint: [0.5, 0.5] },
        index: "a1",
      },
    ] as ExcalidrawElement[]);

    expect(lintScene(input, { target: "local" }).map((diagnostic) => diagnostic.code)).toContain("invalid-binding-target");
  });

  test("rejects persisted bindings on native line elements", () => {
    const input = scene([
      { id: "box", type: "rectangle", x: 0, y: 0, width: 100, height: 80, boundElements: [], index: "a0" },
      {
        id: "line",
        type: "line",
        x: 100,
        y: 40,
        points: [[0, 0], [100, 0]],
        startBinding: { elementId: "box", focus: 0, gap: 1 },
        index: "a1",
      },
    ] as ExcalidrawElement[]);

    expect(lintScene(input, { target: "local" }).map((diagnostic) => diagnostic.code)).toContain("unsupported-line-binding");
  });

  test("does not synthesize arrow reverse bindings for native line elements", () => {
    const box = { id: "box", type: "rectangle", x: 0, y: 0, width: 100, height: 80, boundElements: [], index: "a0" } as ExcalidrawElement;
    const line = {
      id: "line",
      type: "line",
      x: 100,
      y: 40,
      points: [[0, 0], [100, 0]],
      startBinding: { elementId: "box", focus: 0, gap: 1 },
      index: "a1",
    } as ExcalidrawElement;
    const input = scene([box, line]);

    expect(repairSceneBindings(input)).toEqual([]);
    expect(box.boundElements).toEqual([]);
  });

  test("rejects malformed reverse bindings", () => {
    const input = scene([{
      id: "box",
      type: "rectangle",
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      boundElements: [{ type: "line", id: "edge" }, null],
      index: "a0",
    }] as ExcalidrawElement[]);

    expect(lintScene(input, { target: "local" }).map((diagnostic) => diagnostic.code)).toContain("invalid-reverse-binding");
  });

  test("rejects unsupported arrowhead values", () => {
    const input = scene([{
      id: "edge",
      type: "arrow",
      x: 0,
      y: 0,
      points: [[0, 0], [100, 0]],
      endArrowhead: "rocket",
      index: "a0",
    }] as ExcalidrawElement[]);

    expect(lintScene(input, { target: "local" }).map((diagnostic) => diagnostic.code)).toContain("invalid-arrowhead");
  });

  test("reports content extending outside a clipping frame", () => {
    const input = scene([
      { id: "frame", type: "frame", x: 0, y: 0, width: 100, height: 100, index: "a0" },
      { id: "child", type: "rectangle", x: 80, y: 20, width: 80, height: 40, frameId: "frame", index: "a1" },
    ] as ExcalidrawElement[]);

    expect(lintScene(input, { target: "local" }).map((diagnostic) => diagnostic.code)).toContain("frame-content-clipped");
  });
});

describe("generated frame and label boundaries", () => {
  test("grows generated frames in every direction to avoid clipping", () => {
    const result = prepareGeneratedScene(scene([
      { id: "frame", type: "frame", x: 0, y: 0, width: 100, height: 100 },
      { id: "child", type: "rectangle", x: -80, y: -60, width: 60, height: 40, frameId: "frame" },
    ] as ExcalidrawElement[]), { strict: true });
    const frame = result.scene.elements.find((element) => element.id === "frame")!;

    expect(Number(frame.x)).toBeLessThan(-80);
    expect(Number(frame.y)).toBeLessThan(-60);
  });

  test("keeps locked frames immutable and reports clipping", () => {
    expect(() => prepareGeneratedScene(scene([
      { id: "frame", type: "frame", x: 0, y: 0, width: 100, height: 100, locked: true },
      { id: "child", type: "rectangle", x: 80, y: 20, width: 80, height: 40, frameId: "frame" },
    ] as ExcalidrawElement[]), { strict: true })).toThrow(SceneQualityError);
  });

  test("promotes cross-frame connectors above clipping unless explicitly assigned", () => {
    const result = prepareGeneratedScene(scene([
      { id: "f1", type: "frame", x: 0, y: 0, width: 180, height: 140 },
      { id: "f2", type: "frame", x: 300, y: 0, width: 180, height: 140 },
      { id: "a", type: "rectangle", x: 20, y: 30, width: 100, height: 80, frameId: "f1", boundElements: [{ type: "arrow", id: "edge" }] },
      { id: "b", type: "rectangle", x: 340, y: 30, width: 100, height: 80, frameId: "f2", boundElements: [{ type: "arrow", id: "edge" }] },
      {
        id: "edge",
        type: "arrow",
        x: 120,
        y: 70,
        points: [[0, 0], [220, 0]],
        frameId: "f1",
        startBinding: { elementId: "a" },
        endBinding: { elementId: "b" },
      },
    ] as ExcalidrawElement[]), { strict: true });

    expect(result.scene.elements.find((element) => element.id === "edge")!.frameId).toBeNull();
  });

  test("detaches a label that does not fit the native middle segment", () => {
    const result = prepareGeneratedScene(scene([
      {
        id: "edge",
        type: "arrow",
        x: 0,
        y: 0,
        points: [[0, 0], [20, 0], [20, 100], [220, 100]],
        boundElements: [{ type: "text", id: "label" }],
      },
      {
        id: "label",
        type: "text",
        x: 0,
        y: 0,
        width: 120,
        height: 20,
        fontSize: 16,
        text: "This label fits only the longest segment",
        containerId: "edge",
      },
    ] as ExcalidrawElement[]), { strict: true });

    expect(result.scene.elements.find((element) => element.id === "label")!.containerId).toBeNull();
  });
});

describe("published scene comparison", () => {
  test("accepts matching ids, bounds, and files", () => {
    const expected = scene([{ id: "a", type: "rectangle", x: 1, y: 2, width: 100, height: 80, index: "a0" }] as ExcalidrawElement[]);
    const actual = structuredClone(expected);

    expect(comparePublishedScene(expected, actual).ok).toBe(true);
  });

  test("reports a fetched bounds mismatch", () => {
    const expected = scene([{ id: "a", type: "rectangle", x: 1, y: 2, width: 100, height: 80, index: "a0" }] as ExcalidrawElement[]);
    const actual = structuredClone(expected);
    actual.elements[0].x = 12;

    const comparison = comparePublishedScene(expected, actual);

    expect(comparison.ok).toBe(false);
    expect(comparison.diagnostics.map((diagnostic) => diagnostic.code)).toContain("readback-bounds-mismatch");
  });

  test("accepts canonicalized linear origins with unchanged visible points", () => {
    const expected = scene([{
      id: "edge",
      type: "arrow",
      x: 100,
      y: 100,
      width: 200,
      height: 40,
      points: [[0, 40], [100, 40], [100, 0], [200, 0]],
      index: "a0",
    }] as ExcalidrawElement[]);
    const actual = structuredClone(expected);
    Object.assign(actual.elements[0], {
      x: 100,
      y: 140,
      points: [[0, 0], [100, 0], [100, -40], [200, -40]],
    });

    expect(comparePublishedScene(expected, actual).ok).toBe(true);
  });

  test("limits incremental bounds comparison to changed elements", () => {
    const expected = scene([
      { id: "changed", type: "rectangle", x: 0, y: 0, width: 100, height: 80, index: "a0" },
      { id: "legacy", type: "rectangle", x: 200, y: 0, width: 100, height: 80, index: "a1" },
    ] as ExcalidrawElement[]);
    const actual = structuredClone(expected);
    actual.elements[1].x = 240;

    expect(comparePublishedScene(expected, actual, { scopeIds: ["changed"] }).ok).toBe(true);
  });

  test("reports native binding semantic changes", () => {
    const expected = scene([{
      id: "edge",
      type: "arrow",
      x: 0,
      y: 0,
      points: [[0, 0], [100, 0]],
      startBinding: { elementId: "a", focus: 0, gap: 1 },
      index: "a0",
    }] as ExcalidrawElement[]);
    const actual = structuredClone(expected);
    actual.elements[0].startBinding.focus = 0.5;

    expect(comparePublishedScene(expected, actual).diagnostics.map((diagnostic) => diagnostic.code))
      .toContain("readback-semantics-mismatch");
  });

  test("reports persistent app state changes", () => {
    const expected = scene([{ id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 80, index: "a0" }] as ExcalidrawElement[]);
    const actual = structuredClone(expected);
    expected.appState.viewBackgroundColor = "#ffffff";
    actual.appState.viewBackgroundColor = "#000000";

    expect(comparePublishedScene(expected, actual).diagnostics.map((diagnostic) => diagnostic.code))
      .toContain("readback-app-state-mismatch");
  });
});
