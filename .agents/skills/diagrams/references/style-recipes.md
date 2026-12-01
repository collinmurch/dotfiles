# Style Recipes

Use these recipes when the user wants a polished diagram but does not specify a
palette. Prefer Mermaid frontmatter for source-controlled style, and use CLI
flags for output sizing or Excalidraw-specific rendering.

## Mermaid Frontmatter

Default hand-drawn light style:

```mermaid
---
config:
  theme: base
  look: handDrawn
  fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  themeVariables:
    primaryColor: "#e8f1ff"
    primaryBorderColor: "#2563eb"
    primaryTextColor: "#172033"
    secondaryColor: "#f7f3e8"
    secondaryBorderColor: "#b7791f"
    tertiaryColor: "#ecfdf3"
    tertiaryBorderColor: "#15803d"
    lineColor: "#526071"
---
flowchart LR
    A[Receive a request] --> B[payments-api]:::technical
    B --> C[Return the account summary]
    classDef technical font-family:TX-02\,JetBrains Mono\,monospace
```

## Semantic Typography

Use the system UI sans-serif stack for titles, sentences, questions, annotations,
and explanatory edge labels. It resolves to the platform's native interface font
and always ends in the generic `sans-serif` family.

Use `"TX-02", "JetBrains Mono", monospace` for short machine-readable text:
code, commands, file paths, identifiers, URLs and endpoints, payload fields, and
the names of services, systems, components, databases, queues, or topics. Do not
use monospace for every node merely because the diagram is technical.

Use a single node-label style only when the complete label is uniformly prose or
uniformly technical. For uniformly technical flowchart nodes, assign a semantic
class. Escape the fallback-stack commas because Mermaid otherwise treats them as
separators between style properties:

```mermaid
flowchart LR
    Request[Receive an account request]
    Service[accounts-api]:::technical
    Result[Return the account summary]

    Request --> Service --> Result
    classDef technical font-family:TX-02\,JetBrains Mono\,monospace
```

For a mixed card, keep the technical name and prose explanation as separate text
runs within the node so each retains its semantic font. Mermaid keeps arrows
attached to the surrounding node:

```mermaid
flowchart LR
    A["<span style='font-family: TX-02, JetBrains Mono, monospace'>accounts-api</span><br/><span style='font-family: system-ui, sans-serif'>Returns account details</span>"]
    A --> B[Continue]
```

Prefer classing a whole node when its label is primarily a technical name. Use
inline HTML sparingly because it is specific to diagram types and render targets
that support HTML labels. If a Mermaid diagram family cannot target the desired
text independently, keep a mixed label sans-serif instead of making the entire
node or diagram monospace.

Dark presentation style:

```mermaid
---
config:
  theme: base
  look: handDrawn
  themeVariables:
    background: "#111827"
    mainBkg: "#1f2937"
    primaryColor: "#263449"
    primaryBorderColor: "#60a5fa"
    primaryTextColor: "#f9fafb"
    lineColor: "#9ca3af"
    clusterBkg: "#172033"
    clusterBorder: "#4b5563"
---
flowchart TD
    A[Client] --> B[API] --> C[(Store)]
```

## Semantic Flowchart Classes

Use `classDef` for semantic color, especially when converting to native
Excalidraw flowchart shapes:

```mermaid
classDef input fill:#e8f1ff,stroke:#2563eb,color:#172033
classDef process fill:#ecfdf3,stroke:#15803d,color:#172033
classDef decision fill:#f7f3e8,stroke:#b7791f,color:#172033
classDef risk fill:#fff1f2,stroke:#be123c,color:#172033
```

For diagrams that may be rendered on different backgrounds, make node styles
self-contained: each class should set a fill, stroke, and text color with enough
local contrast to read without help from the canvas. Choose colors that fit the
diagram; this is a contrast principle, not a palette prescription.

With `look: handDrawn`, near-white fills can make hachure look like harsh
striping. If the sketch texture competes with labels, move the fill away from
white or choose a more saturated/muted fill before abandoning the hand-drawn
look.

## Light and Dark Variants

When both light and dark outputs need to look polished, prefer separate Mermaid
variants or separate rendered assets. This is especially true for Excalidraw
image embeds: transparent PNGs render as authored, while opaque light images may
receive Excalidraw's dark-mode image filtering. Keep semantic colors in the
Mermaid source instead of depending on that viewer behavior.

For dark variants, any single text variable is usually incomplete. Review the
Mermaid surfaces that commonly affect readability:

- `lineColor` and `defaultLinkColor` for arrows and connector lines.
- `textColor` for labels and diagram-level text that sit on the background.
- `nodeTextColor` for default flowchart node text.
- `primaryTextColor`, `secondaryTextColor`, and `tertiaryTextColor` for default
  node and edge-label text.
- `titleColor` for subgraph and diagram titles.
- `edgeLabelBackground` for label pills on connectors.
- `clusterBkg` and `clusterBorder` for subgraph containers.
- An explicit `color` on each `classDef` and styled legend node.
- `primaryColor`, `secondaryColor`, `tertiaryColor`, `mainBkg`, and `nodeBorder`
  when relying on Mermaid's default node styles instead of explicit `classDef`
  fills and strokes.

For Excalidraw image embeds, use `--background transparent` when the asset
should sit directly on the canvas, or an explicit opaque background when the
diagram is meant to be a panel. For docs, GitHub, and other light-page targets,
prefer an explicit white or light background.

## Size Recipes

- Small inline doc diagram: `--scale 2`, compact labels, `flowchart LR`.
- Architecture overview: `--scale 2`, `flowchart TB`, group with subgraphs, split
  into multiple diagrams when crossing 15 nodes.
- Presentation export on light backgrounds: `--scale 3 --background "#ffffff" --palette light`
  for Mermaid PNGs, or `--padding 32 --scale 3` for Excalidraw PNGs.
- Presentation export on dark backgrounds: `--scale 3 --background transparent --palette dark`
  for transparent Mermaid PNGs, or `--background "#111827" --palette dark` for
  opaque dark PNGs.
- Excalidraw flowcharts: use `--native` with stable node IDs when editability
  matters, or the flow spec for large flows. Use an image embed when faithful
  Mermaid rendering matters more than editing individual shapes.

## Excalidraw CLI Style Flags

Use these only when the user asks for a stronger Excalidraw look:

```bash
bun run <skill-dir>/scripts/diagrams.mjs mermaid excalidraw /abs/path/diagram.mmd --svg /abs/path/diagram.svg --roughness 2 --stroke-width 2 --opacity 95
bun run <skill-dir>/scripts/diagrams.mjs excalidraw render /abs/path/scene.excalidraw --png /abs/path/scene.png --scale 2
```

## Freeform Excalidraw Palettes

`excalidraw compose` accepts the same `soft`, `jewel`, and `mono` palette names as flow specs. Set the palette once and apply reusable roles to individual skeletons:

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
    { "type": "frame", "id": "system", "x": 20, "y": 20, "width": 620, "height": 320, "name": "System", "style": "panel" },
    { "type": "rectangle", "id": "api", "x": 80, "y": 120, "width": 200, "height": 90, "label": { "text": "API" }, "style": "card" },
    { "type": "rectangle", "id": "vendor", "x": 380, "y": 120, "width": 200, "height": 90, "label": { "text": "Vendor" }, "style": ["card", "external"] },
    { "type": "arrow", "id": "request", "start": { "id": "api", "side": "right" }, "end": { "id": "vendor", "side": "left" }, "style": "edge" }
  ]
}
```

Built-in roles are `card`, `panel`, `decision`, `note`, `success`, `edge`, and `title`. Arrays merge left to right; direct element and label fields override every reusable style. Use frames for large styled panels so the connector router recognizes them as containers rather than obstacles.
