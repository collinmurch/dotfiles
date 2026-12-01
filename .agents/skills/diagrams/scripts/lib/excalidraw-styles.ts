type JsonObject = Record<string, any>;

export type ExcalidrawPaletteName = "soft" | "jewel" | "mono";
export type ElementStyle = Record<string, string | number | boolean | null | undefined>;

export type FlowPalette = {
  title: ElementStyle;
  lane: ElementStyle;
  edge: ElementStyle;
  edgeLabel: ElementStyle;
  node: Record<string, ElementStyle>;
};

export type ReusableElementStyle = Record<string, unknown> & {
  element?: ElementStyle;
  label?: ElementStyle;
};

export const paletteFor = (name: ExcalidrawPaletteName = "soft"): FlowPalette => {
  const title = { fontSize: 28, fontFamily: 5, textAlign: "center", verticalAlign: "top" };
  const palettes: Record<ExcalidrawPaletteName, FlowPalette> = {
    soft: {
      title: { ...title, strokeColor: "#172033" },
      lane: { backgroundColor: "#f8f9fa", strokeColor: "#ced4da" },
      edge: { strokeColor: "#526071" },
      edgeLabel: { strokeColor: "#526071" },
      node: {
        default: { strokeColor: "#2563eb" },
        process: { backgroundColor: "#d0ebff" },
        decision: { backgroundColor: "#fff3bf", strokeColor: "#b7791f" },
        start: { backgroundColor: "#d3f9d8", strokeColor: "#15803d" },
      },
    },
    jewel: {
      title: { ...title, strokeColor: "#111827" },
      lane: { backgroundColor: "#f8fafc", strokeColor: "#94a3b8" },
      edge: { strokeColor: "#334155" },
      edgeLabel: { strokeColor: "#334155" },
      node: {
        default: { strokeColor: "#334155" },
        process: { backgroundColor: "#dbeafe", strokeColor: "#2563eb" },
        decision: { backgroundColor: "#fef3c7", strokeColor: "#d97706" },
        start: { backgroundColor: "#dcfce7", strokeColor: "#16a34a" },
      },
    },
    mono: {
      title: { ...title, strokeColor: "#111827" },
      lane: { backgroundColor: "#f8fafc", strokeColor: "#cbd5e1" },
      edge: { strokeColor: "#475569" },
      edgeLabel: { strokeColor: "#475569" },
      node: {
        default: { backgroundColor: "#f1f5f9", strokeColor: "#334155" },
        process: {},
        decision: { backgroundColor: "#e2e8f0" },
        start: { backgroundColor: "#ffffff" },
      },
    },
  };
  return palettes[name] ?? palettes.soft;
};

export const applyReusableStyles = (
  skeletons: unknown[],
  paletteName: ExcalidrawPaletteName,
  customStyles: Record<string, ReusableElementStyle>,
) => skeletons.map((candidate) => {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return candidate;
  }
  const skeleton = structuredClone(candidate) as JsonObject;
  const selections = Array.isArray(skeleton.style) ? skeleton.style : skeleton.style === undefined ? [] : [skeleton.style];
  delete skeleton.style;
  if (selections.length === 0) {
    return skeleton;
  }
  const resolved = selections.map((selection: unknown) => resolveReusableStyle(selection, paletteName, customStyles));
  const elementStyle = Object.assign({}, ...resolved.map((style) => style.element));
  const labelStyle = Object.assign({}, ...resolved.map((style) => style.label));
  const label = skeleton.label && typeof skeleton.label === "object" && !Array.isArray(skeleton.label)
    ? skeleton.label as JsonObject
    : undefined;
  return {
    ...elementStyle,
    ...skeleton,
    ...(label || Object.keys(labelStyle).length > 0
      ? { label: { ...labelStyle, ...(label ?? {}) } }
      : {}),
  };
});

const resolveReusableStyle = (
  selection: unknown,
  paletteName: ExcalidrawPaletteName,
  customStyles: Record<string, ReusableElementStyle>,
) => {
  if (typeof selection === "string") {
    const custom = customStyles[selection];
    if (custom !== undefined) {
      if (!custom || typeof custom !== "object" || Array.isArray(custom)) {
        throw new Error(`Compose style "${selection}" must be a JSON object.`);
      }
      return splitStyle(custom);
    }
    const builtin = builtInStyles(paletteName)[selection];
    if (!builtin) {
      throw new Error(`Unknown compose style "${selection}".`);
    }
    return builtin;
  }
  if (!selection || typeof selection !== "object" || Array.isArray(selection)) {
    throw new Error("Compose element style must be a name, style object, or array of them.");
  }
  return splitStyle(selection as ReusableElementStyle);
};

const splitStyle = (style: ReusableElementStyle) => {
  const { element, label, ...flat } = style;
  return {
    element: cleanStyle({ ...flat, ...(element ?? {}) }),
    label: cleanStyle(label),
  };
};

const builtInStyles = (paletteName: ExcalidrawPaletteName): Record<string, { element: ElementStyle; label: ElementStyle }> => {
  const palette = paletteFor(paletteName);
  const card = { ...palette.node.default, ...palette.node.process, fillStyle: "solid", strokeWidth: 2 };
  const decision = { ...palette.node.default, ...palette.node.decision, fillStyle: "solid", strokeWidth: 2 };
  const success = { ...palette.node.default, ...palette.node.start, fillStyle: "solid", strokeWidth: 2 };
  const label = { strokeColor: String(palette.title.strokeColor ?? "#172033") };
  return {
    card: { element: card, label },
    panel: { element: { ...palette.lane, fillStyle: "solid", strokeWidth: 2 }, label },
    decision: { element: decision, label },
    note: { element: decision, label },
    success: { element: success, label },
    edge: { element: { ...palette.edge, strokeWidth: 2 }, label: palette.edgeLabel },
    title: { element: palette.title, label: {} },
  };
};

const cleanStyle = (style?: Record<string, unknown>) => {
  const result: ElementStyle = {};
  for (const [key, value] of Object.entries(style ?? {})) {
    if (
      value !== undefined
      && value !== null
      && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    ) {
      result[key] = value;
    }
  }
  return result;
};
