import { ScriptError } from "../mermaid-to-excalidraw.ts";
import type { RenderOptions } from "./excalidraw-render.ts";

export type RenderFlags = RenderOptions & { pretty: boolean };

const positiveNumber = (value: string, flag: string) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ScriptError(`${flag} must be a positive number. Received "${value}".`, "args");
  }
  return parsed;
};

// Shared parser for the scene-render flag set (--svg/--png/--scale/--background
// /--padding/--dark/--pretty) used by `excalidraw render` and `excalidraw pull`.
// `extra` consumes any flag this parser does not own (e.g. pull's --out),
// returning true when it handled the token; `consume()` reads the flag's value.
export const parseRenderFlags = (
  argv: string[],
  extra: (flag: string, consume: () => string) => boolean = () => false,
): { positionals: string[]; flags: RenderFlags } => {
  const flags: RenderFlags = { pretty: false };
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) {
        throw new ScriptError(`Missing value for ${arg}`, "args");
      }
      return value;
    };

    switch (arg) {
      case "--svg":
        flags.svg = next();
        break;
      case "--png":
        flags.png = next();
        break;
      case "--scale":
        flags.scale = positiveNumber(next(), "--scale");
        break;
      case "--padding":
        flags.padding = positiveNumber(next(), "--padding");
        break;
      case "--background":
        flags.background = next();
        break;
      case "--dark":
        flags.dark = true;
        break;
      case "--pretty":
        flags.pretty = true;
        break;
      default:
        if (arg.startsWith("--") && extra(arg, next)) {
          break;
        }
        if (arg !== "-" && arg.startsWith("-")) {
          throw new ScriptError(`Unknown argument: ${arg}`, "args");
        }
        positionals.push(arg);
    }
  }

  return { positionals, flags };
};
