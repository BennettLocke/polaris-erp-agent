import type { ProductModelConfig, ModelSample, LidPose } from "@/types";
import { trimmed, type Sample } from "./product-model-lids";
import { productModelMaterialIndices } from "./product-model-material-selection";
import { optimize } from "./product-model-solver";

export type Frame = {width:number;height:number;data:Uint8Array};
type Region={x:number;y:number;size:number};
export type ReadFrame=(index:number,value:string|undefined,region?:Region)=>Frame;
export type Probe=<T>(config:ProductModelConfig,key:string,pose:LidPose,
  measure:(read:ReadFrame)=>T)=>T;

export function currentSample(config:ProductModelConfig,key:string,pose:LidPose,channel:string){
  const pair=config.samples?.[key];
  if(!pair)return;
  const legacy=pair[pose];
  if(channel==="lining")return Object.entries(pair).find(([slot])=>slot.startsWith("lining:"+pose+":"))?.[1];
  if(channel!=="base")return pair[pose+":"+channel] ??
    (legacy && String(legacy.material)===channel && config.material_colors?.[key]?.[channel]?legacy:undefined);
  if(pose==="closed")return legacy && !config.material_colors?.[key]?.[legacy.material]?legacy:undefined;
  if(legacy && config.material_colors?.[key]?.[legacy.material])return legacy;
}

// Maximal contiguous responsive patch. Exclude high specular floors, clipped
// highlights and deep shadows using a neutral probe, before ranking by area.
export function panel(black:Frame,white:Frame,neutral:Frame,open:boolean) {
  const {width:w,height:h}=black;
  const sizes=new Uint16Array(w*h);
  const sum=(frame:Frame,k:number)=>frame.data[k]+frame.data[k+1]+frame.data[k+2];
  let score=0,center=0,radius=0;
  for(let y=1;y<h;y++)for(let x=1;x<w;x++){
    const i=y*w+x,k=i*4;
    const floor=sum(black,k), gain=sum(white,k)-floor, mid=sum(neutral,k);
    if(gain<120 || floor>330 || mid<54 || mid>690)continue;
    // A large discontinuity in the neutral response often marks a fold.
    if(Math.abs(mid-sum(neutral,k-4))>85 || Math.abs(mid-sum(neutral,k-4*w))>85)continue;
    const side=sizes[i]=1+Math.min(sizes[i-1],sizes[i-w],sizes[i-w-1]);
    const r=Math.floor((side-1)/2),cy=y-r;
    const rank=side*(open?(.35+cy/h):1)*Math.min(1,gain/350);
    if(rank>score){score=rank;radius=r;center=i-r*(w+1);}
  }
  if(radius<5)return;
  const extent=Math.min(44,Math.floor(radius*.72));
  return {score,region:{x:center%w-extent,y:Math.floor(center/w)-extent,size:2*extent+1}};
}

function area(read:ReadFrame,indices:number[],pose:LidPose){
  const areas=indices.flatMap(index=>{
    const patch=panel(read(index,"#000000"),read(index,"#FFFFFF"),read(index,"#808080"),pose==="open");
    return patch?[{...patch,index}]:[];
  }).sort((a,b)=>b.score-a.score);
  if(!areas.length)throw Error("未找到有效受光面，请旋转模型再试");
  if(areas[1]?.score>=areas[0].score*.94)throw Error("多个受光面相近，请点选目标材质");
  const {index,region}=areas[0];
  return {index,region,read(value?:string){
    const {data}=read(index,value,region);
    const pixels:[number,number,number][]=[];
    for(let k=0;k<data.length;k+=4)pixels.push([data[k],data[k+1],data[k+2]]);
    return trimmed(pixels);
  }};
}

export function liveReading(probe:Probe,config:ProductModelConfig,key:string,pose:LidPose,record:ModelSample){
  return probe(config,key,pose,read=>area(read,[record.material],pose).read());
}

export function calibratePoint(probe:Probe, config:ProductModelConfig,key:string,pose:LidPose,
  channel:string,ref:Sample,lighting:string,material?:number){
  const shell=productModelMaterialIndices(config);
  const map=config.material_colors?.[key]??{};
  const lining=channel==="lining";
  const separate=channel!=="base" || pose==="open";
  if(separate && !/^#[0-9a-f]{6}$/i.test(config.sku_colors[key]))throw Error("请先设置外盖基础色");
  let indices=lining?config.lining?.indices??[]:channel!=="base"?shell.filter(i=>i===Number(channel)):
    shell.filter(i=>!map[i]);
  if(pose==="open" && channel==="base"){
    const saved=currentSample(config,key,pose,channel);
    if(saved)indices=[saved.material];
    else {
      const outer=config.samples?.[key]?.closed?.material ??
        probe(config,key,"closed",read=>area(read,shell,"closed").index);
      indices=shell.filter(i=>i!==outer);
    }
  }
  if(material!==undefined)indices=indices.filter(i=>i===material);
  if(!indices.length)throw Error(lining?"请先设置共享内衬材质和颜色":"请点选独立材质，或检查基础色适用范围");
  return probe(config,key,pose,read=>{
    const patch=area(read,indices,pose);
    const original=lining?config.lining?.color:map[patch.index]??config.sku_colors[key];
    const best=optimize(ref.target,patch.read,original);
    const {center,radius,target,image,source="photo"}=ref;
    const sample:ModelSample={source,...(source==="photo"?{image}:{}),center,radius,target,
      material:patch.index,lighting,value:best.value,seen:best.seen,
      state:best.limited?"limit":ref.warning || ref.quality<.5?"review":"matched"};
    return {sample,warning:ref.warning,error:best.error,originalError:best.originalError};
  });
}

export function withSample(config:ProductModelConfig,key:string,pose:LidPose,channel:string,sample:ModelSample):ProductModelConfig {
  const material=sample.material;
  const lining=channel==="lining", separate=channel!=="base" || pose==="open";
  const pair={...config.samples?.[key]};
  // Migrate legacy single-slot records before reusing the base slot.
  for(const p of ["closed","open"] as const){
    const old=pair[p];
    if(old && config.material_colors?.[key]?.[old.material] && (p==="closed" || old.material===material)){
      pair[p+":"+old.material]=old;
      delete pair[p];
    }
  }
  if(separate && !lining && pair.closed?.material===material)delete pair.closed;
  const slot=lining?"lining:"+pose+":"+material:channel==="base"?pose:pose+":"+material;
  if(slot==="open")delete pair["open:"+material];
  pair[slot]=sample;
  const samples={...config.samples,[key]:pair};
  if(lining){
    if(!config.lining?.indices.includes(material))throw Error("内衬已变更，请重新选择");
    return {...config,samples,lining:{...config.lining,color:sample.value}};
  }
  if(separate)return {...config,samples,material_colors:{...config.material_colors,
    [key]:{...config.material_colors?.[key],[material]:sample.value}}};
  return {...config,samples,sku_colors:{...config.sku_colors,[key]:sample.value}};
}
