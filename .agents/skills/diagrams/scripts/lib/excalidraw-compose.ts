import { writeFile } from "node:fs/promises";
import { runInBrowser, ScriptError } from "../mermaid-to-excalidraw.ts";
import type { ExcalidrawScene } from "./excalidraw-scene.ts";
import type { RenderOptions } from "./excalidraw-render.ts";
import {
  comparePublishedScene,
  extractSceneSemantics,
  prepareGeneratedScene,
  stripSceneSemantics,
  SceneQualityError,
} from "./excalidraw-quality.ts";
import {
  applyReusableStyles,
  type ExcalidrawPaletteName,
  type ReusableElementStyle,
} from "./excalidraw-styles.ts";
import { compileNativeSegmentLocks, type RoutingPolicy } from "./excalidraw-routing.ts";
import { layoutSkeletonElements, parseLayoutControl, type LayoutControl } from "./excalidraw-layout.ts";
import { normalizeBoundConnectorSkeletons } from "./excalidraw-native.ts";
import { materializeImageSources } from "./excalidraw-images.ts";

export type SkeletonScene = {
  elements: unknown[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
  style?: { palette?: ExcalidrawPaletteName };
  styles?: Record<string, ReusableElementStyle>;
  layout?: LayoutControl;
  baseDir?: string;
};

export type ComposeOptions = RenderOptions & {
  out?: string;
};

export const parseSkeletonScene = (input: unknown, options: { baseDir?: string } = {}): SkeletonScene => {
  if (Array.isArray(input)) {
    return { elements: input, appState: {}, files: {}, style: {}, styles: {}, layout: {}, baseDir: options.baseDir };
  }
  if (!input || typeof input !== "object" || !Array.isArray((input as Record<string, unknown>).elements)) {
    throw new ScriptError(
      "Compose input must be a JSON element array or an object with an elements array.",
      "args",
    );
  }
  const value = input as Record<string, unknown>;
  const style = objectValue(value.style, "style");
  if (style.palette !== undefined && !["soft", "jewel", "mono"].includes(String(style.palette))) {
    throw new ScriptError('Compose style.palette must be "soft", "jewel", or "mono".', "args");
  }
  return {
    elements: value.elements as unknown[],
    appState: objectValue(value.appState, "appState"),
    files: objectValue(value.files, "files"),
    style: style as SkeletonScene["style"],
    styles: objectValue(value.styles, "styles") as Record<string, ReusableElementStyle>,
    layout: parseLayoutControl(value.layout),
    baseDir: options.baseDir,
  };
};

export const composeSkeletonScene = async (input: SkeletonScene, options: ComposeOptions = {}) => {
  const padding = options.padding ?? 16;
  const scale = options.scale ?? 2;
  const result = await runInBrowser(async (page) => {
    const scene = await materializeSkeletonSceneInPage(page, input);
    const exportState = {
      ...scene.appState,
      exportBackground: options.background !== "transparent",
      viewBackgroundColor:
        options.background === "transparent"
          ? "transparent"
          : options.background ?? scene.appState.viewBackgroundColor ?? "#ffffff",
      exportWithDarkMode: Boolean(options.dark),
    };
    const svg = options.svg
      ? await page.evaluate(
          (els: unknown[], files: Record<string, unknown>, state: Record<string, unknown>, pad: number) =>
            (window as unknown as { __exportSvg: Window["__exportSvg"] }).__exportSvg(els, files, state, pad),
          scene.elements,
          scene.files ?? {},
          exportState,
          padding,
        )
      : undefined;
    const png = options.png
      ? await page.evaluate(
          (
            els: unknown[],
            files: Record<string, unknown>,
            state: Record<string, unknown>,
            pad: number,
            pngScale: number,
          ) => (window as unknown as { __exportPng: Window["__exportPng"] }).__exportPng(els, files, state, pad, pngScale),
          scene.elements,
          scene.files ?? {},
          exportState,
          padding,
          scale,
        )
      : undefined;
    return { scene, svg, png };
  });

  const wrote: { kind: "excalidraw" | "svg" | "png"; path: string }[] = [];
  if (options.out) {
    await writeFile(options.out, `${JSON.stringify(result.scene, null, 2)}\n`);
    wrote.push({ kind: "excalidraw", path: options.out });
  }
  if (options.svg && result.svg) {
    await writeFile(options.svg, result.svg);
    wrote.push({ kind: "svg", path: options.svg });
  }
  if (options.png && result.png) {
    await writeFile(options.png, Buffer.from(result.png, "base64"));
    wrote.push({ kind: "png", path: options.png });
  }
  return { scene: result.scene, wrote };
};

export const materializeSkeletonSceneInPage = async (
  page: any,
  input: SkeletonScene,
  options: { prepare?: boolean } = {},
): Promise<ExcalidrawScene> => {
  const sourced = await materializeImageSources(page, input.elements, input.files, input.baseDir);
  const styledElements = applyReusableStyles(sourced.elements, input.style?.palette ?? "soft", input.styles ?? {});
  const laidOutElements = await layoutSkeletonElements(styledElements, input.layout ?? {});
  const semantics = extractSceneSemantics(laidOutElements);
  semantics.routingPolicy = input.layout as RoutingPolicy;
  const cleanElements = normalizeBoundConnectorSkeletons(stripSceneSemantics(laidOutElements));
  const orderedSkeletons = [
    ...cleanElements.filter(isCanvasBackgroundSkeleton),
    ...cleanElements.filter((element) => !isCanvasBackgroundSkeleton(element) && isFrameSkeleton(element)),
    ...cleanElements.filter((element) => !isCanvasBackgroundSkeleton(element) && !isFrameSkeleton(element)),
  ];
  const elements = (await page.evaluate(
    (skeletons: unknown[]) =>
      (window as unknown as { __convertSkeletons: Window["__convertSkeletons"] }).__convertSkeletons(skeletons),
    orderedSkeletons,
  )) as Record<string, unknown>[];
  const scene: ExcalidrawScene = {
    type: "excalidraw",
    version: 2,
    source: "diagrams-skill",
    appState: {
      viewBackgroundColor: "#ffffff",
      lockedMultiSelections: {},
      ...input.appState,
    },
    elements: elements as ExcalidrawScene["elements"],
    files: sourced.files,
  };
  if (options.prepare === false) {
    return scene;
  }
  const prepared = prepareGeneratedScene(scene, {
    semantics,
    strict: true,
  }).scene;
  return restoreAndValidateSceneInPage(page, prepared);
};

export const restoreAndValidateSceneInPage = async (page: any, prepared: ExcalidrawScene) => {
  const restored = await page.evaluate(
    (value: Record<string, unknown>) =>
      (window as unknown as { __restoreScene: Window["__restoreScene"] }).__restoreScene(value),
    prepared,
  ) as Pick<ExcalidrawScene, "elements" | "appState" | "files">;
  const restoredScene: ExcalidrawScene = {
    ...prepared,
    elements: restored.elements,
    appState: restored.appState,
    files: restored.files,
  };
  const comparison = comparePublishedScene(prepared, restoredScene);
  if (!comparison.ok) {
    throw new SceneQualityError(comparison.diagnostics);
  }
  const locks = compileNativeSegmentLocks(restoredScene);
  if (locks.diagnostics.length > 0) {
    throw new SceneQualityError(locks.diagnostics);
  }
  if (locks.fixes.length === 0) {
    return restoredScene;
  }
  const locked = await page.evaluate(
    (value: Record<string, unknown>) =>
      (window as unknown as { __restoreScene: Window["__restoreScene"] }).__restoreScene(value),
    restoredScene,
  ) as Pick<ExcalidrawScene, "elements" | "appState" | "files">;
  const lockedScene: ExcalidrawScene = {
    ...restoredScene,
    elements: locked.elements,
    appState: locked.appState,
    files: locked.files,
  };
  const lockedComparison = comparePublishedScene(restoredScene, lockedScene);
  if (!lockedComparison.ok) {
    throw new SceneQualityError(lockedComparison.diagnostics);
  }
  return lockedScene;
};

const isFrameSkeleton = (element: unknown) => {
  if (!element || typeof element !== "object") {
    return false;
  }
  const type = (element as Record<string, unknown>).type;
  return type === "frame" || type === "magicframe";
};

const isCanvasBackgroundSkeleton = (element: unknown) =>
  Boolean(element && typeof element === "object"
    && (element as Record<string, any>).customData?.diagramsSkill?.role === "canvas-background");

const objectValue = (value: unknown, field: string) => {
  if (value === undefined) {
    return {};
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ScriptError(`Compose ${field} must be a JSON object.`, "args");
  }
  return value as Record<string, unknown>;
};
