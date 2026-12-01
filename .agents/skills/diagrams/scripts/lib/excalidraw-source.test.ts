import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { decodeSharedScene, parseSceneRef, splitBuffers } from "./excalidraw-source.ts";

describe("parseSceneRef", () => {
  test("reads a bare Plus scene id", () => {
    expect(parseSceneRef("Agu7UTHUfeE")).toEqual({ kind: "plus", sceneId: "Agu7UTHUfeE" });
  });

  test("reads a Plus share URL", () => {
    expect(parseSceneRef("https://app.excalidraw.com/l/2mZA89gNtsC/Agu7UTHUfeE")).toEqual({
      kind: "plus",
      sceneId: "Agu7UTHUfeE",
    });
  });

  test("reads a Plus workspace URL", () => {
    expect(parseSceneRef("https://app.excalidraw.com/s/2mZA89gNtsC/Agu7UTHUfeE")).toEqual({
      kind: "plus",
      sceneId: "Agu7UTHUfeE",
    });
  });

  test("reads a full excalidraw.com #json link", () => {
    expect(parseSceneRef("https://excalidraw.com/#json=abc123,KEYvalue_-")).toEqual({
      kind: "json",
      id: "abc123",
      key: "KEYvalue_-",
    });
  });

  test("reads a bare id,key pair as a json link", () => {
    expect(parseSceneRef("abc123,KEYvalue")).toEqual({ kind: "json", id: "abc123", key: "KEYvalue" });
  });

  test("reads a #room link", () => {
    expect(parseSceneRef("https://excalidraw.com/#room=room1,roomKey22charslong00")).toEqual({
      kind: "room",
      id: "room1",
      key: "roomKey22charslong00",
    });
  });

  test("rejects an unrecognized reference", () => {
    expect(() => parseSceneRef("not a ref!!")).toThrow(/Unrecognized Excalidraw reference/);
  });
});

const VERSION = 1;

const concatBuffers = (...buffers: Uint8Array[]): Uint8Array => {
  const total = 4 + buffers.reduce((acc, b) => acc + 4 + b.byteLength, 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, VERSION);
  let cursor = 4;
  for (const buffer of buffers) {
    view.setUint32(cursor, buffer.byteLength);
    cursor += 4;
    out.set(buffer, cursor);
    cursor += buffer.byteLength;
  }
  return out;
};

const generateKey = async () => {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 128 }, true, ["encrypt", "decrypt"]);
  return (await crypto.subtle.exportKey("jwk", key)).k as string;
};

const encrypt = async (data: Uint8Array, key: string) => {
  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    { alg: "A128GCM", ext: true, k: key, key_ops: ["encrypt", "decrypt"], kty: "oct" },
    { name: "AES-GCM", length: 128 },
    false,
    ["encrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: new Uint8Array(iv) },
    cryptoKey,
    new Uint8Array(data),
  ));
  return { iv, encrypted };
};

describe("decodeSharedScene", () => {
  const sceneJson = JSON.stringify({ type: "excalidraw", elements: [{ id: "n1", type: "rectangle" }], appState: {} });

  test("decodes the current compressed format", async () => {
    const key = await generateKey();
    const inner = concatBuffers(new TextEncoder().encode("null"), new TextEncoder().encode(sceneJson));
    const compressed = new Uint8Array(deflateSync(inner));
    const { iv, encrypted } = await encrypt(compressed, key);
    const encodingMetadata = new TextEncoder().encode(
      JSON.stringify({ version: 2, compression: "pako@1", encryption: "AES-GCM" }),
    );
    const blob = concatBuffers(encodingMetadata, iv, encrypted);

    expect(await decodeSharedScene(blob, key)).toBe(sceneJson);
  });

  test("decodes the legacy iv-prefixed format", async () => {
    const key = await generateKey();
    const { iv, encrypted } = await encrypt(new TextEncoder().encode(sceneJson), key);
    const blob = new Uint8Array(iv.byteLength + encrypted.byteLength);
    blob.set(iv, 0);
    blob.set(encrypted, iv.byteLength);

    expect(await decodeSharedScene(blob, key)).toBe(sceneJson);
  });

  test("throws on a wrong key", async () => {
    const key = await generateKey();
    const wrong = await generateKey();
    const { iv, encrypted } = await encrypt(new TextEncoder().encode(sceneJson), key);
    const blob = new Uint8Array(iv.byteLength + encrypted.byteLength);
    blob.set(iv, 0);
    blob.set(encrypted, iv.byteLength);

    await expect(decodeSharedScene(blob, wrong)).rejects.toThrow(/Could not decrypt/);
  });
});

describe("splitBuffers", () => {
  test("round-trips chunked buffers", () => {
    const a = new TextEncoder().encode("hello");
    const b = new TextEncoder().encode("world!!");
    const [first, second] = splitBuffers(concatBuffers(a, b));
    expect(new TextDecoder().decode(first)).toBe("hello");
    expect(new TextDecoder().decode(second)).toBe("world!!");
  });
});
