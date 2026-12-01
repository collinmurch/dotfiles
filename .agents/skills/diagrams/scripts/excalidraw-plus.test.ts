import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createSceneFromContent, parsePlusArgs, runPlusCli } from "./excalidraw-plus.ts";
import { defaultComposeOutput, runComposeCli, runExcalidrawCommandCli } from "./excalidraw.ts";
import { ScriptError } from "./mermaid-to-excalidraw.ts";
import { SceneQualityError } from "./lib/excalidraw-quality.ts";

const captureOutput = () => {
  const lines: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((line: string) => {
    lines.push(String(line));
  });
  return { lines, spy };
};

const tmpScenePath = () => {
  const dir = mkdtempSync(join(tmpdir(), "diagrams-plus-test-"));
  const path = join(dir, "scene.json");
  const scene = {
    type: "excalidraw",
    version: 2,
    elements: [{ id: "t1", type: "text", text: "x", x: 0, y: 0, width: 40, height: 25 }],
    appState: {},
    files: {},
  };
  writeFileSync(path, JSON.stringify(scene));
  return path;
};

describe("plus arg parsing", () => {
  test("rejects an unknown flag and names the command", () => {
    expect(() => parsePlusArgs("scene screenshot", ["--sale", "3"])).toThrow(
      "Unknown flag --sale for scene screenshot. Valid flags: --scene, --out, --scale, --padding, --background, --dark, --pretty.",
    );
  });

  test("rejects an unknown flag on edit commands", () => {
    expect(() => parsePlusArgs("scene edit", ["--validate", "--ad", "add.json"])).toThrow(/Unknown flag --ad for scene edit/);
  });

  test("names the missing required flag and includes usage", () => {
    expect(() => parsePlusArgs("scene search", ["--scene", "abc"])).toThrow(
      /Missing --query for scene search\. Usage: diagrams excalidraw plus scene search/,
    );
  });

  test("names every missing required flag", () => {
    expect(() => parsePlusArgs("scenes create", [])).toThrow(/Missing --collection, --name for scenes create/);
  });

  test("requires --scene when not validating", () => {
    expect(() => parsePlusArgs("scene edit", [])).toThrow(/Missing --scene for scene edit/);
    expect(() => parsePlusArgs("scene relabel", ["--query", "x", "--text", "y"])).toThrow(/Missing --scene for scene relabel/);
  });

  test("does not require --scene with --validate", () => {
    expect(parsePlusArgs("scene edit", ["--validate"])).toEqual({ validate: true });
    expect(parsePlusArgs("scene flowchart", ["--validate", "--spec", "flow.yaml"])).toEqual({
      validate: true,
      spec: "flow.yaml",
    });
  });

  test("keeps the --dry-run hint", () => {
    expect(() => parsePlusArgs("scene edit", ["--dry-run"])).toThrow("Unknown argument: --dry-run. Use --validate.");
  });

  test("rejects an unknown command key", () => {
    expect(() => parsePlusArgs("scene paint", [])).toThrow(/Unknown plus command: scene paint/);
  });

  test("scene relabel accepts --out", () => {
    expect(parsePlusArgs("scene relabel", ["--validate", "--query", "x", "--text", "y", "--out", "o.json"])).toEqual({
      validate: true,
      query: "x",
      text: "y",
      out: "o.json",
    });
  });
});

describe("plus cli dispatch", () => {
  let restore: (() => void) | undefined;

  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  test("errors on an unknown subcommand", async () => {
    await expect(runPlusCli(["scens", "list"])).rejects.toThrow(
      'Unknown plus command: scens list. Run "diagrams excalidraw plus --help".',
    );
  });

  test("errors on an unknown flag before any API call", async () => {
    await expect(runPlusCli(["scene", "screenshot", "--sale", "3"])).rejects.toThrow(/Unknown flag --sale/);
  });

  test("scene edit --validate succeeds without --scene", async () => {
    const { lines, spy } = captureOutput();
    restore = () => spy.mockRestore();
    await runPlusCli(["scene", "edit", "--validate"]);
    const payload = JSON.parse(lines.at(-1)!);
    expect(payload.ok).toBe(true);
    expect(payload.validated).toBe(true);
  });

  test("scene relabel --validate works from --content without --scene", async () => {
    const { lines, spy } = captureOutput();
    restore = () => spy.mockRestore();
    await runPlusCli(["scene", "relabel", "--validate", "--content", tmpScenePath(), "--query", "x", "--text", "y"]);
    const payload = JSON.parse(lines.at(-1)!);
    expect(payload.ok).toBe(true);
    expect(payload.validated).toBe(true);
    expect(payload.changedIds).toContain("t1");
    expect(payload.scene.elements.some((element: { text?: string }) => element.text === "y")).toBe(true);
  });

  test("prints per-command help as plain text", async () => {
    const { lines, spy } = captureOutput();
    restore = () => spy.mockRestore();
    await runPlusCli(["scene", "edit", "--help"]);
    const output = lines.join("\n");
    expect(output).toContain("diagrams excalidraw plus scene edit --scene <id>");
    expect(output).toContain("Flags: --scene, --add, --update, --delete, --content, --out, --validate, --pretty");
    expect(output).not.toContain('"usage"');
  });

  test("prints top-level help as plain text", async () => {
    const { lines, spy } = captureOutput();
    restore = () => spy.mockRestore();
    await runPlusCli(["--help"]);
    expect(lines.join("\n")).toContain("Work with Excalidraw Plus scenes");
    expect(lines.join("\n")).not.toContain('"usage"');
  });

  test("top-level help lists every command usage from the specs", async () => {
    const { lines, spy } = captureOutput();
    restore = () => spy.mockRestore();
    await runPlusCli(["--help"]);
    const output = lines.join("\n");
    expect(output).toContain("diagrams excalidraw plus scenes create --collection <name-or-id> --name <name> [--pinned] [--pretty]");
    expect(output).toContain(
      "diagrams excalidraw plus scene relabel --scene <id> --query <old> --text <new> [--validate] [--content scene.json] [--out scene.json] [--pretty]",
    );
  });

  test("scene relabel --validate honors --out", async () => {
    const { lines, spy } = captureOutput();
    restore = () => spy.mockRestore();
    const scenePath = tmpScenePath();
    const outPath = join(dirname(scenePath), "out.json");
    await runPlusCli(["scene", "relabel", "--validate", "--content", scenePath, "--query", "x", "--text", "y", "--out", outPath]);
    const payload = JSON.parse(lines.at(-1)!);
    expect(payload.ok).toBe(true);
    expect(payload.wrote).toBe(outPath);
    const written = JSON.parse(readFileSync(outPath, "utf8"));
    expect(written.elements.some((element: { text?: string }) => element.text === "y")).toBe(true);
  });

  test("scene flowchart appends official materialized elements without replacing existing content", async () => {
    const { lines, spy } = captureOutput();
    restore = () => spy.mockRestore();
    const scenePath = tmpScenePath();
    const directory = dirname(scenePath);
    const flowPath = join(directory, "flow.yaml");
    const outPath = join(directory, "flow-out.json");
    const scene = JSON.parse(readFileSync(scenePath, "utf8"));
    scene.elements[0].index = "a0";
    scene.elements.push({ id: "start", type: "rectangle", index: "a1", x: 800, y: 20, width: 100, height: 60 });
    writeFileSync(scenePath, JSON.stringify(scene));
    writeFileSync(
      flowPath,
      `nodes:\n  start:\n    type: start\n    text: New start\n  done:\n    type: end\n    text: Done\nedges:\n  - from: start\n    to: done\n`,
    );

    await runPlusCli([
      "scene",
      "flowchart",
      "--validate",
      "--content",
      scenePath,
      "--spec",
      flowPath,
      "--out",
      outPath,
    ]);

    const payload = JSON.parse(lines.at(-1)!);
    const written = JSON.parse(readFileSync(outPath, "utf8"));
    expect(payload.added.start).toBe("start_2");
    expect(written.elements.some((element: { id: string; x?: number }) => element.id === "start" && element.x === 800)).toBe(true);
    expect(written.elements.some((element: { id: string }) => element.id === "start_2")).toBe(true);
    expect(written.elements.some((element: { type: string }) => element.type === "arrow")).toBe(true);
    const appended = written.elements.slice(2);
    expect(appended.every((element: { index: string }) => element.index > "a1")).toBe(true);
    expect(new Set(appended.map((element: { index: string }) => element.index)).size).toBe(appended.length);
  });

  test("does not treat -h as help when it is a flag value", async () => {
    const previousKey = process.env.EXCALIDRAW_API_KEY;
    delete process.env.EXCALIDRAW_API_KEY;
    const { lines, spy } = captureOutput();
    restore = () => {
      spy.mockRestore();
      if (previousKey !== undefined) {
        process.env.EXCALIDRAW_API_KEY = previousKey;
      }
    };
    await expect(runPlusCli(["scene", "search", "--scene", "x", "--query", "-h"])).rejects.toThrow(
      /Missing Excalidraw API key/,
    );
    expect(lines.join("\n")).not.toContain("Usage:");
  });

  test("shows help when --help follows a boolean flag", async () => {
    const { lines, spy } = captureOutput();
    restore = () => spy.mockRestore();
    await runPlusCli(["scene", "edit", "--validate", "--help"]);
    expect(lines.join("\n")).toContain("diagrams excalidraw plus scene edit --scene <id>");
  });
});

describe("excalidraw dispatch", () => {
  test("prints compose help", async () => {
    const { lines, spy } = captureOutput();
    await runExcalidrawCommandCli(["compose", "--help"]);
    spy.mockRestore();

    expect(lines.join("\n")).toContain("diagrams excalidraw compose <skeletons.json>");
    expect(lines.join("\n")).toContain("--excalidraw <path>   alias for --out");
  });

  test("compose reports a missing input before opening a browser", async () => {
    await expect(runComposeCli([])).rejects.toThrow(/Missing input/);
  });

  test("compose rejects both output aliases", async () => {
    await expect(runComposeCli(["input.json", "--out", "a.excalidraw", "--excalidraw", "b.excalidraw"])).rejects.toThrow(
      /Pass only one of --out or --excalidraw/,
    );
  });

  test("lists the canonical local flowchart route", async () => {
    const { lines, spy } = captureOutput();
    await runExcalidrawCommandCli(["--help"]);
    spy.mockRestore();

    expect(lines.join("\n")).toContain("diagrams excalidraw flowchart --spec <flow.yaml>");
  });

  test("prints local flowchart help", async () => {
    const { lines, spy } = captureOutput();
    await runExcalidrawCommandCli(["flowchart", "--help"]);
    spy.mockRestore();

    expect(lines.join("\n")).toContain("diagrams excalidraw flowchart --spec <flow.yaml>");
    expect(lines.join("\n")).toContain("Plus workspace edit");
  });

  test("local flowchart route requires a spec", async () => {
    await expect(runExcalidrawCommandCli(["flowchart"])).rejects.toThrow(/Missing --spec for scene flowchart/);
  });

  test("local flowchart route rejects workspace flags", async () => {
    await expect(runExcalidrawCommandCli(["flowchart", "--scene", "scene-1", "--spec", "flow.yaml"])).rejects.toThrow(
      /not valid for a local flowchart/,
    );
  });

  test("local flowchart route writes a validated scene", async () => {
    const { lines, spy } = captureOutput();
    const directory = dirname(tmpScenePath());
    const specPath = join(directory, "flow.yaml");
    const outPath = join(directory, "flow.json");
    writeFileSync(specPath, "nodes:\n  start:\n    type: start\n    text: Start\n");

    await runExcalidrawCommandCli(["flowchart", "--spec", specPath, "--out", outPath]);
    spy.mockRestore();

    const payload = JSON.parse(lines.at(-1)!);
    const scene = JSON.parse(readFileSync(outPath, "utf8"));
    expect(payload.validated).toBe(true);
    expect(scene.elements.some((element: { id: string }) => element.id === "start")).toBe(true);
  });

  test("selects a sibling default output", () => {
    expect(defaultComposeOutput("/tmp/diagram.skeleton.json")).toBe("/tmp/diagram.skeleton.excalidraw");
  });

  test("rejects a bare file path: convert via mermaid excalidraw instead", async () => {
    await expect(runExcalidrawCommandCli(["/tmp/definitely-missing.mmd"])).rejects.toThrow(
      /Unknown excalidraw command: \/tmp\/definitely-missing\.mmd/,
    );
  });

  test("keeps the unknown-command error for bare words", async () => {
    await expect(runExcalidrawCommandCli(["frobnicate"])).rejects.toThrow(
      /Unknown excalidraw command: frobnicate/,
    );
  });
});

describe("create from content", () => {
  test("validates content before creating a remote scene", async () => {
    let creates = 0;
    const api = {
      createScene: async () => {
        creates += 1;
        return { id: "scene-1" };
      },
      replaceContent: async () => ({}),
      getContent: async () => ({}),
      getScene: async () => ({ id: "scene-1" }),
    };

    await expect(createSceneFromContent(api as any, "collection", "Empty", false, { elements: [] })).rejects.toBeInstanceOf(
      SceneQualityError,
    );
    expect(creates).toBe(0);
  });

  test("returns the created scene id and recovery command when upload fails", async () => {
    const api = {
      createScene: async () => ({ id: "scene-1", workspaceId: "workspace-1", name: "Flow" }),
      replaceContent: async () => {
        throw new ScriptError("upload rejected", "api", { status: 400, body: { error: "invalid binding" } });
      },
      getContent: async () => ({}),
      getScene: async () => ({ id: "scene-1" }),
    };
    const content = { elements: [{ id: "box", type: "rectangle", x: 0, y: 0, width: 100, height: 80, index: "a0" }] };

    try {
      await createSceneFromContent(api as any, "collection", "Flow", false, content, "/tmp/flow.scene.json");
      throw new Error("expected createSceneFromContent to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ScriptError);
      expect((error as ScriptError).message).toContain('scene "scene-1" was created');
      expect((error as ScriptError).detail).toMatchObject({ sceneId: "scene-1" });
      expect(JSON.stringify((error as ScriptError).detail)).toContain("scene replace --scene scene-1");
      expect(JSON.stringify((error as ScriptError).detail)).toContain("https://app.excalidraw.com/s/workspace-1/scene-1");
      expect((error as ScriptError).detail).toMatchObject({
        cause: {
          message: "upload rejected",
          stage: "api",
          detail: { status: 400, body: { error: "invalid binding" } },
        },
      });
    }
  });

  test("normalizes complete-scene bindings before upload and verifies readback", async () => {
    let stored: any;
    const api = {
      createScene: async () => ({ id: "scene-1", workspaceId: "workspace-1", name: "Flow" }),
      replaceContent: async (_id: string, content: unknown) => {
        stored = structuredClone(content);
        return { updated: true };
      },
      getContent: async () => structuredClone(stored),
      getScene: async () => ({ id: "scene-1" }),
    };
    const content = {
      elements: [
        {
          id: "a",
          type: "rectangle",
          x: 0,
          y: 0,
          width: 100,
          height: 80,
          index: "a0",
          boundElements: [{ type: "arrow", id: "edge" }],
        },
        {
          id: "b",
          type: "rectangle",
          x: 240,
          y: 0,
          width: 100,
          height: 80,
          index: "a1",
          boundElements: [{ type: "arrow", id: "edge" }],
        },
        {
          id: "edge",
          type: "arrow",
          x: 100,
          y: 40,
          width: 140,
          height: 0,
          index: "a2",
          points: [[0, 0], [140, 0]],
          startBinding: { elementId: "a" },
          endBinding: { elementId: "b" },
        },
      ],
    };

    const result = await createSceneFromContent(api as any, "collection", "Flow", false, content);
    const edge = stored.elements.find((element: { id: string }) => element.id === "edge");

    expect(edge.startBinding).toEqual({ elementId: "a", fixedPoint: [1, 0.5], mode: "inside" });
    expect(edge.endBinding).toEqual({ elementId: "b", fixedPoint: [0, 0.5], mode: "inside" });
    expect(result.verification.comparison.ok).toBe(true);
  });

  test("preserves approved diagonal connector points during upload", async () => {
    let stored: any;
    const api = {
      createScene: async () => ({ id: "scene-1", workspaceId: "workspace-1", name: "Flow" }),
      replaceContent: async (_id: string, content: unknown) => {
        stored = structuredClone(content);
        return { updated: true };
      },
      getContent: async () => structuredClone(stored),
      getScene: async () => ({ id: "scene-1" }),
    };
    const points = [[0, 0], [200, 120]];
    const content = {
      elements: [
        {
          id: "a",
          type: "rectangle",
          x: 0,
          y: 0,
          width: 100,
          height: 80,
          index: "a0",
          boundElements: [{ type: "arrow", id: "edge" }],
        },
        {
          id: "b",
          type: "rectangle",
          x: 300,
          y: 200,
          width: 100,
          height: 80,
          index: "a1",
          boundElements: [{ type: "arrow", id: "edge" }],
        },
        {
          id: "edge",
          type: "arrow",
          x: 100,
          y: 80,
          width: 200,
          height: 120,
          index: "a2",
          points,
          elbowed: false,
          startBinding: { elementId: "a" },
          endBinding: { elementId: "b" },
          customData: { diagramsSkill: { connector: { routing: "diagonal" } } },
        },
      ],
    };

    const result = await createSceneFromContent(api as any, "collection", "Flow", false, content);
    const edge = stored.elements.find((element: { id: string }) => element.id === "edge");

    expect(edge.points).toEqual(points);
    expect(edge.elbowed).toBe(false);
    expect(result.verification.comparison.ok).toBe(true);
  });

  test("rejects compact connector input before creating a scene", async () => {
    let creates = 0;
    const api = {
      createScene: async () => {
        creates += 1;
        return { id: "scene-1" };
      },
      replaceContent: async () => ({}),
      getContent: async () => ({}),
      getScene: async () => ({ id: "scene-1" }),
    };
    const content = {
      elements: [
        { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 80 },
        { id: "b", type: "rectangle", x: 300, y: 200, width: 100, height: 80 },
        { id: "edge", type: "arrow", start: { id: "a" }, end: { id: "b" }, routing: "diagonal" },
      ],
    };

    await expect(createSceneFromContent(api as any, "collection", "Flow", false, content)).rejects.toThrow(
      /Run excalidraw compose before publication/,
    );
    expect(creates).toBe(0);
  });

  test("rejects incomplete persisted geometry before creating a scene", async () => {
    let creates = 0;
    const api = {
      createScene: async () => {
        creates += 1;
        return { id: "scene-1" };
      },
      replaceContent: async () => ({}),
      getContent: async () => ({}),
      getScene: async () => ({ id: "scene-1" }),
    };

    await expect(createSceneFromContent(api as any, "collection", "Flow", false, {
      elements: [{ id: "box", type: "rectangle", x: 0, y: 0 }],
    })).rejects.toThrow(/not persisted Excalidraw content/);
    expect(creates).toBe(0);
  });
});
