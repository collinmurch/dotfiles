import { describe, expect, test } from "bun:test";
import { generateNKeysBetween } from "fractional-indexing";
import { repairExistingScene } from "./excalidraw-repair.ts";
import { absoluteLinearPoints } from "./excalidraw-routing.ts";
import type { ExcalidrawElement, ExcalidrawScene } from "./excalidraw-scene.ts";

const scene = (elements: ExcalidrawElement[], extra: Record<string, unknown> = {}): ExcalidrawScene => ({
  type: "excalidraw",
  version: 2,
  source: "repair-test",
  appState: { viewBackgroundColor: "#ffffff", lockedMultiSelections: {} },
  elements,
  files: {},
  ...extra,
});

const box = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({
  id,
  type: "rectangle",
  x,
  y,
  width: 100,
  height: 80,
  boundElements: [],
  ...extra,
}) as ExcalidrawElement;

const arrow = (id: string, startId: string, endId: string, points: [number, number][]) => ({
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

const withoutPersistenceMetadata = (element: ExcalidrawElement) => {
  const { index: _index, version: _version, versionNonce: _versionNonce, ...rest } = element;
  return rest;
};

describe("copy-only Excalidraw repair", () => {
  test("rejects a malformed scene envelope", async () => {
    await expect(repairExistingScene({ elements: "invalid" })).rejects.toThrow(/elements array/);
  });

  test("rejects malformed or duplicate persisted elements", async () => {
    await expect(repairExistingScene({ elements: [null] })).rejects.toThrow(/element 0 must be an object/);
    await expect(repairExistingScene({ elements: [{ type: "rectangle" }] })).rejects.toThrow(/non-empty string id/);
    await expect(repairExistingScene({ elements: [{ id: "a" }] })).rejects.toThrow(/non-empty string type/);
    await expect(repairExistingScene({ elements: [box("a", 0, 0), box("a", 100, 0)] })).rejects.toThrow(/duplicate element id/);
  });

  test("safe mode leaves ambiguous interior endpoint geometry and metadata unchanged", async () => {
    const a = box("a", 0, 0, { boundElements: [{ type: "arrow", id: "edge" }] });
    const b = box("b", 300, 0, { boundElements: [{ type: "arrow", id: "edge" }] });
    const edge = arrow("edge", "a", "b", [[50, 40], [350, 40]]);
    edge.startBinding = { elementId: "a" };
    edge.endBinding = { elementId: "b" };
    const before = structuredClone(edge);

    const result = await repairExistingScene(scene([a, b, edge]), { mode: "safe" });
    const repaired = result.scene.elements.find((element) => element.id === "edge")!;

    expect(withoutPersistenceMetadata(repaired)).toEqual(withoutPersistenceMetadata(before));
    expect(repaired.version).toBe(1);
    expect(repaired.versionNonce).toBeNumber();
    expect(result.report.skipped.some((entry) => entry.code === "bound-endpoint-inside")).toBe(true);
  });

  test("safe mode canonicalizes unambiguous regular binding metadata without moving points", async () => {
    const a = box("a", 0, 0, { boundElements: [{ type: "arrow", id: "edge" }] });
    const b = box("b", 300, 0, { boundElements: [{ type: "arrow", id: "edge" }] });
    const edge = arrow("edge", "a", "b", [[100, 40], [300, 40]]);
    edge.startBinding = { elementId: "a", mode: "inside", fixedPoint: [1, 0.5] };
    edge.endBinding = { elementId: "b", mode: "inside", fixedPoint: [0, 0.5] };

    const result = await repairExistingScene(scene([a, b, edge]), { mode: "safe" });
    const repaired = result.scene.elements.find((element) => element.id === "edge")!;

    expect(absoluteLinearPoints(repaired)).toEqual(absoluteLinearPoints(edge));
    expect(repaired.startBinding).toMatchObject({ focus: 0, gap: 1 });
    expect(repaired.startBinding.fixedPoint).toBeUndefined();
    expect(result.report.summary.visibleChanges).toBe(0);
  });

  test("minimal index repair preserves valid neighboring keys", async () => {
    const keys = generateNKeysBetween(null, null, 3);
    const input = scene([
      box("a", 0, 0, { index: keys[0] }),
      box("b", 120, 0, { index: "a0000" }),
      box("c", 240, 0, { index: keys[2] }),
    ]);

    const result = await repairExistingScene(input);

    expect(result.scene.elements[0].index).toBe(keys[0]);
    expect(result.scene.elements[2].index).toBe(keys[2]);
    expect(result.scene.elements[1].index > keys[0] && result.scene.elements[1].index < keys[2]).toBe(true);
  });

  test("safe mode canonicalizes and deduplicates reverse bindings", async () => {
    const a = box("a", 0, 0, {
      boundElements: [
        { type: "line", id: "edge" },
        { type: "arrow", id: "edge" },
        { type: "arrow", id: "edge" },
        null,
      ],
    });
    const b = box("b", 300, 0, { boundElements: [] });
    const edge = arrow("edge", "a", "b", [[100, 40], [300, 40]]);

    const result = await repairExistingScene(scene([a, b, edge]));

    expect(result.scene.elements.find((element) => element.id === "a")!.boundElements).toEqual([{ type: "arrow", id: "edge" }]);
    expect(result.scene.elements.find((element) => element.id === "b")!.boundElements).toEqual([{ type: "arrow", id: "edge" }]);
  });

  test("managed mode does not reroute unmanaged user arrows", async () => {
    const a = box("a", 0, 0);
    const b = box("b", 300, 0);
    const c = box("c", 0, 200, { boundElements: [{ type: "arrow", id: "user" }] });
    const d = box("d", 300, 200, { boundElements: [{ type: "arrow", id: "user" }] });
    const managed = arrow("managed", "a", "b", [[50, 40], [350, 40]]);
    managed.customData = { diagramsSkill: { managed: true, connector: {} } };
    const user = arrow("user", "c", "d", [[50, 240], [350, 240]]);
    const before = structuredClone(user);

    const result = await repairExistingScene(scene([a, b, c, d, managed, user]), { mode: "managed" });

    expect(withoutPersistenceMetadata(result.scene.elements.find((element) => element.id === "user")!))
      .toEqual(withoutPersistenceMetadata(before));
  });

  test("auto mode preserves pinned nodes and compiles locks after final routing", async () => {
    const a = box("a", 0, 0, { customData: { diagramsSkill: { pinned: true } } });
    const b = box("b", 0, 0);
    const edge = arrow("edge", "a", "b", [[50, 40], [50, 40]]);
    edge.customData = {
      diagramsSkill: {
        managed: true,
        connector: { locks: [{ axis: "y", value: 140, near: { x: 180, y: 140 } }] },
      },
    };

    const result = await repairExistingScene(scene([a, b, edge]), { mode: "auto" });
    const repairedA = result.scene.elements.find((element) => element.id === "a")!;
    const repairedEdge = result.scene.elements.find((element) => element.id === "edge")!;

    expect({ x: repairedA.x, y: repairedA.y }).toEqual({ x: 0, y: 0 });
    expect(repairedEdge.fixedSegments?.length).toBeGreaterThan(0);
    expect(result.report.skipped.map((entry) => entry.code)).not.toContain("unresolved-segment-lock");
    expect(result.report.changes.some((change) => change.fields.some((field) => field.includes("fixedSegments")))).toBe(true);
  });

  test("unresolved locks keep the report dirty", async () => {
    const edge = arrow("edge", "a", "b", [[100, 40], [300, 40]]);
    edge.customData = { diagramsSkill: { managed: true, connector: { routing: "straight", locks: [{ axis: "x", value: 999 }] } } };
    const result = await repairExistingScene(scene([box("a", 0, 0), box("b", 300, 0), edge]), { mode: "managed" });

    expect(result.report.clean).toBe(false);
    expect(result.report.skipped.map((entry) => entry.code)).toContain("segment-lock-requires-elbow");
  });

  test("safe repair is idempotent", async () => {
    const first = await repairExistingScene(scene([box("a", 0, 0)]));
    const second = await repairExistingScene(first.scene);

    expect(second.scene).toEqual(first.scene);
    expect(second.report.summary.applied).toBe(0);
  });

  test("dense reverse-binding repair remains linear enough for large scenes", async () => {
    const elements: ExcalidrawElement[] = [];
    for (let index = 0; index < 400; index += 1) {
      elements.push(box(`node_${index}`, index * 120, 0));
    }
    for (let index = 0; index < 800; index += 1) {
      const start = index % 400;
      const end = (index + 1) % 400;
      elements.push(arrow(`edge_${index}`, `node_${start}`, `node_${end}`, [
        [start * 120 + 100, 40],
        [end * 120, 40],
      ]));
    }
    const started = performance.now();

    await repairExistingScene(scene(elements));

    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
