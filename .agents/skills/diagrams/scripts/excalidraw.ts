#!/usr/bin/env bun
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, dirname, extname, join, resolve } from "node:path";
import { ScriptError, handleCliError } from "./mermaid-to-excalidraw.ts";
import { runPlusCli } from "./excalidraw-plus.ts";
import { composeSkeletonScene, parseSkeletonScene } from "./lib/excalidraw-compose.ts";
import { parseSceneRef, resolveScene } from "./lib/excalidraw-source.ts";
import { renderableElements, renderSceneOutputs } from "./lib/excalidraw-render.ts";
import { normalizeScene } from "./lib/excalidraw-scene.ts";
import { lintScene } from "./lib/excalidraw-quality.ts";
import { parseRenderFlags } from "./lib/render-flags.ts";
import { repairExistingScene, validateExistingSceneEnvelope, type RepairMode } from "./lib/excalidraw-repair.ts";

export const excalidrawUsage = `Work with Excalidraw scenes.

Usage:
  diagrams excalidraw compose <skeletons.json> [--out <scene.excalidraw>] [outputs...] [options]
  diagrams excalidraw flowchart --spec <flow.yaml> [--out <scene.json>] [--pretty]
  diagrams excalidraw render <scene.excalidraw> [--svg <path>] [--png <path>] [options]
  diagrams excalidraw lint <scene.excalidraw> [--target local|plus] [--require-clean] [--pretty]
  diagrams excalidraw repair <scene.excalidraw> --out <copy.excalidraw> [options]
  diagrams excalidraw pull <ref> [--out <scene.json>] [--svg <path>] [--png <path>] [options]
  diagrams excalidraw plus <collections|scenes|scene> ...

Commands:
  compose      materialize compact element skeletons with Excalidraw's official API
  flowchart    build a local editable flowchart from a compact YAML or JSON spec
  render       export an existing local scene without rewriting its source file
  lint         inspect an existing scene without mutating or writing it
  repair       lint and repair a local scene into a separate output copy
  pull         download an online scene (Plus or excalidraw.com link) to a file and/or SVG/PNG
  plus         create, search, edit, and render Excalidraw Plus workspace scenes

Mermaid conversion:
  Use "diagrams mermaid excalidraw <input.mmd>" to convert Mermaid into Excalidraw.`;

const composeUsage = `Build an editable Excalidraw scene from compact element skeleton JSON.

Usage:
  diagrams excalidraw compose <skeletons.json> [outputs...] [options]
  Pass - to read JSON from stdin. With no output flag, writes a sibling .excalidraw file.

Input may be an element array or { "elements": [...], "appState": {...}, "files": {...}, "style": {"palette": "jewel"}, "styles": {...} }.
Bound arrows accept side+offset ports, orthogonal/straight/diagonal/curved routing, intermediate waypoints, semantic segment locks, and clearance.
Scene layout supports preserve, fixed-node assist routing, and automatic eligible-node placement.
Image skeletons accept "src" (relative to the input file), "fit" (contain, cover, fill), and a source-pixel "crop"; large photos are re-encoded to fit the embed budget.

Outputs:
  --out <path>          write an importable .excalidraw scene (canonical)
  --excalidraw <path>   alias for --out
  --svg <path>          write SVG
  --png <path>          write PNG

Options:
  --scale <n>           PNG pixel scale (default 2)
  --background <color>  background color, or "transparent" (default scene background)
  --dark                export in dark mode
  --padding <n>         export margin (default 16)
  --pretty              pretty-print the JSON summary`;

const flowchartUsage = `Build a local editable Excalidraw flowchart from a compact YAML or JSON spec.

Usage:
  diagrams excalidraw flowchart --spec <flow.yaml> [--out <scene.json>] [--pretty]

Options:
  --spec <path>         required flow specification
  --out <path>          write the validated scene JSON
  --pretty              pretty-print the JSON summary

Use "diagrams excalidraw plus scene flowchart --help" for a Plus workspace edit.`;

const pullUsage = `Download an online Excalidraw scene to a local file and/or render it to SVG/PNG.

Usage:
  diagrams excalidraw pull <ref> [--out <scene.json>] [--svg <path>] [--png <path>] [options]

The reference may be:
  - an Excalidraw Plus scene id (needs EXCALIDRAW_API_KEY)
  - a Plus share/workspace URL: app.excalidraw.com/l|s/<workspace>/<scene>
  - an excalidraw.com shareable link: https://excalidraw.com/#json=<id>,<key>

At least one of --out, --svg, or --png is required.

Options:
  --out <path>          write the importable .excalidraw / scene JSON
  --svg <path>          write SVG
  --png <path>          write PNG
  --scale <n>           PNG pixel scale (default 2)
  --background <color>  background color, or "transparent" (default #ffffff)
  --dark                export in dark mode
  --padding <n>         export margin (default 16)
  --pretty              pretty-print the JSON summary`;

const renderUsage = `Export an existing Excalidraw scene (.excalidraw file or clipboard JSON) to SVG/PNG.

Usage:
  diagrams excalidraw render <scene.excalidraw> [--svg <path>] [--png <path>] [options]
  Pass - to read the scene JSON from stdin.

Options:
  --svg <path>          write SVG
  --png <path>          write PNG
  --scale <n>           PNG pixel scale (default 2)
  --background <color>  background color, or "transparent" (default #ffffff)
  --dark                export in dark mode
  --padding <n>         export margin (default 16)
  --pretty              pretty-print the JSON summary`;

const repairUsage = `Repair an existing Excalidraw scene into a separate copy.

Usage:
  diagrams excalidraw repair <scene.excalidraw> --out <copy.excalidraw> [options]
  Pass - to read the scene JSON from stdin. The source file is never rewritten.

Modes:
  safe       metadata and ordering repairs only; visible geometry is unchanged (default)
  managed    also reroute connectors previously generated by this skill
  assist     reroute all eligible bound connectors while keeping nodes fixed
  auto       assist routing plus opt-in graph layout for eligible, unpinned nodes

Options:
  --out <path>          required repaired scene output
  --mode <mode>         safe, managed, assist, or auto
  --report <path>       write the deterministic repair report as JSON
  --require-clean       write nothing unless strict lint is clean after repair
  --overwrite           allow replacement of existing output files
  --svg <path>          render the repaired copy to SVG
  --png <path>          render the repaired copy to PNG
  --scale <n>           PNG pixel scale (default 2)
  --background <color>  background color, or "transparent"
  --dark                export in dark mode
  --padding <n>         export margin (default 16)
  --pretty              pretty-print JSON output`;

const lintUsage = `Lint an existing Excalidraw scene without changing it.

Usage:
  diagrams excalidraw lint <scene.excalidraw> [options]
  Pass - to read the scene JSON from stdin.

Options:
  --target <target>      validate local native or Plus wire semantics (default local)
  --require-clean        exit with an error when any strict diagnostic is found
  --pretty               pretty-print JSON output`;

export const runExcalidrawCommandCli = async (argv = Bun.argv.slice(2)) => {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") {
    console.log(excalidrawUsage);
    return;
  }
  if (command === "plus") {
    await runPlusCli(rest);
    return;
  }
  if (command === "compose") {
    if (rest[0] === "--help" || rest[0] === "-h") {
      console.log(composeUsage);
      return;
    }
    await runComposeCli(rest);
    return;
  }
  if (command === "flowchart") {
    const help = rest.some(
      (arg, index) => (arg === "--help" || arg === "-h") && rest[index - 1] !== "--spec" && rest[index - 1] !== "--out",
    );
    if (help) {
      console.log(flowchartUsage);
      return;
    }
    const workspaceFlag = rest.find((arg) => arg === "--scene" || arg === "--content" || arg === "--validate");
    if (workspaceFlag) {
      throw new ScriptError(
        `${workspaceFlag} is not valid for a local flowchart. Use "diagrams excalidraw plus scene flowchart" for a workspace edit.`,
        "args",
      );
    }
    await runPlusCli(["scene", "flowchart", "--validate", ...rest]);
    return;
  }
  if (command === "pull") {
    if (rest[0] === "--help" || rest[0] === "-h") {
      console.log(pullUsage);
      return;
    }
    await runPullCli(rest);
    return;
  }
  if (command === "render") {
    if (rest[0] === "--help" || rest[0] === "-h") {
      console.log(renderUsage);
      return;
    }
    await runRenderCli(rest);
    return;
  }
  if (command === "lint") {
    if (rest[0] === "--help" || rest[0] === "-h") {
      console.log(lintUsage);
      return;
    }
    await runLintCli(rest);
    return;
  }
  if (command === "repair") {
    if (rest[0] === "--help" || rest[0] === "-h") {
      console.log(repairUsage);
      return;
    }
    await runRepairCli(rest);
    return;
  }
  throw new ScriptError(
    `Unknown excalidraw command: ${command}. Valid commands: compose, flowchart, render, lint, repair, pull, plus. Run "diagrams excalidraw --help".`,
    "args",
  );
};

export const runComposeCli = async (argv = Bun.argv.slice(2)) => {
  let out: string | undefined;
  let excalidraw: string | undefined;
  const { positionals, flags } = parseRenderFlags(argv, (flag, consume) => {
    if (flag === "--out") {
      out = consume();
      return true;
    }
    if (flag === "--excalidraw") {
      excalidraw = consume();
      return true;
    }
    return false;
  });
  if (positionals.length === 0) {
    throw new ScriptError("Missing input. Usage: diagrams excalidraw compose <skeletons.json> [outputs...]", "args");
  }
  if (positionals.length > 1) {
    throw new ScriptError(`Unexpected argument: ${positionals[1]}. Pass a single input.`, "args");
  }
  if (out && excalidraw) {
    throw new ScriptError("Pass only one of --out or --excalidraw; they are aliases.", "args");
  }

  const input = positionals[0];
  const text = input === "-" ? await new Response(Bun.stdin.stream()).text() : await readFile(input, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ScriptError(
      `Compose input is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      "args",
    );
  }
  const hasOutput = Boolean(out || excalidraw || flags.svg || flags.png);
  const output = out ?? excalidraw ?? (!hasOutput ? defaultComposeOutput(input) : undefined);
  const baseDir = input === "-" ? process.cwd() : dirname(resolve(input));
  const result = await composeSkeletonScene(parseSkeletonScene(parsed, { baseDir }), { ...flags, out: output });
  const summary = JSON.stringify(
    { ok: true, elements: result.scene.elements.length, files: Object.keys(result.scene.files ?? {}).length, wrote: result.wrote },
    null,
    flags.pretty ? 2 : 0,
  );
  console.log(summary);
};

export const defaultComposeOutput = (input: string) => {
  if (input === "-") {
    return resolve("diagram.excalidraw");
  }
  const extension = extname(input);
  return join(dirname(input), `${basename(input, extension)}.excalidraw`);
};

export const runRenderCli = async (argv = Bun.argv.slice(2)) => {
  const { positionals, flags } = parseRenderFlags(argv);
  if (positionals.length === 0) {
    throw new ScriptError("Missing input. Usage: diagrams excalidraw render <scene.excalidraw> --svg|--png <path>", "args");
  }
  if (positionals.length > 1) {
    throw new ScriptError(`Unexpected argument: ${positionals[1]}. Pass a single input.`, "args");
  }
  if (!flags.svg && !flags.png) {
    throw new ScriptError("Nothing to write. Pass at least one of --svg or --png.", "args");
  }

  const input = positionals[0];
  const outputs = [flags.svg, flags.png].filter((value): value is string => Boolean(value));
  await assertDistinctPaths(input, outputs);
  await assertPairwiseDistinct(outputs);
  const text = input === "-" ? await new Response(Bun.stdin.stream()).text() : await readFile(input, "utf8");
  const scene = normalizeScene(parseJson(text, "Render input"));
  const diagnostics = lintScene(scene, { target: "local" });
  const wrote = await renderSceneOutputs(scene, flags);
  console.log(JSON.stringify({ ok: true, ...sceneCounts(scene), diagnostics, wrote }, null, flags.pretty ? 2 : 0));
};

export const runLintCli = async (argv = Bun.argv.slice(2)) => {
  let requireClean = false;
  let target: "local" | "plus" = "local";
  const { positionals, flags } = parseRenderFlags(argv, (flag, consume) => {
    if (flag === "--require-clean") {
      requireClean = true;
      return true;
    }
    if (flag === "--target") {
      const value = consume();
      if (value !== "local" && value !== "plus") {
        throw new ScriptError(`--target must be local or plus. Received "${value}".`, "args");
      }
      target = value;
      return true;
    }
    return false;
  });
  if (positionals.length === 0) {
    throw new ScriptError("Missing input. Usage: diagrams excalidraw lint <scene.excalidraw>", "args");
  }
  if (positionals.length > 1) {
    throw new ScriptError(`Unexpected argument: ${positionals[1]}. Pass a single input.`, "args");
  }
  if (flags.svg || flags.png || flags.dark || flags.background !== undefined || flags.scale !== undefined || flags.padding !== undefined) {
    throw new ScriptError("Lint does not render output. Use only --target, --require-clean, and --pretty.", "args");
  }
  const input = positionals[0];
  const text = input === "-" ? await new Response(Bun.stdin.stream()).text() : await readFile(input, "utf8");
  const parsed = parseJson(text, "Lint input");
  validateExistingSceneEnvelope(parsed);
  const scene = normalizeScene(parsed);
  const diagnostics = lintScene(scene, { target });
  const payload = {
    ok: true,
    clean: diagnostics.length === 0,
    target,
    ...sceneCounts(scene),
    summary: {
      errors: diagnostics.filter((diagnostic) => diagnostic.severity === "error").length,
      warnings: diagnostics.filter((diagnostic) => diagnostic.severity === "warning").length,
    },
    diagnostics,
  };
  if (requireClean && diagnostics.length > 0) {
    throw new ScriptError(
      `Scene has ${diagnostics.length} strict diagnostic(s).`,
      "validation",
      payload,
    );
  }
  console.log(JSON.stringify(payload, null, flags.pretty ? 2 : 0));
};

export const runRepairCli = async (argv = Bun.argv.slice(2)) => {
  let out: string | undefined;
  let reportPath: string | undefined;
  let mode: RepairMode = "safe";
  let requireClean = false;
  let overwrite = false;
  const { positionals, flags } = parseRenderFlags(argv, (flag, consume) => {
    if (flag === "--out") {
      out = consume();
      return true;
    }
    if (flag === "--report") {
      reportPath = consume();
      return true;
    }
    if (flag === "--mode") {
      const value = consume();
      if (!isRepairMode(value)) {
        throw new ScriptError(`--mode must be safe, managed, assist, or auto. Received "${value}".`, "args");
      }
      mode = value;
      return true;
    }
    if (flag === "--require-clean") {
      requireClean = true;
      return true;
    }
    if (flag === "--overwrite") {
      overwrite = true;
      return true;
    }
    return false;
  });
  if (positionals.length === 0) {
    throw new ScriptError("Missing input. Usage: diagrams excalidraw repair <scene.excalidraw> --out <copy.excalidraw>", "args");
  }
  if (positionals.length > 1) {
    throw new ScriptError(`Unexpected argument: ${positionals[1]}. Pass a single input.`, "args");
  }
  if (!out) {
    throw new ScriptError("Missing required --out. Repair always writes a separate copy.", "args");
  }

  const input = positionals[0];
  const outputs = [out, reportPath, flags.svg, flags.png].filter((value): value is string => Boolean(value));
  await assertDistinctPaths(input, outputs);
  await assertPairwiseDistinct(outputs);
  if (!overwrite) {
    for (const output of outputs) {
      if (await pathExists(output)) {
        throw new ScriptError(`Refusing to overwrite existing output "${output}". Pass --overwrite to replace it.`, "args");
      }
    }
  }

  const text = input === "-" ? await new Response(Bun.stdin.stream()).text() : await readFile(input, "utf8");
  const inputHash = sha256(text);
  const { scene, report } = await repairExistingScene(parseJson(text, "Repair input"), { mode });
  if (requireClean && !report.clean) {
    throw new ScriptError(
      `Repair left ${report.summary.diagnosticsAfter} strict diagnostic(s); --require-clean wrote nothing.`,
      "validation",
    );
  }

  const serialized = `${JSON.stringify(scene, null, 2)}\n`;
  await writeFile(out, serialized, { flag: overwrite ? "w" : "wx" });
  const wrote: { kind: string; path: string }[] = [{ kind: "excalidraw", path: out }];
  if (reportPath) {
    await writeFile(reportPath, `${JSON.stringify({ ...report, inputHash, outputHash: sha256(serialized) }, null, 2)}\n`, {
      flag: overwrite ? "w" : "wx",
    });
    wrote.push({ kind: "report", path: reportPath });
  }
  if (flags.svg || flags.png) {
    wrote.push(...(await renderSceneOutputs(scene, { ...flags, writeMode: overwrite ? "overwrite" : "exclusive" })));
  }
  if (input !== "-") {
    const sourceAfter = await readFile(input, "utf8");
    if (sha256(sourceAfter) !== inputHash) {
      throw new ScriptError(`Source file "${input}" changed during repair.`, "validation");
    }
  }
  console.log(JSON.stringify({ ok: true, clean: report.clean, mode, inputHash, outputHash: sha256(serialized), report, wrote }, null, flags.pretty ? 2 : 0));
};

const isRepairMode = (value: string): value is RepairMode =>
  value === "safe" || value === "managed" || value === "assist" || value === "auto";

const parseJson = (text: string, label: string) => {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new ScriptError(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, "args");
  }
};

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

const pathExists = async (path: string) => {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
};

const canonicalPath = async (path: string) => {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return resolve(path);
    }
    throw error;
  }
};

const assertDistinctPaths = async (input: string, outputs: string[]) => {
  if (input === "-") {
    return;
  }
  const source = await canonicalPath(input);
  for (const output of outputs) {
    if (await canonicalPath(output) === source || await sameExistingFile(input, output)) {
      throw new ScriptError(`Output "${output}" resolves to the input file. Choose a separate output path.`, "args");
    }
  }
};

const assertPairwiseDistinct = async (paths: string[]) => {
  const seen = new Map<string, string>();
  for (const path of paths) {
    const canonical = await canonicalPath(path);
    const previous = seen.get(canonical);
    const existingAlias = previous ?? await findExistingAlias(path, [...seen.values()]);
    if (existingAlias) {
      throw new ScriptError(`Outputs "${existingAlias}" and "${path}" resolve to the same file.`, "args");
    }
    seen.set(canonical, path);
  }
};

const sameExistingFile = async (left: string, right: string) => {
  try {
    const [leftStat, rightStat] = await Promise.all([stat(left), stat(right)]);
    return leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
};

const findExistingAlias = async (path: string, candidates: string[]) => {
  for (const candidate of candidates) {
    if (await sameExistingFile(path, candidate)) {
      return candidate;
    }
  }
  return undefined;
};

export const runPullCli = async (argv = Bun.argv.slice(2)) => {
  let out: string | undefined;
  const { positionals, flags } = parseRenderFlags(argv, (flag, consume) => {
    if (flag === "--out") {
      out = consume();
      return true;
    }
    return false;
  });
  if (positionals.length === 0) {
    throw new ScriptError("Missing reference. Usage: diagrams excalidraw pull <ref> [--out|--svg|--png ...]", "args");
  }
  if (positionals.length > 1) {
    throw new ScriptError(`Unexpected argument: ${positionals[1]}. Pass a single reference.`, "args");
  }
  if (!out && !flags.svg && !flags.png) {
    throw new ScriptError("Nothing to write. Pass at least one of --out, --svg, or --png.", "args");
  }

  const scene = normalizeScene(await resolveScene(parseSceneRef(positionals[0])));
  const diagnostics = lintScene(scene, { target: "local" });
  const wrote: { kind: string; path: string }[] = [];
  if (out) {
    await writeFile(out, `${JSON.stringify(scene, null, 2)}\n`);
    wrote.push({ kind: "excalidraw", path: out });
  }
  if (flags.svg || flags.png) {
    wrote.push(...(await renderSceneOutputs(scene, flags)));
  }
  console.log(JSON.stringify({ ok: true, ...sceneCounts(scene), diagnostics, wrote }, null, flags.pretty ? 2 : 0));
};

const sceneCounts = (scene: ReturnType<typeof normalizeScene>) => {
  const elements = renderableElements(scene).length;
  return { elements, tombstones: scene.elements.length - elements };
};

if (import.meta.main) {
  runExcalidrawCommandCli().catch(handleCliError);
}
