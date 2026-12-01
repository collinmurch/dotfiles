import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { composeSkeletonScene, parseSkeletonScene } from "./excalidraw-compose.ts";
import { fitImage, IMAGE_BYTE_BUDGET, IMAGE_MAX_EDGE, sniffImageType } from "./excalidraw-images.ts";
import { lintScene } from "./excalidraw-quality.ts";
import type { ExcalidrawScene } from "./excalidraw-scene.ts";

const photo = { width: 1600, height: 900, sourceWidth: 1600, sourceHeight: 900 };

describe("fitImage", () => {
  test("uses the intrinsic size without a box", () => {
    expect(fitImage({ x: 10, y: 20 }, photo, "contain")).toEqual({ x: 10, y: 20, width: 1600, height: 900, crop: null });
  });

  test("derives the missing dimension from the aspect ratio", () => {
    const fitted = fitImage({ x: 0, y: 0, width: 800 }, photo, "contain");

    expect(fitted.height).toBe(450);
  });

  test("contain centers the image inside the box", () => {
    const fitted = fitImage({ x: 0, y: 0, width: 1000, height: 1000 }, photo, "contain");

    expect(fitted).toEqual({ x: 0, y: 218.75, width: 1000, height: 562.5, crop: null });
  });

  test("fill stretches the image to the box", () => {
    const fitted = fitImage({ x: 0, y: 0, width: 400, height: 400 }, photo, "fill");

    expect(fitted).toEqual({ x: 0, y: 0, width: 400, height: 400, crop: null });
  });

  test("cover fills the box with a centered native crop", () => {
    const fitted = fitImage({ x: 0, y: 0, width: 2000, height: 1000 }, photo, "cover");

    expect(fitted.width).toBe(2000);
    expect(fitted.height).toBe(1000);
    expect(fitted.crop).toEqual({ x: 0, y: 50, width: 1600, height: 800, naturalWidth: 1600, naturalHeight: 900 });
  });

  test("explicit crop regions use source pixels and scale to the encoded image", () => {
    const encoded = { width: 800, height: 450, sourceWidth: 1600, sourceHeight: 900 };
    const fitted = fitImage({ x: 0, y: 0 }, encoded, "contain", { x: 400, y: 0, width: 800, height: 900 });

    expect(fitted.width).toBe(800);
    expect(fitted.height).toBe(900);
    expect(fitted.crop).toEqual({ x: 200, y: 0, width: 400, height: 450, naturalWidth: 800, naturalHeight: 450 });
  });
});

describe("sniffImageType", () => {
  test("detects PNG", () => {
    expect(sniffImageType(png(1, 1))).toBe("image/png");
  });

  test("detects JPEG", () => {
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
  });

  test("detects SVG with an XML prolog", () => {
    expect(sniffImageType(new TextEncoder().encode('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe("image/svg+xml");
  });

  test("rejects unknown bytes", () => {
    expect(sniffImageType(new TextEncoder().encode("not an image"))).toBeUndefined();
  });
});

describe("compose image sources", () => {
  let directory: string;
  let scene: ExcalidrawScene;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "diagrams-images-test-"));
    writeFileSync(join(directory, "small.png"), png(40, 20));
    writeFileSync(join(directory, "large.png"), png(3200, 1800, true));
    const input = parseSkeletonScene({
      elements: [
        {
          type: "image",
          id: "backdrop",
          src: "./large.png",
          x: 0,
          y: 0,
          width: 1200,
          height: 600,
          fit: "cover",
          locked: true,
          customData: { diagramsSkill: { role: "canvas-background" } },
        },
        { type: "frame", id: "panel", x: 40, y: 40, width: 400, height: 200, name: "Panel", children: ["card"] },
        { type: "rectangle", id: "card", x: 80, y: 100, width: 200, height: 80, label: { text: "Card" } },
        { type: "image", id: "logo", src: "small.png", x: 700, y: 100, width: 200 },
        { type: "image", id: "logo_copy", src: "small.png", x: 700, y: 300, width: 100 },
      ],
    }, { baseDir: directory });
    scene = (await composeSkeletonScene(input, { png: join(directory, "out.png") })).scene;
  }, 120_000);

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const element = (id: string) => scene.elements.find((candidate) => candidate.id === id)!;

  test("embeds each distinct source once", () => {
    expect(Object.keys(scene.files ?? {})).toHaveLength(2);
    expect(element("logo").fileId).toBe(element("logo_copy").fileId);
  });

  test("keeps a small source unchanged", () => {
    const file = (scene.files as Record<string, any>)[element("logo").fileId];

    expect(file.mimeType).toBe("image/png");
    expect(element("logo").height).toBe(100);
  });

  test("re-encodes a large source within the budget", () => {
    const file = (scene.files as Record<string, any>)[element("backdrop").fileId];
    const bytes = Buffer.from(file.dataURL.split(",")[1], "base64").length;

    expect(file.mimeType).toBe("image/webp");
    expect(bytes).toBeLessThanOrEqual(IMAGE_BYTE_BUDGET);
    expect(element("backdrop").crop.naturalWidth).toBeLessThanOrEqual(IMAGE_MAX_EDGE);
  });

  test("covers the box with a native crop", () => {
    const backdrop = element("backdrop");

    expect(backdrop.width).toBe(1200);
    expect(backdrop.height).toBe(600);
    expect(backdrop.crop.width / backdrop.crop.height).toBeCloseTo(2, 2);
  });

  test("places the canvas background before frames", () => {
    expect(scene.elements[0].id).toBe("backdrop");
  });

  test("marks embedded images as saved", () => {
    expect(element("logo").status).toBe("saved");
  });

  test("strips authoring fields", () => {
    expect(element("logo")).not.toHaveProperty("src");
    expect(element("backdrop")).not.toHaveProperty("fit");
  });

  test("produces a lint-clean scene", () => {
    expect(lintScene(scene, { target: "plus" })).toEqual([]);
  });
});

describe("compose image source errors", () => {
  test("rejects a missing source file", async () => {
    const input = parseSkeletonScene([{ type: "image", id: "missing", src: "missing.png", x: 0, y: 0 }], { baseDir: tmpdir() });

    await expect(composeSkeletonScene(input)).rejects.toThrow(/could not be read/);
  }, 60_000);

  test("rejects an unknown fit", async () => {
    const directory = mkdtempSync(join(tmpdir(), "diagrams-images-fit-"));
    writeFileSync(join(directory, "small.png"), png(4, 4));
    const input = parseSkeletonScene(
      [{ type: "image", id: "logo", src: "small.png", x: 0, y: 0, width: 10, height: 10, fit: "stretch" }],
      { baseDir: directory },
    );

    await expect(composeSkeletonScene(input)).rejects.toThrow(/fit must be/);
    rmSync(directory, { recursive: true, force: true });
  }, 60_000);
});

describe("image lint", () => {
  test("reports an image without embedded data", () => {
    const scene: ExcalidrawScene = {
      type: "excalidraw",
      version: 2,
      source: "test",
      appState: {},
      files: {},
      elements: [{ id: "photo", type: "image", fileId: "absent", x: 0, y: 0, width: 10, height: 10 } as any],
    };

    expect(lintScene(scene, { target: "local" }).map((diagnostic) => diagnostic.code)).toContain("missing-image-file");
  });
});

function png(width: number, height: number, textured = false) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  let seed = 7;
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const grain = textured ? (seed % 32) - 16 : 0;
      rows[row + 1 + x * 3] = clamp((x / width) * 255 + grain);
      rows[row + 2 + x * 3] = clamp((y / height) * 255 + grain);
      rows[row + 3 + x * 3] = clamp(160 + grain);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(Bun.hash.crc32(body) >>> 0);
  return Buffer.concat([length, body, crc]);
}

function clamp(value: number) {
  return Math.max(0, Math.min(255, Math.round(value)));
}
