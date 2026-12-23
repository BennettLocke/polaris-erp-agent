export function getModelMaterialIndices(config = {}) {
  if (config.version === 2) {
    if (!Array.isArray(config.material_indices)) return [];
    for (const index of config.material_indices) {
      if (!Number.isInteger(index) || index < 0) return [];
    }
    return [...new Set(config.material_indices)];
  }
  if (config.version !== 1 && config.version !== undefined) return [];
  return Number.isInteger(config.material_index) && config.material_index >= 0 ? [config.material_index] : [];
}
