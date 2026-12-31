import { regions } from "./pouch-model";
import { extract } from "./product-model-sampling";
import { validateEmbeddedGlb } from "./product-model-preview.helpers";

async function analyze({file,blob,name}:{file?:File;blob:Blob;name?:string}) {
  if(file){
    const bytes=await file.arrayBuffer();
    const glb=validateEmbeddedGlb(bytes) as {asset?:{extras?:{schemaVersion?:number}}; nodes?:Array<{name?:string}>;materials?:Array<{name?:string}>;animations?:unknown[]};
    // Pouch guides must never start a local rigid-box scan, even during upload.
    if ([3,4].includes(glb.asset?.extras?.schemaVersion??0))return;
    if (glb.nodes?.some(n => regions.slice(1).some(([,name]) => n.name === name))) return;
    const hash=await crypto.subtle.digest("SHA-256",bytes);
    return {id:-1,url:"blob:local-preview",file_name:file.name,byte_size:file.size,
      sha256:Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join(""),
      materials:(glb.materials??[]).map((m,index)=>({index,name:String(m.name??"")})),
      animation_count:glb.animations?.length??0};
  }
  const im=await createImageBitmap(blob);
  try {
    const scale=Math.min(1,960/Math.max(im.width,im.height));
    const canvas=new OffscreenCanvas(Math.round(im.width*scale),Math.round(im.height*scale));
    const ctx=canvas.getContext("2d")!;
    ctx.drawImage(im,0,0,canvas.width,canvas.height);
    const data=ctx.getImageData(0,0,canvas.width,canvas.height);
    if(name)return {tone:extract(data,name)};
    const jpeg=await canvas.convertToBlob({type:"image/jpeg",quality:.88});
    const encoded=await new Promise<string>((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result));reader.onerror=reject;
      reader.readAsDataURL(jpeg);
    });
    return {data,jpeg:encoded.split(",")[1]};
  } finally {im.close();}
}

self.onmessage=async({data})=>{
  try {
    const result=await analyze(data);
    postMessage(result,{transfer:result?.data?[result.data.data.buffer]:[]});
  } catch {postMessage(null);}
};
