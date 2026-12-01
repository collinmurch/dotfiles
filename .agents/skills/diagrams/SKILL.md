---
name: diagrams
description: Create, render, convert, and publish Mermaid and Excalidraw diagrams, including Excalidraw Plus workspace scenes.
---

# Diagrams

Use the Bun CLI at `<skill-dir>/scripts/diagrams.mjs`. It renders Mermaid to SVG or PNG, converts Mermaid to Excalidraw, creates native Excalidraw scenes, and works with Excalidraw Plus. Operational commands return JSON summaries; help is text.

## Setup

Mermaid and local Excalidraw work need no credentials. Run the requested command without a setup preflight. If it fails because of auth, browser, sandbox, dependencies, or a missing command, read [references/setup.md](references/setup.md). Never print credentials.

Rendering starts headless Chromium. Run one direct `bun run .../diagrams.mjs ...` command with absolute CLI, input, and output paths. Do not wrap it in `cd`, a command chain, a pipeline, or redirection.

## Defaults

- Write the Mermaid source and render a PNG unless the user asks for Mermaid text only. Use `--scale 2` and `look: handDrawn`.
- Use sans-serif for prose. Use monospace for code, identifiers, endpoints, and component names. Split mixed cards into separate text runs. Read [references/style-recipes.md](references/style-recipes.md) for Mermaid or [references/excalidraw-authoring.md](references/excalidraw-authoring.md) for native Excalidraw.
- In native freeform scenes, use diagonal routing for clear connections between offset nodes. The router keeps a direct diagonal when possible and changes to an obstacle-free polyline when a box blocks the path. Use orthogonal routing for dense grids, swimlanes, and deliberately rectilinear flows.
- Prefer file input. Use stdin only when the user asks for it.
- Use native Excalidraw elements when editability matters. Use an image embed when Mermaid layout or styling matters more.
- Treat the CLI as the validator. Fix a `parse` error in the Mermaid source and rerun.

## Mermaid

Choose the diagram family that matches the information:

- Flowchart for processes, decisions, journeys, and pipelines.
- Sequence for interactions over time.
- Class or ERD for domain and data models.
- C4 or architecture for software and infrastructure views.
- State, git graph, Gantt, pie, or bar for their specific models.

Write one `.mmd` file, then render it:

```bash
bun run <skill-dir>/scripts/diagrams.mjs mermaid render /abs/path/diagram.mmd --png /abs/path/diagram.png --scale 2
```

Put configuration in Mermaid frontmatter or pass `--config`. Read [references/mermaid-rendering.md](references/mermaid-rendering.md) for output behavior and pitfalls, [references/style-recipes.md](references/style-recipes.md) for typography and palettes, and the diagram-family reference for syntax. Read [references/advanced-features.md](references/advanced-features.md) only when the task needs custom themes, layout, interaction, or integration syntax.

## Excalidraw Route

Use the first route that fits:

1. Sequence diagram: use `mermaid excalidraw` for native editable shapes.
2. Simple flowchart without subgraphs: try `--native` and inspect the PNG. If routes tangle, use a flow spec.
3. Swimlane or graph-shaped flow: use `excalidraw flowchart --spec` locally. Use the Plus compatibility route only for a workspace edit.
4. Freeform canvas, architecture view, wireframe, or card layout: use `excalidraw compose` with compact element skeleton JSON.
5. Other Mermaid families and subgraph-heavy flowcharts: use the image fallback, or restate the content as a flow when editability matters. Tell the user when the result is an image.

### Convert Mermaid

```bash
bun run <skill-dir>/scripts/diagrams.mjs mermaid excalidraw /abs/path/diagram.mmd --out /abs/path/diagram.excalidraw
```

The summary reports `"native": true|false`. Read [references/excalidraw.md](references/excalidraw.md) when native support, fallback behavior, or conversion quality affects the choice. Do not load it for a routine conversion whose route is already clear.

### Author Native Scenes

```bash
bun run <skill-dir>/scripts/diagrams.mjs excalidraw compose /abs/path/view.json --out /abs/path/view.excalidraw --png /abs/path/view.png --scale 2
bun run <skill-dir>/scripts/diagrams.mjs excalidraw flowchart --spec /abs/path/flow.yaml --out /abs/path/preview.scene.json
```

Read [references/excalidraw-authoring.md](references/excalidraw-authoring.md) before you compose skeletons, embed images, or edit raw scene content. Read [references/excalidraw-flow-specs.md](references/excalidraw-flow-specs.md) for flow specs. Fix strict diagnostics in the source. Do not bypass them by editing persisted internals.

### Work With Existing Scenes

```bash
bun run <skill-dir>/scripts/diagrams.mjs excalidraw render /abs/path/scene.excalidraw --png /abs/path/scene.png
bun run <skill-dir>/scripts/diagrams.mjs excalidraw lint /abs/path/scene.excalidraw --require-clean
bun run <skill-dir>/scripts/diagrams.mjs excalidraw repair /abs/path/source.excalidraw --out /abs/path/repaired.excalidraw --mode safe
bun run <skill-dir>/scripts/diagrams.mjs excalidraw pull "https://excalidraw.com/#json=<id>,<key>" --out /abs/path/scene.excalidraw
```

`render` and `pull` preserve their source but write requested outputs. `lint` does not write. `repair` writes a separate copy and refuses a source alias. Never normalize user content without explicit authority. Read [references/excalidraw-local-operations.md](references/excalidraw-local-operations.md) before these operations.

### Excalidraw Plus

Read [references/excalidraw-plus-api.md](references/excalidraw-plus-api.md) before an API-backed operation. Also read the authoring reference before a raw content edit. Always return the scene share or workspace URL after you create, update, or find a scene.

Generated Plus content must have zero strict diagnostics before a write. Author theme-native scenes with light colors, `viewBackgroundColor: "#ffffff"`, and no background rectangle. A locked photo backdrop image is the one exception; see the authoring reference. Render and inspect the validated local scene when browser execution is available; otherwise report that only structural validation was possible. After the write, require successful readback. Inspect a screenshot of the fetched scene for visual work, and inspect both normal and `--dark` modes when the design is theme-sensitive.

## Output

- Return Mermaid source when it is useful or requested. Omit it when the user asks only for files or Excalidraw output.
- List generated files briefly.
- Explain only material choices or assumptions.

## References

- [references/flowcharts.md](references/flowcharts.md) - read for flowchart shapes, connections, subgraphs, and styling.
- [references/sequence-diagrams.md](references/sequence-diagrams.md) - read for participants, messages, fragments, notes, and links.
- [references/class-diagrams.md](references/class-diagrams.md) - read for class members, relationships, multiplicity, and stereotypes.
- [references/erd-diagrams.md](references/erd-diagrams.md) - read for ER entities, attributes, keys, and cardinality.
- [references/c4-diagrams.md](references/c4-diagrams.md) - read for C4 context, container, and component syntax.
- [references/architecture-diagrams.md](references/architecture-diagrams.md) - read for Mermaid architecture groups, services, junctions, edges, and icons.
- [references/mermaid-rendering.md](references/mermaid-rendering.md) - read for direct render output behavior, configuration, and pitfalls.
- [references/advanced-features.md](references/advanced-features.md) - read when custom themes, styling, layout, links, or host integration are needed.
- [references/style-recipes.md](references/style-recipes.md) - read for semantic typography, palettes, sizing, and output choices.
- [references/excalidraw.md](references/excalidraw.md) - read when choosing or diagnosing Mermaid-to-Excalidraw conversion.
- [references/excalidraw-local-operations.md](references/excalidraw-local-operations.md) - read before rendering, linting, repairing, or pulling an existing scene.
- [references/excalidraw-plus-api.md](references/excalidraw-plus-api.md) - read before an API-backed Plus operation or recovery.
- [references/excalidraw-authoring.md](references/excalidraw-authoring.md) - read before native freeform composition, image embeds or photo backdrops, or raw scene edits.
- [references/excalidraw-flow-specs.md](references/excalidraw-flow-specs.md) - read for local flowchart specs, swimlanes, and flow styling.
- [references/excalidraw-connectors.md](references/excalidraw-connectors.md) - read when authoring bound arrows, routes, ports, waypoints, or segment locks.
- [references/setup.md](references/setup.md) - read only after an auth, browser, sandbox, dependency, or missing-command failure.
