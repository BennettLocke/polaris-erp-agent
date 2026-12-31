import type { ModelSample, ProductModelConfig } from "@/types";

// Only resolve stored identifiers against the current product gallery.
export function signature(text:string) {
  let hash=2166136261;
  for(let i=0;i<text.length;i++)hash=Math.imul(hash^text.charCodeAt(i),16777619);
  return (hash>>>0).toString(16).padStart(8,"0");
}

export const photoId=signature;

// Match historical Flask responses even if a proxy reorders JSON object keys.
export function lightingId(settings:object) {
  // Historical calibration IDs described active lamps only, without an enabled flag.
  return signature(JSON.stringify(settings, (key,value) =>
    key==="lights" && Array.isArray(value)
      ? value.filter(lamp=>lamp.enabled!==false).map(({enabled,...lamp})=>lamp) :
    value && typeof value==="object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])) : value));
}

export function sampleSource(key:string,record:ModelSample) {
  if(record.source)return record.source;
  return record.image===photoId("flat:"+key+record.target) ? "flat":"photo";
}

export function staleSamples(config?:ProductModelConfig|null, lighting?:string) {
  if (!lighting || config?.version!==2) return [];
  return Object.entries(config.samples??{}).flatMap(([key,pair])=>Object.entries(pair).flatMap(([slot,record])=>{
    if(slot.includes("open") || slot.startsWith("lining:") || record.state==="manual" || record.lighting===lighting || !config.sku_colors[key])return [];
    const override=config.material_colors?.[key]?.[record.material];
    if(!config.material_indices.includes(record.material) || (slot.includes(":")&&!override))return [];
    if((override??config.sku_colors[key])?.toUpperCase()!==record.value)return [];
    return [{key,pose:"closed" as const,record,channel:override?String(record.material):"base"}];
  }));
}

export function sampleImage(photos:string[], id?:string) {
  return id ? photos.find(src=>photoId(src)===id) : undefined;
}
