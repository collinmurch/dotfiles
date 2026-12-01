import { describe, expect, test } from "bun:test";
import {
  applyNativeConnectorBindings,
  nativeBindingFocus,
  nativeBoundTextHostLength,
  nativeBoundTextPosition,
  nativeElementFingerprint,
  normalizeBoundConnectorSkeletons,
} from "./excalidraw-native.ts";
import type { ExcalidrawElement } from "./excalidraw-scene.ts";

const box = (id: string, x: number, y: number) => ({ id, type: "rectangle", x, y, width: 100, height: 80 }) as ExcalidrawElement;

describe("Excalidraw 0.18 native adapter", () => {
  test("compiles a bound line skeleton into a headless arrow", () => {
    const [connector] = normalizeBoundConnectorSkeletons([{
      id: "edge",
      type: "line",
      start: { id: "a" },
      end: { id: "b" },
    }]) as Record<string, unknown>[];

    expect(connector).toMatchObject({ type: "arrow", startArrowhead: null, endArrowhead: null });
  });

  test("leaves an unbound drawing line unchanged", () => {
    const input = { id: "line", type: "line", points: [[0, 0], [100, 0]] };

    expect(normalizeBoundConnectorSkeletons([input])).toEqual([input]);
  });

  test("regular arrows use native focus and gap without elbow-only fields", () => {
    const start = box("a", 0, 0);
    const end = box("b", 300, 0);
    const arrow = {
      id: "edge",
      type: "arrow",
      x: 100,
      y: 60,
      width: 200,
      height: 0,
      points: [[0, 0], [200, -20]],
      startBinding: { elementId: "a", fixedPoint: [1, 0.75], mode: "inside" },
      endBinding: { elementId: "b", fixedPoint: [0, 0.5], mode: "inside" },
      elbowed: false,
    } as ExcalidrawElement;

    applyNativeConnectorBindings(arrow, { start, end });

    expect(arrow.startBinding.fixedPoint).toBeUndefined();
    expect(arrow.startBinding.mode).toBeUndefined();
    expect(arrow.startBinding.gap).toBe(1);
    expect(Number.isFinite(arrow.startBinding.focus)).toBe(true);
  });

  test("offset ports produce nonzero native focus", () => {
    expect(Math.abs(nativeBindingFocus(box("a", 0, 0), { x: 300, y: 40 }, { x: 100, y: 60 }))).toBeGreaterThan(0);
  });

  test("elbow arrows retain native fixed points", () => {
    const start = box("a", 0, 0);
    const end = box("b", 300, 0);
    const arrow = {
      id: "edge",
      type: "arrow",
      x: 100,
      y: 40,
      width: 200,
      height: 0,
      points: [[0, 0], [200, 0]],
      startBinding: { elementId: "a" },
      endBinding: { elementId: "b" },
      elbowed: true,
    } as ExcalidrawElement;

    applyNativeConnectorBindings(arrow, { start, end });

    expect(arrow.startBinding).toMatchObject({ fixedPoint: [1, 0.5], mode: "inside", focus: 0, gap: 0 });
    expect(arrow.endBinding).toMatchObject({ fixedPoint: [0, 0.5], mode: "inside", focus: 0, gap: 0 });
  });

  test("bound text uses the native middle segment", () => {
    const owner = {
      id: "edge",
      type: "arrow",
      x: 0,
      y: 0,
      points: [[0, 0], [20, 0], [20, 100], [220, 100]],
    } as ExcalidrawElement;
    const label = { id: "label", type: "text", x: 0, y: 0, width: 40, height: 20 } as ExcalidrawElement;

    expect(nativeBoundTextHostLength(owner)).toBe(100);
    expect(nativeBoundTextPosition(owner, label)).toEqual({ x: 0, y: 40 });
  });

  test("semantic fingerprints detect binding changes", () => {
    const left = { id: "edge", type: "arrow", startBinding: { elementId: "a", focus: 0, gap: 1 } } as ExcalidrawElement;
    const right = structuredClone(left);
    right.startBinding.focus = 0.5;

    expect(nativeElementFingerprint(left)).not.toEqual(nativeElementFingerprint(right));
  });

  test("semantic fingerprints ignore reverse-binding array order", () => {
    const left = box("a", 0, 0);
    const right = structuredClone(left);
    left.boundElements = [{ type: "text", id: "label" }, { type: "arrow", id: "edge" }];
    right.boundElements = [{ type: "arrow", id: "edge" }, { type: "text", id: "label" }];

    expect(nativeElementFingerprint(left)).toEqual(nativeElementFingerprint(right));
  });
});
