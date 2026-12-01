// Entry point bundled and injected into the headless browser page. It exposes
// functions on the window that run the official Mermaid -> Excalidraw conversion
// and Excalidraw's own SVG/PNG export with the browser's real layout engine
// (accurate getBBox / text metrics) and real Excalifont, so no headless metric
// mocking is needed and exported images match what Excalidraw draws.
import { parseMermaidToExcalidraw } from "@excalidraw/mermaid-to-excalidraw";
import { convertToExcalidrawElements, exportToSvg, exportToBlob, restore } from "@excalidraw/excalidraw";
import mermaid from "mermaid";

declare global {
  interface Window {
    __convertMermaid: (definition: string, config: unknown) => Promise<{ elements: unknown[]; files: Record<string, unknown> }>;
    __convertSkeletons: (elements: unknown[]) => unknown[];
    __restoreScene: (scene: Record<string, unknown>) => unknown;
    __renderMermaid: (definition: string, config: unknown) => Promise<string>;
    __exportSvg: (
      elements: unknown[],
      files: Record<string, unknown>,
      appState: Record<string, unknown>,
      padding: number,
    ) => Promise<string>;
    __exportPng: (
      elements: unknown[],
      files: Record<string, unknown>,
      appState: Record<string, unknown>,
      padding: number,
      scale: number,
    ) => Promise<string>;
  }
}

type ExportOpts = Parameters<typeof exportToSvg>[0];

window.__renderMermaid = async (definition, config) => {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "loose",
    ...(config && typeof config === "object" ? config : {}),
  });
  const id = `diagram-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const { svg } = await mermaid.render(id, definition);
  return svg;
};

window.__convertMermaid = async (definition, config) => {
  const { elements, files } = await parseMermaidToExcalidraw(definition, config as Parameters<typeof parseMermaidToExcalidraw>[1]);
  const converted = convertToExcalidrawElements(
    elements as Parameters<typeof convertToExcalidrawElements>[0],
    { regenerateIds: false },
  );
  const fileMap = (files ?? {}) as Record<string, { dataURL?: string }>;
  const els = converted as Array<Record<string, unknown>>;
  for (const element of els) {
    if (element.type === "image") {
      fitImageToIntrinsicSize(element, fileMap);
    }
    // Container-bound labels must not auto-resize: native Excalidraw bound text
    // is fixed to its container, but the converter leaves autoResize on, and the
    // app's on-load relayout of an auto-resizing bound label clips the first and
    // last glyphs. Fixing the text to its container matches native behavior.
    if (element.type === "text" && element.containerId) {
      element.autoResize = false;
    }
  }
  return { elements: els, files: fileMap };
};

window.__convertSkeletons = (elements) =>
  convertToExcalidrawElements(
    elements as Parameters<typeof convertToExcalidrawElements>[0],
    { regenerateIds: false },
  );

window.__restoreScene = (scene) => restore(
  scene as Parameters<typeof restore>[0],
  null,
  null,
  { repairBindings: true, refreshDimensions: false },
);

// Excalidraw's own SVG export. It inlines the fonts it uses (Excalifont) into the
// SVG by default, so the output is self-contained and renders correctly anywhere.
window.__exportSvg = async (elements, files, appState, padding) => {
  const svg = await exportToSvg({
    elements: elements as ExportOpts["elements"],
    appState: appState as ExportOpts["appState"],
    files: (files ?? {}) as ExportOpts["files"],
    exportPadding: padding,
  });
  return svg.outerHTML;
};

// Excalidraw's own PNG export, rasterized by the browser's real canvas with
// Excalifont loaded. `scale` multiplies the pixel dimensions for crispness.
// Returns base64 (binary cannot cross the page boundary directly).
window.__exportPng = async (elements, files, appState, padding, scale) => {
  const blob = await exportToBlob({
    elements: elements as ExportOpts["elements"],
    appState: appState as ExportOpts["appState"],
    files: (files ?? {}) as ExportOpts["files"],
    mimeType: "image/png",
    exportPadding: padding,
    getDimensions: (width: number, height: number) => ({ width: width * scale, height: height * scale, scale }),
  });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
};

// For the image fallback, Mermaid sizes the SVG by its constrained on-screen
// width (e.g. 300px), not its intrinsic viewBox, so the embedded image lands
// tiny. Resize the element to the viewBox and stamp matching width/height on the
// SVG so it renders at full size wherever it is embedded.
const fitImageToIntrinsicSize = (
  element: Record<string, unknown>,
  files: Record<string, { dataURL?: string }>,
) => {
  const fileId = String(element.fileId ?? "");
  const dataURL = files[fileId]?.dataURL;
  if (!dataURL || !dataURL.startsWith("data:image/svg+xml")) {
    return;
  }
  const svg = decodeURIComponent(escape(atob(dataURL.split(",")[1])));
  const viewBox = svg.match(/viewBox="[\d.+-]+ [\d.+-]+ ([\d.]+) ([\d.]+)"/);
  if (!viewBox) {
    return;
  }
  const width = Math.round(Number(viewBox[1]));
  const height = Math.round(Number(viewBox[2]));
  element.width = width;
  element.height = height;
  const sized = svg
    .replace(/(<svg[^>]*?)\swidth="[^"]*"/, "$1")
    .replace(/(<svg[^>]*?)\sheight="[^"]*"/, "$1")
    .replace(/<svg/, `<svg width="${width}" height="${height}"`);
  files[fileId].dataURL = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(sized)))}`;
};
