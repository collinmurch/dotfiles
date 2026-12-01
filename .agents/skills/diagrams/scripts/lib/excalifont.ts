import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Builds @font-face CSS for Excalifont from the woff2 files shipped with
// @excalidraw/excalidraw, embedded as data URLs so a headless page needs no
// network. Each subset face must carry its own unicode-range, or the browser
// picks the wrong subset for Latin text and silently falls back to a system
// font, defeating the measurement. Returns null if the font assets are missing.
export const buildExcalifontCss = async (pkgDir: string): Promise<string | null> => {
  const fontDir = join(pkgDir, "dist", "prod", "fonts", "Excalifont");
  if (!existsSync(fontDir)) {
    return null;
  }
  const ranges = await excalifontUnicodeRanges(join(pkgDir, "dist", "prod"));
  const faces = await Promise.all(
    readdirSync(fontDir)
      .filter((name) => name.endsWith(".woff2"))
      .map(async (name) => {
        const base64 = (await readFile(join(fontDir, name))).toString("base64");
        const range = ranges[name] ? `unicode-range:${ranges[name]};` : "";
        return `@font-face{font-family:"Excalifont";font-display:block;${range}src:url(data:font/woff2;base64,${base64}) format("woff2");}`;
      }),
  );
  return faces.join("\n");
};

// Parses the woff2-filename -> unicode-range map out of Excalidraw's bundled
// font registration. Returns {} if the chunk layout changes.
const excalifontUnicodeRanges = async (distDir: string): Promise<Record<string, string>> => {
  for (const file of readdirSync(distDir).filter((name) => name.endsWith(".js"))) {
    const js = await readFile(join(distDir, file), "utf8");
    if (!js.includes("fonts/Excalifont/Excalifont-Regular")) {
      continue;
    }
    const varToFile = new Map<string, string>();
    for (const match of js.matchAll(/(\w+)\s*=\s*"\.\/fonts\/Excalifont\/(Excalifont-Regular-[a-f0-9]+\.woff2)"/g)) {
      varToFile.set(match[1], match[2]);
    }
    const result: Record<string, string> = {};
    for (const match of js.matchAll(/\{uri:(\w+),descriptors:\{unicodeRange:"([^"]+)"\}\}/g)) {
      const fileName = varToFile.get(match[1]);
      if (fileName) {
        result[fileName] = match[2];
      }
    }
    if (Object.keys(result).length > 0) {
      return result;
    }
  }
  return {};
};
