import { ScriptError, errorMessage } from "../mermaid-to-excalidraw.ts";
import type { ExcalidrawScene } from "./excalidraw-scene.ts";

type Page<T> = {
  data?: T[];
  limit?: number;
  offset?: number;
  hasNextPage?: boolean;
};

type RequestOptions = {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
};

export type PlusConfig = {
  baseUrl: string;
  apiKey: string;
};

export const readPlusConfig = (): PlusConfig => {
  const apiKey = process.env.EXCALIDRAW_API_KEY;
  if (!apiKey) {
    throw new ScriptError(
      "Missing Excalidraw API key. Set EXCALIDRAW_API_KEY for workspace operations.",
      "auth",
    );
  }
  return {
    apiKey,
    baseUrl: (process.env.EXCALIDRAW_PLUS_BASE_URL ?? "https://api.excalidraw.com/api/v1").replace(/\/+$/, ""),
  };
};

export class ExcalidrawPlusApi {
  constructor(private readonly config = readPlusConfig()) {}

  async listCollections() {
    return await this.pageAll<Record<string, unknown>>("/collections");
  }

  async listScenes(collectionId?: string) {
    return await this.pageAll<Record<string, unknown>>("/scenes", collectionId ? { collectionId } : {});
  }

  async createScene(collectionId: string, name: string, pinned = false) {
    return await this.request("/scenes", { method: "POST", body: { collectionId, name, pinned } });
  }

  async getScene(sceneId: string) {
    return await this.request(`/scenes/${encodeURIComponent(sceneId)}`);
  }

  async getContent(sceneId: string): Promise<ExcalidrawScene> {
    return (await this.request(`/scenes/${encodeURIComponent(sceneId)}/content`)) as ExcalidrawScene;
  }

  async patchContent(sceneId: string, patch: Partial<ExcalidrawScene>) {
    return await this.request(`/scenes/${encodeURIComponent(sceneId)}/content`, { method: "PATCH", body: patch });
  }

  async replaceContent(sceneId: string, content: ExcalidrawScene) {
    return await this.request(`/scenes/${encodeURIComponent(sceneId)}/content`, { method: "PUT", body: content });
  }

  async resolveCollection(value: string) {
    const collections = await this.listCollections();
    return resolveByIdOrName(collections, value, "collection");
  }

  private async pageAll<T>(path: string, query: RequestOptions["query"] = {}) {
    const result: T[] = [];
    let offset = 0;
    const limit = 100;
    for (;;) {
      const page = (await this.request(path, { query: { ...query, limit, offset } })) as Page<T> | T[];
      if (Array.isArray(page)) {
        return page;
      }
      result.push(...(page.data ?? []));
      if (!page.hasNextPage || (page.data ?? []).length === 0) {
        return result;
      }
      offset += page.limit ?? limit;
    }
  }

  private async request(path: string, options: RequestOptions = {}) {
    const url = new URL(`${this.config.baseUrl}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
    let response: Response;
    try {
      response = await fetch(url, {
        method: options.method ?? "GET",
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          Accept: "application/json",
          ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch (error) {
      throw new ScriptError(`Excalidraw Plus request failed: ${errorMessage(error)}`, "network");
    }
    const text = await response.text();
    const data = text ? parseJson(text, response.status) : {};
    if (!response.ok) {
      const message =
        data && typeof data === "object"
          ? String((data as any).message ?? (data as any).error ?? response.statusText)
          : response.statusText;
      const hint =
        options.method === "PATCH" && path.endsWith("/content")
          ? " If this is a full scene write, use `scene replace`; PATCH accepts incremental content only."
          : "";
      throw new ScriptError(`Excalidraw Plus API ${response.status}: ${message}${hint}`, "api", data);
    }
    return data;
  }
}

const parseJson = (text: string, status: number) => {
  try {
    return JSON.parse(text);
  } catch {
    throw new ScriptError(`Excalidraw Plus API returned non-JSON response for status ${status}.`, "api", text.slice(0, 500));
  }
};

const resolveByIdOrName = (items: Record<string, any>[], value: string, kind: string) => {
  const direct = items.find((item) => item.id === value || item.metadata?.id === value);
  if (direct) {
    return direct;
  }
  const matches = items.filter((item) => item.name === value || item.metadata?.name === value);
  if (matches.length === 1) {
    return matches[0];
  }
  if (matches.length > 1) {
    throw new ScriptError(`Multiple ${kind}s named "${value}". Use an ID instead.`, "args");
  }
  throw new ScriptError(`No ${kind} found for "${value}".`, "args");
};
