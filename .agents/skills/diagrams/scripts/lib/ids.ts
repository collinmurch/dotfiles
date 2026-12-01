// FNV-1a hash, shared so element IDs stay deterministic across runs.
export const hashNumber = (value: string) => {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};

export const hashString = (value: string) => hashNumber(value).toString(36);

export const sanitizeId = (value: string) =>
  value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || `element_${hashString(value)}`;
