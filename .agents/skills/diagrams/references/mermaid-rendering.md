# Mermaid Rendering

Use this reference for direct Mermaid SVG/PNG rendering, output flags, configuration, and rendering pitfalls.

## Command

Write a `.mmd` file, then render it:

```bash
bun run <skill-dir>/scripts/diagrams.mjs mermaid render /abs/path/diagram.mmd --png /abs/path/diagram.png --scale 2
```

Prefer file input. When stdin is explicitly requested, pass `-` as the input path. With no output flag, the CLI writes `<input>.png` next to the input (`./diagram.png` for stdin).

## Options

| Flag | Purpose |
|------|---------|
| `--svg <path>` | Write Mermaid SVG |
| `--png <path>` | Write Mermaid PNG |
| `--scale <n>` | PNG pixel scale (default 2) |
| `--background <color>` | PNG background, or `transparent` (default `#ffffff`). Prefer transparent for Excalidraw image embeds and explicit white/light backgrounds for docs or GitHub. |
| `--width <n>` | Render viewport width |
| `--height <n>` | Render viewport height |
| `--theme <name>` | Mermaid theme |
| `--look <name>` | Mermaid look, e.g. `handDrawn` or `classic` |
| `--palette <light\|dark>` | Mermaid styling palette for default labels, arrows, and fills |
| `--config <json\|path>` | Extra Mermaid config JSON or path to JSON |

Configuration lives in Mermaid frontmatter or `--config`:

- Themes: `default`, `forest`, `dark`, `neutral`, `base`.
- Look: `classic` (traditional) or `handDrawn` (sketch-like, the skill default).
- Palette: `light` for dark text/arrows on light fills, or `dark` for light text/arrows on darker fills. This is separate from `--background`, so `--background transparent --palette dark` works for a dark canvas. Explicit Mermaid `classDef`, `style`, and `linkStyle` colors still win.
- Layout: `layout: dagre` (default) or `layout: elk` for complex diagrams.

## Pitfalls

- Treat the CLI as the validator. A failure at stage `parse` means the Mermaid source is invalid; fix the syntax and rerun.
- Prefer PNG when label formatting or the hand-drawn look matters. Mermaid SVGs can lose HTML-based bold/italic styling in embedded contexts, and vector hachure stays sharp, which can make `handDrawn` fills look harsher than the softened raster PNG.
- Avoid `{}` in comments.
- Use `<br>` rather than `\n` for line breaks in labels and notes.
- Keep one diagram per concept; split large diagrams into multiple focused views.
