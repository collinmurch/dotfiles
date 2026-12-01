#!/usr/bin/env bun
import { readFile, writeFile } from "node:fs/promises";
import { ScriptError, handleCliError, serializeError } from "./mermaid-to-excalidraw.ts";
import { ExcalidrawPlusApi } from "./lib/excalidraw-api.ts";
import { parseSceneRef } from "./lib/excalidraw-source.ts";
import { materializeFlowSpec, parseFlowSpec } from "./lib/excalidraw-flowchart.ts";
import { renderScenePng } from "./lib/excalidraw-render.ts";
import {
  serializePatchForPlus,
  serializeSceneForPlus,
  type PlusSerializationResult,
} from "./lib/excalidraw-plus-format.ts";
import {
  comparePublishedScene,
  lintScene,
  SceneQualityError,
  type SceneDiagnostic,
  type SceneReadbackComparison,
} from "./lib/excalidraw-quality.ts";
import {
  applySceneEdit,
  assignAppendedIndices,
  buildReplacementPatch,
  emptyScene,
  normalizeScene,
  normalizeSceneForPlus,
  relabelScene,
  searchScene,
  type EditOps,
  type ExcalidrawScene,
} from "./lib/excalidraw-scene.ts";

type Args = Record<string, string | boolean | string[]>;

type PlusContentApi = Pick<
  ExcalidrawPlusApi,
  "createScene" | "getContent" | "getScene" | "replaceContent"
>;

export const createSceneFromContent = async (
  api: PlusContentApi,
  collectionId: string,
  name: string,
  pinned: boolean,
  input: unknown,
  contentPath = "scene.json",
) => {
  const serialized = preparePlusContent(input);
  const content = serialized.scene;
  const scene = await api.createScene(collectionId, name, pinned);
  const createdSceneId = idOf(scene);
  try {
    const response = await api.replaceContent(createdSceneId, content);
    const verification = await verifyPlusWrite(api, createdSceneId, content);
    return { scene, sceneId: createdSceneId, response, content, verification };
  } catch (error) {
    const links = sceneLinkSummary(scene as Record<string, any>);
    const recovery = `Retry with \`diagrams excalidraw plus scene replace --scene ${createdSceneId} --content ${contentPath}\`.`;
    throw new ScriptError(
      `Plus scene "${createdSceneId}" was created, but its content upload or readback verification failed. ${recovery}`,
      error instanceof ScriptError ? error.stage : "api",
      { sceneId: createdSceneId, links, recovery, cause: structuredError(error) },
    );
  }
};

export const verifyPlusWrite = async (
  api: Pick<ExcalidrawPlusApi, "getContent">,
  sceneIdValue: string,
  expected: ExcalidrawScene,
  scopeIds?: Iterable<string>,
): Promise<{ comparison: SceneReadbackComparison; fetched: ExcalidrawScene }> => {
  let fetched: ExcalidrawScene;
  try {
    fetched = normalizeScene(await api.getContent(sceneIdValue));
  } catch (error) {
    throw new ScriptError(
      `Plus scene "${sceneIdValue}" was written, but readback verification could not fetch its content. Fetch it with \`diagrams excalidraw plus scene content --scene ${sceneIdValue} --out recovery.scene.json\`.`,
      "verify",
      { sceneId: sceneIdValue, cause: structuredError(error) },
    );
  }
  const comparison = comparePublishedScene(expected, fetched, {
    scopeIds,
    target: "plus",
    identity: "publish",
  });
  if (!comparison.ok) {
    throw new ScriptError(
      `Plus scene "${sceneIdValue}" was written, but fetched content did not match the validated scene. Fetch it with \`diagrams excalidraw plus scene content --scene ${sceneIdValue} --out recovery.scene.json\`.`,
      "verify",
      { sceneId: sceneIdValue, diagnostics: comparison.diagnostics },
    );
  }
  return { comparison, fetched };
};

const preparePlusContent = (input: unknown): PlusSerializationResult => {
  const inputDiagnostics = completeSceneInputDiagnostics(input);
  if (inputDiagnostics.length > 0) {
    throw new SceneQualityError(inputDiagnostics);
  }
  const serialized = serializeSceneForPlus(normalizeSceneForPlus(input));
  const diagnostics = lintScene(serialized.scene, { target: "plus" });
  if (diagnostics.length > 0) {
    throw new SceneQualityError(diagnostics);
  }
  return serialized;
};

const compactElementFields = new Set([
  "axis",
  "bend",
  "children",
  "clearance",
  "end",
  "label",
  "locks",
  "priority",
  "routing",
  "start",
  "style",
  "tempId",
  "waypoints",
]);

const completeSceneInputDiagnostics = (input: unknown): SceneDiagnostic[] => {
  const value = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, any> : {};
  const elements = Array.isArray(value.elements) ? value.elements : [];
  const diagnostics: SceneDiagnostic[] = [];
  if (!elements.some((element) => element && typeof element === "object" && !(element as Record<string, any>).isDeleted)) {
    diagnostics.push({
      severity: "error",
      code: "no-visible-content",
      message: "The scene has no visible content.",
      elementIds: [],
    });
  }
  if (value.layout !== undefined || value.style !== undefined || value.styles !== undefined) {
    diagnostics.push({
      severity: "error",
      code: "unmaterialized-scene",
      message: "Plus publication needs a materialized Excalidraw scene. Run excalidraw compose before publication.",
      elementIds: [],
    });
  }
  for (const candidate of elements) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      continue;
    }
    const element = candidate as Record<string, any>;
    const id = typeof element.id === "string" && element.id ? element.id : "unknown";
    const authoringFields = Object.keys(element).filter((field) => compactElementFields.has(field));
    const linearWithoutPoints = (element.type === "arrow" || element.type === "line") && !Array.isArray(element.points);
    const incompleteIdentity = id === "unknown" || typeof element.type !== "string" || !element.type;
    const incompleteGeometry = [element.x, element.y, element.width, element.height]
      .some((part) => typeof part !== "number" || !Number.isFinite(part));
    if (authoringFields.length === 0 && !linearWithoutPoints && !incompleteIdentity && !incompleteGeometry) {
      continue;
    }
    diagnostics.push({
      severity: "error",
      code: "unmaterialized-element",
      message: `Element "${id}" is compact authoring input, not persisted Excalidraw content. Run excalidraw compose before publication.`,
      elementIds: id === "unknown" ? [] : [id],
    });
  }
  return diagnostics;
};

const structuredError = (error: unknown) => serializeError(error);

type CommandSpec = {
  usage: string;
  required: string[];
  optional: string[];
  booleans: string[];
  sceneRequiredUnlessValidate?: boolean;
};

const commandSpecs: Record<string, CommandSpec> = {
  "collections list": {
    usage: "diagrams excalidraw plus collections list [--pretty]",
    required: [],
    optional: [],
    booleans: ["pretty"],
  },
  "scenes list": {
    usage: "diagrams excalidraw plus scenes list [--collection <name-or-id>] [--pretty]",
    required: [],
    optional: ["collection"],
    booleans: ["pretty"],
  },
  "scenes create": {
    usage: "diagrams excalidraw plus scenes create --collection <name-or-id> --name <name> [--pinned] [--pretty]",
    required: ["collection", "name"],
    optional: [],
    booleans: ["pinned", "pretty"],
  },
  "scenes create-from-content": {
    usage:
      "diagrams excalidraw plus scenes create-from-content --collection <name-or-id> --name <name> --content scene.json [--pinned] [--pretty]",
    required: ["collection", "name", "content"],
    optional: [],
    booleans: ["pinned", "pretty"],
  },
  "scene get": {
    usage: "diagrams excalidraw plus scene get --scene <id> [--pretty]",
    required: ["scene"],
    optional: [],
    booleans: ["pretty"],
  },
  "scene content": {
    usage: "diagrams excalidraw plus scene content --scene <id> [--out scene.json] [--pretty]",
    required: ["scene"],
    optional: ["out"],
    booleans: ["pretty"],
  },
  "scene search": {
    usage: "diagrams excalidraw plus scene search --scene <id> --query <text> [--pretty]",
    required: ["scene", "query"],
    optional: [],
    booleans: ["pretty"],
  },
  "scene validate": {
    usage:
      "diagrams excalidraw plus scene validate [--content scene.json] [--add add.json] [--update update.json] [--delete ids.json] [--out scene.json] [--pretty]",
    required: [],
    optional: ["content", "add", "update", "delete", "out"],
    booleans: ["pretty"],
  },
  "scene edit": {
    usage:
      "diagrams excalidraw plus scene edit --scene <id> [--add add.json] [--update update.json] [--delete ids.json] [--validate] [--content scene.json] [--out scene.json] [--pretty]",
    required: [],
    optional: ["add", "update", "delete", "content", "out"],
    booleans: ["validate", "pretty"],
    sceneRequiredUnlessValidate: true,
  },
  "scene replace": {
    usage: "diagrams excalidraw plus scene replace --scene <id> --content scene.json [--validate] [--out scene.json] [--pretty]",
    required: ["content"],
    optional: ["out"],
    booleans: ["validate", "pretty"],
    sceneRequiredUnlessValidate: true,
  },
  "scene relabel": {
    usage:
      "diagrams excalidraw plus scene relabel --scene <id> --query <old> --text <new> [--validate] [--content scene.json] [--out scene.json] [--pretty]",
    required: ["query", "text"],
    optional: ["content", "out"],
    booleans: ["validate", "pretty"],
    sceneRequiredUnlessValidate: true,
  },
  "scene flowchart": {
    usage:
      "diagrams excalidraw plus scene flowchart --scene <id> --spec flow.yaml [--validate] [--content scene.json] [--out scene.json] [--pretty]",
    required: ["spec"],
    optional: ["content", "out"],
    booleans: ["validate", "pretty"],
    sceneRequiredUnlessValidate: true,
  },
  "scene screenshot": {
    usage: "diagrams excalidraw plus scene screenshot --scene <id> --out preview.png [--scale 2] [--padding 16] [--background <color>] [--dark] [--pretty]",
    required: ["scene", "out"],
    optional: ["scale", "padding", "background"],
    booleans: ["dark", "pretty"],
  },
  "scene url": {
    usage: "diagrams excalidraw plus scene url --scene <id> [--pretty]",
    required: ["scene"],
    optional: [],
    booleans: ["pretty"],
  },
};

const usage = `Work with Excalidraw Plus scenes through agent-friendly commands.

Usage:
${Object.values(commandSpecs).map((spec) => `  ${spec.usage}`).join("\n")}

Environment:
  EXCALIDRAW_API_KEY        required for workspace API calls
  EXCALIDRAW_PLUS_BASE_URL  optional, defaults to https://api.excalidraw.com/api/v1`;

const flagsOf = (spec: CommandSpec) => [
  ...(spec.sceneRequiredUnlessValidate ? ["scene"] : []),
  ...spec.required,
  ...spec.optional,
  ...spec.booleans,
];

const specFor = (commandKey: string) => {
  const spec = commandSpecs[commandKey];
  if (!spec) {
    throw new ScriptError(`Unknown plus command: ${commandKey}. Run "diagrams excalidraw plus --help".`, "args");
  }
  return spec;
};

const commandHelp = (spec: CommandSpec) =>
  `Usage:\n  ${spec.usage}\n\nFlags: ${flagsOf(spec).map((flag) => `--${flag}`).join(", ")}`;

// Walks flag-name positions only, so --help/-h passed as a flag VALUE
// (e.g. --query -h) is not mistaken for a help request.
const wantsHelp = (spec: CommandSpec, rest: string[]) => {
  const valid = new Set(flagsOf(spec));
  let i = 0;
  while (i < rest.length) {
    const token = rest[i];
    if (token === "--help" || token === "-h") {
      return true;
    }
    if (!token.startsWith("--") || !valid.has(token.slice(2))) {
      return false;
    }
    i += spec.booleans.includes(token.slice(2)) ? 1 : 2;
  }
  return false;
};

export const runPlusCli = async (argv = Bun.argv.slice(2)) => {
  const [group, command, ...rest] = argv;
  if (!group || group === "--help" || group === "-h" || command === "--help" || command === "-h") {
    console.log(usage);
    return;
  }
  const commandKey = [group, command].filter(Boolean).join(" ");
  const spec = specFor(commandKey);
  if (wantsHelp(spec, rest)) {
    console.log(commandHelp(spec));
    return;
  }
  const args = parsePlusArgs(commandKey, rest);
  const pretty = Boolean(args.pretty);
  const validate = Boolean(args.validate);

  if (group === "collections" && command === "list") {
    const api = new ExcalidrawPlusApi();
    print({ ok: true, collections: await api.listCollections() }, pretty);
    return;
  }

  if (group === "scenes") {
    const api = new ExcalidrawPlusApi();
    if (command === "list") {
      const collection = typeof args.collection === "string" ? await api.resolveCollection(args.collection) : undefined;
      print({ ok: true, scenes: await api.listScenes(collection ? idOf(collection) : undefined) }, pretty);
      return;
    }
    if (command === "create") {
      const collectionName = required(args, "collection");
      const collection = await api.resolveCollection(collectionName);
      const result = await api.createScene(idOf(collection), required(args, "name"), Boolean(args.pinned));
      print({ ok: true, scene: withSceneLinks(result) }, pretty);
      return;
    }
    if (command === "create-from-content") {
      const collectionName = required(args, "collection");
      const collection = await api.resolveCollection(collectionName);
      const contentPath = required(args, "content");
      const content = JSON.parse(await readText(contentPath));
      const result = await createSceneFromContent(
        api,
        idOf(collection),
        required(args, "name"),
        Boolean(args.pinned),
        content,
        contentPath,
      );
      const linkResult = await safeSceneLinks(api, result.sceneId);
      print({
        ok: true,
        scene: withSceneLinks(result.scene),
        content: result.response,
        ...linkResult,
        verification: result.verification.comparison,
      }, pretty);
      return;
    }
  }

  if (command === "edit") {
    const scene = await loadEditableScene(args, validate);
    const result = applySceneEdit(scene, await readEditOps(args));
    await finishEdit(result.scene, result.patch, validate, args, pretty, {
      added: result.added,
      changedIds: result.changedIds,
      warnings: result.warnings,
    });
    return;
  }

  if (command === "validate") {
    const scene = await loadEditableScene(args, true);
    const result = applySceneEdit(scene, await readEditOps(args));
    const serialized = serializeSceneForPlus(normalizeSceneForPlus(result.scene));
    const changedIds = [...result.changedIds, ...serialized.requiredPatchElementIds];
    const diagnostics = lintScene(serialized.scene, { target: "plus", scopeIds: changedIds });
    if (diagnostics.length > 0) {
      throw new SceneQualityError(diagnostics);
    }
    await writeOrPrint(serialized.scene, args, pretty, {
      ok: true,
      validated: true,
      diagnostics,
      added: result.added,
      changedIds,
      warnings: result.warnings,
    });
    return;
  }

  if (command === "flowchart") {
    const scene = await loadEditableScene(args, validate);
    const flowSpec = parseFlowSpec(await readText(required(args, "spec")));
    const result = await materializeFlowSpec(flowSpec, scene.elements.map((element) => element.id));
    assignAppendedIndices(scene.elements, result.scene.elements);
    const elements = [...scene.elements, ...result.scene.elements];
    const files = { ...(scene.files ?? {}), ...(result.scene.files ?? {}) };
    const finalScene = normalizeScene({ ...scene, elements, files });
    await finishEdit(finalScene, { elements: result.scene.elements, files }, validate, args, pretty, {
      added: result.added,
      changedIds: result.scene.elements.map((element) => element.id),
      warnings: [],
    });
    return;
  }

  if (command === "relabel") {
    const scene = await loadEditableScene(args, validate);
    const result = relabelScene(scene, required(args, "query"), required(args, "text"));
    await finishEdit(result.scene, result.patch, validate, args, pretty, {
      changedIds: result.changedIds,
      warnings: result.warnings,
    });
    return;
  }

  const api = validate ? undefined : new ExcalidrawPlusApi();

  if (command === "get") {
    print({ ok: true, scene: withSceneLinks(await apiRequired(api).getScene(sceneId(args))) }, pretty);
    return;
  }

  if (command === "content") {
    const scene = await apiRequired(api).getContent(sceneId(args));
    await writeOrPrint(scene, args, pretty);
    return;
  }

  if (command === "search") {
    const scene = normalizeScene(await apiRequired(api).getContent(sceneId(args)));
    print({ ok: true, matches: searchScene(scene, required(args, "query")) }, pretty);
    return;
  }

  if (command === "replace") {
    const serialized = preparePlusContent(JSON.parse(await readText(required(args, "content"))));
    const content = serialized.scene;
    if (validate) {
      await writeOrPrint(content, args, pretty, { ok: true, validated: true });
      return;
    }
    const id = sceneId(args);
    const current = normalizeScene(await apiRequired(api).getContent(id));
    const replacement = buildReplacementPatch(current, content);
    const reconciled = serializeSceneForPlus(replacement.scene);
    const response = await apiRequired(api).patchContent(
      id,
      serializePatchForPlus(replacement.patch, reconciled),
    );
    const verification = await verifyPlusWrite(apiRequired(api), id, reconciled.scene);
    const linkResult = await safeSceneLinks(apiRequired(api), id);
    const payload: Record<string, unknown> = {
      ok: true,
      scene: response,
      ...linkResult,
      deletedIds: replacement.deletedIds,
      warnings: replacement.warnings,
      verification: verification.comparison,
    };
    if (typeof args.out === "string") {
      await writeFile(args.out, `${JSON.stringify(verification.fetched, null, 2)}\n`);
      payload.wrote = args.out;
    }
    print(payload, pretty);
    return;
  }

  if (command === "screenshot") {
    const scene = normalizeScene(await apiRequired(api).getContent(sceneId(args)));
    const diagnostics = lintScene(scene, { target: "plus" });
    const wrote = await renderScenePng(scene, required(args, "out"), {
      scale: numberArg(args, "scale", 2),
      padding: numberArg(args, "padding", 16),
      ...(typeof args.background === "string" ? { background: args.background } : {}),
      dark: Boolean(args.dark),
    });
    print({ ok: true, wrote, diagnostics }, pretty);
    return;
  }

  if (command === "url") {
    const scene = (await apiRequired(api).getScene(sceneId(args))) as Record<string, any>;
    print({ ok: true, ...sceneLinkSummary(scene) }, pretty);
    return;
  }

  throw new ScriptError(`Unknown plus scene command: ${command ?? ""}`, "args");
};

const loadEditableScene = async (args: Args, validate: boolean): Promise<ExcalidrawScene> => {
  if (typeof args.content === "string") {
    return normalizeSceneForPlus(JSON.parse(await readText(args.content)));
  }
  if (validate) {
    return emptyScene();
  }
  return normalizeScene(await new ExcalidrawPlusApi().getContent(sceneId(args)));
};

const finishEdit = async (
  finalScene: ExcalidrawScene,
  patch: Partial<ExcalidrawScene>,
  validate: boolean,
  args: Args,
  pretty: boolean,
  summary: Record<string, unknown>,
) => {
  const changedIds = Array.isArray(summary.changedIds) ? summary.changedIds.map(String) : [];
  const serialized = serializeSceneForPlus(normalizeSceneForPlus(finalScene));
  const expectedScene = serialized.scene;
  const verificationIds = [...changedIds, ...serialized.requiredPatchElementIds];
  const diagnostics = lintScene(expectedScene, { target: "plus", scopeIds: verificationIds });
  if (diagnostics.length > 0) {
    throw new SceneQualityError(diagnostics);
  }
  if (validate) {
    await writeOrPrint(expectedScene, args, pretty, {
      ok: true,
      validated: true,
      diagnostics,
      ...summary,
    });
    return;
  }
  const id = sceneId(args);
  const api = new ExcalidrawPlusApi();
  const response = await api.patchContent(id, serializePatchForPlus(patch, serialized));
  const verification = await verifyPlusWrite(api, id, expectedScene, verificationIds);
  const linkResult = await safeSceneLinks(api, id);
  const payload: Record<string, unknown> = {
    ok: true,
    scene: response,
    ...linkResult,
    verification: verification.comparison,
    ...summary,
  };
  if (typeof args.out === "string") {
    await writeFile(args.out, `${JSON.stringify(verification.fetched, null, 2)}\n`);
    payload.wrote = args.out;
  }
  print(payload, pretty);
};

const readEditOps = async (args: Args): Promise<EditOps> => ({
  add: typeof args.add === "string" ? normalizeArray(JSON.parse(await readText(args.add)), "add") : undefined,
  update: typeof args.update === "string" ? normalizeArray(JSON.parse(await readText(args.update)), "update") : undefined,
  delete: typeof args.delete === "string" ? normalizeDelete(JSON.parse(await readText(args.delete))) : undefined,
});

export const parsePlusArgs = (commandKey: string, argv: string[]) => {
  const spec = specFor(commandKey);
  const valid = new Set(flagsOf(spec));
  const args: Args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      throw new ScriptError(`Unexpected argument: ${arg}`, "args");
    }
    const key = arg.slice(2);
    if (key === "dry-run") {
      throw new ScriptError("Unknown argument: --dry-run. Use --validate.", "args");
    }
    if (!valid.has(key)) {
      throw new ScriptError(
        `Unknown flag --${key} for ${commandKey}. Valid flags: ${flagsOf(spec).map((flag) => `--${flag}`).join(", ")}.`,
        "args",
      );
    }
    if (spec.booleans.includes(key)) {
      args[key] = true;
      continue;
    }
    const value = argv[++i];
    if (value === undefined) {
      throw new ScriptError(`Missing value for ${arg}`, "args");
    }
    args[key] = value;
  }
  const requiredFlags = [...(spec.sceneRequiredUnlessValidate && !args.validate ? ["scene"] : []), ...spec.required];
  const missing = requiredFlags.filter((key) => typeof args[key] !== "string" || args[key] === "");
  if (missing.length > 0) {
    throw new ScriptError(
      `Missing ${missing.map((key) => `--${key}`).join(", ")} for ${commandKey}. Usage: ${spec.usage}`,
      "args",
    );
  }
  return args;
};

const readText = async (path: string) => (path === "-" ? await new Response(Bun.stdin.stream()).text() : await readFile(path, "utf8"));

const writeOrPrint = async (payload: unknown, args: Args, pretty: boolean, wrapper?: Record<string, unknown>) => {
  if (typeof args.out === "string") {
    await writeFile(args.out, `${JSON.stringify(payload, null, 2)}\n`);
    print({ ...(wrapper ?? { ok: true }), wrote: args.out }, pretty);
    return;
  }
  print(wrapper ? { ...wrapper, scene: payload } : { ok: true, scene: payload }, pretty);
};

const normalizeArray = (value: unknown, flag: string) => {
  if (Array.isArray(value)) {
    return value as Record<string, unknown>[];
  }
  throw new ScriptError(`--${flag} must be a JSON array.`, "args");
};

const normalizeDelete = (value: unknown) => {
  if (Array.isArray(value)) {
    return value.map(String);
  }
  if (value && typeof value === "object" && Array.isArray((value as any).ids)) {
    return (value as any).ids.map(String);
  }
  throw new ScriptError("--delete must be a JSON array of element IDs or {\"ids\": [...]}.", "args");
};

const required = (args: Args, key: string) => {
  const value = args[key];
  if (typeof value !== "string" || !value) {
    throw new ScriptError(`Missing --${key}.`, "args");
  }
  return value;
};

// Accepts a raw scene id or a Plus share/workspace URL; rejects excalidraw.com
// links, which the API cannot read (use `diagrams excalidraw pull` for those).
const sceneId = (args: Args) => {
  const ref = parseSceneRef(required(args, "scene"));
  if (ref.kind !== "plus") {
    throw new ScriptError(
      "That is an excalidraw.com shareable link, not a Plus scene. Use `diagrams excalidraw pull` for excalidraw.com links.",
      "args",
    );
  }
  return ref.sceneId;
};

const numberArg = (args: Args, key: string, fallback: number) => {
  const value = args[key];
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ScriptError(`--${key} must be a positive number.`, "args");
  }
  return parsed;
};

const idOf = (value: any) => {
  const id = value?.id ?? value?.metadata?.id;
  if (!id) {
    throw new ScriptError("Resolved object did not include an id.", "api", value);
  }
  return String(id);
};

const withSceneLinks = (scene: unknown) => {
  if (!scene || typeof scene !== "object") {
    return scene;
  }
  return { ...(scene as Record<string, unknown>), links: sceneLinkSummary(scene as Record<string, any>) };
};

const sceneLinkSummary = (scene: Record<string, any>) => {
  const metadata = scene.metadata ?? scene;
  const id = metadata.id ?? scene.id;
  const name = metadata.name ?? scene.name ?? id;
  const workspaceId = metadata.workspace ?? metadata.workspaceId ?? scene.workspace ?? scene.workspaceId;
  const shareUrls = readOnlyUrls(scene);
  const workspaceUrl = id && workspaceId ? `https://app.excalidraw.com/s/${workspaceId}/${id}` : undefined;
  const url = shareUrls[0] ?? workspaceUrl ?? metadata.previewUrl ?? scene.previewUrl;
  return {
    id,
    name,
    url,
    markdown: url ? `[${name}](${url})` : undefined,
    workspaceUrl,
    shareUrls,
    linkSharing: metadata.linkSharing ?? scene.linkSharing,
  };
};

const sceneLinks = async (api: Pick<ExcalidrawPlusApi, "getScene">, sceneId: string) =>
  sceneLinkSummary((await api.getScene(sceneId)) as Record<string, any>);

const safeSceneLinks = async (api: Pick<ExcalidrawPlusApi, "getScene">, sceneId: string) => {
  try {
    return { links: await sceneLinks(api, sceneId) };
  } catch (error) {
    return {
      links: undefined,
      linkWarning: {
        message: "The content write and readback verification succeeded, but scene link lookup failed.",
        cause: structuredError(error),
      },
    };
  }
};

const readOnlyUrls = (scene: Record<string, any>) => {
  const links = Array.isArray(scene.readOnlyLinks) ? scene.readOnlyLinks : [];
  return links
    .map((link) => (typeof link === "string" ? link : link?.url ?? link?.href))
    .filter((url): url is string => typeof url === "string" && url.length > 0);
};

const apiRequired = (api: ExcalidrawPlusApi | undefined) => {
  if (!api) {
    throw new ScriptError("This command needs the Excalidraw Plus API. Remove --validate or pass --content where supported.", "args");
  }
  return api;
};

const print = (payload: unknown, pretty = false) => {
  console.log(JSON.stringify(payload, null, pretty ? 2 : 0));
};

if (import.meta.main) {
  runPlusCli().catch(handleCliError);
}
