import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLintCli, runRenderCli, runRepairCli } from "./excalidraw.ts";

const tempScene = (elements: unknown[] = [{ id: "box", type: "rectangle", x: 0, y: 0, width: 100, height: 80 }]) => {
  const directory = mkdtempSync(join(tmpdir(), "excalidraw-cli-test-"));
  const input = join(directory, "source.excalidraw");
  writeFileSync(input, JSON.stringify({
    type: "excalidraw",
    version: 2,
    source: "test",
    appState: { viewBackgroundColor: "#fafafa", lockedMultiSelections: {}, customState: "keep" },
    elements,
    files: { file: { id: "file", dataURL: "data:text/plain;base64,eA==" } },
    customEnvelope: { keep: true },
  }));
  return { directory, input };
};

describe("copy-safe Excalidraw CLI", () => {
  let restore: (() => void) | undefined;

  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  test("render requires an explicit image output", async () => {
    const { input } = tempScene();

    await expect(runRenderCli([input])).rejects.toThrow(/Nothing to write/);
  });

  test("render rejects identical SVG and PNG outputs before opening a browser", async () => {
    const { directory, input } = tempScene();
    const output = join(directory, "preview");

    await expect(runRenderCli([input, "--svg", output, "--png", output])).rejects.toThrow(/same file/);
  });

  test("render rejects its source file as an output", async () => {
    const { input } = tempScene();

    await expect(runRenderCli([input, "--svg", input])).rejects.toThrow(/input file/);
  });

  test("render exports an image without mutating its source bytes", async () => {
    const { directory, input } = tempScene();
    const output = join(directory, "preview.svg");
    const sourceBefore = readFileSync(input, "utf8");
    const spy = spyOn(console, "log").mockImplementation(() => {});
    restore = () => spy.mockRestore();

    await runRenderCli([input, "--svg", output]);

    expect(readFileSync(input, "utf8")).toBe(sourceBefore);
    expect(readFileSync(output, "utf8")).toContain("<svg");
  });

  test("lint reports diagnostics without changing the source", async () => {
    const { input } = tempScene();
    const sourceBefore = readFileSync(input, "utf8");
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((line: string) => lines.push(String(line)));
    restore = () => spy.mockRestore();

    await runLintCli([input, "--pretty"]);

    const result = JSON.parse(lines.at(-1)!);
    expect(result.ok).toBe(true);
    expect(result.clean).toBe(false);
    expect(result.diagnostics.map((diagnostic: { code: string }) => diagnostic.code)).toContain("invalid-index");
    expect(readFileSync(input, "utf8")).toBe(sourceBefore);
  });

  test("lint require-clean rejects a dirty scene without writing", async () => {
    const { input } = tempScene();

    await expect(runLintCli([input, "--require-clean"])).rejects.toThrow(/strict diagnostic/);
  });

  test("repair requires a separate output", async () => {
    const { input } = tempScene();

    await expect(runRepairCli([input])).rejects.toThrow(/required --out/);
    await expect(runRepairCli([input, "--out", input])).rejects.toThrow(/input file/);
  });

  test("repair rejects a symlink alias of its source", async () => {
    const { directory, input } = tempScene();
    const alias = join(directory, "alias.excalidraw");
    symlinkSync(input, alias);

    await expect(runRepairCli([input, "--out", alias, "--overwrite"])).rejects.toThrow(/input file/);
  });

  test("repair rejects a hard-link alias of its source", async () => {
    const { directory, input } = tempScene();
    const alias = join(directory, "hard-link.excalidraw");
    linkSync(input, alias);

    await expect(runRepairCli([input, "--out", alias, "--overwrite"])).rejects.toThrow(/input file/);
  });

  test("repair refuses existing outputs without overwrite", async () => {
    const { directory, input } = tempScene();
    const output = join(directory, "copy.excalidraw");
    writeFileSync(output, "existing");

    await expect(runRepairCli([input, "--out", output])).rejects.toThrow(/Refusing to overwrite/);
  });

  test("require-clean writes no scene or report when strict diagnostics remain", async () => {
    const { directory, input } = tempScene([{
      id: "edge",
      type: "arrow",
      x: 0,
      y: 0,
      points: [[0, 0], [100, 0]],
      startBinding: { elementId: "missing" },
    }]);
    const output = join(directory, "copy.excalidraw");
    const report = join(directory, "report.json");

    await expect(runRepairCli([input, "--out", output, "--report", report, "--require-clean"]))
      .rejects.toThrow(/wrote nothing/);
    expect(existsSync(output)).toBe(false);
    expect(existsSync(report)).toBe(false);
  });

  test("repair preserves the source bytes and scene envelope", async () => {
    const { directory, input } = tempScene();
    const output = join(directory, "copy.excalidraw");
    const report = join(directory, "report.json");
    const sourceBefore = readFileSync(input, "utf8");
    const spy = spyOn(console, "log").mockImplementation(() => {});
    restore = () => spy.mockRestore();

    await runRepairCli([input, "--out", output, "--report", report]);
    const repaired = JSON.parse(readFileSync(output, "utf8"));

    expect(readFileSync(input, "utf8")).toBe(sourceBefore);
    expect(repaired.customEnvelope).toEqual({ keep: true });
    expect(repaired.appState.customState).toBe("keep");
    expect(repaired.files.file.dataURL).toBe("data:text/plain;base64,eA==");
    expect(JSON.parse(readFileSync(report, "utf8"))).toMatchObject({ schemaVersion: 1, mode: "safe" });
  });
});
