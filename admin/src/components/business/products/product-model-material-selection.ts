import type { ProductModelConfig } from "@/types";

export function productModelMaterialIndices(config?: ProductModelConfig | null): number[] {
  if (!config) return [];
  return config.version === 2 ? config.material_indices : config.material_index === null ? [] : [config.material_index];
}

export function withProductModelMaterials(config: ProductModelConfig, indices: number[]): ProductModelConfig {
  const { version: _version, ...common } = config;
  const { material_index: _single, material_indices: _multiple, ...rest } = common as typeof common & { material_index?: number | null; material_indices?: number[] };
  const next: ProductModelConfig = { ...rest, version: 2, material_indices: [...new Set(indices)] };
  if (next.material_colors) {
    const selected = new Set(indices.map(String));
    next.material_colors = Object.fromEntries(Object.entries(next.material_colors).map(([key, map]) =>
      [key, Object.fromEntries(Object.entries(map).filter(([id]) => selected.has(id))) ]));
  }
  return next;
}
