# Excalidraw Connectors

Read this reference when a native Excalidraw scene needs deliberate ports, routes, waypoints, segment locks, or low-level Plus bindings.

## Bindings

In compose skeletons, bind arrows with compact `start` and `end` references. For low-level Plus `scene edit` additions, use explicit bindings:

```json
{
  "tempId": "edge",
  "type": "arrow",
  "startBinding": { "elementId": "source", "side": "right", "offset": -0.15 },
  "endBinding": { "elementId": "target", "side": "left", "offset": -0.15 },
  "routing": "orthogonal",
  "waypoints": [[240, 100], [240, 220]]
}
```

- Use `tempId` for new shapes referenced in the same payload. The CLI resolves it, fills binding modes, synchronizes `boundElements`, and aligns visible endpoints with persisted `fixedPoint` values.
- `start` and `end` are authoritative. `side` can be `left`, `right`, `top`, `bottom`, or `auto`. `offset` ranges from `-0.45` to `0.45`. Omit both for automatic boundary intersection and parallel-edge fan-out.
- Prefer semantic ports to low-level `fixedPoint`. They preserve intent across rectangles, diamonds, ellipses, and rotated bindable elements.

## Routes

- `orthogonal` is the default and avoids unrelated shapes. Use it for dense grids, swimlanes, and rectilinear flows.
- `diagonal` uses a direct diagonal when clear and an obstacle-free polyline when blocked. Use it for offset nodes and freeform architecture relationships.
- Use `straight` only when a connector must remain direct even if strict lint reports an obstruction. Use `curved` for a native rounded connector; `bend` controls the arc when no waypoint exists.
- Set `clearance` from 4 to 80 pixels when the default 16-pixel obstacle spacing is not suitable.
- The router retries alternate sides when an automatic facing port is blocked. Orthogonal routes remain editable native elbow arrows. Self-bindings get a visible loop.
- Parallel and reverse arrows get distinct automatic port offsets. Use explicit offsets or waypoints for a specific order. In `assist` or `auto`, higher `priority` values from `-100` to `100` claim routes first.

## Constraints

- Use absolute `waypoints: [[x, y], ...]` only for intermediate constraints. Do not include node centers or endpoints. Declared waypoints remain even when collinear; omit them for the smallest canonical unobstructed route. Legacy persisted `points` remain readable, but generated bound connectors derive their endpoints from the shapes.
- Do not author Excalidraw `fixedSegments`. Use semantic `locks: [{ "axis": "x"|"y", "value": 240, "near": [240, 180] }]`. `near` disambiguates matching segments.
- Set `axis: "horizontal"` or `axis: "vertical"` when a compose relationship must remain straight.
- Arrowhead fields accept `arrow`, `bar`, `dot`, `circle`, `circle_outline`, `triangle`, `triangle_outline`, `diamond`, `diamond_outline`, `crowfoot_one`, `crowfoot_many`, and `crowfoot_one_or_many`. Other standard styling, links, locking, grouping, and frame membership pass through official materialization.

## Validation

Strict lint rejects zero-length connectors, endpoints inside their nodes, and geometry that conflicts with persisted bindings. It also reports an undeclared diagonal between axis-aligned nodes, routes through unrelated shapes, text, or labels, and managed connector crossings or shared segments. Fix these results with an axis, ports, or waypoints.

Freeform compose preserves declared coordinates in `preserve` and `assist`. Use `auto` only when layered placement is acceptable. For lane-heavy graphs, start with a flow spec and use ports, locks, or waypoints only for deliberate exceptions.
