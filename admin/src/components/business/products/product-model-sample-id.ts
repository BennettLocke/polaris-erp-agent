// Only resolve stored identifiers against the current product gallery.
export function signature(text:string) {
  let hash=2166136261;
  for(let i=0;i<text.length;i++)hash=Math.imul(hash^text.charCodeAt(i),16777619);
  return (hash>>>0).toString(16).padStart(8,"0");
}

export const photoId=signature;

export function sampleImage(photos:string[], id?:string) {
  return id ? photos.find(src=>photoId(src)===id) : undefined;
}
