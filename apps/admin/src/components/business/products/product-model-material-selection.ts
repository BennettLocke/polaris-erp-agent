import type { ProductModelConfig } from "@/types";

export function productModelMaterialIndices(config?: ProductModelConfig | null): number[] {
  if (!config) return [];
  return config.version === 2 ? config.material_indices : config.material_index === null ? [] : [config.material_index];
}

export function chooseMaterials(materials:Array<{index:number;name:string}>){
  return materials.filter(({name})=>/主材质|主颜色|主体色|盒面|盒身|盒盖|外壳|侧边|侧面|外盒|外皮|外盖|内盖|面纸|封面|^(main|lid|cover|side|shell|body)([. _-]?\d+)?$/i.test(name)
    && !/设计区域|定位面|封线|缝线|黑卡|内衬|内托|烫箔|烫金|标志|logo|图案|拉手|五金|装饰|文字|贴花|边框|磁铁|锁扣|底纹/i.test(name)).map(m=>m.index);
}

export function chooseLiningMaterials(materials: Array<{index:number;name:string}>) {
  const candidates = materials.filter(m => /内托|内衬|衬里|内垫|lining|insert/i.test(m.name)
    && !/设计区域|定位面|烫金|标志|logo/i.test(m.name));
  const main = candidates.filter(m => !/黑卡|内盖|小盒|小罐/.test(m.name));
  return (main.length ? main : candidates).map(m => m.index);
}

export function withProductModelMaterials(config: ProductModelConfig, indices: number[]): ProductModelConfig {
  const { version: _version, ...common } = config;
  const { material_index: _single, material_indices: _multiple, ...rest } = common as typeof common & { material_index?: number | null; material_indices?: number[] };
  const next: ProductModelConfig = { ...rest, version: 2,
    material_indices: [...new Set(indices.filter(i => !config.lining?.indices.includes(i)))] };
  if (next.material_colors) {
    const selected = new Set(next.material_indices.map(String));
    next.material_colors = Object.fromEntries(Object.entries(next.material_colors).map(([key, map]) =>
      [key, Object.fromEntries(Object.entries(map).filter(([id]) => selected.has(id))) ]));
  }
  if(next.samples)next.samples=Object.fromEntries(Object.entries(next.samples).map(([key,pair])=>
    [key,Object.fromEntries(Object.entries(pair).filter(([slot,record])=>
      slot.startsWith("lining:") ? next.lining?.indices.includes(record.material) && next.lining.color===record.value :
        next.material_indices.includes(record.material)))]));
  return next;
}
