import { describe, expect, test } from "bun:test";
import { renderableElements } from "./excalidraw-render.ts";
import type { ExcalidrawScene } from "./excalidraw-scene.ts";

describe("Excalidraw rendering", () => {
  test("excludes persisted deletion tombstones", () => {
    const scene = {
      type: "excalidraw",
      version: 2,
      source: "test",
      appState: {},
      files: {},
      elements: [
        { id: "visible", type: "rectangle", isDeleted: false },
        { id: "deleted", type: "rectangle", isDeleted: true },
      ],
    } as ExcalidrawScene;

    expect(renderableElements(scene).map((element) => element.id)).toEqual(["visible"]);
  });
});
