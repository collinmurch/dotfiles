import type { ExcalidrawElement, ExcalidrawScene } from "./excalidraw-scene.ts";
import { generateNKeysBetween } from "fractional-indexing";
import { normalizeScene } from "./excalidraw-scene.ts";
import {
  isValidFractionalIndex,
  lintScene,
  repairSceneBindings,
  type SceneDiagnostic,
} from "./excalidraw-quality.ts";
import {
  absoluteLinearPoints,
  compileNativeSegmentLocks,
  routeBoundConnectors,
  type RoutingPolicy,
} from "./excalidraw-routing.ts";
import {
  boundaryIntersection,
  isBindableElement,
  isLinearElement,
  pointForFixedPoint,
} from "./excalidraw-geometry.ts";
import { layoutSkeletonElements } from "./excalidraw-layout.ts";
import { applyNativeConnectorBindings } from "./excalidraw-native.ts";
import { hashNumber } from "./ids.ts";

export type RepairMode = "safe" | "managed" | "assist" | "auto";

export type RepairChange = {
  code: string;
  safety: RepairMode;
  visualImpact: boolean;
  elementIds: string[];
  fields: string[];
  message: string;
};

export type RepairReport = {
  schemaVersion: 1;
  ok: boolean;
  clean: boolean;
  mode: RepairMode;
  summary: {
    applied: number;
    skipped: number;
    visibleChanges: number;
    diagnosticsBefore: number;
    diagnosticsAfter: number;
  };
  changes: RepairChange[];
  skipped: {
    code: string;
    elementIds: string[];
    reason: string;
    requiredMode?: RepairMode;
  }[];
  diagnosticsBefore: SceneDiagnostic[];
  diagnosticsAfter: SceneDiagnostic[];
};

export const repairExistingScene = async (
  input: unknown,
  options: { mode?: RepairMode; routing?: RoutingPolicy } = {},
): Promise<{ scene: ExcalidrawScene; report: RepairReport }> => {
  const mode = options.mode ?? "safe";
  validateExistingSceneEnvelope(input);
  const scene = normalizeScene(structuredClone(input));
  const elementBaseline = new Map(scene.elements.map((element) => [element.id, JSON.stringify(element)]));
  const diagnosticsBefore = lintScene(scene, { target: "local" });
  const changes: RepairChange[] = [];
  const repairSkipped: RepairReport["skipped"] = [];
  repairIndices(scene, changes);
  repairBindingMetadata(scene, changes);
  repairReverseBindings(scene, changes);

  if (mode !== "safe") {
    const before = repairSnapshot(scene);
    const force = mode === "assist" || mode === "auto";
    const routedIds = new Set(scene.elements.filter((element) =>
      isLinearElement(element)
      && (force || Boolean(element.customData?.diagramsSkill?.managed))).map((element) => element.id));
    const policy = mode === "managed"
      ? { mode: "preserve" as const }
      : { ...options.routing, mode: mode === "auto" ? "auto" as const : "assist" as const };
    const routeFixes = routeBoundConnectors(scene, { force, policy });
    const bindingFixes = repairSceneBindings(scene, routedIds);
    for (const fix of [...routeFixes, ...bindingFixes]) {
      changes.push({
        code: fix.code,
        safety: mode,
        visualImpact: false,
        elementIds: fix.elementIds,
        fields: [],
        message: fix.message,
      });
    }

    if (mode === "auto") {
      await autoLayoutManagedGraph(scene, changes, options.routing);
    }

    const locks = compileNativeSegmentLocks(scene);
    for (const fix of locks.fixes) {
      changes.push({
        code: fix.code,
        safety: mode,
        visualImpact: false,
        elementIds: fix.elementIds,
        fields: ["fixedSegments"],
        message: fix.message,
      });
    }
    for (const diagnostic of locks.diagnostics) {
      repairSkipped.push({
        code: diagnostic.code,
        elementIds: diagnostic.elementIds,
        reason: diagnostic.message,
      });
    }
    recordRepairDiffs(scene, before, changes, mode);
  }

  advanceChangedElementVersions(scene, elementBaseline, changes, mode);
  const lintAfter = lintScene(scene, { target: "local" });
  const diagnosticsAfter = [
    ...lintAfter,
    ...repairSkipped.map((entry) => ({
      severity: "error" as const,
      code: entry.code,
      message: entry.reason,
      elementIds: entry.elementIds,
    })),
  ];
  const skipped = deduplicateSkipped([...repairSkipped, ...lintAfter.map((diagnostic) => ({
    code: diagnostic.code,
    elementIds: diagnostic.elementIds,
    reason: unresolvedReason(diagnostic, mode),
    ...(requiredMode(diagnostic, mode) ? { requiredMode: requiredMode(diagnostic, mode) } : {}),
  }))]);
  const report: RepairReport = {
    schemaVersion: 1,
    ok: true,
    clean: diagnosticsAfter.length === 0,
    mode,
    summary: {
      applied: changes.length,
      skipped: skipped.length,
      visibleChanges: changes.filter((change) => change.visualImpact).length,
      diagnosticsBefore: diagnosticsBefore.length,
      diagnosticsAfter: diagnosticsAfter.length,
    },
    changes,
    skipped,
    diagnosticsBefore,
    diagnosticsAfter,
  };
  return { scene, report };
};

const repairIndices = (scene: ExcalidrawScene, changes: RepairChange[]) => {
  const before = scene.elements.map((element) => element.index);
  let cursor = 0;
  let previous: string | null = null;
  while (cursor < scene.elements.length) {
    const candidate = validIndexAfter(scene.elements[cursor].index, previous);
    if (candidate) {
      previous = candidate;
      cursor += 1;
      continue;
    }
    let anchor = cursor + 1;
    while (anchor < scene.elements.length && !validIndexAfter(scene.elements[anchor].index, previous)) {
      anchor += 1;
    }
    const next = anchor < scene.elements.length ? String(scene.elements[anchor].index) : null;
    const replacements = generateNKeysBetween(previous, next, anchor - cursor);
    for (let index = cursor; index < anchor; index += 1) {
      scene.elements[index].index = replacements[index - cursor];
    }
    previous = replacements.at(-1) ?? previous;
    cursor = anchor;
  }
  const ids = scene.elements.filter((element, index) => element.index !== before[index]).map((element) => element.id);
  if (ids.length === 0) {
    return;
  }
  changes.push({
    code: "indices-repaired",
    safety: "safe",
    visualImpact: false,
    elementIds: ids,
    fields: ids.map((id) => `${id}.index`),
    message: "Replaced invalid or non-increasing ordering keys while preserving array order.",
  });
};

const validIndexAfter = (value: unknown, previous: string | null): string | undefined => {
  if (typeof value !== "string" || !isValidFractionalIndex(value) || (previous !== null && value <= previous)) {
    return undefined;
  }
  return value;
};

const repairBindingMetadata = (scene: ExcalidrawScene, changes: RepairChange[]) => {
  const elements = scene.elements.filter((element) => !element.isDeleted);
  const byId = new Map(elements.map((element) => [element.id, element]));
  for (const element of elements.filter((candidate) => candidate.type === "arrow")) {
    const points = absoluteLinearPoints(element);
    if (points.length < 2) {
      continue;
    }
    const canonical = structuredClone(element);
    applyNativeConnectorBindings(canonical, {
      start: bindingTargetFor(element.startBinding, byId),
      end: bindingTargetFor(element.endBinding, byId),
    });
    for (const [field, endpoint] of [
      ["startBinding", points[0]],
      ["endBinding", points.at(-1)!],
    ] as const) {
      const binding = element[field];
      const target = binding?.elementId ? byId.get(String(binding.elementId)) : undefined;
      if (!binding || !target || !isBindableElement(target)) {
        continue;
      }
      const expected = boundaryIntersection(target, endpoint);
      const boundaryPoint = pointForFixedPoint(target, expected);
      const onBoundary = Math.hypot(boundaryPoint.x - endpoint.x, boundaryPoint.y - endpoint.y) <= 1.5;
      const fields: string[] = [];
      if (onBoundary) {
        const nativeBinding = canonical[field];
        const nativeKeys = element.elbowed
          ? ["fixedPoint", "mode", "focus", "gap"] as const
          : ["focus", "gap"] as const;
        for (const key of nativeKeys) {
          if (JSON.stringify(binding[key]) !== JSON.stringify(nativeBinding?.[key])) {
            binding[key] = structuredClone(nativeBinding?.[key]);
            fields.push(`${element.id}.${field}.${key}`);
          }
        }
        if (!element.elbowed) {
          for (const key of ["fixedPoint", "mode"] as const) {
            if (binding[key] !== undefined) {
              delete binding[key];
              fields.push(`${element.id}.${field}.${key}`);
            }
          }
        }
      }
      if (fields.length > 0) {
        changes.push({
          code: "binding-metadata-repaired",
          safety: "safe",
          visualImpact: false,
          elementIds: [element.id, target.id],
          fields,
          message: `Made ${element.id}.${field} metadata agree with its visible boundary endpoint.`,
        });
      }
    }
  }
};

const repairReverseBindings = (scene: ExcalidrawScene, changes: RepairChange[]) => {
  const elements = scene.elements.filter((element) => !element.isDeleted);
  const desired = new Map<string, { id: string; type: "arrow" | "text" }[]>();
  for (const owner of elements) {
    if (owner.type === "text" && owner.containerId) {
      const targetId = String(owner.containerId);
      desired.set(targetId, [...(desired.get(targetId) ?? []), { id: owner.id, type: "text" }]);
    }
    if (owner.type === "arrow") {
      for (const targetId of new Set([owner.startBinding?.elementId, owner.endBinding?.elementId]
        .filter((id): id is string => typeof id === "string" && id.length > 0))) {
        desired.set(targetId, [...(desired.get(targetId) ?? []), { id: owner.id, type: "arrow" }]);
      }
    }
  }
  for (const target of elements) {
    const existing = Array.isArray(target.boundElements) ? target.boundElements : [];
    const retained = desired.get(target.id) ?? [];
    if (JSON.stringify(existing) === JSON.stringify(retained)) {
      continue;
    }
    target.boundElements = retained;
    changes.push({
      code: "reverse-bindings-repaired",
      safety: "safe",
      visualImpact: false,
      elementIds: [target.id, ...retained.map((bound) => bound.id)],
      fields: [`${target.id}.boundElements`],
      message: `Removed stale and added missing reverse bindings for "${target.id}".`,
    });
  }
};

const bindingTargetFor = (
  binding: Record<string, any> | null | undefined,
  byId: Map<string, ExcalidrawElement>,
) => binding?.elementId ? byId.get(String(binding.elementId)) : undefined;

const autoLayoutManagedGraph = async (
  scene: ExcalidrawScene,
  changes: RepairChange[],
  routing: RoutingPolicy | undefined,
) => {
  const active = scene.elements.filter((element) => !element.isDeleted);
  const incident = new Set<string>();
  for (const element of active.filter(isLinearElement)) {
    if (element.startBinding?.elementId) {
      incident.add(String(element.startBinding.elementId));
    }
    if (element.endBinding?.elementId) {
      incident.add(String(element.endBinding.elementId));
    }
  }
  const movable = active.filter((element) =>
    ["rectangle", "diamond", "ellipse"].includes(element.type)
    && incident.has(element.id)
    && !element.locked
    && !element.customData?.diagramsSkill?.pinned);
  if (movable.length < 2) {
    return;
  }
  const movableIds = new Set(movable.map((element) => element.id));
  const pinned = active
    .filter((element) => ["rectangle", "diamond", "ellipse"].includes(element.type) && !movableIds.has(element.id))
    .map((element) => element.id);
  const before = new Map(movable.map((element) => [element.id, { x: Number(element.x), y: Number(element.y) }]));
  const laidOut = await layoutSkeletonElements(scene.elements, {
    mode: "auto",
    pinned,
    crossingPenalty: routing?.crossingPenalty,
    maxPasses: routing?.maxPasses,
  }) as ExcalidrawElement[];
  scene.elements = laidOut;
  const byId = new Map(scene.elements.map((element) => [element.id, element]));
  for (const [id, position] of before) {
    const element = byId.get(id);
    if (!element || (element.x === position.x && element.y === position.y)) {
      continue;
    }
    const dx = Number(element.x) - position.x;
    const dy = Number(element.y) - position.y;
    for (const label of scene.elements.filter((candidate) => candidate.type === "text" && candidate.containerId === id)) {
      label.x = Number(label.x) + dx;
      label.y = Number(label.y) + dy;
    }
    changes.push({
      code: "node-auto-layout",
      safety: "auto",
      visualImpact: true,
      elementIds: [id],
      fields: [`${id}.x`, `${id}.y`],
      message: `Auto-layout moved graph node "${id}" while preserving pinned content.`,
    });
  }
  routeBoundConnectors(scene, { force: true, policy: { ...routing, mode: "auto" } });
  repairSceneBindings(scene);
};

const repairFields = [
  "x",
  "y",
  "width",
  "height",
  "angle",
  "points",
  "startBinding",
  "endBinding",
  "boundElements",
  "roundness",
  "elbowed",
  "fixedSegments",
  "startIsSpecial",
  "endIsSpecial",
  "customData",
] as const;

const repairSnapshot = (scene: ExcalidrawScene) => new Map(scene.elements.map((element) => [
  element.id,
  Object.fromEntries(repairFields.map((field) => [field, structuredClone(element[field])])),
]));

const recordRepairDiffs = (
  scene: ExcalidrawScene,
  before: ReturnType<typeof repairSnapshot>,
  changes: RepairChange[],
  mode: RepairMode,
) => {
  for (const element of scene.elements) {
    const previous = before.get(element.id);
    if (!previous) {
      continue;
    }
    const fields = repairFields.filter((field) => JSON.stringify(previous[field]) !== JSON.stringify(element[field]));
    if (fields.length === 0) {
      continue;
    }
    const existing = changes.find((change) => change.elementIds[0] === element.id && change.safety === mode);
    const visibleImpact = fields.some((field) => ["x", "y", "width", "height", "angle", "points"].includes(field));
    if (existing) {
      existing.fields = [...new Set([...existing.fields, ...fields.map((field) => `${element.id}.${field}`)])];
      existing.visualImpact ||= visibleImpact;
      continue;
    }
    changes.push({
      code: isLinearElement(element) ? "connector-state-repaired" : "element-state-repaired",
      safety: mode,
      visualImpact: visibleImpact,
      elementIds: [element.id],
      fields: fields.map((field) => `${element.id}.${field}`),
      message: `Recorded all ${mode} repair changes for "${element.id}".`,
    });
  }
};

const advanceChangedElementVersions = (
  scene: ExcalidrawScene,
  baseline: Map<string, string>,
  changes: RepairChange[],
  mode: RepairMode,
) => {
  for (const element of scene.elements) {
    if (baseline.get(element.id) === JSON.stringify(element)) {
      continue;
    }
    const previousVersion = Number.isFinite(Number(element.version)) ? Number(element.version) : 0;
    const previousNonce = Number.isFinite(Number(element.versionNonce)) ? Number(element.versionNonce) : 0;
    const fingerprint = JSON.stringify(element);
    element.version = Math.max(1, previousVersion + 1);
    let nextNonce = hashNumber(`${element.id}:${previousNonce}:${fingerprint}`);
    if (nextNonce === previousNonce) {
      nextNonce = (nextNonce + 1) >>> 0;
    }
    element.versionNonce = nextNonce;
    const safety = changes.some((change) => change.safety !== "safe" && change.elementIds.includes(element.id))
      ? mode
      : "safe";
    changes.push({
      code: "element-version-advanced",
      safety,
      visualImpact: false,
      elementIds: [element.id],
      fields: [`${element.id}.version`, `${element.id}.versionNonce`],
      message: `Advanced the Excalidraw reconciliation version for changed element "${element.id}".`,
    });
  }
};

const deduplicateSkipped = (entries: RepairReport["skipped"]) => {
  const unique = new Map<string, RepairReport["skipped"][number]>();
  for (const entry of entries) {
    const key = `${entry.code}:${[...entry.elementIds].sort().join(",")}:${entry.reason}:${entry.requiredMode ?? ""}`;
    unique.set(key, entry);
  }
  return [...unique.values()];
};

export const validateExistingSceneEnvelope = (input: unknown) => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Repair input must be an Excalidraw scene object.");
  }
  const value = input as Record<string, unknown>;
  if (!Array.isArray(value.elements)) {
    throw new Error("Repair input must contain an elements array.");
  }
  const ids = new Set<string>();
  for (const [index, element] of value.elements.entries()) {
    if (!element || typeof element !== "object" || Array.isArray(element)) {
      throw new Error(`Repair input element ${index} must be an object.`);
    }
    const candidate = element as Record<string, unknown>;
    if (typeof candidate.id !== "string" || !candidate.id) {
      throw new Error(`Repair input element ${index} must have a non-empty string id.`);
    }
    if (ids.has(candidate.id)) {
      throw new Error(`Repair input contains duplicate element id "${candidate.id}".`);
    }
    ids.add(candidate.id);
    if (typeof candidate.type !== "string" || !candidate.type) {
      throw new Error(`Repair input element "${candidate.id}" must have a non-empty string type.`);
    }
  }
  for (const field of ["appState", "files"] as const) {
    if (value[field] !== undefined && (!value[field] || typeof value[field] !== "object" || Array.isArray(value[field]))) {
      throw new Error(`Repair input ${field} must be an object when provided.`);
    }
  }
};

const unresolvedReason = (diagnostic: SceneDiagnostic, mode: RepairMode) => {
  if (diagnostic.code === "bound-endpoint-inside" && mode === "safe") {
    return "Moving a visible endpoint requires managed or assist mode.";
  }
  if (["missing-frame", "missing-container", "missing-binding-target", "invalid-binding-target"].includes(diagnostic.code)) {
    return "The referenced target is missing or invalid and cannot be guessed safely.";
  }
  return "The issue requires semantic authoring judgment or a less restrictive repair mode.";
};

const requiredMode = (diagnostic: SceneDiagnostic, mode: RepairMode): RepairMode | undefined =>
  diagnostic.code === "bound-endpoint-inside" && mode === "safe" ? "managed" : undefined;
