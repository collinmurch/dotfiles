import { describe, expect, test } from "bun:test";
import {
  DEFAULT_MERMAID_FONT_FAMILY,
  mermaidFontConfig,
  mermaidPaletteConfig,
  mermaidPaletteThemeConfig,
  mergeMermaidConfigs,
  parseArgs,
  parseMermaidPalette,
  sceneIsNative,
  shouldUseImageFallback,
} from "./mermaid-to-excalidraw.ts";

describe("output flags", () => {
  test("uses --out as the canonical scene output", () => {
    expect(parseArgs(["diagram.mmd", "--out", "diagram.excalidraw"]).out).toBe("diagram.excalidraw");
  });

  test("keeps --excalidraw as an alias and rejects both together", () => {
    expect(parseArgs(["diagram.mmd", "--excalidraw", "diagram.excalidraw"]).out).toBe("diagram.excalidraw");
    expect(() => parseArgs(["diagram.mmd", "--out", "a", "--excalidraw", "b"])).toThrow(/only one/);
  });
});

describe("sceneIsNative", () => {
  test("a single embedded image is not native", () => {
    expect(sceneIsNative({ elements: [{ type: "image", fileId: "f1" }] })).toBe(false);
  });

  test("shapes and arrows are native", () => {
    expect(
      sceneIsNative({
        elements: [
          { type: "rectangle" },
          { type: "arrow" },
          { type: "text", text: "Label" },
        ],
      }),
    ).toBe(true);
  });

  test("deleted shapes do not make an image scene native", () => {
    expect(
      sceneIsNative({
        elements: [
          { type: "rectangle", isDeleted: true },
          { type: "image", fileId: "f1" },
        ],
      }),
    ).toBe(false);
  });

  test("an empty scene is not native", () => {
    expect(sceneIsNative({ elements: [] })).toBe(false);
  });
});

describe("shouldUseImageFallback", () => {
  test("sequence diagrams stay native by default", () => {
    expect(shouldUseImageFallback("sequenceDiagram\n  A->>B: Hi", { native: false })).toBe(false);
  });

  test("flowcharts embed as images unless native is requested", () => {
    expect(shouldUseImageFallback("flowchart TD\n  A-->B", { native: false })).toBe(true);
  });

  test("native flowcharts skip the image fallback", () => {
    expect(shouldUseImageFallback("flowchart TD\n  A-->B", { native: true })).toBe(false);
  });

  test("class diagrams embed as images even if native is requested", () => {
    expect(shouldUseImageFallback("classDiagram\n  class A", { native: true })).toBe(true);
  });
});

describe("parseMermaidPalette", () => {
  test("accepts light and dark", () => {
    expect(parseMermaidPalette("light", "--palette")).toBe("light");
    expect(parseMermaidPalette("dark", "--palette")).toBe("dark");
  });

  test("rejects unknown palettes", () => {
    expect(() => parseMermaidPalette("auto", "--palette")).toThrow('--palette must be "light" or "dark"');
  });
});

describe("mergeMermaidConfigs", () => {
  test("uses the portable system sans-serif stack for prose", () => {
    expect(mermaidFontConfig()).toEqual({
      fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    });
    expect(DEFAULT_MERMAID_FONT_FAMILY).toBe(
      'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    );
  });

  test("allows explicit font configuration to override the default stack", () => {
    expect(
      mergeMermaidConfigs(
        mermaidFontConfig(),
        { fontFamily: "Arial, sans-serif" },
      ).fontFamily,
    ).toBe("Arial, sans-serif");
  });

  test("merges theme variables without dropping earlier keys", () => {
    expect(
      mergeMermaidConfigs(
        { themeVariables: { fontSize: "20px", primaryTextColor: "#111111" } },
        mermaidPaletteConfig("dark"),
        { themeVariables: { primaryTextColor: "#ffffff" } },
      ).themeVariables,
    ).toMatchObject({
      fontSize: "20px",
      primaryColor: "#263449",
      primaryTextColor: "#ffffff",
    });
  });

  test("merges flowchart config without dropping layout safeguards", () => {
    expect(
      mergeMermaidConfigs(
        { flowchart: { htmlLabels: false, padding: 40 } },
        { flowchart: { curve: "basis" } },
      ).flowchart,
    ).toEqual({ htmlLabels: false, padding: 40, curve: "basis" });
  });

  test("later scalar values override earlier ones", () => {
    expect(mergeMermaidConfigs({ theme: "base" }, { theme: "dark" }).theme).toBe("dark");
  });

  test("palette default theme does not override an explicit theme", () => {
    expect(mergeMermaidConfigs(mermaidPaletteThemeConfig("dark"), { theme: "neutral" }).theme).toBe("neutral");
  });
});
