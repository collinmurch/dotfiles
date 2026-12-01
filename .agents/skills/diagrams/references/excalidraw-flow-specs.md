# Excalidraw Flow Specs

Use a flow spec for graph-shaped flows and swimlanes when the CLI should choose node positions and connector routes.

## Command

Build and validate a local scene without credentials:

```bash
bun run <skill-dir>/scripts/diagrams.mjs excalidraw flowchart --spec /abs/path/flow.yaml --out /abs/path/preview.scene.json
```

For a Plus workspace edit, the compatibility route accepts `--scene` and appends only the generated elements:

```bash
bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scene flowchart --scene SCENE_ID --spec /abs/path/flow.yaml --validate --out /abs/path/preview.scene.json
```

## Format and Styling

```yaml
title: Work Discovery Flow
style:
  palette: jewel
  lanes:
    backgroundColor: "#eef2ff"
  nodes:
    default:
      strokeWidth: 2
    decision:
      backgroundColor: "#fde68a"
  edges:
    strokeColor: "#334155"
styles:
  risk:
    backgroundColor: "#ffe4e6"
    strokeColor: "#be123c"
lanes:
  - Requester
  - API
nodes:
  start:
    lane: Requester
    type: start
    text: Need identified
  auth:
    lane: API
    type: decision
    text: Allowed?
    style: risk
  payload:
    lane: API
    text: const id = request.id; return id;
    label:
      kind: code
      padding: 16
    style:
      width: 300
      height: 130
edges:
  - from: start
    to: auth
    label: Check
    style:
      strokeColor: "#7c3aed"
```

Built-in palettes are `soft`, `jewel`, and `mono`. Style keys pass through to Excalidraw elements. Common keys include `backgroundColor`, `strokeColor`, `strokeWidth`, `strokeStyle`, `roughness`, and `opacity`.

For code nodes, add `label: { kind: code, padding: 16 }` beside `text`, and give the node enough `width` and `height` in its style. Long edge labels can become standalone annotations during strict normalization.

## Layout and Swimlanes

- The same ordered spec produces deterministic layout. Keep node and edge declaration order stable when you review geometry across revisions.
- ELK creates layered ranks and edge routes. The CLI then maps nodes into declared lane columns.
- Lanes become `frame` elements with absolute `x`, `y`, `width`, and `height`. Assigned nodes use `frameId`, but all coordinates remain canvas coordinates.
- Lane frames share a uniform height and expand to contain their nodes. For manually composed lanes, size the frame before adding many nodes because later growth does not relayout its children.
- Branches, cross-lane connections, cycles, self-loops, and parallel edges remain editable native arrows.
- Put normal color and polish in the flow spec. Do not add a separate decorative edit pass.
- A Plus insertion rebases the new element indexes after existing content. It does not replace existing content.
