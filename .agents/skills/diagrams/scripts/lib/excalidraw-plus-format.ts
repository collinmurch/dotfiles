import {
  absoluteLinearPoints,
  activeElements,
  normalizedPoint,
} from "./excalidraw-geometry.ts";
import {
  normalizeSceneForPlus,
  type ExcalidrawElement,
  type ExcalidrawScene,
} from "./excalidraw-scene.ts";

type JsonObject = Record<string, any>;

const plusBindingModes = new Set(["inside", "orbit", "skip"]);
const persistentAppStateFields = [
  "viewBackgroundColor",
  "gridSize",
  "gridStep",
  "gridModeEnabled",
  "lockedMultiSelections",
] as const;

export type PlusSerializationResult = {
  scene: ExcalidrawScene;
  addedElementIds: string[];
  requiredPatchElementIds: string[];
};

export const serializeSceneForPlus = (input: ExcalidrawScene): PlusSerializationResult => {
  const scene = normalizeSceneForPlus(structuredClone(input));
  const addedElementIds: string[] = [];
  const requiredPatchElementIds: string[] = [];
  addPublishIds(scene);
  convertSkillReferencesForPlus(scene);
  convertBindingsForPlus(scene);
  scene.appState = persistentPlusAppState(scene.appState);
  return { scene, addedElementIds, requiredPatchElementIds };
};

export const serializePatchForPlus = (
  patch: Partial<ExcalidrawScene>,
  serialized: PlusSerializationResult,
) => {
  const byId = new Map(serialized.scene.elements.map((element) => [element.id, element]));
  const elements = (patch.elements ?? []).map((element) =>
    structuredClone(byId.get(element.id) ?? normalizeSceneForPlus({ elements: [element] }).elements[0]));
  for (const id of serialized.requiredPatchElementIds) {
    if (!elements.some((element) => element.id === id)) {
      const element = byId.get(id);
      if (element) {
        elements.push(structuredClone(element));
      }
    }
  }
  const result: Partial<ExcalidrawScene> = {};
  if (elements.length > 0) {
    result.elements = elements;
  }
  if (patch.files && typeof patch.files === "object") {
    result.files = serialized.scene.files;
  }
  if ((patch.appState && typeof patch.appState === "object") || serialized.addedElementIds.length > 0) {
    result.appState = serialized.scene.appState;
  }
  return result;
};

export const persistentPlusAppState = (appState: JsonObject | undefined) => Object.fromEntries(
  persistentAppStateFields.flatMap((field) => appState?.[field] === undefined ? [] : [[field, appState[field]]]),
);

export const publishIdOf = (element: ExcalidrawElement) => {
  const publishId = element.customData?.diagramsSkill?.publishId;
  return typeof publishId === "string" && publishId ? publishId : element.id;
};

const addPublishIds = (scene: ExcalidrawScene) => {
  for (const element of scene.elements) {
    const customData = objectValue(element.customData);
    const skillData = objectValue(customData.diagramsSkill);
    element.customData = {
      ...customData,
      diagramsSkill: {
        ...skillData,
        publishId: typeof skillData.publishId === "string" && skillData.publishId ? skillData.publishId : element.id,
      },
    };
  }
};

const convertSkillReferencesForPlus = (scene: ExcalidrawScene) => {
  const targets = new Map<string, ExcalidrawElement>();
  for (const element of scene.elements) {
    targets.set(element.id, element);
    targets.set(publishIdOf(element), element);
  }
  for (const element of scene.elements) {
    const customData = objectValue(element.customData);
    const skillData = objectValue(customData.diagramsSkill);
    if (typeof skillData.annotationFor !== "string") {
      continue;
    }
    const target = targets.get(skillData.annotationFor);
    if (!target) {
      continue;
    }
    element.customData = {
      ...customData,
      diagramsSkill: { ...skillData, annotationFor: publishIdOf(target) },
    };
  }
};

const convertBindingsForPlus = (scene: ExcalidrawScene) => {
  const byId = new Map(activeElements(scene).map((element) => [element.id, element]));
  for (const element of activeElements(scene)) {
    if (element.type !== "arrow") {
      continue;
    }
    const points = absoluteLinearPoints(element);
    if (points.length < 2) {
      continue;
    }
    for (const [field, endpoint] of [
      ["startBinding", points[0]],
      ["endBinding", points.at(-1)!],
    ] as const) {
      const binding = element[field];
      const target = binding?.elementId ? byId.get(String(binding.elementId)) : undefined;
      if (!binding || !target) {
        continue;
      }
      element[field] = {
        elementId: target.id,
        fixedPoint: normalizedPoint(target, endpoint),
        mode: plusBindingModes.has(String(binding.mode)) ? binding.mode : "inside",
      };
    }
  }
};

const objectValue = (value: unknown): JsonObject =>
  value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
