import { describe, expect, test } from "bun:test";
import { serializePatchForPlus, serializeSceneForPlus } from "./excalidraw-plus-format.ts";
import { comparePublishedScene, lintScene, prepareGeneratedScene } from "./excalidraw-quality.ts";
import { normalizeSceneForPlus, type ExcalidrawElement, type ExcalidrawScene } from "./excalidraw-scene.ts";

const connectedScene = (background = "#ffffff"): ExcalidrawScene => prepareGeneratedScene(normalizeSceneForPlus({
  type: "excalidraw",
  version: 2,
  source: "test",
  appState: { theme: "dark", viewBackgroundColor: background, name: "Transient" },
  files: {},
  elements: [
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
      x: 240,
      y: 0,
      width: 100,
      height: 80,
      boundElements: [{ type: "arrow", id: "edge" }],
    },
    {
      id: "edge",
      type: "arrow",
      x: 100,
      y: 40,
      width: 140,
      height: 0,
      points: [[0, 0], [140, 0]],
      startBinding: { elementId: "a" },
      endBinding: { elementId: "b" },
    },
  ],
}), { strict: true }).scene;

describe("Excalidraw Plus wire format", () => {
  test("converts regular native bindings to the Plus fixed-point dialect", () => {
    const result = serializeSceneForPlus(connectedScene());
    const edge = result.scene.elements.find((element) => element.id === "edge")!;

    expect(edge.elbowed).not.toBe(true);
    expect(edge.startBinding).toEqual({ elementId: "a", fixedPoint: [1, 0.5], mode: "inside" });
    expect(edge.endBinding).toEqual({ elementId: "b", fixedPoint: [0, 0.5], mode: "inside" });
    expect(lintScene(result.scene, { target: "plus", scopeIds: ["a", "b", "edge"] })).toEqual([]);
  });

  test("preserves a dark canvas state without adding scene content", () => {
    const result = serializeSceneForPlus(connectedScene("#0B1020"));

    expect(result.scene.appState).toEqual({ viewBackgroundColor: "#0B1020", lockedMultiSelections: {} });
    expect(result.addedElementIds).toEqual([]);
    expect(result.requiredPatchElementIds).toEqual([]);
    expect(result.scene.elements.map((element) => element.id)).toEqual(["a", "b", "edge"]);
  });

  test("projects an edit patch from the already serialized full scene", () => {
    const source = connectedScene("#0B1020");
    const serialized = serializeSceneForPlus(source);
    const edge = source.elements.find((element) => element.id === "edge")!;
    const patch = serializePatchForPlus({ elements: [edge] }, serialized);

    expect(patch.elements?.map((element) => element.id)).toEqual(["edge"]);
    expect(patch.elements?.[0].startBinding).toMatchObject({ fixedPoint: [1, 0.5], mode: "inside" });
    expect(patch.appState).toBeUndefined();
  });

  test("rewrites managed annotation references to stable publication identity", () => {
    const source = connectedScene();
    const edge = source.elements.find((element) => element.id === "edge")!;
    edge.customData = { diagramsSkill: { publishId: "logical-edge" } };
    source.elements.push(normalizeSceneForPlus({
      elements: [{
        id: "annotation",
        type: "text",
        x: 120,
        y: 100,
        text: "Relationship note",
        customData: { diagramsSkill: { annotationFor: "edge" } },
      }],
    }).elements[0]);

    const serialized = serializeSceneForPlus(source).scene;
    const annotation = serialized.elements.find((element) => element.id === "annotation")!;

    expect(annotation.customData.diagramsSkill.annotationFor).toBe("logical-edge");
    expect(lintScene(serialized, { target: "plus", scopeIds: ["annotation"] })).toEqual([]);
  });

  test("verifies rematerialized physical ids through stable publication identity", () => {
    const expected = serializeSceneForPlus(connectedScene()).scene;
    const idMap = new Map(expected.elements.map((element, index) => [element.id, `physical_${index}`]));
    const fetched = structuredClone(expected);
    for (const element of fetched.elements) {
      const oldId = element.id;
      element.id = idMap.get(oldId)!;
      for (const field of ["startBinding", "endBinding"] as const) {
        if (element[field]?.elementId) {
          element[field].elementId = idMap.get(String(element[field].elementId));
        }
      }
      element.boundElements = element.boundElements?.map((binding: { id: string; type: string }) => ({
        ...binding,
        id: idMap.get(binding.id)!,
      })) ?? null;
      if (typeof element.containerId === "string") {
        element.containerId = idMap.get(element.containerId);
      }
      if (typeof element.frameId === "string") {
        element.frameId = idMap.get(element.frameId);
      }
    }

    const comparison = comparePublishedScene(expected, fetched, { target: "plus", identity: "publish" });

    expect(comparison.ok).toBe(true);
  });

  test("rejects a binding lost during Plus persistence", () => {
    const expected = serializeSceneForPlus(connectedScene()).scene;
    const fetched = structuredClone(expected);
    const edge = fetched.elements.find((element) => element.id === "edge") as ExcalidrawElement;
    edge.startBinding = null;

    const comparison = comparePublishedScene(expected, fetched, { target: "plus", identity: "publish" });

    expect(comparison.ok).toBe(false);
    expect(comparison.diagnostics.map((diagnostic) => diagnostic.code)).toContain("readback-semantics-mismatch");
  });

  test("rejects duplicate stable publication identities", () => {
    const expected = serializeSceneForPlus(connectedScene()).scene;
    const duplicate = expected.elements.find((element) => element.id === "b")!;
    duplicate.customData.diagramsSkill.publishId = "a";

    const comparison = comparePublishedScene(expected, structuredClone(expected), { target: "plus", identity: "publish" });

    expect(comparison.ok).toBe(false);
    expect(comparison.diagnostics.map((diagnostic) => diagnostic.code)).toContain("duplicate-publish-id");
  });

  test("rejects a changed relative z-order", () => {
    const expected = serializeSceneForPlus(connectedScene()).scene;
    const fetched = structuredClone(expected);
    [fetched.elements[0], fetched.elements[1]] = [fetched.elements[1], fetched.elements[0]];

    const comparison = comparePublishedScene(expected, fetched, { target: "plus", identity: "publish" });

    expect(comparison.ok).toBe(false);
    expect(comparison.diagnostics.map((diagnostic) => diagnostic.code)).toContain("readback-order-mismatch");
  });

  test("rejects changed group membership", () => {
    const expected = serializeSceneForPlus(connectedScene()).scene;
    expected.elements.find((element) => element.id === "a")!.groupIds = ["logical-group"];
    const fetched = structuredClone(expected);
    fetched.elements.find((element) => element.id === "a")!.groupIds = ["different-group"];

    const comparison = comparePublishedScene(expected, fetched, { target: "plus", identity: "publish" });

    expect(comparison.ok).toBe(false);
    expect(comparison.diagnostics.map((diagnostic) => diagnostic.code)).toContain("readback-semantics-mismatch");
  });

  test("handles a large rematerialized scene deterministically", () => {
    const input = normalizeSceneForPlus({
      type: "excalidraw",
      version: 2,
      source: "test",
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
      elements: Array.from({ length: 2_000 }, (_, index) => ({
        id: `node_${index}`,
        type: "rectangle",
        x: (index % 50) * 140,
        y: Math.floor(index / 50) * 100,
        width: 100,
        height: 70,
        index: `a${String(index).padStart(4, "0")}`,
      })),
    });
    const expected = serializeSceneForPlus(input).scene;
    const fetched = structuredClone(expected);
    for (const [index, element] of fetched.elements.entries()) {
      element.id = `physical_${index}`;
    }

    const first = comparePublishedScene(expected, fetched, {
      target: "plus",
      identity: "publish",
      scopeIds: expected.elements.map((element) => element.customData.diagramsSkill.publishId),
    });
    const second = comparePublishedScene(expected, fetched, {
      target: "plus",
      identity: "publish",
      scopeIds: expected.elements.map((element) => element.customData.diagramsSkill.publishId),
    });

    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
  });
});
