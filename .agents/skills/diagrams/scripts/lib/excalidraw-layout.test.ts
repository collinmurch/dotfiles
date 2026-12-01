import { describe, expect, test } from "bun:test";
import { layoutSkeletonElements, parseLayoutControl } from "./excalidraw-layout.ts";

const node = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({
  id,
  type: "rectangle",
  x,
  y,
  width: 120,
  height: 60,
  ...extra,
});

const edge = (id: string, start: string, end: string) => ({
  id,
  type: "arrow",
  start: { id: start },
  end: { id: end },
});

describe("compose layout policy", () => {
  test("preserve mode returns coordinates unchanged", async () => {
    const elements = [node("a", 10, 20), node("b", 10, 20), edge("e", "a", "b")];

    expect(await layoutSkeletonElements(elements, { mode: "preserve" })).toEqual(elements);
  });

  test("assist mode returns coordinates unchanged", async () => {
    const elements = [node("a", 10, 20), node("b", 10, 20), edge("e", "a", "b")];

    expect(await layoutSkeletonElements(elements, { mode: "assist" })).toEqual(elements);
  });

  test("auto mode separates overlapping graph nodes", async () => {
    const output = await layoutSkeletonElements([
      node("a", 10, 20),
      node("b", 10, 20),
      edge("e", "a", "b"),
    ], parseLayoutControl({ mode: "auto" })) as Record<string, any>[];
    const a = output.find((element) => element.id === "a")!;
    const b = output.find((element) => element.id === "b")!;

    expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
  });

  test("auto mode preserves pinned node coordinates exactly", async () => {
    const output = await layoutSkeletonElements([
      node("a", 400, 300),
      node("b", 400, 300),
      edge("e", "a", "b"),
    ], parseLayoutControl({ mode: "auto", pinned: ["a"] })) as Record<string, any>[];
    const a = output.find((element) => element.id === "a")!;

    expect({ x: a.x, y: a.y }).toEqual({ x: 400, y: 300 });
  });

  test("auto mode keeps independent frame groups separate", async () => {
    const output = await layoutSkeletonElements([
      { id: "frame-a", type: "frame", x: 0, y: 0, width: 300, height: 200, children: ["a1", "a2"] },
      node("a1", 20, 40, { frameId: "frame-a" }),
      node("a2", 20, 40, { frameId: "frame-a" }),
      { id: "frame-b", type: "frame", x: 500, y: 0, width: 300, height: 200, children: ["b1", "b2"] },
      node("b1", 520, 40, { frameId: "frame-b" }),
      node("b2", 520, 40, { frameId: "frame-b" }),
      edge("ea", "a1", "a2"),
      edge("eb", "b1", "b2"),
    ], parseLayoutControl({ mode: "auto" })) as Record<string, any>[];

    expect(output.find((element) => element.id === "a1")!.x).toBeLessThan(500);
    expect(output.find((element) => element.id === "b1")!.x).toBeGreaterThan(500);
  });

  test("auto mode grows a frame to contain laid-out children", async () => {
    const output = await layoutSkeletonElements([
      { id: "frame", type: "frame", x: 0, y: 0, width: 100, height: 100, children: ["a", "b"] },
      node("a", 20, 40, { frameId: "frame" }),
      node("b", 20, 40, { frameId: "frame" }),
      edge("e", "a", "b"),
    ], parseLayoutControl({ mode: "auto" })) as Record<string, any>[];
    const frame = output.find((element) => element.id === "frame")!;
    const children = output.filter((element) => element.frameId === "frame");

    expect(Math.max(...children.map((element) => element.x + element.width))).toBeLessThan(frame.x + frame.width);
    expect(Math.max(...children.map((element) => element.y + element.height))).toBeLessThan(frame.y + frame.height);
  });

  test("auto mode treats locked nodes as implicitly pinned", async () => {
    const output = await layoutSkeletonElements([
      node("a", 400, 300, { locked: true }),
      node("b", 400, 300),
      edge("e", "a", "b"),
    ], parseLayoutControl({ mode: "auto" })) as Record<string, any>[];

    expect(output.find((element) => element.id === "a")).toMatchObject({ x: 400, y: 300 });
  });

  test("auto mode moves grouped decorations as one unit", async () => {
    const output = await layoutSkeletonElements([
      node("a", 0, 0, { groupIds: ["card"] }),
      { id: "caption", type: "text", x: 20, y: 20, width: 60, height: 20, groupIds: ["card"] },
      node("b", 0, 0),
      edge("e", "a", "b"),
    ], parseLayoutControl({ mode: "auto" })) as Record<string, any>[];
    const a = output.find((element) => element.id === "a")!;
    const caption = output.find((element) => element.id === "caption")!;

    expect(caption.x - a.x).toBe(20);
    expect(caption.y - a.y).toBe(20);
  });

  test("auto mode grows an unlocked frame left and up around pinned children", async () => {
    const output = await layoutSkeletonElements([
      { id: "frame", type: "frame", x: 100, y: 100, width: 300, height: 200, children: ["a", "b"] },
      node("a", -500, -400, { frameId: "frame" }),
      node("b", 150, 150, { frameId: "frame" }),
      edge("e", "a", "b"),
    ], parseLayoutControl({ mode: "auto", pinned: ["a"] })) as Record<string, any>[];
    const frame = output.find((element) => element.id === "frame")!;

    expect(frame.x).toBeLessThanOrEqual(-532);
    expect(frame.y).toBeLessThanOrEqual(-432);
  });

  test("auto mode rejects content outside a locked frame", async () => {
    await expect(layoutSkeletonElements([
      { id: "frame", type: "frame", x: 100, y: 100, width: 300, height: 200, locked: true, children: ["a", "b"] },
      node("a", -500, -400, { frameId: "frame" }),
      node("b", 150, 150, { frameId: "frame" }),
      edge("e", "a", "b"),
    ], parseLayoutControl({ mode: "auto" }))).rejects.toThrow(/does not contain/);
  });

  test("auto mode routes root layout units around unrelated frames", async () => {
    const output = await layoutSkeletonElements([
      { id: "frame", type: "frame", x: 0, y: 0, width: 500, height: 400 },
      node("a", 20, 40),
      node("b", 20, 40),
      edge("e", "a", "b"),
    ], parseLayoutControl({ mode: "auto" })) as Record<string, any>[];
    const frame = output.find((element) => element.id === "frame")!;

    for (const element of output.filter((candidate) => candidate.id === "a" || candidate.id === "b")) {
      expect(element.x >= frame.x + frame.width || element.y >= frame.y + frame.height).toBe(true);
    }
  });

  test("auto mode rejects overlapping pinned units", async () => {
    await expect(layoutSkeletonElements([
      node("a", 10, 20),
      node("b", 10, 20),
      edge("e", "a", "b"),
    ], parseLayoutControl({ mode: "auto", pinned: ["a", "b"] }))).rejects.toThrow(/overlap/);
  });

  test("rejects invalid layout modes", () => {
    expect(() => parseLayoutControl({ mode: "replace" })).toThrow(/layout.mode/);
  });

  test("rejects invalid pinned ids", () => {
    expect(() => parseLayoutControl({ mode: "auto", pinned: [""] })).toThrow(/layout.pinned/);
  });
});
