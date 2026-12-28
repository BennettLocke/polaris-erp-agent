import { differenceCiede2000 } from "culori";
import { request } from "@/api";
import type { LidPose, ModelSample } from "@/types";
import { photoId } from "./product-model-sample-id";
export { photoId, signature, sampleImage } from "./product-model-sample-id";
import { extract, hex, plausibleTone, type RGB } from "./product-model-sampling";

export type Row = {key:string; name:string; image?:string; target?:string};
type Lid = {state:LidPose; color:string; center:[number,number]};
export type Sample = {target:string; quality:number; warning?:string; source?:"flat"|"photo"; image?:string; center:Lid["center"]; radius:number};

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

// The manual aperture is measured in decoded pixels, independently of photo size.
export const aperture=4;
export function samplePoint({data,width:w,height:h}:ImageData,center:Sample["center"],image:string) {
  const cx=Math.min(w-1,Math.round(w*center[0]/1000));
  const cy=Math.min(h-1,Math.round(h*center[1]/1000));
  const pixel=(i:number):RGB=>[data[i],data[i+1],data[i+2]];
  const origin=4*(cy*w+cx);
  if(data[origin+3]<220)return;
  const central=hex(pixel(origin));
  let total=0, kept=0;
  const sum:RGB=[0,0,0];
  for(let y=Math.max(0,cy-aperture);y<=Math.min(h-1,cy+aperture);y++){
    for(let x=Math.max(0,cx-aperture);x<=Math.min(w-1,cx+aperture);x++){
      const d=(x-cx)**2+(y-cy)**2;
      if(d>aperture**2)continue;
      const weight=Math.exp(-d/8), i=4*(w*y+x);
      total+=weight;
      const color=pixel(i);
      if(data[i+3]<220 || delta(central,hex(color))>5)continue;
      kept+=weight;
      color.forEach((v,c)=>sum[c]+=weight*v);
    }
  }
  const quality=kept/total;
  return {central,center,image,target:hex(sum.map(v=>v/kept) as RGB),quality,
    radius:Math.min(500,Math.round(1000*aperture/Math.min(w,h))),
    warning:quality<.8?"附近颜色不均，建议微调落点":undefined};
}

// Let the vision model locate the panel, but measure color only on the actual photo.
export function sampleLid({data,width:w,height:h}:ImageData, lid:Pick<Lid,"center">, image:string) {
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
  if (textured && (cutoff<16 || keep.length<smooth.length*.55)) return;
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

// Compare edges, not saturation: yellow and black can have opposite contrast
// against the same backdrop. Ignore the shared poster header and footer.
export function layout({data,width,height}:ImageData) {
  const side=20, bins=Array<number>(side*side).fill(0);
  const stride=Math.max(1,Math.round(Math.max(width,height)/480));
  for(let y=Math.max(1,Math.ceil(height*.26));y<Math.min(height-1,height*.84);y+=stride){
    for(let x=1;x<width-1;x+=stride){
      const p=4*(y*width+x);
      let edge=0;
      for(let c=p;c<p+3;c++){
        edge+=Math.abs(data[c+4]-data[c-4])+Math.abs(data[c+4*width]-data[c-4*width]);
      }
      if(edge>=50)bins[Math.floor(y*side/height)*side+Math.floor(x*side/width)]++;
    }
  }
  const edges=bins.slice(side*5,side*17).map(Math.sqrt);
  const mean=edges.reduce((s,x)=>s+x,0)/edges.length;
  const norm=Math.hypot(...edges.map(x=>x-mean))||1;
  return edges.map(x=>(x-mean)/norm);
}

type Reference={outline:number[];sample:Pick<Sample,"center">};
export function matchLayout(data:ImageData,refs:Reference[]){
  if(refs.length<2)return;
  const outline=layout(data);
  const [first,second]=refs.map(({outline:a,sample})=>({
    center:sample.center,score:a.reduce((sum,v,i)=>sum+v*outline[i],0),
  })).sort((a,b)=>b.score-a.score);
  if(first.score>=.80 && second.score>=.75 &&
    first.center.every((v,i)=>Math.abs(v-second.center[i])<=100))return first.center;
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

function uniqueColors(palette:Row[]){
  return palette.filter(r=>r.name && r.name!=="默认颜色" && palette.filter(s=>s.name===r.name).length===1);
}

function safeCenter(lid:Lid){
  return lid.center.every(v=>v>=radiusPerMille && v<=1000-radiusPerMille);
}

async function processQueue(signal:AbortSignal,fn:(worker?:Processor)=>Promise<void>,
  create?:typeof import("./model-analysis").analyzer){
  const processor=create?.(signal);
  try {await fn(processor);} finally {processor?.close();}
}

async function colorGuides(palette:Row[],signal:AbortSignal,create?:typeof import("./model-analysis").analyzer){
  const refs=uniqueColors(palette).filter(row=>!row.target&&row.image&&!palette.some(r=>r.key!==row.key&&r.image===row.image));
  const guides:Guide[]=uniqueColors(palette).flatMap(row=>row.target?[{row,tone:row.target}]:[]);
  async function worker(processor?:Processor){
    while(refs.length && !signal.aborted){
      const row=refs.shift()!;
      try {
        const timed=AbortSignal.any([signal,AbortSignal.timeout(12000)]);
        const {data,tone}=await photo(row.image!,timed,false,processor,row.name);
        const sampled=tone??extract(data,row.name);
        if(!sampled.uncertain && plausibleTone(sampled.main,row.name))guides.push({row,tone:sampled.main});
      } catch { signal.throwIfAborted(); }
    }
  }
  await Promise.all(Array.from({length:Math.min(2,refs.length)},()=>processQueue(signal,worker,create)));
  return guides;
}

export function selectedLid(data:ImageData,lid:Lid|{state:"other"},url:string,row:Row,pose:LidPose){
  if(lid.state==="other" || !safeCenter(lid))throw Error("未定位到盒盖，请手动点选采样位置");
  if(lid.state!==pose)throw Error(pose==="closed"?"外盖需选择闭盒图":"内盖需选择开盒图");
  const sample=sampleLid(data,lid,photoId(url));
  const central=samplePoint(data,lid.center,photoId(url));
  if(!sample || (central && delta(central.target,sample.target)>9)){
    if(central)return {...central,warning:"周围颜色不均，已采用中心小核，请核对落点"};
    throw Error("采样不确定，请手动点选盒盖");
  }
  const warning=lid.color!==row.name || !plausibleTone(sample.target,row.name)
    ? "色名与当前规格可能不符，请核对采样位置":undefined;
  return {...sample,warning};
}

export async function sampleSelected(url:string,row:Row,pose:LidPose,palette:Row[],signal:AbortSignal,
  references:{url:string;sample:ModelSample}[]){
  const colors=uniqueColors(palette).map(r=>r.name);
  if(!colors.includes(row.name))throw Error("颜色名称不明确，请手动点选盒盖");
  const {data,jpeg}=await photo(url,signal,true);
  const lid=await locate(colors,jpeg!,signal).catch(()=>{
    signal.throwIfAborted();
    return {state:"other" as const};
  });
  if(pose==="closed" && (lid.state==="other" || (lid.state==="closed" && !safeCenter(lid)))){
    const others=new Map(references.filter(r=>r.url!==url).map(r=>[r.url,r.sample]));
    if(others.size>=2){
      const refs:Reference[]=[];
      for(const [src,sample] of [...others].slice(0,5)){
        try{
          refs.push({outline:layout((await photo(src,signal)).data),sample});
        }catch{signal.throwIfAborted();}
      }
      const center=matchLayout(data,refs);
      const candidate=center && sampleLid(data,{center},photoId(url));
      if(candidate){
        const best=identify(candidate.target,undefined,await colorGuides(palette,signal));
        if(best?.key===row.key)return {...candidate,quality:0};
        return {...candidate,quality:0,warning:"图片归属不确定，请核对当前规格"};
      }
    }
  }
  return selectedLid(data,lid,url,row,pose);
}

export async function readLids(rows:Row[],details:string[],signal:AbortSignal,progress:(s:string)=>void,palette=rows,
  create?:typeof import("./model-analysis").analyzer) {
  const result=new Map<string,Sample>();
  const unique=uniqueColors(palette);
  const colors=unique.map(r=>r.name);
  const queue=Array.from(new Set(details.filter(Boolean))).slice(0,24);
  const total=queue.length;
  if(!total)throw Error("缺少商品详情实拍图");
  progress("核对商品颜色");
  const guidesReady=colorGuides(palette,signal,create);
  type Shot={sample:Sample;row:Row};
  const shots:Shot[]=[];
  const refsClosed:Reference[]=[];
  const missed=new Set<string>();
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
        if (lid.state==="open")continue;
        if (lid.state==="other" || !safeCenter(lid)) {missed.add(url);continue;}
        const sample=sampleLid(data,lid,photoId(url));
        if(!sample){missed.add(url);continue;}
        const center=samplePoint(data,sample.center,sample.image);
        if(!center || delta(center.target,sample.target)>9){missed.add(url);continue;}
        const guides=await guidesReady;
        const label=unique.find(r=>r.name===lid.color);
        const match=identify(sample.target,label,guides);
        const row=match??label;
        if(row){
          const candidate=match && match===label?sample:
            {...sample,quality:0,warning:"色名与参考色可能不符，请核对归属"};
          shots.push({row,sample:candidate});
          if(candidate.quality>0)refsClosed.push({sample,outline:layout(data)});
        } else missed.add(url);
      } catch { signal.throwIfAborted();missed.add(url); }
      finally { if(!signal.aborted)progress("定位实拍盒盖 "+(++done)+" / "+total); }
    }
  }
  progress("定位实拍盒盖 0 / "+total);
  const [guides]=await Promise.all([guidesReady,...Array.from({length:Math.min(total,3)},()=>processQueue(signal,worker,create))]);
  function put({row,sample}:Shot){
    if(!result.has(row.key))result.set(row.key,sample);
  }
  // Prefer the main centered product shot over the top lid of a stacked group.
  const score=({quality,center:[x,y]}:Sample)=>quality/(1+Math.hypot(x-500,y-500)/300);
  shots.sort((a,b)=>score(b.sample)-score(a.sample) || (a.sample.image??"").localeCompare(b.sample.image??"")).forEach(put);
  // A missed label needs two independently located closed lids with the same composition.
  for(const url of missed) {
    if(refsClosed.length<2 || !guides.length || rows.every(r=>result.has(r.key))) break;
    try {
      const {data}=await photo(url,AbortSignal.any([signal,AbortSignal.timeout(12000)]));
      const center=matchLayout(data,refsClosed);
      if(!center)continue;
      const sample=sampleLid(data,{center},photoId(url));
      const central=sample && samplePoint(data,sample.center,sample.image);
      if(!central || !sample || delta(central.target,sample.target)>9)continue;
      const row=identify(sample.target,undefined,guides);
      if(row && sample && rows.some(r=>r.key===row.key))put({row,sample:{...sample,quality:0}});
    } catch { signal.throwIfAborted(); }
  }
  return result;
}

