import { writeFile } from "node:fs/promises";
import { runInBrowser } from "../mermaid-to-excalidraw.ts";
import type { ExcalidrawScene } from "./excalidraw-scene.ts";

export type RenderOptions = {
  svg?: string;
  png?: string;
  scale?: number;
  padding?: number;
  background?: string;
  dark?: boolean;
  writeMode?: "overwrite" | "exclusive";
};

// Exports any combination of SVG/PNG from a scene in a single browser session,
// mirroring the appState the local `excalidraw render` path uses so output is
// identical regardless of where the scene came from.
export const renderSceneOutputs = async (scene: ExcalidrawScene, options: RenderOptions) => {
  const padding = options.padding ?? 16;
  const scale = options.scale ?? 2;
  const appState = {
    exportBackground: options.background !== "transparent",
    viewBackgroundColor:
      options.background === "transparent"
        ? "transparent"
        : options.background ?? scene.appState?.viewBackgroundColor ?? "#ffffff",
    exportWithDarkMode: Boolean(options.dark),
  };
  const elements = renderableElements(scene);
  return runInBrowser(async (page) => {
    const wrote: { kind: "svg" | "png"; path: string }[] = [];
    if (options.svg) {
      const svg = (await page.evaluate(
        (elements: unknown[], files: Record<string, unknown>, state: Record<string, unknown>, pad: number) =>
          (window as unknown as { __exportSvg: Window["__exportSvg"] }).__exportSvg(elements, files, state, pad),
        elements,
        scene.files ?? {},
        appState,
        padding,
      )) as string;
      await writeFile(options.svg, svg, { flag: options.writeMode === "exclusive" ? "wx" : "w" });
      wrote.push({ kind: "svg", path: options.svg });
    }
    if (options.png) {
      const png = (await page.evaluate(
        (
          elements: unknown[],
          files: Record<string, unknown>,
          state: Record<string, unknown>,
          pad: number,
          pngScale: number,
        ) =>
          (window as unknown as { __exportPng: Window["__exportPng"] }).__exportPng(elements, files, state, pad, pngScale),
        elements,
        scene.files ?? {},
        appState,
        padding,
        scale,
      )) as string;
      await writeFile(options.png, Buffer.from(png, "base64"), { flag: options.writeMode === "exclusive" ? "wx" : "w" });
      wrote.push({ kind: "png", path: options.png });
    }
    return wrote;
  });
};

export const renderScenePng = async (
  scene: ExcalidrawScene,
  out: string,
  options: { scale?: number; padding?: number; background?: string; dark?: boolean } = {},
) => {
  const elements = renderableElements(scene);
  const png = (await runInBrowser(async (page) =>
    page.evaluate(
      (elements: unknown[], files: Record<string, unknown>, appState: Record<string, unknown>, padding: number, scale: number) =>
        (window as unknown as { __exportPng: Window["__exportPng"] }).__exportPng(elements, files, appState, padding, scale),
      elements,
      scene.files ?? {},
      {
        exportBackground: options.background !== "transparent",
        viewBackgroundColor: options.background ?? scene.appState?.viewBackgroundColor ?? "#ffffff",
        exportWithDarkMode: Boolean(options.dark),
      },
      options.padding ?? 16,
      options.scale ?? 2,
    ),
  )) as string;
  await writeFile(out, Buffer.from(png, "base64"));
  return { out, bytes: Buffer.byteLength(png, "base64") };
};

export const renderableElements = (scene: ExcalidrawScene) => scene.elements.filter((element) => !element.isDeleted);
