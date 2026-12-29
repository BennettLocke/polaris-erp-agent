import { differenceCiede2000 } from "culori";
import { request } from "@/api";
import type { LidPose, ModelSample, PhotoOrigin } from "@/types";
import { photoId } from "./product-model-sample-id";
export { photoId, signature, sampleImage } from "./product-model-sample-id";
import { hex, plausibleTone, type RGB } from "./product-model-sampling";

export type Row = {key:string; name:string; image?:string; target?:string};
type Lid = {pose:"closed"; box:[number,number,number,number]; color:string; center:[number,number]};
export type Sample = {origin?:PhotoOrigin;target:string; quality:number; warning?:string; source?:"flat"|"photo"; image?:string; center:Lid["center"]; radius:number};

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
export function sampleLid({data,width:w,height:h}:ImageData, lid:Pick<Lid,"center"> & Partial<Pick<Lid,"box">>, image:string) {
  const center:[number,number]=[Math.round(lid.center[0]),Math.round(lid.center[1])];
  const cx=Math.round(w*center[0]/1000), cy=Math.round(h*center[1]/1000);
  const [left,top,right,bottom]=lid.box??[0,0,1000,1000];
  const radius=Math.floor(Math.min(Math.round(Math.min(w,h)*radiusPerMille/1000),
    cx-left*w/1000,cy-top*h/1000,right*w/1000-cx,bottom*h/1000-cy));
  if(!Number.isFinite(radius)||radius<9)return;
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
  const median=(pixels:RGB[])=>hex([0,1,2].map(c=>pixels.map(p=>p[c]).sort((a,b)=>a-b)[Math.floor(pixels.length/2)]) as RGB);
  const base=median(smooth);
  const keep=smooth.filter(p=>delta(hex(p),base)<9);
  // Fine embossing can alternate light/dark over almost the entire panel.
  const textured=keep.length<smooth.length*.65;
  if (textured && (cutoff<16 || keep.length<smooth.length*.55)) return;
  const target=median(keep);
  return {target,quality:keep.length/smooth.length/(1+cutoff/12),image,
    center,radius:lid.box?Math.round(1000*radius/Math.min(w,h)):radiusPerMille};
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
      const lid=await request<Lid|{pose:"other"}>("/api/product/models/lid",{
        method:"POST",signal,body:JSON.stringify({colors,jpeg})});
      if(key && lid.pose==="closed"){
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

async function processQueue(signal:AbortSignal,fn:(worker?:Processor)=>Promise<void>,
  create?:typeof import("./model-analysis").analyzer){
  const processor=create?.(signal);
  try {await fn(processor);} finally {processor?.close();}
}

export const missingPhoto="缺闭盒图待人工补图";

export function selectedLid(data:ImageData,lid:Lid|{pose:"other"},url:string,row:Row,pose:LidPose){
  if(pose!=="closed" || lid.pose!=="closed" || !Array.isArray(lid.box) || lid.box.length!==4 ||
    !Array.isArray(lid.center) || lid.center.length!==2 || lid.color!==row.name)throw Error(missingPhoto);
  const sample=sampleLid(data,lid,photoId(url));
  if(!sample)throw Error(missingPhoto);
  return {...sample,warning:plausibleTone(sample.target,row.name)?undefined:"色名与采样可能不符，请复核"};
}

export async function sampleSelected(url:string,row:Row,pose:LidPose,palette:Row[],signal:AbortSignal,picked?:Sample){
  const colors=uniqueColors(palette).map(r=>r.name);
  if(!colors.includes(row.name) || pose!=="closed")throw Error(missingPhoto);
  const {data,jpeg}=await photo(url,signal,true);
  const lid=await locate(colors,jpeg!,signal);
  const sample=selectedLid(data,lid,url,row,pose);
  if(!picked)return sample;
  if(lid.pose!=="closed" || photoId(url)!==picked.image)throw Error(missingPhoto);
  const [x,y]=picked.center, [left,top,right,bottom]=lid.box;
  if(x<=left || x>=right || y<=top || y>=bottom)throw Error("请在闭盒外纸定位框内取色");
  return picked;
}

type Source=Pick<PhotoOrigin,"source_spu_id"|"source_size_label"|"source_image_url">;
type Entry={sku_ids:number[];color_name:string;images:Source[];candidates:Source[];
  calibration?:Source & {target_srgb:string;sample_meta_json:string|Pick<Sample,"center"|"radius">}};
const normalize=(name:string)=>name.normalize("NFKC").replace(/\s/g,"").toLowerCase();

export function sourceLabel(origin?:PhotoOrigin){
  if(!origin)return "";
  const size=origin.source_size_label||"商品 "+origin.source_spu_id;
  return origin.kind==="series"?"复用同系列校色 · 来源："+size:
    origin.kind==="borrowed"?"借用同系列 "+size+" 规格合盖图":"本商品闭盒图";
}

export async function readLids(rows:Row[],details:string[],signal:AbortSignal,progress:(s:string)=>void,palette=rows,
  create?:typeof import("./model-analysis").analyzer,spuId?:number) {
  const result=new Map<string,Sample>();
  const data=spuId?await request<{colors:Entry[]}>("/api/product/models/series-calibration?spu_id="+spuId,
    {signal,cache:"no-store"}):undefined;
  const entry=(r:Row)=>data?.colors.find(e=>e.sku_ids.includes(Number(r.key)) && normalize(e.color_name)===normalize(r.name));
  const eligible=data?palette.filter(r=>entry(r)):uniqueColors(palette);
  const colors=Array.from(new Set(eligible.map(r=>r.name)));
  const pending=rows.filter(r=>eligible.some(e=>e.key===r.key && e.name===r.name));
  function origin(r:Row,source:Source,kind:PhotoOrigin["kind"]):PhotoOrigin{
    const {source_image_url,source_spu_id,source_size_label}=source;
    return {kind,pose:"closed",color_name:r.name,source_image_url,source_spu_id,source_size_label};
  }
  for(const row of pending){
    const hit=entry(row)?.calibration;
    if(!hit)continue;
    const meta=typeof hit.sample_meta_json==="string"?JSON.parse(hit.sample_meta_json):hit.sample_meta_json;
    result.set(row.key,{target:hit.target_srgb,source:"photo",image:photoId(hit.source_image_url),
      quality:1,center:meta?.center??[500,500],radius:meta?.radius??1,origin:origin(row,hit,"series")});
  }
  async function scan(borrow:boolean){
    const todo=pending.filter(r=>!result.has(r.key));
    const queue=new Map<string,Map<string,Source|undefined>>();
    for(const row of todo){
      const e=entry(row);
      const add=(url:string,src?:Source)=>{
        if(!url)return;
        if(!queue.has(url))queue.set(url,new Map());
        queue.get(url)!.set(row.key,src);
      };
      if(!data && !borrow)details.forEach(u=>add(u));
      for(const src of (borrow?e?.candidates:e?.images)??[])add(src.source_image_url,src);
    }
    const jobs=Array.from(queue);
    let done=0;
    async function worker(processor?:Processor){
      while(jobs.length && !signal.aborted){
        const [url,allowed]=jobs.shift()!;
        if([...allowed.keys()].every(k=>result.has(k)))continue;
        progress((borrow?"筛选同系列闭盒图 ":"筛选本商品闭盒图 ")+(++done)+" / "+queue.size);
        try{
          const timed=AbortSignal.any([signal,AbortSignal.timeout(50000)]);
          const {data:pixels,jpeg}=await photo(url,timed,true,processor);
          const lid=await locate(colors,jpeg!,timed);
          if(lid.pose!=="closed")continue;
          const matched=todo.filter(r=>r.name===lid.color && allowed.has(r.key) && !result.has(r.key));
          if(!matched.length)continue;
          const sample=selectedLid(pixels,lid,url,matched[0],"closed");
          for(const row of matched){
            const src=allowed.get(row.key);
            result.set(row.key,{...sample,origin:src?origin(row,src,borrow?"borrowed":"own"):undefined});
          }
        }catch(e){
          signal.throwIfAborted();
          if((e as Error).message!==missingPhoto)progress("图片读取或识别失败，继续检查下一张");
        }
      }
    }
    // Preserve the server's size order when borrowing.
    await Promise.all(Array.from({length:Math.min(jobs.length,borrow?1:3)},()=>processQueue(signal,worker,create)));
  }
  await scan(false);
  await scan(true);
  return result;
}
