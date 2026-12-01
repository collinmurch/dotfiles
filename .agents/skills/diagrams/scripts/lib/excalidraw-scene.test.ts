import { beforeAll, describe, expect, test } from "bun:test";
import { layoutFlowSpec, materializeFlowSpec, parseFlowSpec, type MaterializedFlowResult } from "./excalidraw-flowchart.ts";
import { serializePatchForPlus, serializeSceneForPlus } from "./excalidraw-plus-format.ts";
import {
  applySceneEdit,
  assignAppendedIndices,
  buildReplacementPatch,
  emptyScene,
  normalizeSceneForPlus,
  relabelScene,
  searchScene,
  type ExcalidrawElement,
} from "./excalidraw-scene.ts";

describe("excalidraw scene edits", () => {
  test("starts new elements at reconciliation version one", () => {
    const result = applySceneEdit(emptyScene(), { add: [{ tempId: "box", type: "rectangle" }] });

    expect(result.scene.elements.find((element) => element.id === result.added.box)?.version).toBe(1);
  });

  test("increments an edited element version instead of using a timestamp", () => {
    const scene = emptyScene();
    scene.elements = [{ id: "box", type: "rectangle", version: 7, versionNonce: 11 } as ExcalidrawElement];

    const result = applySceneEdit(scene, { update: [{ id: "box", x: 20 }] });

    expect(result.scene.elements[0].version).toBe(8);
    expect(result.scene.elements[0].updated).toBeGreaterThan(1_000_000);
  });

  test("omits unchanged files from an ordinary edit patch", () => {
    const scene = emptyScene();
    scene.files = { image: { id: "image" } };
    scene.elements = [{ id: "box", type: "rectangle", version: 1 } as ExcalidrawElement];

    const result = applySceneEdit(scene, { update: [{ id: "box", x: 20 }] });

    expect(result.patch.files).toBeUndefined();
  });

  test("assigns appended indices after the existing scene", () => {
    const existing = [{ id: "old", type: "rectangle", index: "a7" }] as ExcalidrawElement[];
    const additions = [
      { id: "new_1", type: "rectangle", index: "a0" },
      { id: "new_2", type: "rectangle", index: "a1" },
    ] as ExcalidrawElement[];

    assignAppendedIndices(existing, additions);

    expect(additions[0].index).toBe("a8");
    expect(additions[1].index).toBe("a9");
  });

  test("assigns distinct indices when the existing scene has no index", () => {
    const additions = [
      { id: "new_1", type: "rectangle" },
      { id: "new_2", type: "rectangle" },
    ] as ExcalidrawElement[];

    assignAppendedIndices([], additions);

    expect(additions[0].index).not.toBe(additions[1].index);
  });

  test("expands a shape label into bound text", () => {
    const result = applySceneEdit(emptyScene(), {
      add: [{ tempId: "decision", type: "diamond", x: 10, y: 20, width: 120, height: 90, label: { text: "Allowed?" } }],
    });

    const shape = result.scene.elements.find((element) => element.id === result.added.decision);
    const label = result.scene.elements.find((element) => element.type === "text");

    expect(label).toBeDefined();
    expect(shape?.boundElements?.[0]).toEqual({ type: "text", id: label!.id });
    expect(label?.containerId).toBe(shape?.id);
    expect(label?.text).toBe("Allowed?");
  });

  test("expands code labels with padded top-left geometry", () => {
    const result = applySceneEdit(emptyScene(), {
      add: [{
        tempId: "payload",
        type: "rectangle",
        x: 20,
        y: 30,
        width: 260,
        height: 120,
        label: { text: "const id = request.id;\nreturn id;", kind: "code", padding: 16, fontSize: 16 },
      }],
    });
    const box = result.scene.elements.find((element) => element.id === result.added.payload)!;
    const label = result.scene.elements.find((element) => element.type === "text" && element.containerId === box.id)!;

    expect(label.fontFamily).toBe(3);
    expect(label.textAlign).toBe("left");
    expect(label.verticalAlign).toBe("top");
    expect(label.autoResize).toBe(false);
    expect(label.x).toBe(36);
    expect(label.y).toBe(46);
    expect(Number(label.x) + Number(label.width)).toBeLessThanOrEqual(264);
    expect(Number(label.y) + Number(label.height)).toBeLessThanOrEqual(134);
  });

  test("resolves tempId references and syncs bound arrows", () => {
    const result = applySceneEdit(emptyScene(), {
      add: [
        { tempId: "a", type: "rectangle", x: 0, y: 0, label: "A" },
        { tempId: "b", type: "rectangle", x: 240, y: 0, label: "B" },
        {
          tempId: "edge",
          type: "arrow",
          x: 120,
          y: 50,
          points: [[0, 0], [120, 0]],
          startBinding: { elementId: "a" },
          endBinding: { elementId: "b" },
        },
      ],
    });

    const edge = result.scene.elements.find((element) => element.id === result.added.edge);
    const a = result.scene.elements.find((element) => element.id === result.added.a);
    const b = result.scene.elements.find((element) => element.id === result.added.b);

    expect(edge?.startBinding.elementId).toBe(a?.id);
    expect(edge?.endBinding.elementId).toBe(b?.id);
    expect(a?.boundElements?.some((bound) => bound.id === edge?.id && bound.type === "arrow")).toBe(true);
    expect(b?.boundElements?.some((bound) => bound.id === edge?.id && bound.type === "arrow")).toBe(true);
  });

  test("anchors a side-drawn arrow to the facing edges, not the centers", () => {
    const result = applySceneEdit(emptyScene(), {
      add: [
        { tempId: "a", type: "rectangle", x: 0, y: 0, width: 200, height: 100 },
        { tempId: "b", type: "rectangle", x: 400, y: 0, width: 200, height: 100 },
        {
          tempId: "edge",
          type: "arrow",
          x: 200,
          y: 50,
          points: [[0, 0], [200, 0]],
          startBinding: { elementId: "a" },
          endBinding: { elementId: "b" },
        },
      ],
    });

    const edge = result.scene.elements.find((element) => element.id === result.added.edge);

    expect(edge?.startBinding.fixedPoint).toEqual([1, 0.5]);
    expect(edge?.endBinding.fixedPoint).toEqual([0, 0.5]);
  });

  test("projects an explicit interior fixedPoint onto the nearest boundary", () => {
    const result = applySceneEdit(emptyScene(), {
      add: [
        { tempId: "a", type: "rectangle", x: 0, y: 0, width: 200, height: 100 },
        { tempId: "b", type: "rectangle", x: 400, y: 0, width: 200, height: 100 },
        {
          tempId: "edge",
          type: "arrow",
          x: 200,
          y: 50,
          points: [[0, 0], [200, 0]],
          startBinding: { elementId: "a", fixedPoint: [0.9, 0.25] },
          endBinding: { elementId: "b" },
        },
      ],
    });

    const edge = result.scene.elements.find((element) => element.id === result.added.edge);

    expect(edge?.startBinding.fixedPoint).toEqual([1, 0.25]);
  });

  test("routes low-level arrows with semantic ports and intermediate waypoints", () => {
    const result = applySceneEdit(emptyScene(), {
      add: [
        { tempId: "a", type: "rectangle", x: 0, y: 0, width: 200, height: 100 },
        { tempId: "b", type: "rectangle", x: 400, y: 200, width: 200, height: 100 },
        {
          tempId: "edge",
          type: "arrow",
          startBinding: { elementId: "a", side: "right", offset: 0.2 },
          endBinding: { elementId: "b", side: "left", offset: -0.2 },
          routing: "straight",
          waypoints: [[300, 140]],
        },
      ],
    });
    const edge = result.scene.elements.find((element) => element.id === result.added.edge)!;
    const points = edge.points.map((point: [number, number]) => [Number(edge.x) + point[0], Number(edge.y) + point[1]]);

    expect(points).toEqual([[200, 70], [300, 140], [400, 230]]);
    expect(edge.startBinding).toMatchObject({ gap: 1 });
    expect(edge.endBinding).toMatchObject({ gap: 1 });
    expect(Number.isFinite(edge.startBinding.focus)).toBe(true);
    expect(Number.isFinite(edge.endBinding.focus)).toBe(true);
    expect(edge.startBinding.fixedPoint).toBeUndefined();
    expect(edge.endBinding.fixedPoint).toBeUndefined();
    expect(edge.routing).toBeUndefined();
    expect(edge.waypoints).toBeUndefined();
  });

  test("builds a visible boundary route when a bound arrow has no points", () => {
    const result = applySceneEdit(emptyScene(), {
      add: [
        { tempId: "a", type: "rectangle", x: 0, y: 0, width: 200, height: 100 },
        { tempId: "edge", type: "arrow", x: 100, y: 50, points: [], startBinding: { elementId: "a" } },
      ],
    });

    const edge = result.scene.elements.find((element) => element.id === result.added.edge);

    const points = edge?.points.map((point: [number, number]) => [Number(edge.x) + point[0], Number(edge.y) + point[1]]);
    expect(points?.[0]).toEqual([200, 50]);
    expect(edge?.startBinding.fixedPoint).toEqual([1, 0.5]);
    expect(result.warnings).toEqual([]);
  });

  test("searches and relabels visible text", () => {
    const initial = applySceneEdit(emptyScene(), {
      add: [{ tempId: "box", type: "rectangle", label: "Old name" }],
    }).scene;

    expect(searchScene(initial, "old").map((match) => match.text)).toContain("Old name");

    const relabeled = relabelScene(initial, "old", "New name").scene;
    expect(searchScene(relabeled, "new").map((match) => match.text)).toContain("New name");
  });

  test("rejects missing frame references", () => {
    expect(() =>
      applySceneEdit(emptyScene(), {
        add: [{ tempId: "box", type: "rectangle", frameId: "missing" }],
      }),
    ).toThrow(/missing frameId/);
  });

  test("builds delete tombstones for elements omitted by replacement", () => {
    const current = normalizeSceneForPlus({
      elements: [
        { id: "old", type: "rectangle", x: 0, y: 0 },
        { id: "stays", type: "rectangle", x: 200, y: 0 },
      ],
    });
    const replacement = normalizeSceneForPlus({
      elements: [{ id: "new", type: "ellipse", x: 400, y: 0 }],
    });

    const result = buildReplacementPatch(current, replacement);
    const deleted = result.patch.elements?.find((element) => element.id === "old");

    expect(result.deletedIds).toEqual(["old", "stays"]);
    expect(deleted?.isDeleted).toBe(true);
    expect(result.patch.elements?.some((element) => element.id === "new" && !element.isDeleted)).toBe(true);
  });

  test("does not delete replacement elements with matching IDs", () => {
    const current = normalizeSceneForPlus({
      elements: [
        { id: "same", type: "rectangle", x: 0, y: 0 },
        { id: "old", type: "rectangle", x: 200, y: 0 },
      ],
    });
    const replacement = normalizeSceneForPlus({
      elements: [{ id: "same", type: "diamond", x: 400, y: 0 }],
    });

    const result = buildReplacementPatch(current, replacement);
    const deleted = result.patch.elements?.filter((element) => element.isDeleted).map((element) => element.id);

    expect(result.deletedIds).toEqual(["old"]);
    expect(deleted).toEqual(["old"]);
    expect(result.patch.elements?.some((element) => element.id === "same" && element.type === "diamond")).toBe(true);
  });

  test("wins Excalidraw reconciliation when the server has the higher version", () => {
    const current = normalizeSceneForPlus({
      elements: [{
        id: "same",
        type: "text",
        text: "Old content",
        version: 3,
        customData: { diagramsSkill: { publishId: "stable-text" } },
      }],
    });
    const replacement = normalizeSceneForPlus({
      elements: [{
        id: "same",
        type: "text",
        text: "New content",
        version: 2,
        customData: { diagramsSkill: { publishId: "stable-text" } },
      }],
    });

    const result = buildReplacementPatch(current, replacement);
    const patched = result.patch.elements?.find((element) => element.id === "same" && !element.isDeleted);
    const persisted = Number(patched?.version) > Number(current.elements[0].version) ? patched : current.elements[0];

    expect(persisted?.text).toBe("New content");
    expect(patched?.version).toBe(4);
    expect(result.deletedIds).toEqual([]);
  });

  test("reuses physical IDs by publication identity and rewrites references", () => {
    const current = normalizeSceneForPlus({
      elements: [
        {
          id: "server-box",
          type: "rectangle",
          version: 5,
          boundElements: [{ type: "text", id: "server-label" }],
          customData: { diagramsSkill: { publishId: "logical-box" } },
        },
        {
          id: "server-label",
          type: "text",
          version: 4,
          containerId: "server-box",
          customData: { diagramsSkill: { publishId: "logical-label" } },
        },
      ],
    });
    const replacement = normalizeSceneForPlus({
      elements: [
        {
          id: "local-box",
          type: "rectangle",
          boundElements: [{ type: "text", id: "local-label" }],
          customData: { diagramsSkill: { publishId: "logical-box" } },
        },
        {
          id: "local-label",
          type: "text",
          text: "Replacement",
          containerId: "local-box",
          customData: { diagramsSkill: { publishId: "logical-label" } },
        },
      ],
    });

    const result = buildReplacementPatch(current, replacement);
    const box = result.scene.elements.find((element) => element.id === "server-box");
    const label = result.scene.elements.find((element) => element.id === "server-label");

    expect(box?.boundElements).toEqual([{ type: "text", id: "server-label" }]);
    expect(label?.containerId).toBe("server-box");
    expect(box?.version).toBe(6);
    expect(label?.version).toBe(5);
    expect(result.deletedIds).toEqual([]);
  });

  test("serializes reconciled physical IDs into the outgoing replacement patch", () => {
    const current = normalizeSceneForPlus({
      elements: [{
        id: "server-id",
        type: "rectangle",
        version: 3,
        customData: { diagramsSkill: { publishId: "logical-id" } },
      }],
    });
    const replacement = serializeSceneForPlus(normalizeSceneForPlus({
      elements: [{ id: "local-id", type: "diamond", customData: { diagramsSkill: { publishId: "logical-id" } } }],
    }));

    const result = buildReplacementPatch(current, replacement.scene);
    const reconciled = serializeSceneForPlus(result.scene);
    const patch = serializePatchForPlus(result.patch, reconciled);

    expect(patch.elements?.some((element) => element.id === "server-id" && element.type === "diamond")).toBe(true);
    expect(patch.elements?.some((element) => element.id === "local-id")).toBe(false);
  });

  test("gives a new publication identity a fresh ID when its raw ID is tombstoned", () => {
    const current = normalizeSceneForPlus({
      elements: [{
        id: "reused",
        type: "rectangle",
        isDeleted: true,
        version: 9,
        customData: { diagramsSkill: { publishId: "retired" } },
      }],
    });
    const replacement = normalizeSceneForPlus({
      elements: [{
        id: "reused",
        type: "ellipse",
        customData: { diagramsSkill: { publishId: "new-logical-element" } },
      }],
    });

    const result = buildReplacementPatch(current, replacement);

    expect(result.scene.elements[0].id).toBe("reused_2");
    expect(result.deletedIds).toEqual([]);
  });

  test("normalizes local scene elements for Plus writes", () => {
    const scene = normalizeSceneForPlus({
      elements: [
        { id: "label", type: "text", text: "Hello" },
        { id: "line", type: "line", x: 10, y: 10, width: 80 },
      ],
    });

    const label = scene.elements.find((element) => element.id === "label");
    const line = scene.elements.find((element) => element.id === "line");

    expect(label?.originalText).toBe("Hello");
    expect(label?.autoResize).toBe(false);
    expect(label?.lineHeight).toBe(1.25);
    expect(label?.textAlign).toBe("left");
    expect(label?.verticalAlign).toBe("top");
    expect(label?.containerId).toBeNull();
    expect(line?.points).toEqual([[0, 0], [80, 0]]);
    expect(line?.startBinding).toBeNull();
  });

  test("assigns distinct generated ids to elements missing ids", () => {
    const scene = normalizeSceneForPlus({
      elements: [
        { type: "rectangle", x: 0, y: 0 },
        { type: "ellipse", x: 300, y: 0 },
      ],
    });

    const ids = scene.elements.map((element) => element.id);

    expect(ids[0]).not.toBe("undefined");
    expect(ids[1]).not.toBe("undefined");
    expect(ids[0]).not.toBe(ids[1]);
  });

  test("generates an id when the input id is an empty string", () => {
    const scene = normalizeSceneForPlus({ elements: [{ id: "", type: "ellipse" }] });

    expect(scene.elements[0].id).toMatch(/^ellipse_/);
  });

  test("does not rewrite app-drawn arrow bindings when editing unrelated elements", () => {
    const scene = normalizeSceneForPlus({
      elements: [
        { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 80, boundElements: [{ type: "arrow", id: "edge" }] },
        { id: "b", type: "rectangle", x: 240, y: 0, width: 100, height: 80, boundElements: [{ type: "arrow", id: "edge" }] },
        {
          id: "edge",
          type: "arrow",
          x: 100,
          y: 40,
          width: 140,
          height: 0,
          points: [[0, 0], [140, 0]],
          startBinding: { elementId: "a", focus: 0.1, gap: 4 },
          endBinding: { elementId: "b", focus: -0.2, gap: 6 },
        },
        { id: "solo", type: "ellipse", x: 600, y: 0 },
      ],
    });

    const result = applySceneEdit(scene, { update: [{ id: "solo", x: 700 }] });
    const edge = result.scene.elements.find((element) => element.id === "edge");

    expect(result.changedIds).toEqual(["solo"]);
    expect(edge?.startBinding).toEqual({ elementId: "a", focus: 0.1, gap: 4 });
    expect(edge?.endBinding).toEqual({ elementId: "b", focus: -0.2, gap: 6 });
  });

  test("only marks the edited element as changed when bound arrows are untouched", () => {
    const base = applySceneEdit(emptyScene(), {
      add: [
        { tempId: "a", type: "rectangle", x: 0, y: 0 },
        { tempId: "b", type: "rectangle", x: 240, y: 0 },
        {
          tempId: "edge",
          type: "arrow",
          x: 120,
          y: 50,
          points: [[0, 0], [120, 0]],
          startBinding: { elementId: "a" },
          endBinding: { elementId: "b" },
        },
        { tempId: "solo", type: "ellipse", x: 600, y: 0 },
      ],
    });

    const result = applySceneEdit(base.scene, { update: [{ id: base.added.solo, x: 700 }] });

    expect(result.changedIds).toEqual([base.added.solo]);
  });

  test("syncs and reports the target when a new arrow binds to an existing shape", () => {
    const base = applySceneEdit(emptyScene(), {
      add: [{ tempId: "a", type: "rectangle", x: 0, y: 0 }],
    });

    const result = applySceneEdit(base.scene, {
      add: [{ tempId: "edge", type: "arrow", x: 120, y: 50, startBinding: { elementId: base.added.a } }],
    });

    const a = result.scene.elements.find((element) => element.id === base.added.a);

    expect(a?.boundElements?.some((bound) => bound.id === result.added.edge && bound.type === "arrow")).toBe(true);
    expect(result.changedIds).toContain(base.added.a);
    expect(result.changedIds).toContain(result.added.edge);
  });

  test("normalizes standalone text dimensions for Plus validation", () => {
    const scene = normalizeSceneForPlus({
      elements: [{ id: "note", type: "text", text: "A longer standalone annotation", width: 20, height: 1 }],
    });

    const note = scene.elements.find((element) => element.id === "note");

    expect(note?.width).toBeGreaterThan(20);
    expect(note?.height).toBeGreaterThan(1);
    expect(note?.textAlign).toBe("left");
    expect(note?.verticalAlign).toBe("top");
    expect(note?.containerId).toBeNull();
  });

  test("normalizes generated bound label dimensions against the container", () => {
    const result = applySceneEdit(emptyScene(), {
      add: [{
        tempId: "box",
        type: "rectangle",
        x: 40,
        y: 50,
        width: 220,
        height: 90,
        label: "This label is long enough to wrap inside the box",
      }],
    });

    const normalized = normalizeSceneForPlus(result.scene);
    const box = normalized.elements.find((element) => element.id === result.added.box);
    const label = normalized.elements.find((element) => element.type === "text" && element.containerId === box?.id);

    expect(label?.x).toBeGreaterThan(Number(box?.x));
    expect(label?.width).toBeLessThan(Number(box?.width));
    expect(label?.height).toBeGreaterThan(24);
    expect(label?.textAlign).toBe("center");
    expect(label?.verticalAlign).toBe("middle");
  });
});

describe("flow specs", () => {
  const spec = parseFlowSpec(`
title: Routed Flow
style:
  palette: jewel
  lanes:
    backgroundColor: "#eef2ff"
styles:
  risk:
    backgroundColor: "#ffe4e6"
    strokeColor: "#be123c"
lanes:
  - Requester
  - API
nodes:
  start:
    lane: Requester
    type: start
    text: Start
  check:
    lane: API
    type: decision
    text: Allowed?
    style: risk
  left:
    lane: Requester
    text: Revise
  right:
    lane: API
    text: Continue
    style:
      backgroundColor: "#ecfeff"
  done:
    lane: API
    type: end
    text: Done
edges:
  - from: start
    to: check
    label: Check
    style:
      strokeColor: "#7c3aed"
  - from: check
    to: left
    label: No
  - from: check
    to: right
    label: Yes
  - from: check
    to: right
    label: Fast path
  - from: left
    to: done
  - from: right
    to: done
  - from: check
    to: check
    label: Retry
  - from: done
    to: check
    label: Reopen
`);
  let result: MaterializedFlowResult;

  beforeAll(async () => {
    result = await materializeFlowSpec(spec);
  });

  test("creates native nodes, frames, labels, and bound arrows", () => {
    expect(result.scene.elements.filter((element) => element.type === "frame")).toHaveLength(2);
    expect(result.scene.elements.some((element) => element.type === "diamond")).toBe(true);
    expect(result.scene.elements.filter((element) => element.type === "arrow")).toHaveLength(8);
    expect(searchScene(result.scene, "Allowed?")).toHaveLength(1);
    expect(searchScene(result.scene, "Fast path")).toHaveLength(1);
  });

  test("centers the shared title style over the complete flow", () => {
    const title = result.scene.elements.find((element) => element.id === result.added.title)!;
    const frames = result.scene.elements.filter((element) => element.type === "frame");
    const left = Math.min(...frames.map((frame) => Number(frame.x)));
    const right = Math.max(...frames.map((frame) => Number(frame.x) + Number(frame.width)));

    expect(title.fontSize).toBe(28);
    expect(title.fontFamily).toBe(5);
    expect(title.textAlign).toBe("center");
    expect(Number(title.x) + Number(title.width) / 2).toBeCloseTo((left + right) / 2, 6);
  });

  test("keeps nodes inside their lane frames", () => {
    const requester = result.scene.elements.find((element) => element.id === result.added.lane_0)!;
    const api = result.scene.elements.find((element) => element.id === result.added.lane_1)!;
    const start = result.scene.elements.find((element) => element.id === result.added.start)!;
    const check = result.scene.elements.find((element) => element.id === result.added.check)!;

    expect(start.frameId).toBe(requester.id);
    expect(check.frameId).toBe(api.id);
    expect(start.x).toBeGreaterThan(requester.x);
    expect(check.x).toBeGreaterThan(api.x);
    expect(requester.height).toBe(api.height);
  });

  test("routes a cross-lane edge with native bindings and bend points", () => {
    const arrow = result.scene.elements.find((element) => element.id === result.added.edge_0)!;
    const lastFrameIndex = result.scene.elements.reduce(
      (index, element, current) => (element.type === "frame" ? current : index),
      -1,
    );
    const arrowIndex = result.scene.elements.findIndex((element) => element.id === arrow.id);

    expect(arrow.startBinding?.elementId).toBe(result.added.start);
    expect(arrow.endBinding?.elementId).toBe(result.added.check);
    expect(arrow.frameId).toBeNull();
    expect(arrow.points.length).toBeGreaterThan(2);
    expect(arrowIndex).toBeGreaterThan(lastFrameIndex);
  });

  test("keeps parallel edges distinct", () => {
    const first = result.scene.elements.find((element) => element.id === result.added.edge_2)!;
    const second = result.scene.elements.find((element) => element.id === result.added.edge_3)!;

    expect(first.points).not.toEqual(second.points);
    expect(first.endBinding.elementId).toBe(second.endBinding.elementId);
  });

  test("routes self-loops and cycles", () => {
    const selfLoop = result.scene.elements.find((element) => element.id === result.added.edge_6)!;
    const cycle = result.scene.elements.find((element) => element.id === result.added.edge_7)!;

    expect(selfLoop.startBinding.elementId).toBe(result.added.check);
    expect(selfLoop.endBinding.elementId).toBe(result.added.check);
    expect(selfLoop.points.length).toBeGreaterThan(3);
    expect(cycle.startBinding.elementId).toBe(result.added.done);
    expect(cycle.endBinding.elementId).toBe(result.added.check);
  });

  test("preserves palette, named styles, and per-element overrides", () => {
    const frame = result.scene.elements.find((element) => element.id === result.added.lane_0)!;
    const check = result.scene.elements.find((element) => element.id === result.added.check)!;
    const right = result.scene.elements.find((element) => element.id === result.added.right)!;
    const firstEdge = result.scene.elements.find((element) => element.id === result.added.edge_0)!;

    expect(frame.backgroundColor).toBe("#eef2ff");
    expect(check.backgroundColor).toBe("#ffe4e6");
    expect(check.strokeColor).toBe("#be123c");
    expect(right.backgroundColor).toBe("#ecfeff");
    expect(firstEdge.strokeColor).toBe("#7c3aed");
  });

  test("produces deterministic skeleton geometry", async () => {
    const first = await layoutFlowSpec(spec);
    const second = await layoutFlowSpec(spec);
    const geometry = (value: typeof first) =>
      value.skeleton.elements.map((element: any) => ({ id: element.id, x: element.x, y: element.y, points: element.points }));

    expect(geometry(first)).toEqual(geometry(second));
  });

  test("carries code-label semantics and code-sized geometry through flow layout", async () => {
    const codeSpec = parseFlowSpec(`
nodes:
  payload:
    text: const id = request.id; return id;
    label:
      kind: code
      padding: 16
`);

    const laidOut = await layoutFlowSpec(codeSpec);
    const payload = laidOut.skeleton.elements.find((element: any) => element.id === laidOut.added.payload) as any;

    expect(payload.width).toBe(300);
    expect(payload.height).toBe(130);
    expect(payload.label.kind).toBe("code");
    expect(payload.label.padding).toBe(16);
  });
});
