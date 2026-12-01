# Mermaid to Excalidraw

Use this reference before converting Mermaid diagrams with
`<skill-dir>/scripts/diagrams.mjs mermaid excalidraw`. Conversion needs no
credentials and uses Excalidraw's own renderer inside a real headless browser.
If browser or sandbox setup fails, read [setup.md](setup.md).

## Outputs

```bash
bun run <skill-dir>/scripts/diagrams.mjs mermaid excalidraw /abs/path/diagram.mmd --out /abs/path/diagram.excalidraw
bun run <skill-dir>/scripts/diagrams.mjs mermaid excalidraw /abs/path/diagram.mmd --svg /abs/path/diagram.svg --png /abs/path/diagram.png
```

One invocation converts once and emits any combination of outputs. With no
output flag, it writes `<input>.excalidraw` next to the input.

| Flag | Purpose |
|------|---------|
| `--out <path>` | Write an importable scene file; open it through File > Open or drag it onto the canvas |
| `--excalidraw <path>` | Compatibility alias for `--out` |
| `--svg <path>` | Write a self-contained SVG with Excalifont embedded |
| `--png <path>` | Write PNG (`--scale` controls resolution) |

Payload shapes:

- `--out <path>` (or its `--excalidraw` alias) writes
  `{ "type": "excalidraw", "version": 2, "source": "diagrams-skill", "appState": ..., "elements": ..., "files": ... }`.

For existing scene rendering, read [excalidraw-local-operations.md](excalidraw-local-operations.md). For compact native skeletons, read [excalidraw-authoring.md](excalidraw-authoring.md). For flow specs, read [excalidraw-flow-specs.md](excalidraw-flow-specs.md).

## How Mermaid conversion works

The Mermaid path does not reimplement node layout. Native flowchart connector
points may be rebuilt by the shared quality stage when the upstream points are
inconsistent with their bindings; sequence-message geometry remains converter-
owned. The flow is:

1. Launch a real headless browser (`chrome-headless-shell` via `puppeteer-core`,
   reusing the Chromium already on disk). The browser is required because the
   converter and renderer rely on accurate text/shape measurement and real fonts,
   which only a real engine provides. It runs in single-process mode so it can
   launch inside the agent sandbox; launch failures are covered in
   `references/setup.md`.
2. Load Excalifont (the font Excalidraw renders converted text in) into the page
   so Mermaid measures labels in the same font, and force SVG `<text>` labels
   (`htmlLabels: false`). With real metrics in the right font, Mermaid's own dagre
   layout sizes nodes and routes edges correctly. The Mermaid config also sets
   `flowchart.padding` higher than default so node labels do not wrap — see below.
3. Run `@excalidraw/mermaid-to-excalidraw` (`parseMermaidToExcalidraw` +
   `convertToExcalidrawElements`). Preserve Mermaid's node positions and sizes.
   Managed native flowchart connectors can be rebuilt by the quality stage in
   item 5. Resizing a node after layout desynchronizes its edges, so Mermaid
   configuration is the safe lever for node size.
4. `flowchart.padding` (config, item 2) is set to 40. Excalidraw lays a
   container's bound text out in the shape's inscribed area, which for a diamond is
   only ~`1/sqrt(2)` of its width, so a diamond Mermaid sized tightly makes
   Excalidraw hard-break even a single word (`Choice` -> `Choi`/`ce`). Padding is
   the layout-safe fix: Mermaid grows the node *and* routes its edges to the larger
   node, so geometry stays self-consistent. 40 fits typical single-word decision
   labels; a much longer single word in a diamond can still wrap, and multi-word
   labels wrap at spaces as expected.
5. Clear arrow `roundness`. Preserve sequence-message points; for managed native
   flowcharts, rebuild inconsistent connector points orthogonally from the bound
   node geometry without moving or resizing nodes.
6. Set `autoResize: false` on every container-bound label. Native Excalidraw bound
   text is fixed to its container; the converter leaves `autoResize` on, and the
   app's on-load relayout of an auto-resizing label clips the first/last glyphs.
   This one property is the difference between text that fits and text that clips,
   regardless of box size.
7. Assign deterministic IDs, mark elements as managed (`customData.diagramsSkill`),
   repair arrow bindings (`mode`/`fixedPoint` plus reverse `boundElements`), and
   run strict connector geometry lint. Deterministic IDs keep the element identity
   stable across runs when the Mermaid node IDs are stable.
8. Fill in `created`/`lastRetrieved` timestamps on any embedded-image files
   (Excalidraw expects them on a file entry).
9. For `--svg`/`--png`, render the finished scene with Excalidraw's own
   `exportToSvg` / `exportToBlob` in the same browser session, so the image matches
   what Excalidraw draws (real Excalifont, real canvas). `exportToSvg` inlines the
   fonts; `--png` rasters at `--scale` (default 2).

The browser bundle is compiled from `scripts/browser-entry.ts` with `Bun.build()`
when needed and cached under `node_modules/.cache/`. If a diagram looks wrong,
first fix the Mermaid source (its direction, labels, or `--font-size`). Managed
native flowchart connectors receive deterministic repair, but Mermaid node
positions are not a freeform authoring surface; use a flow spec or
`excalidraw compose` when exact ports and waypoints matter.

## Diagram support

The converter handles diagrams two ways. These are properties of
`@excalidraw/mermaid-to-excalidraw`, not of this script:

- **Native editable shapes:** sequence diagrams by default, and flowcharts only
  when `--native` is passed. Real-browser metrics make Mermaid's layout correct,
  but the upstream flowchart-to-native Excalidraw path can export poor arrow
  geometry, which is why the CLI does not pass `--native` for you. When
  editability matters, try `--native` and inspect the result; if the arrows
  tangle, author the scene with the flow spec
  (`excalidraw flowchart --spec`).
- **Image fallback:** flowcharts by default, class, ERD, state, pie charts,
  and newer types the converter cannot parse to native elements (mindmap,
  timeline, journey, gitGraph, quadrant, ...). It embeds the browser-rasterized
  Mermaid PNG as a single image element, with labels and styling (subgraph frames,
  `classDef`/`style` fills, hand-drawn look) intact. PNG is deliberate here:
  Mermaid SVG embedded inside Excalidraw can render HTML labels as blanks and
  keeps hand-drawn hachure lines harshly crisp; the raster path preserves the
  browser-rendered label styling and softens the hatch the same way a normal
  Mermaid PNG export does. The image element stays at the SVG's intrinsic
  `viewBox` size, while the file data is rasterized at `--scale` (default 2).
  The embedded PNG honors `--background` (`#ffffff` by default, or
  `transparent`) and `--palette light|dark` independently.
  Subgraph flowcharts are an image because the converter's subgraph coordinate
  handling is broken — bypassing its "SubGraph element not found" guard yields
  tangled geometry, so the image path is deliberate (this matches
  excalidraw.com). For Excalidraw destinations, use this path when fidelity
  matters more than editability, and tell the user the scene is not editable. The
  CLI summary reports `"native": false` plus a hint whenever a conversion lands
  here.

Within native flowcharts, the converter silently drops a few constructs:
**self-loop edges** (`A --> A`) and **multiple/parallel edges between the same pair
of nodes** (only one survives). If a flowchart needs these, restructure the
source, use the image fallback, or restate it as a flow spec. Flow specs use ELK
layout and retain self-loops, cycles, and parallel edges as native Excalidraw
arrows. None of the Mermaid converter omissions cause a crash; they are expected
converter behavior.

## Portable Image Styling

For image embeds, author the Mermaid for the canvas instead of depending on
Excalidraw to adapt raster colors. Transparent PNGs render as authored, while
Excalidraw may apply dark-mode image filtering to opaque light images; that
filtering can shift semantic colors and is not a styling API.

Prefer self-contained nodes when a diagram needs to survive different canvases:
each semantic class should carry its own fill, border, and text color. Keep the
palette creative, but make the contrast local to the node instead of relying on
the page background or a viewer theme.

With `look: handDrawn`, very light fills can make hachure read as high-contrast
stripes, especially on dark canvases. Darker, muted, or saturated fills usually
keep the sketch texture subtle. When polished light and dark outputs both matter,
render separate variants rather than trying to make one raster asset serve both
modes. Read [style-recipes.md](style-recipes.md) before finalizing a dark Mermaid
variant.

## CLI options

| Flag | Purpose |
|------|---------|
| `--scale <n>` | PNG pixel scale (default 2) |
| `--background <color>` | Background color, or `transparent` (default `#ffffff`). Prefer transparent for Excalidraw image embeds unless the scene deliberately needs an opaque panel. |
| `--dark` | Export in dark mode |
| `--padding <n>` | Export margin (default 16) |
| `--font-size <n>` | Diagram font size (default 20) |
| `--node-padding <n>` | Node padding (default 40); raise it if a long single-word label wraps in a diamond with `--native` |
| `--roughness <n>` | Excalidraw roughness |
| `--stroke-width <n>` | Excalidraw stroke width |
| `--opacity <n>` | Excalidraw opacity, 0-100 |
| `--palette <light\|dark>` | Mermaid styling palette for default labels, arrows, and fills |
| `--native` | Native editable flowchart conversion instead of image fallback |
| `--config <json\|path>` | Extra Mermaid config JSON or path to JSON |
| `--max-edges <n>` | Mermaid edge limit |
| `--max-text-size <n>` | Mermaid text-size limit |

- Input is positional: Mermaid source (`.mmd`), or an existing Excalidraw scene
  (`.excalidraw`/clipboard JSON) to re-render. `-` reads stdin.
- `--node-padding` is the layout-safe lever from item 4 above; raising it
  enlarges all nodes a little.

The script prints a JSON summary (`ok`, `elements`, `files`, `wrote`) to stdout.
Errors go to stderr with the failing
stage: `parse` (the Mermaid source is invalid — fix the syntax) or `convert` (an
internal conversion fault).

## Agent workflow

1. Write the Mermaid source to a `.mmd` file.
2. Run `scripts/diagrams.mjs mermaid excalidraw` with the outputs you need — e.g.
   `--svg` to inspect, then `--out` for an importable file.
3. Render an `--svg`/`--png` to confirm it looks right, and iterate on the Mermaid
   source. The SVG/PNG come from Excalidraw's own renderer, so they match the app.
4. Keep stable Mermaid node IDs so deterministic element identity stays stable
   across runs.
