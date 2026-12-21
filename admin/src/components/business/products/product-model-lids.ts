import { differenceCiede2000 } from "culori";
import { request } from "@/api";
import type { LidPose, ModelSample } from "@/types";
import { photoId } from "./product-model-sample-id";
export { photoId, signature, sampleImage } from "./product-model-sample-id";
import { extract, hex, plausibleTone, type RGB } from "./product-model-sampling";

export type Row = {key:string; name:string; image?:string};
type Lid = {state:LidPose; color:string; center:[number,number]};
export type Sample = {target:string; quality:number; image:string; center:Lid["center"]; radius:number};

export function innerOverride(open:ModelSample|undefined, outer:number, colors:Record<string,string>) {
  return open && open.material!==outer && colors[open.material]?.toUpperCase()===open.value ? open : undefined;
}
export const radiusPerMille=87;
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

type Processor = NonNullable<ReturnType<typeof import("./model-analysis").analyzer>>;
export async function photo(url:string, signal:AbortSignal, needJpeg=false, worker?:Processor, name?:string) {
  const source=new URL(url,location.href);
  const cdn=source.origin==="https://img.513sjbz.com" && !source.search;
  if(cdn)source.search="?x-oss-process=image/resize,m_lfit,w_960,h_960/quality,q_98";
  let r:Response;
  try {
    r=await fetch(source,{signal,credentials:"same-origin",redirect:"error"});
    if(!r.ok)throw Error("读取图片失败");
  }
  catch {
    signal.throwIfAborted();
    if(cdn)source.search="?sj-palette=1";
    r=await fetch(source,{signal,credentials:"same-origin",redirect:"error"});
  }
  if(!r.ok)throw Error("读取图片失败");
  const blob=await r.blob();
  if(worker){
    const decoded=await worker.photo(blob,name);
    signal.throwIfAborted();
    if(decoded)return {...decoded,blob};
  }
  const im=await createImageBitmap(blob);
  try {
    const canvas=document.createElement("canvas");
    const factor=Math.min(1,960/Math.max(im.width,im.height));
    const w=canvas.width=Math.round(im.width*factor), h=canvas.height=Math.round(im.height*factor);
    const ctx=canvas.getContext("2d")!;
    ctx.drawImage(im,0,0,w,h);
    return {tone:undefined,data:ctx.getImageData(0,0,w,h),blob,jpeg:needJpeg?canvas.toDataURL("image/jpeg",.88).split(",")[1]:undefined};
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

// Cache coordinates only. Image content and the complete palette must both match.
const locations=new Map<string,{lid:Lid;expires:number}>();
async function locate(colors:string[],jpeg:string,signal:AbortSignal) {
  const key=typeof crypto!=="undefined" && crypto.subtle
    ? JSON.stringify([colors,Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(jpeg))))])
    : "";
  const cached=locations.get(key);
  if(cached && cached.expires>Date.now())return cached.lid;
  for(let retry=0;;retry++){
    try{
      const lid=await request<Lid|{state:"other"}>("/api/product/models/lid",{
        method:"POST",signal,body:JSON.stringify({colors,jpeg})});
      if(key && lid.state!=="other"){
        if(locations.size>=128)locations.delete(locations.keys().next().value!);
        locations.set(key,{lid,expires:Date.now()+1800000});
      }
      return lid;
    }catch(e){
      if((e as {status?:number}).status!==429 || retry>=3)throw e;
      await new Promise(resolve=>setTimeout(resolve,600*2**retry));
      signal.throwIfAborted();
    }
  }
}

export async function readLids(rows:Row[],details:string[],signal:AbortSignal,progress:(s:string)=>void,palette=rows,
  create?:typeof import("./model-analysis").analyzer, found?:(row:Row,sample:Sample)=>void) {
  const result=new Map<string,Sample>();
  const unique=palette.filter(r=>r.name && r.name!=="默认颜色" && palette.filter(s=>s.name===r.name).length===1);
  const colors=unique.map(r=>r.name);
  const queue=Array.from(new Set(details.filter(Boolean))).slice(0,24);
  const total=queue.length;
  const guides:Guide[]=[];
  const refs=unique.filter(row=>row.image&&!palette.some(r=>r.key!==row.key&&r.image===row.image));
  async function guideWorker(worker?:Processor){
    while(refs.length && !signal.aborted){
      const row=refs.shift()!;
      try {
        const {data,tone}=await photo(row.image!,AbortSignal.any([signal,AbortSignal.timeout(12000)]),false,worker,row.name);
        const sampled=tone??extract(data,row.name);
        if(!sampled.uncertain && plausibleTone(sampled.main,row.name))guides.push({row,tone:sampled.main});
      } catch { signal.throwIfAborted(); }
    }
  }
  if(!total)throw Error("缺少商品详情实拍图");
  progress("核对商品颜色");
  async function processQueue(fn:(worker?:Processor)=>Promise<void>){
    const processor=create?.(signal);
    try {await fn(processor);} finally {processor?.close();}
  }
  const guidesReady=Promise.all([processQueue(guideWorker),processQueue(guideWorker)]);
  type Shot={sample:Sample;row:Row;outline:number[]};
  const shots:Shot[]=[];
  const missed:string[]=[];
  let done=0;
  async function worker(processor?:Processor){
    while(queue.length && colors.length && !signal.aborted){
      if(rows.every(r=>shots.some(s=>s.row.key===r.key && s.sample.quality>.7 &&
        s.sample.center.every(v=>Math.abs(v-500)<100))))break;
      const url=queue.shift()!;
      try {
        const timed=AbortSignal.any([signal,AbortSignal.timeout(50000)]);
        const {data,jpeg}=await photo(url,timed,true,processor);
        const lid=await locate(colors,jpeg!,timed);
        if (lid.state==="other" || lid.center.some(v=>v<radiusPerMille || v>1000-radiusPerMille)) {missed.push(url);continue;}
        if (lid.state!=="closed") continue;
        const sample=sampleLid(data,lid,photoId(url));
        if(!sample)continue;
        await guidesReady;
        const row=identify(sample.target,unique.find(r=>r.name===lid.color),guides);
        if(row){
          if(rows.some(r=>r.key===row.key) && !shots.some(s=>s.row.key===row.key))found?.(row,sample);
          shots.push({row,sample,outline:layout(data)});
        }
      } catch { signal.throwIfAborted(); }
      finally { if(!signal.aborted)progress("定位实拍盒盖 "+(++done)+" / "+total); }
    }
  }
  progress("定位实拍盒盖 0 / "+total);
  await Promise.all([guidesReady,...Array.from({length:Math.min(total,3)},()=>processQueue(worker))]);
  function put({row,sample}:Omit<Shot,"outline">){
    if(!result.has(row.key))result.set(row.key,sample);
  }
  // Prefer the main centered product shot over the top lid of a stacked group.
  const score=({quality,center:[x,y]}:Sample)=>quality/(1+Math.hypot(x-500,y-500)/300);
  shots.sort((a,b)=>score(b.sample)-score(a.sample) || a.sample.image.localeCompare(b.sample.image)).forEach(put);
  // A missed label needs two independently located closed lids with the same composition.
  for(const url of missed) {
    if(shots.length<2 || !guides.length || rows.every(r=>result.has(r.key))) break;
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
      const {sample:ref}=similar[0].shot;
      if(similar[0].score<.80 || similar[1].score<.75 ||
        similar[1].shot.sample.center.some((v,i)=>Math.abs(v-ref.center[i])>150))continue;
      const sample=sampleLid(data,{center:ref.center},photoId(url));
      const row=sample && identify(sample.target,undefined,guides);
      if(row && sample && rows.some(r=>r.key===row.key))put({row,sample:{...sample,quality:0}});
    } catch { signal.throwIfAborted(); }
  }
  return result;
}

