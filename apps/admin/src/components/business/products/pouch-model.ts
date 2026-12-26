export const filmSlots = [0, 1, 2, 3, 4, 5];
export const regions = [
  ["front", "正面设计区域", 55],
  ["backLeft", "背面左侧设计区域", 22.5],
  ["backRight", "背面右侧设计区域", 27.5],
  ["left", "左侧风琴面设计区域", 25],
  ["right", "右侧风琴面设计区域", 25],
] as const;

type Document = {
  nodes: Array<{name?:string; mesh?:number; extras?:Record<string, unknown>}>;
  meshes: Array<{primitives:Array<{material:number}>}>;
};

export function inspectPouch(doc: Document) {
  const guides = new Map<string, Record<string, unknown>>();
  const film = new Set<number>();
  for (const {name = "", mesh, extras} of doc.nodes) {
    const slots = mesh == null ? [] : doc.meshes[mesh].primitives.map(p => p.material);
    if (name.includes("设计区域") || extras?.guideOnly) {
      if (guides.has(name) || extras?.guideOnly !== true || !slots.length || slots.some(i => i !== 6))
        throw Error("泡袋设计定位辅助面重复或材质不正确");
      guides.set(name, extras);
    } else slots.forEach(i => film.add(i));
  }
  if (guides.size !== 5 || film.size !== 6 || !filmSlots.every(i => film.has(i)))
    throw Error("请选择带有五个设计区域和六个外膜材质槽的泡袋模型");
  return regions.map(([id, name, widthMm]) => {
    const g = guides.get(name);
    if (g?.regionKey !== id || g.width_mm !== widthMm || g.height_mm !== 150 ||
        (g.margin_mm ?? 0) !== 0 || (g.bleed_mm ?? 0) !== 0) throw Error(name + "不符合满袋规范");
    return {id, name, widthMm, heightMm:150, insetMm:0, bleedMm:0};
  });
}

export async function checkPouchFile(file: File) {
  const header = new DataView(await file.slice(0, 20).arrayBuffer());
  if (file.size > 50 * 1024 * 1024 || header.byteLength !== 20 || header.getUint32(0,true) !== 0x46546c67 ||
      header.getUint32(4,true) !== 2 || header.getUint32(16,true) !== 0x4e4f534a) throw Error("请选择 50 MB 以内的 GLB 2.0 文件");
  return inspectPouch(JSON.parse(await file.slice(20, 20 + header.getUint32(12,true)).text()));
}
