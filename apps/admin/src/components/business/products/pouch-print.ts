export type Channel = "small_machine" | "factory_print";
export type Color = { name:string; hex:string; sku_id?:number|null; stock_hint?:string; note?:string };
export type Tier = { min_qty:number; max_qty:number|null; single_side_price?:number; double_side_price?:number;
  unit_price?:number; double_color_price?:number; triple_color_price?:number; plate_fee?:number };
type Print = { enabled:boolean; colors:Color[]; tiers:Tier[] };
export type Config = {
  seal_style:string;
  small_machine:Print & {safe_inset_mm:number};
  factory_print:Print & {min_qty:number; allow_custom_color:boolean};
};

export function styleLabels(models:Record<string,{label?:string;dimensions_mm?:number[];seal_style?:string;sort_order?:number}>) {
  const legacy:Record<string,string> = {center_seal:"15CM 中封泡袋",side_seal:"15CM 侧封泡袋"};
  const labels:Record<string,string> = Object.values(models).some(m=>m.sort_order!=null) ? {} : {...legacy};
  const entries = Object.entries(models).sort(([,a],[,b]) =>
    (a.sort_order ?? Infinity) - (b.sort_order ?? Infinity) ||
    (a.dimensions_mm?.[2] ?? Infinity) - (b.dimensions_mm?.[2] ?? Infinity)
    || (a.dimensions_mm && b.dimensions_mm ? String(a.seal_style).localeCompare(String(b.seal_style)) : 0));
  for (const [code,model] of entries) labels[code] = model.label || legacy[code] || code;
  for (const [code,label] of Object.entries(legacy)) labels[code] ??= label;
  return labels;
}

export function matchesBlank(skus:{id:number;bag_style:string}[], id:number|null|undefined, style:string) {
  return !id || skus.some(s=>s.id===id && (s.bag_style==="" || s.bag_style===style));
}

export function palette(config:Config, channel:Channel) {
  return config[channel].colors;
}

export function addTier(config:Config, channel:Channel) {
  const tiers = config[channel].tiers;
  const last = tiers[tiers.length - 1];
  if (last && last.max_qty == null) last.max_qty = last.min_qty + 999;
  const min_qty = last ? last.max_qty! + 1 : channel === "factory_print" ? config.factory_print.min_qty : 1;
  tiers.push({min_qty, max_qty:null, ...(channel === "small_machine"
    ? {single_side_price:0, double_side_price:0} : {unit_price:0, plate_fee:0})});
}

export function range(t:Tier) {
  return t.max_qty == null ? t.min_qty + " 及以上" : t.min_qty + " – " + t.max_qty;
}
export const factoryColors = [
  {count:1, label:"单色", field:"unit_price"},
  {count:2, label:"双色", field:"double_color_price"},
  {count:3, label:"三色", field:"triple_color_price"},
] as const;

export function factoryPriceWarning(tier:Tier, color:typeof factoryColors[number]) {
  return (tier[color.field] ?? 0) > 0 ? "" : `大批量烫金（${color.label}）暂未设置单价，请先在加工服务页设置价格`;
}

export function safeWindow(region:import("./pouch-model").PouchRegion) {
  const {top=0,bottom=0,left=0,right=0,backSeam=0}=region.sealMarginsMm??{};
  const x=left+(region.id==="backRight"?backSeam:0);
  const end=right+(region.id==="backLeft"?backSeam:0);
  return {x,y:top,width:region.widthMm-x-end,height:region.heightMm-top-bottom};
}
