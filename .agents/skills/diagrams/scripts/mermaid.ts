#!/usr/bin/env bun
import { writeFile } from "node:fs/promises";
import {
  ScriptError,
  handleCliError,
  parsePositiveNumber,
  parseMermaidPalette,
  readConfig,
  readInput,
  runExcalidrawCli,
  runInBrowser,
  siblingPath,
  mermaidFontConfig,
  mergeMermaidConfigs,
  mermaidPaletteConfig,
  mermaidPaletteThemeConfig,
} from "./mermaid-to-excalidraw.ts";

type RenderArgs = {
  input?: string;
  svg?: string;
  png?: string;
  scale: number;
  background: string;
  width?: number;
  height?: number;
  theme?: string;
  look?: string;
  palette?: "light" | "dark";
  config?: string;
  pretty: boolean;
  mermaidConfig?: Record<string, unknown>;
};

export const mermaidUsage = `Work with Mermaid diagrams.

Usage:
  diagrams mermaid render <input.mmd> [--svg <path>] [--png <path>] [options]
  diagrams mermaid excalidraw <input.mmd> [outputs...] [options]

Commands:
  render       render Mermaid directly to SVG/PNG with the shared browser renderer
  excalidraw   convert Mermaid to local/importable Excalidraw

Existing Excalidraw scenes:
  Use "diagrams excalidraw render <scene.excalidraw>" to export local scene JSON to SVG/PNG.

Render options:
  --svg <path>          write Mermaid SVG
  --png <path>          write Mermaid PNG
  --scale <n>           PNG pixel scale (default 2)
  --background <color>  PNG background, or "transparent" (default #ffffff)
  --width <n>           render viewport width
  --height <n>          render viewport height
  --theme <name>        Mermaid theme
  --look <name>         Mermaid look, e.g. handDrawn or classic
  --palette <light|dark> Mermaid styling palette for labels, arrows, fills
  --config <json|path>  extra Mermaid config JSON or path to JSON
  --pretty              pretty-print the JSON summary`;

const parseRenderArgs = (argv: string[]): RenderArgs => {
  const args: RenderArgs = {
    scale: 2,
    background: "#ffffff",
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
      case "--width":
        args.width = parsePositiveNumber(next(), "--width");
        break;
      case "--height":
        args.height = parsePositiveNumber(next(), "--height");
        break;
      case "--theme":
        args.theme = next();
        break;
      case "--look":
        args.look = next();
        break;
      case "--palette":
        args.palette = parseMermaidPalette(next(), "--palette");
        break;
      case "--items":
        args.palette = parseMermaidPalette(next(), "--items");
        break;
      case "--config":
        args.config = next();
        break;
      case "--pretty":
        args.pretty = true;
        break;
      case "--help":
      case "-h":
        console.log(mermaidUsage);
        process.exit(0);
      default:
        if (arg.startsWith("-") && arg !== "-") {
          throw new ScriptError(`Unknown argument: ${arg}`, "args");
        }
        if (args.input !== undefined) {
          throw new ScriptError(`Unexpected argument: ${arg}`, "args");
        }
        args.input = arg;
    }
  }

  if (!args.input) {
    throw new ScriptError("Missing input. Pass a Mermaid file, or - for stdin.", "args");
  }
  if (!args.svg && !args.png) {
    args.png = siblingPath(args.input, "png");
  }
  return args;
};

const renderMermaid = async (args: RenderArgs) => {
  args.mermaidConfig = mergeMermaidConfigs(
    { startOnLoad: false, securityLevel: "loose" },
    mermaidFontConfig(),
    mermaidPaletteThemeConfig(args.palette),
    args.theme ? { theme: args.theme } : undefined,
    args.look ? { look: args.look } : undefined,
    mermaidPaletteConfig(args.palette),
    await readConfig(args.config),
  );
  const source = await readInput(args.input as string);

  return await runInBrowser(async (page) => {
    if (args.width || args.height) {
      await page.setViewport({ width: Math.round(args.width ?? 1280), height: Math.round(args.height ?? 720) });
    }
    const svg = (await page.evaluate(
      (definition: string, config: Record<string, unknown>) =>
        (window as unknown as { __renderMermaid: Window["__renderMermaid"] }).__renderMermaid(definition, config),
      source,
      args.mermaidConfig,
    )) as string;

    const png = args.png
      ? ((await page.evaluate(
          async (svgText: string, background: string, scale: number) => {
            const parser = new DOMParser();
            const documentSvg = parser.parseFromString(svgText, "image/svg+xml").documentElement;
            const viewBox = documentSvg.getAttribute("viewBox")?.split(/\s+/).map(Number);
            const width = Number(documentSvg.getAttribute("width")) || viewBox?.[2] || 1200;
            const height = Number(documentSvg.getAttribute("height")) || viewBox?.[3] || 800;
            const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
            const image = new Image();
            await new Promise<void>((resolve, reject) => {
              image.onload = () => resolve();
              image.onerror = () => reject(new Error("Rendered SVG could not be rasterized."));
              image.src = dataUrl;
            });
            const canvas = document.createElement("canvas");
            canvas.width = Math.ceil(width * scale);
            canvas.height = Math.ceil(height * scale);
            const context = canvas.getContext("2d");
            if (!context) {
              throw new Error("Canvas 2D context is unavailable.");
            }
            if (background !== "transparent") {
              context.fillStyle = background;
              context.fillRect(0, 0, canvas.width, canvas.height);
            }
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL("image/png").split(",", 2)[1];
          },
          svg,
          args.background,
          args.scale,
        )) as string)
      : undefined;

    return { svg, png };
  });
};

export const runRenderCli = async (argv: string[]) => {
  const args = parseRenderArgs(argv);
  const { svg, png } = await renderMermaid(args);
  const wrote: { kind: "svg" | "png"; path: string }[] = [];
  if (args.svg) {
    await writeFile(args.svg, svg);
    wrote.push({ kind: "svg", path: args.svg });
  }
  if (args.png && png) {
    await writeFile(args.png, Buffer.from(png, "base64"));
    wrote.push({ kind: "png", path: args.png });
  }
  console.log(JSON.stringify({ ok: true, wrote }, null, args.pretty ? 2 : 0));
};

export const runMermaidCli = async (argv = Bun.argv.slice(2)) => {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") {
    console.log(mermaidUsage);
    return;
  }
  if (command === "render") {
    await runRenderCli(rest);
    return;
  }
  if (command === "excalidraw") {
    await runExcalidrawCli(rest);
    return;
  }
  throw new ScriptError(`Unknown mermaid command: ${command}`, "args");
};

if (import.meta.main) {
  runMermaidCli().catch(handleCliError);
}
