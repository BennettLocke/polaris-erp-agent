import type { LidPose, ProductModelConfig } from "@/types";

// Only resolve stored identifiers against the current product gallery.
export function signature(text:string) {
  let hash=2166136261;
  for(let i=0;i<text.length;i++)hash=Math.imul(hash^text.charCodeAt(i),16777619);
  return (hash>>>0).toString(16).padStart(8,"0");
}

export const photoId=signature;

// Match historical Flask responses even if a proxy reorders JSON object keys.
export function lightingId(settings:object) {
  return signature(JSON.stringify(settings, (_,value) =>
    value && typeof value==="object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])) : value));
}

export function staleSamples(config?:ProductModelConfig|null, lighting?:string) {
  if (!lighting || config?.version!==2) return [];
  const poses:LidPose[]=["closed","open"];
  return Object.entries(config.samples??{}).flatMap(([key,pair])=>poses.flatMap(pose=>{
    const record=pair[pose];
    if (!record || record.state==="manual" || record.lighting===lighting ||
        !config.sku_colors[key] || !config.material_indices.includes(record.material)) return [];
    const override=config.material_colors?.[key]?.[record.material];
    if (pose==="open" && (!override || pair.closed?.material===record.material)) return [];
    if ((override??config.sku_colors[key]).toUpperCase()!==record.value) return [];
    return [{key,pose,record,separate:!!override}];
  }));
}

export function sampleImage(photos:string[], id?:string) {
  return id ? photos.find(src=>photoId(src)===id) : undefined;
}
