#!/usr/bin/env bun
import { readFile, writeFile } from "node:fs/promises";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildExcalifontCss } from "./lib/excalifont.ts";
import { hashString, sanitizeId } from "./lib/ids.ts";
import { lintScene, prepareGeneratedScene, SceneQualityError } from "./lib/excalidraw-quality.ts";
import type { ExcalidrawScene } from "./lib/excalidraw-scene.ts";

type OutputKind = "excalidraw" | "svg" | "png";

type Args = {
  input?: string;
  out?: string;
  svg?: string;
  png?: string;
  fontSize: number;
  scale: number;
  padding: number;
  nodePadding: number;
  background: string;
  dark: boolean;
  maxEdges?: number;
  maxTextSize?: number;
  roughness?: number;
  strokeWidth?: number;
  opacity?: number;
  palette?: MermaidPalette;
  native: boolean;
  pretty: boolean;
  config?: string;
  mermaidConfig?: Record<string, unknown>;
};

type MermaidPalette = "light" | "dark";
type MutableElement = Record<string, any>;

type ScenePayload = {
  type: "excalidraw";
  version: 2;
  source: string;
  appState: {
    viewBackgroundColor: string;
    lockedMultiSelections: Record<string, boolean>;
  };
  elements: unknown[];
  files: Record<string, unknown>;
};

const DEFAULT_FONT_SIZE = 20;
const DEFAULT_SCALE = 2;
const DEFAULT_PADDING = 16;
const DEFAULT_NODE_PADDING = 40;
const DEFAULT_MERMAID_FONT_FAMILY =
  'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
// The `source` field stamped on every scene this skill writes; lets the elements
// be recognized as skill-generated when re-imported.
const SKILL_SOURCE = "diagrams-skill";

class ScriptError extends Error {
  constructor(message: string, readonly stage: string, readonly detail?: unknown) {
    super(message);
  }
}

const usage = `Convert a Mermaid diagram to Excalidraw.

Usage: diagrams mermaid excalidraw <input.mmd> [outputs...] [options]
       <input> may be a .mmd file, an .excalidraw scene to re-render, or - for stdin.
       With no output flag, writes <input>.excalidraw next to the input.

Outputs:
  --out <path>          write an importable .excalidraw scene (canonical)
  --excalidraw <path>   alias for --out
  --svg <path>          SVG
  --png <path>          PNG

Options:
  --scale <n>           PNG pixel scale (default ${DEFAULT_SCALE})
  --background <color>  background color, or "transparent" (default #ffffff)
  --dark                export in dark mode
  --font-size <n>       diagram font size (default ${DEFAULT_FONT_SIZE})
  --node-padding <n>    node padding (default ${DEFAULT_NODE_PADDING}); raise it if a label wraps in a diamond
  --padding <n>         export margin (default ${DEFAULT_PADDING})
  --roughness <n>       Excalidraw roughness
  --stroke-width <n>    Excalidraw stroke width
  --opacity <n>         Excalidraw opacity, 0-100
  --palette <light|dark> Mermaid styling palette for labels, arrows, fills
  --native              use native editable flowchart conversion instead of image fallback
  --config <json|path>  extra Mermaid config JSON or path to JSON
  --max-edges <n>       Mermaid edge limit
  --max-text-size <n>   Mermaid text-size limit
  --pretty              pretty-print the JSON summary
  -h, --help            show this help`;

export const parseArgs = (argv: string[]): Args => {
  const args: Args = {
    fontSize: DEFAULT_FONT_SIZE,
    scale: DEFAULT_SCALE,
    padding: DEFAULT_PADDING,
    nodePadding: DEFAULT_NODE_PADDING,
    background: "#ffffff",
    dark: false,
    native: false,
    pretty: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) {
        throw new ScriptError(`Missing value for ${arg}`, "args");
      }
      return value;
    };

    switch (arg) {
      case "--out":
      case "--excalidraw": {
        const value = next();
        if (args.out !== undefined) {
          throw new ScriptError("Pass only one of --out or --excalidraw; they are aliases.", "args");
        }
        args.out = value;
        break;
      }
      case "--svg":
        args.svg = next();
        break;
      case "--png":
        args.png = next();
        break;
      case "--scale":
        args.scale = parsePositiveNumber(next(), "--scale");
        break;
      case "--background":
        args.background = next();
        break;
      case "--dark":
        args.dark = true;
        break;
      case "--padding":
        args.padding = parsePositiveNumber(next(), "--padding");
        break;
      case "--node-padding":
        args.nodePadding = parsePositiveNumber(next(), "--node-padding");
        break;
      case "--font-size":
        args.fontSize = parsePositiveNumber(next(), "--font-size");
        break;
      case "--roughness":
        args.roughness = parseNonNegativeNumber(next(), "--roughness");
        break;
      case "--stroke-width":
        args.strokeWidth = parsePositiveNumber(next(), "--stroke-width");
        break;
      case "--opacity":
        args.opacity = parseRangeNumber(next(), "--opacity", 0, 100);
        break;
      case "--palette":
        args.palette = parseMermaidPalette(next(), "--palette");
        break;
      case "--items":
        args.palette = parseMermaidPalette(next(), "--items");
        break;
      case "--native":
        args.native = true;
        break;
      case "--pretty":
        args.pretty = true;
        break;
      case "--config":
        args.config = next();
        break;
      case "--max-edges":
        args.maxEdges = parsePositiveNumber(next(), "--max-edges");
        break;
      case "--max-text-size":
        args.maxTextSize = parsePositiveNumber(next(), "--max-text-size");
        break;
      case "--help":
      case "-h":
        console.log(usage);
        process.exit(0);
      default:
        if (arg.startsWith("-") && arg !== "-") {
          throw new ScriptError(`Unknown argument: ${arg}`, "args");
        }
        // A bare value is the input path (positional form).
        if (args.input !== undefined) {
          throw new ScriptError(`Unexpected argument: ${arg}`, "args");
        }
        args.input = arg;
    }
  }

  if (!args.input) {
    throw new ScriptError("Missing input. Pass a Mermaid file, or - for stdin.", "args");
  }

  return args;
};

const parsePositiveNumber = (value: string, flag: string) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ScriptError(`${flag} must be a positive number. Received "${value}".`, "args");
  }
  return parsed;
};

const parseNonNegativeNumber = (value: string, flag: string) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new ScriptError(`${flag} must be a non-negative number. Received "${value}".`, "args");
  }
  return parsed;
};

const parseRangeNumber = (value: string, flag: string, min: number, max: number) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new ScriptError(`${flag} must be a number from ${min} to ${max}. Received "${value}".`, "args");
  }
  return parsed;
};

const parseMermaidPalette = (value: string, flag: string): MermaidPalette => {
  if (value === "light" || value === "dark") {
    return value;
  }
  throw new ScriptError(`${flag} must be "light" or "dark". Received "${value}".`, "args");
};

const readInput = async (input: string) => {
  if (input === "-") {
    return await new Response(Bun.stdin.stream()).text();
  }
  return await readFile(input, "utf8");
};

const readConfig = async (value?: string) => {
  if (!value) {
    return undefined;
  }
  const text = value.trimStart().startsWith("{") ? value : await readFile(value, "utf8");
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ScriptError("--config must resolve to a JSON object.", "args");
  }
  return parsed as Record<string, unknown>;
};

const MERMAID_PALETTE_THEME_VARIABLES: Record<MermaidPalette, Record<string, string>> = {
  light: {
    primaryColor: "#e8f1ff",
    primaryBorderColor: "#2563eb",
    primaryTextColor: "#172033",
    secondaryColor: "#f7f3e8",
    secondaryBorderColor: "#b7791f",
    secondaryTextColor: "#172033",
    tertiaryColor: "#ecfdf3",
    tertiaryBorderColor: "#15803d",
    tertiaryTextColor: "#172033",
    mainBkg: "#ffffff",
    textColor: "#172033",
    nodeTextColor: "#172033",
    lineColor: "#526071",
    arrowheadColor: "#526071",
    clusterBkg: "#f8fafc",
    clusterBorder: "#94a3b8",
    labelTextColor: "#172033",
  },
  dark: {
    primaryColor: "#263449",
    primaryBorderColor: "#60a5fa",
    primaryTextColor: "#f9fafb",
    secondaryColor: "#3b2f1e",
    secondaryBorderColor: "#fbbf24",
    secondaryTextColor: "#f9fafb",
    tertiaryColor: "#18352b",
    tertiaryBorderColor: "#34d399",
    tertiaryTextColor: "#f9fafb",
    mainBkg: "#1f2937",
    textColor: "#f9fafb",
    nodeTextColor: "#f9fafb",
    lineColor: "#d1d5db",
    arrowheadColor: "#d1d5db",
    clusterBkg: "#111827",
    clusterBorder: "#6b7280",
    labelTextColor: "#f9fafb",
  },
};

const mermaidPaletteConfig = (palette?: MermaidPalette): Record<string, unknown> =>
  palette
    ? {
        themeVariables: MERMAID_PALETTE_THEME_VARIABLES[palette],
      }
    : {};

const mermaidPaletteThemeConfig = (palette?: MermaidPalette): Record<string, unknown> | undefined =>
  palette ? { theme: "base" } : undefined;

const mermaidFontConfig = (): Record<string, unknown> => ({
  fontFamily: DEFAULT_MERMAID_FONT_FAMILY,
});

const mergeMermaidConfigs = (...configs: Array<Record<string, unknown> | undefined>) => {
  const merged: Record<string, unknown> = {};
  for (const config of configs) {
    if (!config) {
      continue;
    }
    for (const [key, value] of Object.entries(config)) {
      if ((key === "themeVariables" || key === "flowchart") && isPlainObject(value)) {
        const previous: Record<string, unknown> = isPlainObject(merged[key])
          ? merged[key] as Record<string, unknown>
          : {};
        merged[key] = { ...previous, ...(value as Record<string, unknown>) };
        continue;
      }
      merged[key] = value;
    }
  }
  return merged;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

// Recognizes input that is already an Excalidraw scene (an .excalidraw file) or
// clipboard JSON, so it can be re-rendered without re-running Mermaid. Returns a
// scene payload, or null when the input is Mermaid source.
const parseSceneInput = (text: string): ScenePayload | null => {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("{")) {
    return null;
  }
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.elements)) {
    return null;
  }
  if (data.type === "excalidraw") {
    return assembleScene(data.elements, normalizeFiles(data.files));
  }
  if (data.type === "excalidraw/clipboard") {
    return assembleScene(data.elements, normalizeFiles(data.files));
  }
  return null;
};

const conversionConfig = (args: Args) =>
  mergeMermaidConfigs(
    {
      htmlLabels: false,
      flowchart: { htmlLabels: false, padding: args.nodePadding },
      themeVariables: { fontSize: `${args.fontSize}px`, fontFamily: '"Excalifont", sans-serif' },
      ...(args.maxEdges ? { maxEdges: args.maxEdges } : {}),
      ...(args.maxTextSize ? { maxTextSize: args.maxTextSize } : {}),
    },
    mermaidPaletteThemeConfig(args.palette),
    mermaidPaletteConfig(args.palette),
    args.mermaidConfig,
  );

const imageFallbackConfig = (args: Args) =>
  mergeMermaidConfigs(
    { startOnLoad: false, securityLevel: "loose" },
    mermaidFontConfig(),
    mermaidPaletteThemeConfig(args.palette),
    mermaidPaletteConfig(args.palette),
    args.mermaidConfig,
  );

const assembleScene = (elements: unknown[], files: Record<string, unknown>): ScenePayload => ({
  type: "excalidraw",
  version: 2,
  source: SKILL_SOURCE,
  appState: { viewBackgroundColor: "#ffffff", lockedMultiSelections: {} },
  elements,
  files,
});

// The appState Excalidraw's exporters read for background and theme.
const exportAppState = (args: Args) => ({
  exportBackground: args.background !== "transparent",
  viewBackgroundColor: args.background === "transparent" ? "transparent" : args.background,
  exportWithDarkMode: args.dark,
});

type Rendered = { scene: ScenePayload; svg?: string; png?: string };

// Converts (or loads) the diagram and renders any requested images, all in a
// single browser session. The browser is opened only when needed: a Mermaid
// source always needs it (real text metrics), and rendering an SVG/PNG always
// needs it; a ready scene with no rendering is returned without launching one.
const produce = async (args: Args): Promise<Rendered> => {
  const inputText = await readInput(args.input as string);
  const sceneInput = parseSceneInput(inputText);
  const wantRender = Boolean(args.svg || args.png);

  if (sceneInput && !wantRender) {
    return { scene: sceneInput };
  }

  return runInBrowser(async (page) => {
    let scene: ScenePayload;
    if (sceneInput) {
      scene = sceneInput;
    } else {
      const config = conversionConfig(args);
      if (shouldUseImageFallback(inputText, args)) {
        scene = await mermaidImageScene(page, inputText, imageFallbackConfig(args), args);
      } else {
        const raw = await convertInPage(page, inputText, config);
        if (!Array.isArray(raw.elements) || raw.elements.length === 0) {
          throw new ScriptError("Mermaid conversion produced no Excalidraw elements.", "convert", raw);
        }
        scene = assembleScene(
          normalizeElements(raw.elements as MutableElement[], args, diagramTypeLabel(inputText).toLowerCase()),
          withFileTimestamps(raw.files ?? {}),
        );
      }
      scene = prepareGeneratedScene(scene as unknown as ExcalidrawScene, {
        strict: true,
      }).scene as unknown as ScenePayload;
    }

    const result: Rendered = { scene };
    if (wantRender) {
      const appState = exportAppState(args);
      if (args.svg) {
        result.svg = await page.evaluate(
          (els: unknown[], files: Record<string, unknown>, app: Record<string, unknown>, pad: number) =>
            (window as unknown as { __exportSvg: Window["__exportSvg"] }).__exportSvg(els, files, app, pad),
          scene.elements as unknown[],
          scene.files,
          appState,
          args.padding,
        );
      }
      if (args.png) {
        result.png = await page.evaluate(
          (els: unknown[], files: Record<string, unknown>, app: Record<string, unknown>, pad: number, scale: number) =>
            (window as unknown as { __exportPng: Window["__exportPng"] }).__exportPng(els, files, app, pad, scale),
          scene.elements as unknown[],
          scene.files,
          appState,
          args.padding,
          args.scale,
        );
      }
    }
    return result;
  });
};

export const shouldUseImageFallback = (source: string, args: Pick<Args, "native">) => {
  const type = diagramTypeLabel(source).toLowerCase();
  if (type === "sequencediagram") {
    return false;
  }
  if (args.native && /^(flowchart|graph)$/.test(type)) {
    return false;
  }
  return true;
};

const mermaidImageScene = async (
  page: any,
  source: string,
  config: unknown,
  args: Pick<Args, "background" | "opacity" | "roughness" | "scale" | "strokeWidth">,
) => {
  const svg = (await page.evaluate(
    (definition: string, cfg: unknown) =>
      (window as unknown as { __renderMermaid: Window["__renderMermaid"] }).__renderMermaid(definition, cfg),
    source,
    config,
  )) as string;
  const { width, height } = svgDimensions(svg);
  const sizedSvg = sizeSvg(svg, width, height);
  const pngDataUrl = (await page.evaluate(
    async (svgText: string, imageWidth: number, imageHeight: number, scale: number, background: string) => {
      const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("Rendered Mermaid SVG could not be rasterized."));
        image.src = dataUrl;
      });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(imageWidth * scale));
      canvas.height = Math.max(1, Math.ceil(imageHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) {
        throw new Error("Canvas 2D context is unavailable.");
      }
      if (background !== "transparent") {
        context.fillStyle = background;
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.scale(scale, scale);
      context.drawImage(image, 0, 0, imageWidth, imageHeight);
      return canvas.toDataURL("image/png");
    },
    sizedSvg,
    width,
    height,
    args.scale,
    args.background,
  )) as string;
  const fileId = `mermaid_${hashString(source)}`;
  const element: MutableElement = {
    id: `image_${hashString(`${source}:image`)}`,
    type: "image",
    x: 0,
    y: 0,
    width,
    height,
    angle: 0,
    strokeColor: "transparent",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: args.strokeWidth ?? 2,
    strokeStyle: "solid",
    roughness: args.roughness ?? 1,
    opacity: args.opacity ?? 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: 1,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    status: "saved",
    fileId,
    scale: [1, 1],
    crop: null,
    customData: { diagramsSkill: { managed: true, source: "mermaid-to-excalidraw" } },
  };
  const files = withFileTimestamps({
    [fileId]: {
      id: fileId,
      mimeType: "image/png",
      dataURL: pngDataUrl,
    },
  });
  return assembleScene([element], files);
};

const sizeSvg = (svg: string, width: number, height: number) =>
  svg
    .replace(/(<svg[^>]*?)\swidth="[^"]*"/, "$1")
    .replace(/(<svg[^>]*?)\sheight="[^"]*"/, "$1")
    .replace(/<svg/, `<svg width="${width}" height="${height}"`);

const svgDimensions = (svg: string) => {
  const viewBox = svg.match(/viewBox="[\d.+-]+ [\d.+-]+ ([\d.]+) ([\d.]+)"/);
  const width = svg.match(/\swidth="([\d.]+)(?:px)?"/);
  const height = svg.match(/\sheight="([\d.]+)(?:px)?"/);
  return {
    width: Math.round(Number(viewBox?.[1] ?? width?.[1] ?? 1200)),
    height: Math.round(Number(viewBox?.[2] ?? height?.[1] ?? 800)),
  };
};

// Runs the Mermaid conversion in the page and maps failures to a clear stage.
const convertInPage = async (page: any, source: string, config: unknown) => {
  try {
    return (await page.evaluate(
      (definition: string, cfg: unknown) =>
        (window as unknown as { __convertMermaid: (d: string, c: unknown) => Promise<unknown> }).__convertMermaid(
          definition,
          cfg,
        ),
      source,
      config,
    )) as { elements: unknown[]; files: Record<string, unknown> };
  } catch (error) {
    const message = errorMessage(error);
    const kind = diagramTypeLabel(source);
    // A Mermaid parse error means the source itself is invalid; fixing the
    // syntax is the only remedy. Anything else is an internal conversion fault.
    if (/(parse|lexical|syntax) error/i.test(message)) {
      throw new ScriptError(
        `Mermaid could not parse this ${kind || "diagram"} source. Fix the syntax and try again ` +
          `(validate at https://mermaid.live). Parser error: ${message}`,
        "parse",
        error,
      );
    }
    throw new ScriptError(
      `Failed to convert this Mermaid diagram${kind ? ` (${kind})` : ""} to Excalidraw elements: ${message}`,
      "convert",
      error,
    );
  }
};

// Opens a headless browser page with Excalifont and the bundled converter loaded,
// runs the callback, and always tears the browser down. Chromium runs in
// single-process mode because the agent sandbox denies the Mach port check-in
// its multi-process launcher needs.
const runInBrowser = async <T>(fn: (page: any) => Promise<T>): Promise<T> => {
  const skillDir = dirname(dirname(fileURLToPath(import.meta.url)));
  const bundle = await ensureBrowserBundle(skillDir);
  const executablePath = resolveChromeExecutable();
  const { default: puppeteer } = await import("puppeteer-core");
  const userDataDir = mkdtempSync(join(tmpdir(), "diagrams-chrome-"));
  const browser = await puppeteer.launch({
    executablePath,
    headless: "shell",
    userDataDir,
    args: ["--single-process", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
  });
  try {
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error: Error) => pageErrors.push(error.message));
    await page.setContent("<!doctype html><html><body></body></html>");
    // Load Excalifont so Mermaid measures labels in the font Excalidraw renders,
    // then wait until every face is ready before any conversion measures text.
    const fontCss = await excalifontCss(skillDir);
    if (fontCss) {
      await page.addStyleTag({ content: fontCss });
      await page.evaluate(async () => {
        const fonts = (document as unknown as { fonts: FontFaceSet }).fonts;
        await Promise.all([...fonts].map((face) => face.load().catch(() => undefined)));
        await fonts.ready;
      });
    }
    // Inject as a module: the bundled Excalidraw code uses import.meta, which is
    // illegal in a classic script. Module scripts execute asynchronously, so wait
    // for the entry to publish its functions before calling them.
    await page.addScriptTag({ content: bundle, type: "module" });
    try {
      await page.waitForFunction(
        () =>
          typeof (window as unknown as { __convertMermaid?: unknown }).__convertMermaid === "function" &&
          typeof (window as unknown as { __convertSkeletons?: unknown }).__convertSkeletons === "function" &&
          typeof (window as unknown as { __exportSvg?: unknown }).__exportSvg === "function",
        { timeout: 15000 },
      );
    } catch {
      throw new ScriptError(
        `Browser converter failed to initialize.${pageErrors.length ? ` Page error: ${pageErrors[0]}` : ""}`,
        "convert",
      );
    }
    return await fn(page);
  } finally {
    await browser.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
};

// The image-fallback files returned by the converter omit the created /
// lastRetrieved timestamps Excalidraw expects on a file entry. Fill them in
// without disturbing the dataURL.
const withFileTimestamps = (files: Record<string, unknown>) => {
  const now = Date.now();
  const result: Record<string, unknown> = {};
  for (const [fileId, file] of Object.entries(files)) {
    const value = file && typeof file === "object" ? (file as Record<string, unknown>) : {};
    result[fileId] = {
      id: fileId,
      ...value,
      created: typeof value.created === "number" ? value.created : now,
      lastRetrieved: typeof value.lastRetrieved === "number" ? value.lastRetrieved : now,
    };
  }
  return result;
};

const normalizeFiles = (files: unknown) =>
  files && typeof files === "object" ? withFileTimestamps(files as Record<string, unknown>) : {};

// Build Excalifont CSS from the installed package's font assets. Returns ""
// if the font is not found.
const excalifontCss = async (skillDir: string) =>
  (await buildExcalifontCss(join(skillDir, "node_modules", "@excalidraw", "excalidraw"))) ?? "";

const ensureBrowserBundle = async (skillDir: string) => {
  const entry = join(skillDir, "scripts", "browser-entry.ts");
  const inputs = [entry, join(skillDir, "package.json"), join(skillDir, "bun.lock")];
  const cacheFile = join(skillDir, "node_modules", ".cache", "diagrams-browser-bundle.js");
  if (existsSync(cacheFile) && inputs.every((input) => statSync(cacheFile).mtimeMs >= statSync(input).mtimeMs)) {
    return await readFile(cacheFile, "utf8");
  }
  const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm", minify: true });
  if (!built.success) {
    throw new ScriptError(
      `Browser renderer could not be built. Run \`bun install\` in ${skillDir}. ` +
        `Build errors: ${built.logs.join("; ")}`,
      "bundle",
    );
  }
  const code = await built.outputs[0].text();
  mkdirSync(dirname(cacheFile), { recursive: true });
  await writeFile(cacheFile, code);
  return code;
};

// Locates a Chromium binary already on disk (the one Puppeteer/mmdc downloaded),
// preferring the lighter chrome-headless-shell. PUPPETEER_EXECUTABLE_PATH is only a
// fallback: a full Chrome.app cannot launch inside the agent sandbox, the headless shell can.
const resolveChromeExecutable = () => {
  const cacheRoots = [
    join(homedir(), ".cache", "puppeteer", "chrome-headless-shell"),
    join(homedir(), ".cache", "puppeteer", "chrome"),
  ];
  const binaryNames = ["chrome-headless-shell", "headless_shell", "Google Chrome for Testing", "chrome", "Chromium"];
  for (const root of cacheRoots) {
    if (!existsSync(root)) {
      continue;
    }
    for (const version of readdirSync(root)) {
      const found = findExecutable(join(root, version), binaryNames, 5);
      if (found) {
        return found;
      }
    }
  }
  const override = process.env.PUPPETEER_EXECUTABLE_PATH;
  if (override && existsSync(override)) {
    return override;
  }
  throw new ScriptError(
    "No Chromium binary found. Install one with `npx puppeteer browsers install chrome-headless-shell`.",
    "browser",
  );
};

const findExecutable = (dir: string, names: string[], depth: number): string | null => {
  if (depth < 0 || !existsSync(dir)) {
    return null;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isFile() && names.includes(entry.name)) {
      return full;
    }
    if (entry.isDirectory()) {
      const nested = findExecutable(full, names, depth - 1);
      if (nested) {
        return nested;
      }
    }
  }
  return null;
};

// Assigns deterministic IDs, marks elements as managed, straightens edges, and
// repairs arrow bindings. Mermaid's node layout is used as-is — no node is moved
// or resized — so edges stay consistent with their nodes.
const normalizeElements = (
  elements: MutableElement[],
  args: Pick<Args, "roughness" | "strokeWidth" | "opacity"> = {},
  diagramType?: string,
) => {
  const now = Date.now();
  const labelCounts = new Map<string, number>();
  const idMap = new Map<string, string>();

  for (const [index, element] of elements.entries()) {
    const currentId = String(element.id ?? "");
    idMap.set(currentId, deterministicId(element, index, labelCounts));
  }

  const normalized = elements.map((element) => {
    const next = rewriteElementReferences(structuredClone(element), idMap);
    next.version = Math.max(Number(next.version ?? 1), now);
    next.updated = now;
    next.customData = {
      ...(next.customData && typeof next.customData === "object" ? next.customData : {}),
      diagramsSkill: {
        managed: true,
        source: "mermaid-to-excalidraw",
        ...(diagramType ? { diagramType } : {}),
      },
    };
    if (Array.isArray(next.points)) {
      next.roundness = null;
    }
    applyElementStyle(next, args);
    return next;
  });

  return normalized;
};

const applyElementStyle = (element: MutableElement, args: Pick<Args, "roughness" | "strokeWidth" | "opacity">) => {
  if (args.opacity !== undefined) {
    element.opacity = args.opacity;
  }
  if (element.type === "text" || element.type === "image") {
    return;
  }
  if (args.roughness !== undefined) {
    element.roughness = args.roughness;
  }
  if (args.strokeWidth !== undefined) {
    element.strokeWidth = args.strokeWidth;
  }
};

const deterministicId = (element: MutableElement, index: number, labelCounts: Map<string, number>) => {
  if (element.type === "text" && element.containerId) {
    const containerId = String(element.containerId);
    const count = labelCounts.get(containerId) ?? 0;
    labelCounts.set(containerId, count + 1);
    return sanitizeId(`${containerId}_label_${count}`);
  }

  const source = `${element.type ?? "element"}:${element.text ?? ""}:${index}:${element.x ?? ""}:${element.y ?? ""}`;
  return sanitizeId(`${element.type ?? "element"}_${hashString(source)}`);
};

const rewriteElementReferences = (value: unknown, idMap: Map<string, string>): any => {
  if (Array.isArray(value)) {
    return value.map((item) => rewriteElementReferences(item, idMap));
  }
  if (!value || typeof value !== "object") {
    return value;
  }

  const next = value as MutableElement;
  for (const [key, current] of Object.entries(next)) {
    if (
      (key === "id" || key === "containerId" || key === "frameId" || key === "elementId") &&
      typeof current === "string"
    ) {
      next[key] = idMap.get(current) ?? current;
      continue;
    }
    next[key] = rewriteElementReferences(current, idMap);
  }
  return next;
};

// First non-frontmatter, non-comment token of the source — the diagram type. A
// leading YAML frontmatter block (--- ... ---) is skipped as a whole.
const diagramTypeLabel = (source: string) => {
  const lines = source.split(/\r?\n/).map((value) => value.trim());
  let index = 0;
  while (index < lines.length && lines[index] === "") {
    index += 1;
  }
  if (lines[index] === "---") {
    index += 1;
    while (index < lines.length && lines[index] !== "---") {
      index += 1;
    }
    index += 1;
  }
  for (; index < lines.length; index += 1) {
    const line = lines[index];
    if (line && !line.startsWith("%%")) {
      return line.split(/[\s:{]/)[0];
    }
  }
  return "";
};

// Default output path when no output flag is given: a sibling of the input with
// the new extension (or in the cwd for stdin).
const siblingPath = (input: string, ext: string) => {
  if (input === "-") {
    return `diagram.${ext}`;
  }
  const stem = basename(input).replace(/\.[^.]+$/, "") || "diagram";
  return join(dirname(input), `${stem}.${ext}`);
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

const serializeError = (error: unknown, depth = 0): unknown => {
  if (depth >= 5) {
    return errorMessage(error).slice(0, 4_000);
  }
  if (error instanceof ScriptError) {
    return {
      name: error.name,
      message: error.message,
      stage: error.stage,
      detail: serializeError(error.detail, depth + 1),
      ...((error as Error & { cause?: unknown }).cause === undefined
        ? {}
        : { cause: serializeError((error as Error & { cause?: unknown }).cause, depth + 1) }),
    };
  }
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      ...((error as Error & { cause?: unknown }).cause === undefined
        ? {}
        : { cause: serializeError((error as Error & { cause?: unknown }).cause, depth + 1) }),
    };
  }
  if (Array.isArray(error)) {
    return error.slice(0, 100).map((value) => serializeError(value, depth + 1));
  }
  if (error && typeof error === "object") {
    return Object.fromEntries(Object.entries(error as Record<string, unknown>)
      .slice(0, 100)
      .map(([key, value]) => [key, serializeError(value, depth + 1)]));
  }
  return typeof error === "string" ? error.slice(0, 4_000) : error ?? null;
};

// A scene whose visible elements are all images is the embedded-image fallback;
// native conversions contain shapes, arrows, and text.
const sceneIsNative = (scene: Pick<ScenePayload, "elements">) =>
  (scene.elements as MutableElement[]).some((element) => !element.isDeleted && element.type !== "image");

const IMAGE_FALLBACK_HINT =
  "Scene is an embedded image, not editable shapes. For editable elements, rerun with --native (flowcharts) or author with excalidraw flowchart --spec.";

const runExcalidrawCli = async (argv = Bun.argv.slice(2)) => {
  const args = parseArgs(argv);
  args.mermaidConfig = await readConfig(args.config);

  const { scene, svg, png } = await produce(args);
  const diagnostics = lintScene(scene as unknown as ExcalidrawScene, { target: "local" });

  const written: { kind: OutputKind; path: string }[] = [];
  const requestedFile = args.out || args.svg || args.png;

  if (args.out) {
    await writeFile(args.out, `${JSON.stringify(scene, null, 2)}\n`);
    written.push({ kind: "excalidraw", path: args.out });
  }
  if (args.svg && svg !== undefined) {
    await writeFile(args.svg, svg);
    written.push({ kind: "svg", path: args.svg });
  }
  if (args.png && png !== undefined) {
    await writeFile(args.png, Buffer.from(png, "base64"));
    written.push({ kind: "png", path: args.png });
  }
  // No file requested: write an importable scene next to input.
  if (!requestedFile) {
    const path = siblingPath(args.input as string, "excalidraw");
    await writeFile(path, `${JSON.stringify(scene, null, 2)}\n`);
    written.push({ kind: "excalidraw", path });
  }

  const native = sceneIsNative(scene);
  const summary = {
    ok: true,
    native,
    elements: scene.elements.length,
    files: Object.keys(scene.files ?? {}).length,
    wrote: written,
    diagnostics,
    ...(native ? {} : { hint: IMAGE_FALLBACK_HINT }),
  };

  console.log(JSON.stringify(summary, null, args.pretty ? 2 : 0));
};

const handleCliError = (error: unknown) => {
  const payload =
    error instanceof ScriptError
      ? {
          ok: false,
          stage: error.stage,
          error: error.message,
          detail: serializeError(error.detail),
        }
      : error instanceof SceneQualityError
        ? { ok: false, stage: error.stage, error: error.message, detail: error.diagnostics }
      : { ok: false, stage: "unexpected", error: errorMessage(error) };
  console.error(JSON.stringify(payload, null, 2));
  process.exit(1);
};

export {
  DEFAULT_MERMAID_FONT_FAMILY,
  ScriptError,
  readInput,
  readConfig,
  runInBrowser,
  runExcalidrawCli,
  handleCliError,
  errorMessage,
  serializeError,
  parsePositiveNumber,
  parseMermaidPalette,
  mergeMermaidConfigs,
  mermaidFontConfig,
  mermaidPaletteConfig,
  mermaidPaletteThemeConfig,
  sceneIsNative,
  siblingPath,
};

if (import.meta.main) {
  runExcalidrawCli().catch(handleCliError);
}
