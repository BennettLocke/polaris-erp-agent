import { differenceCiede2000 } from "culori";
import { request } from "@/api";
import type { LidPose } from "@/types";
import { extract, hex, plausibleTone, type RGB } from "./product-model-sampling";

export type Row = {key:string; name:string; image?:string};
type Lid = {state:LidPose; color:string; center:[number,number]};
export type Sample = {target:string; quality:number; image:string; center:Lid["center"]; radius:number};

// Identify a current gallery entry, never accept a URL from saved metadata.
export function signature(text:string) {
  let hash=2166136261;
  for(let i=0;i<text.length;i++)hash=Math.imul(hash^text.charCodeAt(i),16777619);
  return (hash>>>0).toString(16).padStart(8,"0");
}
export function photoId(url:string) {
  return signature(url);
}
export const radiusPerMille=87;
type Pair = {open?:Sample; closed?:Sample};
export const delta = differenceCiede2000();

export function trimmed(pixels:RGB[]) {
  if (pixels.length < 32) throw Error("可用像素不足");
  const from = Math.floor(pixels.length*.2), to = Math.ceil(pixels.length*.8);
  return hex([0,1,2].map(c => pixels.map(p=>p[c]).sort((a,b)=>a-b)
    .slice(from,to).reduce((a,b)=>a+b,0)/(to-from)) as RGB);
}

// Let the vision model locate the panel, but measure color only on the actual photo.
export function sampleLid({data,width:w,height:h}:ImageData, lid:Pick<Lid,"center">, image:string, manual=false) {
  const center:[number,number]=[Math.round(lid.center[0]),Math.round(lid.center[1])];
  const cx=Math.round(w*center[0]/1000), cy=Math.round(h*center[1]/1000);
  const radius=Math.round(Math.min(w,h)*radiusPerMille/1000);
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
  // Fine embossing can alternate light/dark over almost the entire panel.
  const textured=keep.length<smooth.length*.65;
  if (!manual && textured && (cutoff<16 || keep.length<smooth.length*.55)) return;
  const target=textured?base:trimmed(keep);
  return {target,quality:keep.length/smooth.length/(1+cutoff/12),image,
    center,radius:radiusPerMille};
}

export async function photo(url:string, signal:AbortSignal, needJpeg=false) {
  const source=new URL(url,location.href);
  if (source.origin==="https://img.513sjbz.com" && !source.search) source.searchParams.set("sj-palette","1");
  let r:Response;
  try { r=await fetch(source,{signal,credentials:"same-origin",redirect:"error"}); }
  catch {
    signal.throwIfAborted();
    r=await fetch(source,{signal,credentials:"same-origin",redirect:"error"});
  }
  if(!r.ok)throw Error("读取图片失败");
  const blob=await r.blob();
  const im=await createImageBitmap(blob);
  try {
    const canvas=document.createElement("canvas");
    const factor=Math.min(1,960/Math.max(im.width,im.height));
    const w=canvas.width=Math.round(im.width*factor), h=canvas.height=Math.round(im.height*factor);
    const ctx=canvas.getContext("2d")!;
    ctx.drawImage(im,0,0,w,h);
    return {data:ctx.getImageData(0,0,w,h),blob,jpeg:needJpeg?canvas.toDataURL("image/jpeg",.88).split(",")[1]:undefined};
  } finally { im.close(); }
}

type Guide = {row:Row; tone:string};

export function identify(target:string, label:Row|undefined, guides:Guide[]) {
  const ranked=guides.map(g=>({...g,d:delta(target,g.tone)}))
    .sort((a,b)=>a.d-b.d);
  const best=ranked[0];
  if (best && plausibleTone(target,best.row.name)) {
    const gap=(ranked[1]?.d??Infinity)-best.d;
    // Cross-pose brightness can shift substantially. Require a wide lead for inferred shots.
    if(!label)return ranked.length>1 && best.d<20 && gap>10?best.row:undefined;
    if(best.d>=15)return label && plausibleTone(target,label.name)?label:undefined;
    if (label?.key===best.row.key) return label;
    if (gap<3) return;
    // Do not reassign an unreferenced SKU to the only available reference.
    if (guides.some(g=>g.row.key===label.key)) return best.row;
  }
  if (label && plausibleTone(target,label.name)) return label;
}

// Compare the composition before reusing a pose on a missed photo.
function layout({data,width,height}:ImageData) {
  const result:number[]=[];
  for(let y=1;y<20;y++)for(let x=1;x<20;x++) {
    const p=4*(Math.floor(height*y/20)*width+Math.floor(width*x/20));
    const [r,g,b]=[data[p],data[p+1],data[p+2]];
    // A normalized outline is much less sensitive to differing box pigments.
    result.push(Math.max(r,g,b)-Math.min(r,g,b));
  }
  return result;
}

export async function readLids(rows:Row[],details:string[],signal:AbortSignal,progress:(s:string)=>void,palette=rows) {
  const result=new Map<string,Pair>();
  const unique=palette.filter(r=>r.name && r.name!=="默认颜色" && palette.filter(s=>s.name===r.name).length===1);
  const colors=unique.map(r=>r.name);
  const queue=Array.from(new Set(details.filter(Boolean))).slice(0,24);
  const total=queue.length;
  const guides:Guide[]=[];
  const refs=unique.filter(row=>row.image&&!palette.some(r=>r.key!==row.key&&r.image===row.image));
  async function guideWorker(){
    while(refs.length && !signal.aborted){
      const row=refs.shift()!;
      try {
        const {data}=await photo(row.image!,AbortSignal.any([signal,AbortSignal.timeout(12000)]));
        const sampled=extract(data,row.name);
        if(!sampled.uncertain && plausibleTone(sampled.main,row.name))guides.push({row,tone:sampled.main});
      } catch { signal.throwIfAborted(); }
    }
  }
  if(!total)throw Error("缺少商品详情实拍图");
  progress("核对商品颜色");
  await Promise.all([guideWorker(),guideWorker()]);
  type Shot={state:Lid["state"];sample:Sample;row:Row;outline:number[]};
  const shots:Shot[]=[];
  const missed:string[]=[];
  let done=0;
  async function worker(){
    while(queue.length && colors.length && !signal.aborted){
      const url=queue.shift()!;
      try {
        const timed=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
        const {data,jpeg}=await photo(url,timed,true);
        const lid=await request<Lid|{state:"other"}>("/api/product/models/lid",{
          method:"POST",signal:timed,body:JSON.stringify({colors,jpeg})});
        if (lid.state==="other") {missed.push(url);continue;}
        const sample=sampleLid(data,lid,photoId(url));
        if(!sample)continue;
        const row=identify(sample.target,unique.find(r=>r.name===lid.color),guides);
        if(row)shots.push({row,state:lid.state,sample,outline:layout(data)});
      } catch { signal.throwIfAborted(); }
      finally { if(!signal.aborted)progress("定位实拍盒盖 "+(++done)+" / "+total); }
    }
  }
  progress("定位实拍盒盖 0 / "+total);
  await Promise.all([worker(),worker()]);
  function put({row,state,sample}:Omit<Shot,"outline">){
    const pair=result.get(row.key)??{};
    if(!pair[state])pair[state]=sample;
    result.set(row.key,pair);
  }
  shots.sort((a,b)=>b.sample.quality-a.sample.quality || a.sample.image.localeCompare(b.sample.image)).forEach(put);
  // Only fill missing poses for repeated studio compositions, never outrank a located lid.
  for(const url of missed) {
    if(!shots.length || !guides.length) break;
    try {
      const {data}=await photo(url,AbortSignal.any([signal,AbortSignal.timeout(12000)]));
      const outline=layout(data);
      const similar=shots.map(shot=>{
        const a=shot.outline;
        const mean=(v:number[])=>v.reduce((s,x)=>s+x,0)/v.length;
        const am=mean(a),bm=mean(outline);
        let ab=0,aa=0,bb=0;
        a.forEach((v,i)=>{const x=v-am,y=outline[i]-bm;ab+=x*y;aa+=x*x;bb+=y*y;});
        return {shot,score:ab/Math.sqrt(aa*bb||1)};
      }).sort((a,b)=>b.score-a.score);
      const {state,sample:ref}=similar[0].shot;
      if(similar[0].score<.80 || similar[1]?.shot.state!==state || similar[1].score<.75 ||
        similar[1].shot.sample.center.some((v,i)=>Math.abs(v-ref.center[i])>150))continue;
      const sample=sampleLid(data,{center:ref.center},photoId(url));
      const row=sample && identify(sample.target,undefined,guides);
      if(row && sample && rows.some(r=>r.key===row.key))put({row,state,sample:{...sample,quality:0}});
    } catch { signal.throwIfAborted(); }
  }
  return result;
}

