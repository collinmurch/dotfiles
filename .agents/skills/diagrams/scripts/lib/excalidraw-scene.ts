import { hashNumber, sanitizeId } from "./ids.ts";
import {
  applyCodeLabelBox,
  assignAppendedFractionalIndices,
  hasCodeLabelSemantics,
  lintScene,
  markCodeLabel,
  repairSceneBindings,
} from "./excalidraw-quality.ts";
import { routeBoundConnectors } from "./excalidraw-routing.ts";

type JsonObject = Record<string, any>;

export type ExcalidrawElement = JsonObject & {
  id: string;
  type: string;
  isDeleted?: boolean;
  boundElements?: { type: string; id: string }[] | null;
};

export type ExcalidrawScene = {
  type: "excalidraw";
  version: number;
  source: string;
  appState: JsonObject;
  elements: ExcalidrawElement[];
  files?: Record<string, unknown>;
  sceneVersion?: string;
};

export type EditResult = {
  scene: ExcalidrawScene;
  patch: Partial<ExcalidrawScene>;
  added: Record<string, string>;
  changedIds: string[];
  warnings: string[];
};

export type ReplacementResult = {
  scene: ExcalidrawScene;
  patch: Partial<ExcalidrawScene>;
  deletedIds: string[];
  warnings: string[];
};

export type EditOps = {
  add?: JsonObject[];
  update?: JsonObject[];
  delete?: string[];
};

export const emptyScene = (): ExcalidrawScene => ({
  type: "excalidraw",
  version: 2,
  source: "diagrams-skill-plus",
  appState: { viewBackgroundColor: "#ffffff", lockedMultiSelections: {} },
  elements: [],
  files: {},
});

export const normalizeScene = (input: unknown): ExcalidrawScene => {
  const value = input && typeof input === "object" ? (input as JsonObject) : {};
  const scene = {
    ...emptyScene(),
    ...value,
    appState: {
      ...emptyScene().appState,
      ...(value.appState && typeof value.appState === "object" ? value.appState : {}),
    },
    elements: Array.isArray(value.elements) ? value.elements : [],
    files: value.files && typeof value.files === "object" ? value.files : {},
  };
  return scene as ExcalidrawScene;
};

export const normalizeSceneForPlus = (input: unknown): ExcalidrawScene => {
  const scene = normalizeScene(input);
  scene.elements = scene.elements.map((element) => normalizeElementForPlus(element));
  normalizeTextBoxesForPlus(scene.elements);
  return scene;
};

export const assignAppendedIndices = (
  existing: ExcalidrawElement[],
  additions: ExcalidrawElement[],
) => assignAppendedFractionalIndices(existing, additions);

export const applySceneEdit = (input: ExcalidrawScene, ops: EditOps): EditResult => {
  const scene = normalizeScene(structuredClone(input));
  const existingIds = new Set(scene.elements.map((element) => element.id));
  const warnings: string[] = [];
  const changed = new Map<string, ExcalidrawElement>();
  const added: Record<string, string> = {};
  const idMap = new Map<string, string>();
  const byId = () => new Map(scene.elements.map((element) => [element.id, element]));

  for (const original of ops.add ?? []) {
    const element = materializeElement(original, scene, idMap, added);
    scene.elements.push(element);
    changed.set(element.id, element);
    if (original.label !== undefined && supportsBoundLabel(element)) {
      const label = materializeLabel(scene, element, original.label);
      scene.elements.push(label);
      attachBoundElement(element, "text", label.id);
      changed.set(element.id, element);
      changed.set(label.id, label);
    }
  }

  for (const patch of ops.update ?? []) {
    const id = resolveRef(String(patch.id ?? ""), idMap);
    const element = scene.elements.find((candidate) => candidate.id === id);
    if (!id || !element) {
      throw new Error(`Cannot update missing element "${patch.id ?? ""}".`);
    }
    const labelPatch = patch.label;
    for (const [key, value] of Object.entries(patch)) {
      if (key === "id" || key === "label") {
        continue;
      }
      element[key] = rewriteRefs(value, idMap);
    }
    touch(element);
    changed.set(element.id, element);
    if (labelPatch !== undefined) {
      const label = upsertLabel(scene, element, labelPatch);
      changed.set(element.id, element);
      changed.set(label.id, label);
    }
  }

  for (const idValue of ops.delete ?? []) {
    const id = resolveRef(String(idValue), idMap);
    const element = scene.elements.find((candidate) => candidate.id === id);
    if (!element) {
      warnings.push(`Delete skipped missing element "${idValue}".`);
      continue;
    }
    element.isDeleted = true;
    touch(element);
    changed.set(element.id, element);
  }

  const geometryFixes = [
    ...routeBoundConnectors(scene, { scopeIds: changed.keys(), force: true }),
    ...repairSceneBindings(scene, changed.keys()),
  ];
  for (const fix of geometryFixes) {
    for (const id of fix.elementIds) {
      const element = scene.elements.find((candidate) => candidate.id === id);
      if (element) {
        changed.set(id, element);
      }
    }
  }
  validateReferences(scene, warnings);
  normalizeElementsForPlus(scene.elements);
  assignAppendedIndices(
    scene.elements.filter((element) => existingIds.has(element.id)),
    scene.elements.filter((element) => !existingIds.has(element.id)),
  );
  warnings.push(...lintScene(scene, { target: "local", scopeIds: changed.keys() }).map((diagnostic) => diagnostic.message));

  return {
    scene,
    patch: { elements: [...changed.values()] },
    added,
    changedIds: [...changed.keys()],
    warnings,
  };
};

export const searchScene = (scene: ExcalidrawScene, query: string) => {
  const needle = normalizeText(query);
  const labels = new Map<string, ExcalidrawElement>();
  for (const element of scene.elements) {
    if (element.type === "text" && element.containerId && !element.isDeleted) {
      labels.set(String(element.containerId), element);
    }
  }
  return scene.elements
    .filter((element) => !element.isDeleted)
    .filter((element) => !(element.type === "text" && element.containerId))
    .flatMap((element) => {
      const text = visibleText(element, labels);
      if (!text || !normalizeText(text).includes(needle)) {
        return [];
      }
      return [{
        id: element.id,
        type: element.type,
        text,
        containerId: element.containerId,
        x: element.x,
        y: element.y,
        width: element.width,
        height: element.height,
      }];
    });
};

export const relabelScene = (scene: ExcalidrawScene, query: string, text: string): EditResult => {
  const matches = searchScene(scene, query);
  const update = matches.map((match) =>
    match.type === "text" ? { id: match.id, text, originalText: text } : { id: match.id, label: { text } },
  );
  if (update.length === 0) {
    throw new Error(`No visible label matched "${query}".`);
  }
  return applySceneEdit(scene, { update });
};

export const buildReplacementPatch = (current: ExcalidrawScene, replacement: ExcalidrawScene): ReplacementResult => {
  const existing = normalizeScene(structuredClone(current));
  const next = normalizeSceneForPlus(structuredClone(replacement));
  const existingByPublishId = new Map<string, ExcalidrawElement>();
  for (const element of existing.elements.filter((candidate) => !candidate.isDeleted)) {
    const publishId = publicationId(element);
    const matched = existingByPublishId.get(publishId);
    if (!matched || elementVersion(element) > elementVersion(matched)) {
      existingByPublishId.set(publishId, element);
    }
  }

  const replacementPublishIds = new Set<string>();
  const reservedIds = new Set(existing.elements.map((element) => element.id));
  const usedExistingIds = new Set<string>();
  const idMap = new Map<string, string>();
  for (const element of next.elements) {
    const publishId = publicationId(element);
    if (replacementPublishIds.has(publishId)) {
      throw new Error(`Replacement contains duplicate publication identity "${publishId}".`);
    }
    replacementPublishIds.add(publishId);
    const matched = existingByPublishId.get(publishId);
    const physicalId = matched?.id ?? uniqueReplacementId(element.id, reservedIds);
    idMap.set(element.id, physicalId);
    reservedIds.add(physicalId);
    if (matched) {
      usedExistingIds.add(matched.id);
    }
  }

  for (const element of next.elements) {
    const originalId = element.id;
    const matched = existingByPublishId.get(publicationId(element));
    element.id = idMap.get(originalId) ?? originalId;
    rewriteReplacementRefs(element, idMap);
    if (matched) {
      element.version = Math.max(elementVersion(element), elementVersion(matched));
      touch(element);
    }
  }

  const deletedIds = existing.elements
    .filter((element) => !element.isDeleted && !usedExistingIds.has(element.id))
    .map((element) => element.id);
  const deletion = applySceneEdit(current, { delete: deletedIds });
  return {
    scene: next,
    patch: {
      elements: [...(deletion.patch.elements ?? []), ...next.elements],
      files: next.files,
      appState: next.appState,
    },
    deletedIds,
    warnings: deletion.warnings,
  };
};

const publicationId = (element: ExcalidrawElement) => {
  const publishId = element.customData?.diagramsSkill?.publishId;
  return typeof publishId === "string" && publishId ? publishId : element.id;
};

const elementVersion = (element: ExcalidrawElement) =>
  Math.max(0, Math.floor(Number.isFinite(Number(element.version)) ? Number(element.version) : 0));

const uniqueReplacementId = (preferred: string, reservedIds: Set<string>) => {
  const base = sanitizeId(preferred) || "element";
  let id = base;
  let suffix = 2;
  while (reservedIds.has(id)) {
    id = `${base.slice(0, 55)}_${suffix}`;
    suffix += 1;
  }
  return id;
};

const rewriteReplacementRefs = (element: ExcalidrawElement, idMap: Map<string, string>) => {
  rewriteRefs(element, idMap);
  if (Array.isArray(element.boundElements)) {
    element.boundElements = element.boundElements.map((boundElement) => ({
      ...boundElement,
      id: idMap.get(boundElement.id) ?? boundElement.id,
    }));
  }
};

const normalizeElementsForPlus = (elements: ExcalidrawElement[]) => {
  for (const element of elements) {
    normalizeElementForPlusInPlace(element);
  }
  normalizeTextBoxesForPlus(elements);
};

const materializeElement = (
  input: JsonObject,
  scene: ExcalidrawScene,
  idMap: Map<string, string>,
  added: Record<string, string>,
): ExcalidrawElement => {
  const tempId = typeof input.tempId === "string" ? input.tempId : undefined;
  const id = uniqueId(scene, input.id ? sanitizeId(String(input.id)) : tempId ? sanitizeId(tempId) : `${input.type ?? "element"}_${randomId()}`);
  if (tempId) {
    idMap.set(tempId, id);
    added[tempId] = id;
  }
  const element = withDefaults({ ...input, id });
  delete element.tempId;
  delete element.label;
  return rewriteRefs(element, idMap);
};

const withDefaults = (input: JsonObject): ExcalidrawElement => {
  const now = Date.now();
  const type = String(input.type ?? "rectangle");
  const isArrow = type === "arrow" || type === "line";
  const id = input.id == null || input.id === "" ? `${type}_${randomId()}` : String(input.id);
  return {
    x: 0,
    y: 0,
    width: isArrow ? 120 : 240,
    height: isArrow ? 0 : 100,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: type === "diamond" ? "#fff3bf" : "#d0ebff",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: type === "rectangle" ? { type: 3 } : null,
    seed: hashNumber(`${id}:${type}`),
    version: 1,
    versionNonce: hashNumber(`${id}:1`),
    isDeleted: false,
    boundElements: null,
    updated: now,
    link: null,
    locked: false,
    ...input,
    id,
    type,
    points: isArrow ? input.points ?? [[0, 0], [Number(input.width ?? 120), Number(input.height ?? 0)]] : input.points,
  } as ExcalidrawElement;
};

const normalizeElementForPlus = (input: JsonObject): ExcalidrawElement => {
  const element = withDefaults(input);
  normalizeElementForPlusInPlace(element);
  return element;
};

const normalizeElementForPlusInPlace = (element: ExcalidrawElement) => {
  if (element.type === "text") {
    const text = String(element.text ?? "");
    element.text = text;
    element.originalText = String(element.originalText ?? text);
    element.autoResize = element.autoResize ?? false;
    element.lineHeight = element.lineHeight ?? 1.25;
    element.fontSize = Number(element.fontSize ?? 20);
    element.fontFamily = Number(element.fontFamily ?? 5);
    element.textAlign ??= "left";
    element.verticalAlign ??= "top";
    element.containerId ??= null;
  }
  if (element.type === "line" || element.type === "arrow") {
    element.points ??= [[0, 0], [Number(element.width ?? 120), Number(element.height ?? 0)]];
    element.roundness ??= null;
    element.startBinding ??= null;
    element.endBinding ??= null;
    element.startArrowhead ??= null;
    element.endArrowhead ??= element.type === "arrow" ? "arrow" : null;
  }
  element.boundElements ??= null;
  element.frameId ??= null;
  element.link ??= null;
  element.groupIds ??= [];
};

const normalizeTextBoxesForPlus = (elements: ExcalidrawElement[]) => {
  const byId = new Map(elements.map((element) => [element.id, element]));
  for (const element of elements) {
    if (element.type !== "text") {
      continue;
    }
    const container = element.containerId ? byId.get(String(element.containerId)) : undefined;
    if (container) {
      if (container.type === "arrow" || container.type === "line") {
        element.autoResize = false;
        continue;
      }
      normalizeBoundTextBox(element, container);
      continue;
    }
    normalizeStandaloneTextBox(element);
  }
};

const materializeLabel = (scene: ExcalidrawScene, container: ExcalidrawElement, label: unknown): ExcalidrawElement => {
  const labelObject = typeof label === "object" && label ? (label as JsonObject) : { text: String(label ?? "") };
  const { kind, padding, ...labelProperties } = labelObject;
  if (kind !== undefined && kind !== "code") {
    throw new Error(`Element "${container.id}" uses unsupported label.kind "${String(kind)}".`);
  }
  const text = String(labelObject.text ?? "");
  const fontSize = Number(labelObject.fontSize ?? 20);
  const lineHeight = Number(labelObject.lineHeight ?? 1.25);
  const inset = Number(labelObject.padding ?? 12);
  const width = Math.max(1, Number(container.width ?? 160) - inset * 2);
  const height = Math.max(
    Number(labelObject.height ?? 0),
    estimateTextHeight(text, width, fontSize, lineHeight),
  );
  const element = withDefaults({
    id: uniqueId(scene, `${container.id}_label`),
    type: "text",
    x: Number(container.x ?? 0) + inset,
    y: Number(container.y ?? 0) + Math.max(0, (Number(container.height ?? 80) - height) / 2),
    width,
    height,
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeColor: "#1e1e1e",
    text,
    originalText: text,
    fontSize,
    fontFamily: Number(labelObject.fontFamily ?? 5),
    textAlign: labelObject.textAlign ?? "center",
    verticalAlign: labelObject.verticalAlign ?? "middle",
    containerId: container.id,
    autoResize: false,
    lineHeight,
    boundElements: null,
    ...labelProperties,
  });
  if (kind === "code") {
    markCodeLabel(element, padding === undefined ? 16 : Number(padding));
  }
  return element;
};

const upsertLabel = (scene: ExcalidrawScene, container: ExcalidrawElement, labelPatch: unknown): ExcalidrawElement => {
  if (!supportsBoundLabel(container)) {
    throw new Error(`Element "${container.id}" of type "${container.type}" cannot own a label.`);
  }
  const textId = (container.boundElements ?? []).find((bound) => bound.type === "text")?.id;
  const existing = textId ? scene.elements.find((element) => element.id === textId) : undefined;
  const labelObject = typeof labelPatch === "object" && labelPatch ? (labelPatch as JsonObject) : { text: String(labelPatch ?? "") };
  const { kind, padding, ...labelProperties } = labelObject;
  if (kind !== undefined && kind !== "code") {
    throw new Error(`Element "${container.id}" uses unsupported label.kind "${String(kind)}".`);
  }
  if (existing) {
    Object.assign(existing, labelProperties);
    if (labelObject.text !== undefined) {
      existing.originalText = labelObject.text;
    }
    if (kind === "code") {
      markCodeLabel(existing, padding === undefined ? 16 : Number(padding));
    }
    touch(existing);
    return existing;
  }
  const label = materializeLabel(scene, container, labelObject);
  scene.elements.push(label);
  attachBoundElement(container, "text", label.id);
  touch(container);
  return label;
};

const validateReferences = (scene: ExcalidrawScene, warnings: string[]) => {
  const elements = new Map(scene.elements.map((element) => [element.id, element]));
  for (const element of scene.elements) {
    if (typeof element.frameId === "string") {
      const frame = elements.get(element.frameId);
      if (!frame) {
        throw new Error(`Element "${element.id}" has missing frameId "${element.frameId}".`);
      }
      if (frame.type !== "frame" && frame.type !== "magicframe") {
        throw new Error(`Element "${element.id}" frameId "${element.frameId}" does not reference a frame.`);
      }
    }
    if (typeof element.containerId === "string" && !elements.has(element.containerId)) {
      throw new Error(`Text "${element.id}" has missing containerId "${element.containerId}".`);
    }
    if (element.frameId) {
      warnings.push(`Element "${element.id}" uses frameId; coordinates must remain absolute, not frame-relative.`);
    }
  }
};

const normalizeStandaloneTextBox = (element: ExcalidrawElement) => {
  const fontSize = Number(element.fontSize ?? 20);
  const lineHeight = Number(element.lineHeight ?? 1.25);
  const width = Math.max(Number(element.width ?? 0), estimateTextWidth(String(element.text ?? ""), fontSize));
  element.width = width;
  element.height = Math.max(Number(element.height ?? 0), estimateTextHeight(String(element.text ?? ""), width, fontSize, lineHeight));
};

const normalizeBoundTextBox = (element: ExcalidrawElement, container: ExcalidrawElement) => {
  if (hasCodeLabelSemantics(element)) {
    applyCodeLabelBox(element, container);
    return;
  }
  const fontSize = Number(element.fontSize ?? 20);
  const lineHeight = Number(element.lineHeight ?? 1.25);
  const inset = 12;
  const width = Math.max(1, Number(container.width ?? element.width ?? 1) - inset * 2);
  const minHeight = estimateTextHeight(String(element.text ?? ""), width, fontSize, lineHeight);
  const containerHeight = Math.max(Number(container.height ?? element.height ?? minHeight), minHeight);
  const height = Math.max(Number(element.height ?? 0), Math.min(containerHeight, Math.max(minHeight, fontSize * lineHeight)));
  element.x = Number(container.x ?? element.x ?? 0) + inset;
  element.y = Number(container.y ?? element.y ?? 0) + Math.max(0, (Number(container.height ?? height) - height) / 2);
  element.width = width;
  element.height = height;
};

const AVERAGE_GLYPH_WIDTH_FACTOR = 0.62;

const estimateTextWidth = (text: string, fontSize: number) => {
  const longestLine = Math.max(1, ...text.split(/\r?\n/).map((line) => line.length));
  return Math.ceil(longestLine * fontSize * AVERAGE_GLYPH_WIDTH_FACTOR + 2);
};

const estimateTextHeight = (text: string, width: number, fontSize: number, lineHeight: number) => {
  const averageCharWidth = Math.max(1, fontSize * AVERAGE_GLYPH_WIDTH_FACTOR);
  const charsPerLine = Math.max(1, Math.floor(width / averageCharWidth));
  const lines = text.split(/\r?\n/).reduce((count, line) => count + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
  return Math.ceil(lines * fontSize * lineHeight + 2);
};

const visibleText = (element: ExcalidrawElement, labels: Map<string, ExcalidrawElement>) => {
  if (element.type === "text") {
    return String(element.text ?? "");
  }
  return String(labels.get(element.id)?.text ?? "");
};

const supportsBoundLabel = (element: ExcalidrawElement) =>
  ["rectangle", "ellipse", "diamond", "embeddable", "image", "frame", "freedraw"].includes(element.type);

const attachBoundElement = (element: ExcalidrawElement, type: string, id: string): boolean => {
  const bound = Array.isArray(element.boundElements) ? element.boundElements : [];
  if (bound.some((entry) => entry.id === id)) {
    return false;
  }
  bound.push({ type, id });
  element.boundElements = bound;
  touch(element);
  return true;
};

const rewriteRefs = (value: any, idMap: Map<string, string>): any => {
  if (Array.isArray(value)) {
    return value.map((item) => rewriteRefs(item, idMap));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const next = value as JsonObject;
  for (const [key, current] of Object.entries(next)) {
    if ((key === "elementId" || key === "containerId" || key === "frameId") && typeof current === "string") {
      next[key] = resolveRef(current, idMap);
      continue;
    }
    next[key] = rewriteRefs(current, idMap);
  }
  return next;
};

const resolveRef = (value: string, idMap: Map<string, string>) => idMap.get(value) ?? value;

const uniqueId = (scene: ExcalidrawScene, preferred: string) => {
  const existing = new Set(scene.elements.map((element) => element.id));
  let id = sanitizeId(preferred);
  let index = 2;
  while (existing.has(id)) {
    id = `${sanitizeId(preferred).slice(0, 55)}_${index}`;
    index += 1;
  }
  return id;
};

const touch = (element: ExcalidrawElement) => {
  const now = Date.now();
  const version = Math.max(1, Math.floor(Number(element.version ?? 0)) + 1);
  element.version = version;
  element.versionNonce = hashNumber(`${element.id}:${element.versionNonce ?? 0}:${version}:${now}`);
  element.updated = now;
};

const normalizeText = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, " ").trim();

const randomId = () => Math.random().toString(36).slice(2, 12);
