import { inflateSync } from "node:zlib";
import { ScriptError, errorMessage } from "../mermaid-to-excalidraw.ts";
import { ExcalidrawPlusApi } from "./excalidraw-api.ts";
import { normalizeScene, type ExcalidrawScene } from "./excalidraw-scene.ts";

// Mirrors Excalidraw's data/encryption.ts and data/encode.ts. A shared link
// fetches an encrypted blob from the JSON backend; the key never leaves the URL
// fragment. We decrypt (AES-GCM) and, for the current format, inflate (zlib)
// the same way the web app does on import.
const IV_LENGTH_BYTES = 12;
const CONCAT_BUFFERS_VERSION = 1;
const JSON_BACKEND = "https://json.excalidraw.com/api/v2/";

export type SceneRef =
  | { kind: "plus"; sceneId: string }
  | { kind: "json"; id: string; key: string }
  | { kind: "room"; id: string; key: string };

// Accepts a raw Plus scene id, a Plus share/workspace URL
// (app.excalidraw.com/l|s/{workspace}/{scene}), an excalidraw.com shareable link
// (#json=id,key), a live-collaboration link (#room=id,key), or the bare
// "id,key" pair from either hash.
export const parseSceneRef = (input: string): SceneRef => {
  const raw = input.trim();
  const json = raw.match(/#json=([^,\s]+),([^,\s/?#]+)/);
  if (json) {
    return { kind: "json", id: json[1], key: json[2] };
  }
  const room = raw.match(/#room=([^,\s]+),([^,\s/?#]+)/);
  if (room) {
    return { kind: "room", id: room[1], key: room[2] };
  }
  const plusUrl = raw.match(/app\.excalidraw\.com\/(?:l|s)\/[^/]+\/([^/?#\s]+)/);
  if (plusUrl) {
    return { kind: "plus", sceneId: plusUrl[1] };
  }
  const bare = raw.match(/^([A-Za-z0-9_-]+),([A-Za-z0-9_-]+)$/);
  if (bare) {
    return { kind: "json", id: bare[1], key: bare[2] };
  }
  if (/^[A-Za-z0-9_-]+$/.test(raw)) {
    return { kind: "plus", sceneId: raw };
  }
  throw new ScriptError(
    `Unrecognized Excalidraw reference: ${input}. Expected a Plus scene id/URL or an excalidraw.com #json link.`,
    "args",
  );
};

// Resolves an excalidraw.com #json reference; pulls Plus scenes through the API.
export const resolveScene = async (ref: SceneRef): Promise<ExcalidrawScene> => {
  if (ref.kind === "plus") {
    return normalizeScene(await new ExcalidrawPlusApi().getContent(ref.sceneId));
  }
  if (ref.kind === "room") {
    throw new ScriptError(
      "excalidraw.com #room= links are live-collaboration sessions stored in Firebase, not fetchable through this CLI. Open the room in Excalidraw and use File > Save to a .excalidraw file, then `excalidraw render` it.",
      "args",
    );
  }
  return normalizeScene(JSON.parse(await fetchSharedScene(ref.id, ref.key)));
};

const fetchSharedScene = async (id: string, key: string): Promise<string> => {
  let response: Response;
  try {
    response = await fetch(`${JSON_BACKEND}${encodeURIComponent(id)}`);
  } catch (error) {
    throw new ScriptError(`Failed to fetch shared scene: ${errorMessage(error)}`, "network");
  }
  if (!response.ok) {
    throw new ScriptError(`excalidraw.com returned ${response.status} for scene ${id}.`, "api");
  }
  const buffer = new Uint8Array(await response.arrayBuffer());
  return decodeSharedScene(buffer, key);
};

// Tries the current (compressed) format first, then the legacy format, matching
// Excalidraw's own importFromBackend fallback order.
export const decodeSharedScene = async (buffer: Uint8Array, key: string): Promise<string> => {
  try {
    return await decodeCurrentFormat(buffer, key);
  } catch (currentError) {
    try {
      return await decodeLegacyFormat(buffer, key);
    } catch {
      throw new ScriptError(
        `Could not decrypt the shared scene. The link or key may be wrong, or the scene may be password-protected. (${errorMessage(currentError)})`,
        "api",
      );
    }
  }
};

// Current format: concatBuffers([encodingMetadata, iv, encrypted]); the
// decrypted payload is zlib-compressed and itself concatBuffers([metadata, json]).
const decodeCurrentFormat = async (buffer: Uint8Array, key: string): Promise<string> => {
  const [encodingMetadataBuffer, iv, encrypted] = splitBuffers(buffer);
  const metadata = JSON.parse(new TextDecoder().decode(encodingMetadataBuffer)) as {
    compression?: string | null;
  };
  const decrypted = new Uint8Array(await aesGcmDecrypt(iv, encrypted, key));
  const inflated = metadata.compression ? new Uint8Array(inflateSync(decrypted)) : decrypted;
  const [, contents] = splitBuffers(inflated);
  return new TextDecoder().decode(contents);
};

// Legacy format: [iv (12 bytes)][encrypted]; the plaintext is the JSON directly.
const decodeLegacyFormat = async (buffer: Uint8Array, key: string): Promise<string> => {
  const iv = buffer.slice(0, IV_LENGTH_BYTES);
  const encrypted = buffer.slice(IV_LENGTH_BYTES);
  const decrypted = await aesGcmDecrypt(iv, encrypted, key);
  return new TextDecoder().decode(new Uint8Array(decrypted));
};

const aesGcmDecrypt = async (iv: Uint8Array, data: Uint8Array, key: string): Promise<ArrayBuffer> => {
  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    { alg: "A128GCM", ext: true, k: key, key_ops: ["encrypt", "decrypt"], kty: "oct" },
    { name: "AES-GCM", length: 128 },
    false,
    ["decrypt"],
  );
  return crypto.subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(iv) },
    cryptoKey,
    new Uint8Array(data),
  );
};

// Reverses Excalidraw's concatBuffers: a 4-byte big-endian version, then
// repeating [4-byte big-endian length][chunk] entries.
export const splitBuffers = (buffer: Uint8Array): Uint8Array[] => {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const version = view.getUint32(0);
  if (version > CONCAT_BUFFERS_VERSION) {
    throw new Error(`invalid concat-buffers version ${version}`);
  }
  const chunks: Uint8Array[] = [];
  let cursor = 4;
  while (cursor < buffer.byteLength) {
    const size = view.getUint32(cursor);
    cursor += 4;
    chunks.push(buffer.slice(cursor, cursor + size));
    cursor += size;
  }
  return chunks;
};
