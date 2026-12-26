export const filmSlots = [0, 1, 2, 3, 4, 5];
export type PouchSealStyle = "center_seal" | "side_seal";
export type PouchRegion = {
  id: string;
  name: string;
  widthMm: number;
  heightMm: number;
  insetMm: number;
  bleedMm: number;
};

export const pouchSpecs = {
  center_seal: [
    ["front", "正面设计区域", 55],
    ["backLeft", "背面左侧设计区域", 22.5],
    ["backRight", "背面右侧设计区域", 27.5],
    ["left", "左侧风琴面设计区域", 25],
    ["right", "右侧风琴面设计区域", 25],
  ],
  side_seal: [
    ["front", "正面设计区域", 55],
    ["backLeft", "背面左侧设计区域", 39],
    ["backRight", "背面右侧设计区域", 11],
    ["left", "左侧风琴面设计区域", 25],
    ["right", "右侧风琴面设计区域", 25],
  ],
} as const;

export const regions = pouchSpecs.center_seal;

export const pouchSealLabels: Record<PouchSealStyle, string> = {
  center_seal: "中封侧风琴（22.5 / 27.5 mm）",
  side_seal: "侧封侧风琴（39 / 11 mm）",
};

const fixedWidths: Record<string, number> = { front: 55, left: 25, right: 25 };

type Document = {
  nodes: Array<{name?:string; mesh?:number; extras?:Record<string, unknown>}>;
  meshes: Array<{primitives:Array<{material:number}>}>;
};

export function detectPouchSealStyle(
  list?: ReadonlyArray<{id?: string; widthMm?: number}> | null,
): PouchSealStyle | null {
  if (!list?.length) return null;
  const backLeft = list.find(r => r.id === "backLeft")?.widthMm;
  const backRight = list.find(r => r.id === "backRight")?.widthMm;
  if (backLeft === 39 && backRight === 11) return "side_seal";
  if (backLeft === 22.5 && backRight === 27.5) return "center_seal";
  return null;
}

export function describePouchModel(model?: {
  modelFamily?: string;
  sealStyle?: PouchSealStyle;
  designRegions?: ReadonlyArray<{id: string; name: string; widthMm: number; heightMm?: number}>;
} | null) {
  if (model?.modelFamily !== "pouch") {
    return {
      sealStyle: null as PouchSealStyle | null,
      subtitle: "支持中封侧风琴（22.5 / 27.5 mm）与侧封侧风琴（39 / 11 mm） · 满袋设计 · 留边 0 mm · 出血 0 mm",
      rows: [
        { id: "front", name: "正面设计区域", size: "55 × 150" },
        { id: "backLeft", name: "背面左侧设计区域", size: "22.5 / 39 × 150" },
        { id: "backRight", name: "背面右侧设计区域", size: "27.5 / 11 × 150" },
        { id: "left", name: "左侧风琴面设计区域", size: "25 × 150" },
        { id: "right", name: "右侧风琴面设计区域", size: "25 × 150" },
      ],
    };
  }
  const sealStyle: PouchSealStyle =
    model.sealStyle === "side_seal" || model.sealStyle === "center_seal"
      ? model.sealStyle
      : (detectPouchSealStyle(model.designRegions) ?? "center_seal");
  const spec = pouchSpecs[sealStyle];
  return {
    sealStyle,
    subtitle: `${pouchSealLabels[sealStyle]} · 满袋设计 · 留边 0 mm · 出血 0 mm`,
    rows: spec.map(([id, name, widthMm]) => {
      const found = model.designRegions?.find(r => r.id === id);
      return { id, name, size: `${found?.widthMm ?? widthMm} × ${found?.heightMm ?? 150}` };
    }),
  };
}

export function inspectPouch(doc: Document): PouchRegion[] {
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
  const widths: Record<string, number> = {};
  for (const [id, name] of regions) {
    const g = guides.get(name);
    const width = g?.width_mm;
    if (g?.regionKey !== id || typeof width !== "number" || g.height_mm !== 150 ||
        (g.margin_mm ?? 0) !== 0 || (g.bleed_mm ?? 0) !== 0 ||
        (id in fixedWidths && width !== fixedWidths[id])) {
      throw Error(name + "不符合满袋规范");
    }
    widths[id] = width;
  }
  const sealStyle: PouchSealStyle | null =
    widths.backLeft === 22.5 && widths.backRight === 27.5
      ? "center_seal"
      : widths.backLeft === 39 && widths.backRight === 11
        ? "side_seal"
        : null;
  if (!sealStyle) {
    const bad = widths.backLeft !== 22.5 && widths.backLeft !== 39 ? "背面左侧设计区域" : "背面右侧设计区域";
    throw Error(bad + "不符合满袋规范");
  }
  return pouchSpecs[sealStyle].map(([id, name, widthMm]) => ({
    id, name, widthMm, heightMm: 150, insetMm: 0, bleedMm: 0,
  }));
}

export async function checkPouchFile(file: File) {
  const header = new DataView(await file.slice(0, 20).arrayBuffer());
  if (file.size > 50 * 1024 * 1024 || header.byteLength !== 20 || header.getUint32(0,true) !== 0x46546c67 ||
      header.getUint32(4,true) !== 2 || header.getUint32(16,true) !== 0x4e4f534a) throw Error("请选择 50 MB 以内的 GLB 2.0 文件");
  return inspectPouch(JSON.parse(await file.slice(20, 20 + header.getUint32(12,true)).text()));
}
