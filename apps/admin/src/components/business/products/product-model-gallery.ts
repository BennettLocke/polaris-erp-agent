import type { Row } from "./product-model-lids";

export type GalleryPhoto = { src:string; label:string; current:boolean };

export function imageKey(src:string) {
  let url:URL;
  try { url = new URL(src.trim(), location.href); }
  catch { return src.trim(); }
  url.hash = "";
  url.searchParams.delete("x-oss-process");
  url.searchParams.sort();
  return url.href;
}

export function galleryPhotos(main:string[], details:string[], colors:Row[], selected:Row, sampled?:string) {
  const items = new Map<string,GalleryPhoto>();
  const sampleKey = sampled && imageKey(sampled);
  function add(src:string, label:string, matches=false) {
    if (!src.trim()) return;
    const key = imageKey(src);
    const item = items.get(key) ?? {src,label,current:false};
    if (matches) item.label = label;
    item.current ||= matches || key === sampleKey;
    items.set(key,item);
  }
  main.forEach((src,i)=>add(src,i ? "主图 "+(i+1) : "主图"));
  details.forEach((src,i)=>add(src,"详情 "+(i+1)));
  colors.forEach(row=>{
    if (row.image) add(row.image,row.name,row.key===selected.key || row.name===selected.name);
  });
  const all = [...items.values()];
  const current = all.filter(item=>item.current);
  return {all,current, fallback:!current.length};
}

export function neighbor(items:GalleryPhoto[], index:number, step:number) {
  if (!items.length) return;
  if (index<0) return items[step<0 ? items.length-1 : 0];
  return items[(index+step+items.length)%items.length];
}

export function galleryStep(event:KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      target?.isContentEditable || target?.closest?.("input,textarea,select,[role=slider],[role=menu],[role=listbox],[role=tablist]")) return 0;
  return event.key==="ArrowLeft" ? -1 : event.key==="ArrowRight" ? 1 : 0;
}
