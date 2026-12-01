# Advanced Mermaid Features

Read this reference when a diagram needs custom themes, layout, interaction, or host integration. For normal typography and palette choices, read [style-recipes.md](style-recipes.md). For file export, read [mermaid-rendering.md](mermaid-rendering.md).

## Configuration

Put Mermaid configuration in YAML frontmatter:

```mermaid
---
config:
  theme: base
  look: handDrawn
  layout: dagre
  themeVariables:
    primaryColor: "#e8f1ff"
    primaryTextColor: "#172033"
    primaryBorderColor: "#2563eb"
    lineColor: "#526071"
---
flowchart LR
    A[Start] --> B[Finish]
```

Built-in themes are `default`, `forest`, `dark`, `neutral`, and `base`. Use `base` when you set `themeVariables`. The looks are `classic` and `handDrawn`.

For a complex graph, ELK can improve automatic layout:

```mermaid
---
config:
  layout: elk
  elk:
    mergeEdges: true
    nodePlacementStrategy: BRANDES_KOEPF
---
flowchart TD
    A --> B
    A --> C
    B --> D
    C --> D
```

ELK placement strategies include `SIMPLE`, `NETWORK_SIMPLEX`, `LINEAR_SEGMENTS`, and `BRANDES_KOEPF`. Use ELK when Dagre produces many crossings. Split a diagram when layout changes cannot make it clear.

The older inline initialization directive remains valid when frontmatter is not available:

```mermaid
%%{init: {'theme': 'forest'}}%%
flowchart LR
    A --> B
```

Prefer frontmatter in source-controlled diagrams.

## Flowchart Styling

Use `classDef` for reusable styles, `style` for one node, and `linkStyle` for edges by their declaration index:

```mermaid
flowchart LR
    A[Normal]
    B[Warning]:::warning
    C[Failure]

    A --> B --> C

    classDef warning fill:#fdcb6e,stroke:#b7791f,color:#172033
    style C fill:#fff1f2,stroke:#be123c,color:#172033
    linkStyle 1 stroke:#be123c,stroke-width:2px
```

Subgraphs can be styled by their ID or title token:

```mermaid
flowchart TB
    subgraph frontend[Frontend]
        A[Web]
    end
    subgraph backend[Backend]
        B[API]
    end
    A --> B
    style frontend fill:#e3f2fd,stroke:#2196f3
    style backend fill:#fff3e0,stroke:#ff9800
```

Diagram-family references contain syntax that is specific to those families.

## Links and Tooltips

Flowchart `click` statements add links. The optional third argument is the tooltip:

```mermaid
flowchart LR
    A[API documentation] --> B[Dashboard]
    click A "https://api.example.com" "Open API documentation"
    click B "https://dashboard.example.com" "Open service dashboard"
```

Sequence diagrams use participant links:

```mermaid
sequenceDiagram
    participant A as Service A
    participant B as Service B
    link A: Dashboard @ https://dashboard.example.com
    A->>B: Request
```

Links can be inactive in sanitized or static hosts. Do not rely on a link to communicate required diagram content.

## Comments and Accessibility

Use `%%` for a Mermaid comment:

```mermaid
flowchart LR
    %% Explain only behavior that the diagram does not make clear.
    A --> B
```

For an accessible diagram:

- Use strong text and background contrast.
- Do not use color as the only signal.
- Use descriptive labels.
- Keep the graph small enough to follow in reading order.

## Host Integration

Markdown hosts that support Mermaid accept a fenced `mermaid` block.

For a responsive HTML host, constrain the container and initialize Mermaid once:

```html
<div style="max-width: 100%; overflow: auto;">
  <pre class="mermaid">flowchart LR
    A --&gt; B
  </pre>
</div>
<script type="module">
  import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";
  mermaid.initialize({ startOnLoad: true, theme: "base", look: "handDrawn" });
</script>
```

In React or another component framework, initialize Mermaid once and call its render lifecycle after the container is mounted. Keep the diagram source separate from component control flow when possible.
