import { describe, expect, test } from "bun:test";
import { applyReusableStyles } from "./excalidraw-styles.ts";

describe("reusable compose styles", () => {
  test("applies built-in card colors from the selected palette", () => {
    const [styled] = applyReusableStyles([
      { id: "card", type: "rectangle", style: "card", label: { text: "Card" } },
    ], "jewel", {}) as any[];

    expect(styled.backgroundColor).toBe("#dbeafe");
    expect(styled.strokeColor).toBe("#2563eb");
    expect(styled.label.strokeColor).toBe("#111827");
    expect(styled.style).toBeUndefined();
  });

  test("keeps explicit element and label properties authoritative", () => {
    const [styled] = applyReusableStyles([
      {
        id: "card",
        type: "rectangle",
        style: "card",
        backgroundColor: "#123456",
        label: { text: "Card", strokeColor: "#ffffff" },
      },
    ], "soft", {}) as any[];

    expect(styled.backgroundColor).toBe("#123456");
    expect(styled.label.strokeColor).toBe("#ffffff");
  });

  test("composes named and inline reusable styles", () => {
    const [styled] = applyReusableStyles([
      { id: "card", type: "rectangle", style: ["service", { strokeWidth: 4 }] },
    ], "soft", {
      service: {
        element: { backgroundColor: "#ede9fe", strokeColor: "#7c3aed" },
        label: { strokeColor: "#4c1d95" },
      },
    }) as any[];

    expect(styled.backgroundColor).toBe("#ede9fe");
    expect(styled.strokeColor).toBe("#7c3aed");
    expect(styled.strokeWidth).toBe(4);
    expect(styled.label.strokeColor).toBe("#4c1d95");
  });

  test("rejects unknown named styles", () => {
    expect(() => applyReusableStyles([
      { id: "card", type: "rectangle", style: "missing" },
    ], "soft", {})).toThrow('Unknown compose style "missing"');
  });

  test("rejects malformed custom styles when they are used", () => {
    expect(() => applyReusableStyles([
      { id: "card", type: "rectangle", style: "service" },
    ], "soft", { service: "blue" as any })).toThrow('Compose style "service" must be a JSON object');
  });
});
