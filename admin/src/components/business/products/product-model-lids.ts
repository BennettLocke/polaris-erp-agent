import { differenceCiede2000 } from "culori";
import { request } from "@/api";
import { extract, hex, plausibleTone, type RGB } from "./product-model-sampling";

export type Row = {key:string; name:string; image?:string};
type Lid = {state:"open"|"closed"; color:string; center:[number,number]};
type Sample = {target:string; quality:number};
type Pair = {open?:Sample; closed?:Sample};
export const delta = differenceCiede2000();

export function trimmed(pixels:RGB[]) {
  if (pixels.length < 32) throw Error("可用像素不足");
  const from = Math.floor(pixels.length*.2), to = Math.ceil(pixels.length*.8);
  return hex([0,1,2].map(c => pixels.map(p=>p[c]).sort((a,b)=>a-b)
    .slice(from,to).reduce((a,b)=>a+b,0)/(to-from)) as RGB);
}

// Let the vision model locate the panel, but measure color only on the actual photo.
export function sampleLid({data,width:w,height:h}:ImageData, lid:Lid):Sample|undefined {
  const cx=Math.round(w*lid.center[0]/1000), cy=Math.round(h*lid.center[1]/1000);
  const radius=Math.round(Math.min(w,h)*.087);
  const samples:{pixel:RGB; edge:number}[]=[];
  for(let y=Math.max(1,cy-radius);y<=Math.min(h-2,cy+radius);y+=2) {
    for(let x=Math.max(1,cx-radius);x<=Math.min(w-2,cx+radius);x+=2) {
      if ((x-cx)**2+(y-cy)**2>radius**2) continue;
      const p=(y*w+x)*4;
      if (data[p+3]<220) continue;
      samples.push({pixel:[data[p],data[p+1],data[p+2]],
        edge:Math.abs(data[p+1]-data[p+5])+Math.abs(data[p+1]-data[p+4*w+1])});
    }
  }
  if (samples.length<64) return;
  samples.sort((a,b)=>a.edge-b.edge);
  const cutoff=samples[Math.floor(samples.length*.78)].edge;
  const smooth=samples.filter(v=>v.edge<=cutoff).map(v=>v.pixel);
  const base=trimmed(smooth);
  const keep=smooth.filter(p=>delta(hex(p),base)<9);
  if (keep.length<Math.max(32,smooth.length*.65)) return;
  const target=trimmed(keep);
  if (!plausibleTone(target,lid.color)) return;
  return {target,quality:keep.length/smooth.length/(1+cutoff/12)};
}

async function photo(url:string, signal:AbortSignal) {
  const source=new URL(url,location.href);
  if (source.origin==="https://img.513sjbz.com" && !source.search) source.searchParams.set("sj-palette","1");
  let r:Response;
  try { r=await fetch(source,{signal,credentials:"same-origin",redirect:"error"}); }
  catch {
    signal.throwIfAborted();
    r=await fetch(source,{signal,credentials:"same-origin",redirect:"error"});
  }
  if(!r.ok)throw Error("读取图片失败");
  const im=await createImageBitmap(await r.blob());
  try {
    const canvas=document.createElement("canvas");
    const factor=Math.min(1,960/Math.max(im.width,im.height));
    const w=canvas.width=Math.round(im.width*factor), h=canvas.height=Math.round(im.height*factor);
    const ctx=canvas.getContext("2d")!;
    ctx.drawImage(im,0,0,w,h);
    return {data:ctx.getImageData(0,0,w,h),jpeg:canvas.toDataURL("image/jpeg",.88).split(",")[1]};
  } finally { im.close(); }
}

export async function readLids(rows:Row[],details:string[],signal:AbortSignal,progress:(s:string)=>void,palette=rows) {
  const result=new Map<string,Pair>();
  const unique=palette.filter(r=>r.name && r.name!=="默认颜色" && palette.filter(s=>s.name===r.name).length===1);
  const colors=unique.map(r=>r.name);
  const queue=Array.from(new Set(details.filter(Boolean))).slice(0,24);
  const total=queue.length;
  let done=0;
  async function worker(){
    while(queue.length && colors.length && !signal.aborted){
      const url=queue.shift()!;
      try {
        const timed=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
        const {data,jpeg}=await photo(url,timed);
        const lid=await request<Lid|{state:"other"}>("/api/product/models/lid",{
          method:"POST",signal:timed,body:JSON.stringify({colors,jpeg})});
        if (lid.state==="other") continue;
        const row=unique.find(r=>r.name===lid.color);
        if (!row) continue;
        const sample=sampleLid(data,lid);
        const pair:Pair=result.get(row.key)??{};
        if (sample && sample.quality>(pair[lid.state]?.quality??0)) {
          pair[lid.state]=sample;
          result.set(row.key,pair);
        }
      } catch { signal.throwIfAborted(); }
      finally { if(!signal.aborted)progress("定位实拍盒盖 "+(++done)+" / "+total); }
    }
  }
  progress("定位实拍盒盖 0 / "+total);
  await Promise.all([worker(),worker()]);
  // A unique specification photo is a last resort. Never infer two faces from it.
  for(const row of rows) {
    signal.throwIfAborted();
    if(result.has(row.key)||!row.image||palette.some(r=>r.key!==row.key&&r.image===row.image)) continue;
    try {
      progress("读取规格图 · "+row.name);
      const {data}=await photo(row.image,AbortSignal.any([signal,AbortSignal.timeout(12000)]));
      const sampled=extract(data,row.name);
      if(!sampled.uncertain && plausibleTone(sampled.main,row.name))
        result.set(row.key,{closed:{target:sampled.main,quality:0}});
    } catch { signal.throwIfAborted(); }
  }
  return result;
}

