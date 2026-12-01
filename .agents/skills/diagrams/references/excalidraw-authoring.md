# Excalidraw Authoring

Use this reference before composing local Excalidraw views or writing and editing scene content through the Plus CLI.

## Choosing an Authoring Route

- Use `excalidraw compose` for freeform native canvases, architecture views, wireframes, cards, and layouts whose geometry the agent can express directly.
- Use `excalidraw flowchart --spec` for graph-shaped flows and swimlanes where the CLI should choose node positions and connector routes. Read [excalidraw-flow-specs.md](excalidraw-flow-specs.md).
- Use `mermaid excalidraw` for sequence diagrams and simple Mermaid-native conversions.
- Use the Mermaid image fallback when subgraphs or Mermaid-specific fidelity matter more than editability.
- An official Excalidraw MCP surface can be a convenient optional route for interactive, in-conversation canvases. The CLI remains the stable local-file and Excalidraw Plus REST fallback; this skill does not implement a custom MCP client.

## Compact Skeletons

`excalidraw compose <input>` accepts a JSON element array or a scene-like object with `elements` and optional `appState` and `files`. Skeletons use the official Excalidraw programmatic element shape rather than persisted scene internals:

```json
[
  { "type": "rectangle", "id": "a", "x": 40, "y": 40, "width": 180, "height": 80, "label": { "text": "A" } },
  { "type": "rectangle", "id": "b", "x": 360, "y": 40, "width": 180, "height": 80, "label": { "text": "B" } },
  { "type": "arrow", "id": "a_to_b", "start": { "id": "a", "side": "right" }, "end": { "id": "b", "side": "left" }, "routing": "orthogonal", "label": { "text": "Next" } }
]
```

Scene-like input can combine ordinary labels, code labels, frames, app state, and files:

```json
{
  "elements": [
    { "type": "rectangle", "id": "request", "x": 40, "y": 40, "width": 220, "height": 90, "label": { "text": "Request" } },
    { "type": "rectangle", "id": "result", "x": 420, "y": 40, "width": 220, "height": 90, "label": { "text": "Result" } },
    { "type": "arrow", "id": "edge", "start": { "id": "request", "side": "right", "offset": -0.15 }, "end": { "id": "result", "side": "left", "offset": -0.15 }, "routing": "orthogonal", "label": { "text": "Process" }, "style": "edge" },
    { "type": "rectangle", "id": "payload", "x": 40, "y": 190, "width": 320, "height": 130, "label": { "text": "const id = request.id;\nreturn id;", "kind": "code", "padding": 16, "fontSize": 16 } },
    { "type": "frame", "id": "lane", "x": 20, "y": 10, "width": 640, "height": 150, "name": "Flow", "children": ["request", "result", "edge"] }
  ],
  "appState": { "viewBackgroundColor": "#ffffff" },
  "files": {}
}
```

Use `label` on shapes and arrows, `start`/`end` on arrows, and `children` on frames. Keep explicit IDs stable and unique. Frame skeletons are stably placed behind non-frame elements before conversion so their backgrounds cannot hide detached cross-frame connectors. The browser loads Excalifont and calls official `convertToExcalidrawElements` with ID regeneration disabled, so Excalidraw itself supplies defaults, text metrics, bound text, bindings, and frame membership. Do not hand-author version nonces, bound-text boxes, reverse `boundElements`, or persisted element indexes for this path.

After official materialization, generated scenes pass through strict normalization and visual lint. The shared stage derives bound-arrow endpoints from shape boundaries, routes around obstacles, completes binding metadata, regenerates ordering keys with fractional indexing, applies declared code-label geometry, detaches labels that cannot fit on short connectors, and rejects unresolved geometry problems. Existing scenes loaded through `render`, `pull`, or an incremental Plus edit are linted without being globally rearranged. For source-preserving operations and copy-only repair modes, read [excalidraw-local-operations.md](excalidraw-local-operations.md).

```bash
bun run <skill-dir>/scripts/diagrams.mjs excalidraw compose /abs/path/view.json --out /abs/path/view.excalidraw --png /abs/path/view.png --scale 2
```

Outputs may be combined in one call: `--out`/`--excalidraw`, `--svg`, and `--png`. Materialization and export share one browser session. With no output flag, the CLI writes a sibling `.excalidraw` file. Render flags are `--scale`, `--background`, `--dark`, and `--padding`. Prefer file input; use `-` only when stdin is explicitly requested.

## Freeform Styling

Compose uses the same `soft`, `jewel`, and `mono` palette names as flow specs. Reusable roles keep large freeform canvases visually consistent without repeating every Excalidraw property:

```json
{
  "style": { "palette": "jewel" },
  "styles": {
    "external": {
      "element": { "backgroundColor": "#ede9fe", "strokeColor": "#7c3aed" },
      "label": { "strokeColor": "#4c1d95" }
    }
  },
  "elements": [
    { "type": "frame", "id": "boundary", "x": 20, "y": 20, "width": 600, "height": 300, "name": "System", "style": "panel" },
    { "type": "rectangle", "id": "service", "x": 80, "y": 100, "width": 200, "height": 90, "label": { "text": "Service" }, "style": ["card", "external"] }
  ]
}
```

Built-in roles are `card`, `panel`, `decision`, `note`, `success`, `edge`, and `title`. The shared `title` role uses 28px Excalifont with centered/top alignment; place its `x` at the visual center of the region it heads. A role supplies ordinary Excalidraw element fields plus optional label fields. Scene-level named styles use the same `{ element, label }` form. Arrays merge left to right, and properties written directly on the element or its label always win. Prefer a styled `frame` for a background panel so routing treats it as a container rather than an obstacle.

## Freeform Layout Authority

Compose accepts a scene-level `layout` object:

```json
{
  "layout": {
    "mode": "assist",
    "direction": "right",
    "nodeSpacing": 48,
    "layerSpacing": 96,
    "padding": 32,
    "crossingPenalty": 480,
    "maxPasses": 2,
    "pinned": ["gateway", "legend-group"]
  },
  "elements": []
}
```

- `preserve` leaves authored node positions untouched and performs local deterministic routing.
- `assist` leaves nodes untouched and performs deterministic batch routing with connector occupancy, crossing penalties, and bounded rip-up passes.
- `auto` first uses layered placement for eligible rectangles, diamonds, and ellipses, then performs batch routing.
- `direction` is `right` or `down`. Spacing and padding are pixels; `maxPasses` is bounded from 0 to 8.
- IDs in `pinned`, elements with `locked: true`, and every member of their outer group remain fixed. Group members move together as one layout unit.
- Frame members are laid out independently from root content. Unlocked frames can grow in every direction to contain their children. Locked or pinned frames never move or resize; invalid containment fails.
- Pinned units that overlap one another or a frame boundary fail rather than forcing an ambiguous automatic move.
- Use a flow spec when lanes and graph semantics are the primary source of truth. Use compose `auto` when a freeform scene needs controlled placement without giving up ports, frames, styles, or manual constraints.

## Labels

- Prefer shape-owned labels for rectangles, diamonds, ellipses, frames, and other containers when the complete label is uniformly prose or uniformly technical.
- In compose skeletons, use `label`; official materialization creates and measures the bound text.
- In `add` or `update`, write `label: "Text"` or `label: { "text": "Text" }`; the CLI expands it into a real text element.
- Use standalone text only for titles, annotations, edge labels, and the mixed-card exception below.
- Search returns labeled shapes through the container shape, not the hidden bound text.
- Use `label: { "text": "...", "kind": "code", "padding": 16 }` for code or payload content inside a rectangle. Code labels use a monospace font, left/top alignment, fixed wrapping, and `autoResize: false`.
- Size a code rectangle for its complete contents. Strict lint rejects code whose measured bounds do not fit inside the requested padding; it never lets generated code overlap the border.
- Keep bound edge labels short. When a generated label is wider than the usable connector segment, normalization turns it into a standalone annotation beside the edge.

For a mixed card, omit the shape-owned `label` and create separate text elements
inside the card: monospace family `3` for technical names and sans-serif family
`2` for explanations. Give the card and both text elements the same `groupIds`,
but bind arrows to the surrounding rectangle, not to either text element:

```json
[
  { "type": "rectangle", "id": "service", "x": 40, "y": 40, "width": 240, "height": 110, "groupIds": ["service-card"], "style": "card" },
  { "type": "text", "id": "service-name", "x": 60, "y": 60, "text": "accounts-api", "fontFamily": 3, "fontSize": 18, "groupIds": ["service-card"] },
  { "type": "text", "id": "service-note", "x": 60, "y": 94, "text": "Returns account details", "fontFamily": 2, "fontSize": 16, "groupIds": ["service-card"] },
  { "type": "rectangle", "id": "next", "x": 380, "y": 55, "width": 180, "height": 80, "label": { "text": "Continue" } },
  { "type": "arrow", "id": "service-to-next", "start": { "id": "service", "side": "right" }, "end": { "id": "next", "side": "left" } }
]
```

## Connectors

Use compact `start` and `end` references for routine compose arrows. Read [excalidraw-connectors.md](excalidraw-connectors.md) when you need low-level Plus bindings, routing modes, ports, waypoints, segment locks, or strict connector diagnostics.

## Frames and Containers

- `frameId` must reference an existing `frame` or `magicframe`, not merely an element with a matching id.
- `containerId` is for bound text and must reference an existing container.
- Frame membership never changes the coordinate system; every element still uses canvas coordinates.
- If validation fails, fix references before writing.

## Images

Give an image skeleton a `src` path and compose embeds it. Relative paths resolve from the compose input file's directory, or from the working directory for stdin. Do not hand-build `files` entries for local images.

```json
{ "type": "image", "id": "logo", "src": "./logo.png", "x": 40, "y": 40, "width": 160 }
```

- Size: with no `width` or `height`, the image keeps its intrinsic pixel size. With one dimension, the other follows the aspect ratio. With both, `fit` applies.
- `fit`: `contain` (default) centers the whole image inside the box, `cover` fills the box with a centered native crop, and `fill` stretches.
- `crop`: `{ "x", "y", "width", "height" }` in source-image pixels selects a region before fitting. It becomes Excalidraw's native crop, so users can still adjust it in the editor.
- Budget: sources up to 512 KB and 2560 px on the long edge are embedded unchanged. Larger raster sources are downscaled and re-encoded as WebP until they fit. SVG and GIF are embedded unchanged and must already be under the budget. Each distinct file is stored once and keyed by its SHA-1.
- Ordinary element fields still apply: `opacity` (0-100), `angle` (radians), `roundness: { "type": 3 }` for rounded corners, `scale: [-1, 1]` or `[1, -1]` to flip, and `locked`. Excalidraw has no image filters, so make blur, brightness, or tint changes in the source file.
- Lint reports `missing-image-file` when an image's `fileId` has no embedded data.

### Photo Backdrop

A full-canvas photo is the one supported canvas background on Plus. Make it an image that has the `canvas-background` role and `locked: true`, and size it to cover all content:

```json
{
  "type": "image", "id": "backdrop", "src": "./backdrop.jpg",
  "x": 0, "y": 0, "width": 2000, "height": 1000, "fit": "cover", "locked": true,
  "customData": { "diagramsSkill": { "role": "canvas-background" } }
}
```

Compose orders the backdrop before frames and everything else. Collision lint and binding skip it, and the canvas-background lint requires one locked, root-level, unbound element that covers all visible content. Expect softness when a small photo covers a large board: the encoder caps the stored long edge at 2560 px. Excalidraw does not recolor images in dark mode, while shapes and text above the photo do change. Lower the backdrop's `opacity` (around 30-50) or give note panels more opacity so text reads in both themes, and inspect light and `--dark` renders.

## Existing Local Scenes

Use `excalidraw lint` for inspection without writes. `excalidraw render` preserves its source and writes only requested exports. Use `excalidraw repair` only when a separate, explicitly authorized copy should be changed. Read [excalidraw-local-operations.md](excalidraw-local-operations.md) for rendering flags, strict lint gates, repair authority modes, and pull semantics.

## Defaults

- Process nodes: rectangle, palette color.
- Decisions: diamond, palette color.
- Start/end: ellipse, palette color.
- Lane frames: palette background and stroke.
- Default text uses Excalidraw font family `5` and moderate sizes.
- Declared code labels use monospace font family `3` with 16px padding by default.

For why diamond labels need generous node padding (bound text lays out in the shape's inscribed area), read the padding-geometry explanation in [excalidraw.md](excalidraw.md).

## Pre-Write Checklist

- Validate generated content before writing to a real workspace scene. For flow specs, use `excalidraw flowchart --spec flow.yaml --out preview.scene.json`.
- Use `scene validate --add add.json --out preview.scene.json` to check native authoring payloads without API credentials.
- Treat validation as schema/normalization verification. Only promise a PNG or screenshot preview after a render succeeds.
- Confirm every same-payload reference uses `tempId` or a real persisted ID.
- Prefer `label` for shape text.
- Use one bound label only for uniformly prose or uniformly technical content; for a mixed card, group separate monospace and sans-serif text elements with the card and keep arrows bound to the card shape.
- Declare code with `label.kind: "code"`; do not imitate it with centered ordinary text.
- Use bound edge labels only for short phrases and standalone annotations for longer explanations.
- Bind arrows with `startBinding` and `endBinding`.
- Use diagonal routing for clear offset relationships and orthogonal routing for dense or rectilinear layouts.
- Use semantic sides/offsets for deliberate ports and absolute `waypoints` only for intermediate routing constraints.
- Declare a horizontal or vertical axis for relationships that must remain straight.
- Check `frameId` values point to frames.
- Choose `layout.mode` deliberately; use `pinned` or `locked` for geometry the automatic pass must not move.
- Use semantic segment `locks` only for orthogonal arrows and include `near` when the axis value could match more than one segment.
- Use `scene edit` for incremental changes and `scene replace` only for intentional full replacement.
- Require zero strict diagnostics before publishing and successful readback after a write. Inspect the fetched scene when the work is visual and browser execution is available; check both themes only for theme-sensitive work.
