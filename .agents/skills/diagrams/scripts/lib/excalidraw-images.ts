import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { ScriptError, errorMessage } from "../mermaid-to-excalidraw.ts";

type JsonObject = Record<string, any>;

export type ImageFit = "contain" | "cover" | "fill";

export type ImageRegion = { x: number; y: number; width: number; height: number };

export type NativeImageCrop = ImageRegion & { naturalWidth: number; naturalHeight: number };

export type EncodedImage = {
  dataURL: string;
  mimeType: string;
  bytes: number;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
};

export const IMAGE_BYTE_BUDGET = 512 * 1024;
export const IMAGE_MAX_EDGE = 2560;

const fits = new Set<ImageFit>(["contain", "cover", "fill"]);
const passthroughTypes = new Set(["image/svg+xml", "image/gif"]);

/**
 * Resolves `src` on image skeletons into Excalidraw file entries. Each source is
 * read relative to `baseDir`, re-encoded in the page to fit the byte budget,
 * keyed by the SHA-1 of the stored bytes, and sized to its box by `fit`/`crop`.
 */
export const materializeImageSources = async (
  page: any,
  elements: unknown[],
  files: Record<string, unknown>,
  baseDir = process.cwd(),
) => {
  const sourced = elements.filter(hasImageSource);
  if (sourced.length === 0) {
    return { elements, files };
  }
  const nextFiles = { ...files };
  const encoded = new Map<string, EncodedImage>();
  const nextElements = await Promise.all(elements.map(async (candidate) => {
    if (!hasImageSource(candidate)) {
      return candidate;
    }
    const skeleton = candidate as JsonObject;
    const label = typeof skeleton.id === "string" ? skeleton.id : String(skeleton.src);
    const path = isAbsolute(skeleton.src) ? skeleton.src : resolve(baseDir, skeleton.src);
    if (!encoded.has(path)) {
      encoded.set(path, await encodeImageInPage(page, await readImageSource(path), label));
    }
    const image = encoded.get(path)!;
    const fileId = createHash("sha1").update(Buffer.from(image.dataURL.split(",")[1], "base64")).digest("hex");
    nextFiles[fileId] ??= { id: fileId, mimeType: image.mimeType, dataURL: image.dataURL, created: Date.now() };
    const { src: _src, fit, crop, ...rest } = skeleton;
    return {
      ...rest,
      ...fitImage(rest, image, parseFit(fit, label), parseRegion(crop, image, label)),
      fileId,
      status: "saved",
    };
  }));
  return { elements: nextElements, files: nextFiles };
};

/** Computes element geometry and native crop for an image placed in its authored box. */
export const fitImage = (
  box: JsonObject,
  image: Pick<EncodedImage, "width" | "height" | "sourceWidth" | "sourceHeight">,
  fit: ImageFit,
  region: ImageRegion = { x: 0, y: 0, width: image.sourceWidth, height: image.sourceHeight },
) => {
  const aspect = region.width / region.height;
  const x = finiteNumber(box.x);
  const y = finiteNumber(box.y);
  const hasWidth = positive(box.width);
  const hasHeight = positive(box.height);
  if (!hasWidth || !hasHeight) {
    const width = hasWidth ? box.width : hasHeight ? box.height * aspect : region.width;
    const height = hasHeight ? box.height : width / aspect;
    return { x, y, width, height, crop: nativeCrop(region, image) };
  }
  if (fit === "fill") {
    return { x, y, width: box.width, height: box.height, crop: nativeCrop(region, image) };
  }
  if (fit === "contain") {
    const scale = Math.min(box.width / region.width, box.height / region.height);
    const width = region.width * scale;
    const height = region.height * scale;
    return {
      x: x + (box.width - width) / 2,
      y: y + (box.height - height) / 2,
      width,
      height,
      crop: nativeCrop(region, image),
    };
  }
  const boxAspect = box.width / box.height;
  const width = boxAspect > aspect ? region.width : region.height * boxAspect;
  const height = boxAspect > aspect ? region.width / boxAspect : region.height;
  const covered = {
    x: region.x + (region.width - width) / 2,
    y: region.y + (region.height - height) / 2,
    width,
    height,
  };
  return { x, y, width: box.width, height: box.height, crop: nativeCrop(covered, image) };
};

export const sniffImageType = (bytes: Uint8Array) => {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (ascii(0, 4) === "GIF8") {
    return "image/gif";
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") {
    return "image/webp";
  }
  if (ascii(4, 8) === "ftyp" && ascii(8, 12).startsWith("avi")) {
    return "image/avif";
  }
  if (ascii(0, 2) === "BM") {
    return "image/bmp";
  }
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) {
    return "image/svg+xml";
  }
  return undefined;
};

const readImageSource = async (path: string) => {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    throw new ScriptError(`Image source "${path}" could not be read: ${errorMessage(error)}`, "args");
  }
  const mimeType = sniffImageType(bytes);
  if (!mimeType) {
    throw new ScriptError(`Image source "${path}" is not a PNG, JPEG, GIF, WebP, AVIF, BMP, or SVG file.`, "args");
  }
  return { dataURL: `data:${mimeType};base64,${bytes.toString("base64")}`, mimeType, bytes: bytes.length };
};

const encodeImageInPage = async (
  page: any,
  source: { dataURL: string; mimeType: string; bytes: number },
  label: string,
): Promise<EncodedImage> => {
  const result = await page.evaluate(
    async (dataURL: string, mimeType: string, bytes: number, budget: number, maxEdge: number, passthrough: boolean) => {
      const image = new Image();
      await new Promise<void>((resolveLoad, rejectLoad) => {
        image.onload = () => resolveLoad();
        image.onerror = () => rejectLoad(new Error("decode failed"));
        image.src = dataURL;
      });
      const sourceWidth = image.naturalWidth;
      const sourceHeight = image.naturalHeight;
      if (passthrough || (bytes <= budget && Math.max(sourceWidth, sourceHeight) <= maxEdge)) {
        return { dataURL, mimeType, bytes, width: sourceWidth, height: sourceHeight, sourceWidth, sourceHeight };
      }
      const toDataURL = (blob: Blob) => new Promise<string>((resolveRead) => {
        const reader = new FileReader();
        reader.onload = () => resolveRead(String(reader.result));
        reader.readAsDataURL(blob);
      });
      let edge = Math.min(maxEdge, Math.max(sourceWidth, sourceHeight));
      let smallest: { blob: Blob; width: number; height: number } | undefined;
      while (edge >= 640) {
        const scale = edge / Math.max(sourceWidth, sourceHeight);
        const width = Math.max(1, Math.round(sourceWidth * scale));
        const height = Math.max(1, Math.round(sourceHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d")!;
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, width, height);
        for (const quality of [0.86, 0.76, 0.66]) {
          const blob = await new Promise<Blob | null>((resolveBlob) => canvas.toBlob(resolveBlob, "image/webp", quality));
          if (!blob) {
            throw new Error("WebP encoding failed");
          }
          if (!smallest || blob.size < smallest.blob.size) {
            smallest = { blob, width, height };
          }
          if (blob.size <= budget) {
            return {
              dataURL: await toDataURL(blob),
              mimeType: blob.type,
              bytes: blob.size,
              width,
              height,
              sourceWidth,
              sourceHeight,
            };
          }
        }
        edge = Math.floor(edge * 0.75);
      }
      return { overBudget: smallest?.blob.size ?? bytes, sourceWidth, sourceHeight };
    },
    source.dataURL,
    source.mimeType,
    source.bytes,
    IMAGE_BYTE_BUDGET,
    IMAGE_MAX_EDGE,
    passthroughTypes.has(source.mimeType),
  ).catch((error: unknown) => {
    throw new ScriptError(`Image "${label}" could not be decoded: ${errorMessage(error)}`, "args");
  });
  if (result.overBudget !== undefined) {
    throw new ScriptError(
      `Image "${label}" is ${formatBytes(result.overBudget)} after compression; the limit is ${formatBytes(IMAGE_BYTE_BUDGET)}.`,
      "args",
    );
  }
  if (result.bytes > IMAGE_BYTE_BUDGET) {
    throw new ScriptError(
      `Image "${label}" (${source.mimeType}) is ${formatBytes(result.bytes)}; the limit is ${formatBytes(IMAGE_BYTE_BUDGET)}. Export a smaller file.`,
      "args",
    );
  }
  return result as EncodedImage;
};

const nativeCrop = (
  region: ImageRegion,
  image: Pick<EncodedImage, "width" | "height" | "sourceWidth" | "sourceHeight">,
): NativeImageCrop | null => {
  const full = region.x <= 0 && region.y <= 0
    && region.width >= image.sourceWidth && region.height >= image.sourceHeight;
  if (full) {
    return null;
  }
  const scaleX = image.width / image.sourceWidth;
  const scaleY = image.height / image.sourceHeight;
  return {
    x: region.x * scaleX,
    y: region.y * scaleY,
    width: region.width * scaleX,
    height: region.height * scaleY,
    naturalWidth: image.width,
    naturalHeight: image.height,
  };
};

const parseFit = (value: unknown, label: string): ImageFit => {
  if (value === undefined) {
    return "contain";
  }
  if (!fits.has(value as ImageFit)) {
    throw new ScriptError(`Image "${label}" fit must be "contain", "cover", or "fill".`, "args");
  }
  return value as ImageFit;
};

const parseRegion = (value: unknown, image: EncodedImage, label: string): ImageRegion | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const region = value as JsonObject;
  const valid = region && typeof region === "object" && !Array.isArray(region)
    && [region.x, region.y].every((field) => Number.isFinite(field) && field >= 0)
    && positive(region.width) && positive(region.height)
    && region.x + region.width <= image.sourceWidth && region.y + region.height <= image.sourceHeight;
  if (!valid) {
    throw new ScriptError(
      `Image "${label}" crop must be { x, y, width, height } inside the ${image.sourceWidth}x${image.sourceHeight} source.`,
      "args",
    );
  }
  return { x: region.x, y: region.y, width: region.width, height: region.height };
};

const hasImageSource = (value: unknown) => Boolean(
  value && typeof value === "object" && !Array.isArray(value)
  && (value as JsonObject).type === "image" && typeof (value as JsonObject).src === "string",
);

const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const finiteNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;
const formatBytes = (bytes: number) => `${Math.round(bytes / 1024)} KB`;
