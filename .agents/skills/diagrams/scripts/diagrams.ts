#!/usr/bin/env bun
import { runExcalidrawCommandCli } from "./excalidraw.ts";
import { ScriptError, handleCliError } from "./mermaid-to-excalidraw.ts";
import { runMermaidCli } from "./mermaid.ts";

const usage = `Create and render Mermaid and Excalidraw diagrams.

Usage:
  diagrams mermaid render <input.mmd> [--svg <path>] [--png <path>] [options]
  diagrams mermaid excalidraw <input.mmd> [outputs...] [options]
  diagrams excalidraw compose <skeletons.json> [outputs...] [options]
  diagrams excalidraw flowchart --spec <flow.yaml> [--out <scene.json>] [--pretty]
  diagrams excalidraw render <scene.excalidraw> [outputs...] [options]
  diagrams excalidraw lint <scene.excalidraw> [--target local|plus] [--require-clean] [--pretty]
  diagrams excalidraw repair <scene.excalidraw> --out <copy.excalidraw> [options]
  diagrams excalidraw pull <ref> [--out <path>] [outputs...] [options]
  diagrams excalidraw plus <collections|scenes|scene> ...

Commands:
  mermaid      render Mermaid directly, or convert Mermaid to local/importable Excalidraw
  excalidraw   compose/render/lint/repair/pull local scenes, or create/search/edit Plus workspace scenes

Options:
  Run "diagrams mermaid --help" or "diagrams excalidraw --help" for subcommand flags.`;

export const runCli = async (argv = Bun.argv.slice(2)) => {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") {
    console.log(usage);
    return;
  }
  if (command === "mermaid") {
    await runMermaidCli(rest);
    return;
  }
  if (command === "excalidraw") {
    await runExcalidrawCommandCli(rest);
    return;
  }
  throw new ScriptError(`Unknown command: ${command}. Run "diagrams --help".`, "args");
};

if (import.meta.main) {
  runCli().catch(handleCliError);
}
