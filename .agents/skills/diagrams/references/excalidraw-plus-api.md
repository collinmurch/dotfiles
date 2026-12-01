# Excalidraw Plus API CLI

Use this reference before Excalidraw Plus workspace operations. Keep Mermaid/local export on the no-credentials path unless the user asks for a Plus page, workspace scene, collection, URL, or API-backed edit.

For auth, browser, or sandbox setup failures, read [setup.md](setup.md). Do not print API keys, tokens, or credential values.

After creating, updating, or finding a Plus scene, always give the user its share/workspace URL.

## Commands

List collections:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus collections list --pretty`

Create a scene:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scenes create --collection Public --name "Discovery Flow"`

Create a scene and upload local content in one step:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scenes create-from-content --collection Public --name "Discovery Flow" --content /abs/path/flow.scene.json`

`create-from-content` normalizes and strictly lints the complete local scene before creating anything remotely. It preserves supplied connector points and rejects compact authoring fields; run `excalidraw compose` before publication. After upload it fetches the persisted content and compares stable publication identities, element count and order, bounds, relationships, styles, persistent canvas state, and embedded files. Plus stores images inline in the scene content `files` map, so no separate upload step exists, and readback compares each file's data as well as its ID. Plus can rematerialize physical element IDs, so raw ID equality is not a success condition. If creation succeeds but upload or readback fails, the error includes the created scene ID, available URL metadata, a structured cause, and an exact `scene replace` recovery command; the CLI does not silently strand an unknown scene.

Fetch scene content:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scene content --scene SCENE_ID --out /abs/path/scene.json`

`--scene` accepts a raw scene id or a Plus share/workspace URL (`app.excalidraw.com/l|s/<workspace>/<scene>`); the scene id is the last path segment. To download an online scene straight to a local `.excalidraw`/SVG/PNG (including excalidraw.com `#json=` links, no API key needed), use `excalidraw pull`; read [excalidraw-local-operations.md](excalidraw-local-operations.md).

Search visible text and labels:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scene search --scene SCENE_ID --query "Allowed?"`

Get the clickable scene link:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scene url --scene SCENE_ID`

Use the returned `url` or `markdown` field in responses; workspace fallback links use `/s/{workspace}/{scene}`.
Create and write commands also return `links.url` and `links.markdown` after a successful API write.

MCP-style edit payloads:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scene edit --scene SCENE_ID --add /abs/path/add.json`

Validate an edit without calling the API:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scene edit --content /abs/path/scene.json --add /abs/path/add.json --validate --out /abs/path/next.scene.json`

With `--validate`, `--scene` is optional for `edit`, `replace`, `relabel`, and `flowchart`: a validate-only run uses `--content` if given, or starts from an empty local scene, and never calls the API.

Validate native authoring payloads before any API call:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scene validate --add /abs/path/add.json --out /abs/path/preview.scene.json`

Replace the entire scene only when intentional:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scene replace --scene SCENE_ID --content /abs/path/scene.json`

Generate a swimlane flowchart from a compact spec:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scene flowchart --scene SCENE_ID --spec /abs/path/flow.yaml --validate --out /abs/path/preview.scene.json`

For the flow spec format, labels, and swimlane layout, read [excalidraw-flow-specs.md](excalidraw-flow-specs.md).

Render a PNG verification image:

`bun run <skill-dir>/scripts/diagrams.mjs excalidraw plus scene screenshot --scene SCENE_ID --out /abs/path/preview.png --padding 32`

The screenshot command also accepts `--background`, `--dark`, and `--scale`. `--dark` requests Excalidraw's dark export transformation. Check both viewer modes when the scene uses theme-dependent colors or must work in both themes.

If Chromium fails to launch, use `scene validate --out` as the fallback and do not promise a visual preview.

## API vs MCP

The REST API works with scene content objects and element arrays. MCP tools add authoring conveniences such as `tempId`, `label`, and grouped `add/update/delete`.

The CLI copies the useful MCP ergonomics without requiring the MCP server:

- `tempId` can be used inside one edit payload for same-request references.
- `label` on a shape expands into a bound Excalidraw text element.
- Arrow bindings update the target elements' `boundElements`.
- Local regular arrows use native `focus`/`gap` bindings. The Plus wire codec derives boundary `fixedPoint`/`mode` bindings from the complete final scene; never hand-maintain both dialects in authoring payloads.
- `scene edit` reads current content, builds a PATCH payload, and preserves unrelated elements.
- `scene validate` resolves MCP-style payloads and writes the final scene JSON without calling the API.
- `scenes create-from-content` creates the Plus scene and then uploads normalized local content with PUT.
- `scene replace` reconciles active elements by stable `publishId`, reuses matching server physical IDs with a newer Excalidraw version, assigns a fresh physical ID on collisions, and sends deletion tombstones for omitted elements.
- Full-scene create and replace commands preserve supplied geometry and reject compact compose skeletons. Materialize skeletons with `excalidraw compose` first.
- Generated writes require zero strict geometry diagnostics. Incremental edits lint changed/generated elements without repositioning unrelated user-authored content.
- Every successful content write is fetched and structurally compared with the validated local result before the command reports success.
- Successful edit and replace `--out` files contain fetched persisted content and therefore use Plus physical IDs.
- Plus may retain deleted elements as tombstones in fetched content. Lint, readback comparison, and rendering ignore those tombstones; the fetched JSON keeps them because it is the exact server representation.

## Plus Theme Behavior

Plus does not persist `appState.theme`, and the infinite canvas follows each viewer's UI theme. Use theme-native scenes by default: author with light colors, set `viewBackgroundColor` to `#ffffff`, and do not add a background rectangle. Excalidraw then applies its own light or dark display behavior.

The exception is a photo backdrop: a locked image with the `canvas-background` role, authored as described in [excalidraw-authoring.md](excalidraw-authoring.md). Excalidraw does not recolor images by theme, so inspect both `scene screenshot` and `scene screenshot --dark` after publishing one.

Do not use a locked dark rectangle to force a dark Plus canvas. It is normal scene content, and Excalidraw can transform its color in dark mode. A fixed dark appearance is not reliable across viewer themes.

Existing diagrams-skill canvas-background elements are legacy content. Do not add or grow them. For palette-wide or background-wide changes, create a new scene rather than replacing a scene that may be open in a live editor: the editor can restore stale elements after a replacement.

Prefer `scene edit` over raw replace unless intentionally replacing everything.
For brand-new scenes from local `.excalidraw`/scene JSON, prefer `scenes create-from-content`.
Before pushing converted Mermaid content, check the conversion summary: `"native": false` means the scene is one embedded image, and a workspace scene should normally hold editable elements; read [excalidraw.md](excalidraw.md).

## Failure Modes

- `auth`: missing or invalid API key. Read [setup.md](setup.md).
- `api`: Plus API rejected the request. Check the compact JSON error and fix the payload, scene ID, or permissions.
- `args`: command or file input is malformed.
- `network`: fetch failed before the API returned JSON.
- `browser`: Chromium failed to launch; read [setup.md](setup.md). Until it launches, only schema validation is available.

## Recovery

For partial or uncertain writes:

1. Fetch current content with `scene content --out recovery.scene.json`.
2. Search for expected labels with `scene search`.
3. Re-run the intended edit with `--content recovery.scene.json --validate --out next.scene.json`.
4. Inspect or screenshot the validated output only if browser execution is available.
5. Apply with `scene edit` once the patch is right.

If a full replace went wrong, restore from a saved content file with `scene replace --scene SCENE_ID --content backup.scene.json`.

For final verification:

1. Render and inspect the validated local scene when browser execution is available. Otherwise, record that only structural validation was possible.
2. Complete the Plus write and confirm its `verification.ok` result.
3. For visual work, run `scene screenshot --scene SCENE_ID --out published.png`; it fetches the published scene before rendering.
4. For theme-sensitive work, also run `scene screenshot --scene SCENE_ID --out published-dark.png --dark`.
5. Inspect the required images. Structural readback cannot detect every visual collision or theme transformation.

`render`, `pull`, and `scene screenshot` report read-only `diagnostics` for existing content. Fix warnings at their authoring source rather than globally normalizing a user-authored canvas.
