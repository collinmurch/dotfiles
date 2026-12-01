#!/usr/bin/env bun
import { runCli } from "./diagrams.ts";
import { handleCliError } from "./mermaid-to-excalidraw.ts";

runCli().catch(handleCliError);
