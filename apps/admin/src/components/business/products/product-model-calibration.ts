import * as T from "three";
import {analyzer,borrowPreview} from "./model-analysis";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import type { ProductModelAsset, ProductModelConfig, ModelSamples, ModelSample, LidPose } from "@/types";
import { request } from "@/api";
import { createShadowFloor, setupLights } from "./global-lights";
import { createDepthUpdater, createStudioEnvironment, frameBounds } from "./studio-render";
import { createBoxAnimation, animationEnvelope, createModelResources, embeddedResourceUrl,
  modelFetchRequest, validateEmbeddedGlb } from "./product-model-preview.helpers";
import { createModelColorController } from "./product-model-color-config.helpers";
import type { Profile } from "./global-render-controls";
import { productModelMaterialIndices } from "./product-model-material-selection";
import { delta, readLids, trimmed, innerOverride, type Sample, type Row } from "./product-model-lids";
import { photoId, lightingId, sampleImage, staleSamples } from "./product-model-sample-id";
import { rgb, hex, type RGB } from "./product-model-sampling";


// Largest contiguous responsive square per material, away from mixed edges.
// readPixels starts at the bottom: weight the upper panel in the open pose.
export function panel(black:Uint8Array,white:Uint8Array,n:number,open:boolean) {
  const size=new Uint16Array(n*n);
  let score=0,center=0,radius=0;
  for(let y=1;y<n;y++)for(let x=1;x<n;x++){
    const i=y*n+x,k=i*4;
    if(white[k]+white[k+1]+white[k+2]-black[k]-black[k+1]-black[k+2]<175) continue;
    const side=size[i]=1+Math.min(size[i-1],size[i-n],size[i-n-1]);
    const r=Math.floor((side-1)/2),cy=y-r;
    const s=side*(open?(.35+cy/n):1);
    if(s>score){score=s;radius=r;center=i-r*(n+1);}
  }
  if(radius<6)return;
  const keys:number[]=[];
  const extent=Math.floor(radius*.76);
  for(let i=-extent;i<=extent;i++)for(let j=-extent;j<=extent;j++)keys.push(4*(center+n*i+j));
  return {keys,score};
}

function optimize(target:string,read:(value:string)=>string){
  const goal=rgb(target);
  const cache=new Map<string,{value:string;seen:string;error:number}>();
  function test(value:string){
    const known=cache.get(value);
    if(known)return known;
    const seen=read(value);
    const attempt={value,seen,error:delta(target,seen)};
    cache.set(value,attempt);
    return attempt;
  }
  let best=test(target);
  for(let i=0;i<6 && best.error>.35;i++){
    const seen=rgb(best.seen);
    const next=test(hex(rgb(best.value).map((v,k)=>v+.9*(goal[k]-seen[k])) as RGB));
    if(next.error>=best.error)break;
    best=next;
  }
  for(const step of [18,8,4,2,1]){
    if(best.error<.35)break;
    for(const channel of [1,0,2]){
      const base=rgb(best.value);
      for(const sign of [-1,1]){
        const next=test(hex(base.map((v,k)=>k===channel?v+step*sign:v) as RGB));
        if(next.error<best.error)best=next;
      }
    }
  }
  return best;
}

async function setup(model:ProductModelAsset, file:File|undefined, indices:number[],
  signal:AbortSignal, cleanup:Array<()=>void>){
  const {current:{settings:s}}=await request<{current:Profile}>("/api/product/models/render-profile",{signal,cache:"no-store"});
  // During a fresh upload the viewport may still be decoding. Give it time
  // while the independent photo queue is running, then fall back to parsing.
  let borrowed=borrowPreview(model.sha256,cleanup);
  for(let attempt=0;file&&!borrowed&&attempt<15;attempt++){
    await new Promise(resolve=>setTimeout(resolve,80));
    signal.throwIfAborted();
    borrowed=borrowPreview(model.sha256,cleanup);
  }
  let failed=false;
  async function parse(){
    const source=modelFetchRequest(model.url,location.href);
    const bytes=file?await file.arrayBuffer():await fetch(source.url,{signal,credentials:source.credentials,redirect:"error"})
      .then(r=>{if(!r.ok)throw Error("模型下载失败");return r.arrayBuffer();});
    signal.throwIfAborted();
    validateEmbeddedGlb(bytes);
    const manager=new T.LoadingManager().setURLModifier(embeddedResourceUrl);
    manager.onError=()=>{failed=true;};
    const resources=createModelResources();
    cleanup.push(()=>resources.dispose());
    const gltf=await new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes,"");
    resources.track(gltf.scenes);
    return gltf;
  }
  const gltf=borrowed??await parse();
  signal.throwIfAborted();
  const colors=createModelColorController(gltf.scene,gltf.parser.associations,gltf.parser.json);
  if(failed||!colors.hasAll(indices))throw Error("无法确认模型材质");
  const anim=createBoxAnimation(gltf.scene,gltf.animations);
  cleanup.push(()=>anim?.dispose());
  const bounds=borrowed?.bounds??animationEnvelope(gltf.scene,gltf.animations,anim);
  const center=bounds.getCenter(new T.Vector3()),size=bounds.getSize(new T.Vector3());
  const scale=4/Math.max(...size.toArray());
  if(!Number.isFinite(scale)||scale<=0)throw Error("模型范围无效");
  const pivot=new T.Group(),root=new T.Group();
  pivot.add(gltf.scene);pivot.position.copy(center).negate();
  root.add(pivot);root.scale.setScalar(scale);
  bounds.min.sub(center).multiplyScalar(scale);bounds.max.sub(center).multiplyScalar(scale);
  const scene=new T.Scene();
  const renderer=new T.WebGLRenderer({antialias:true});
  cleanup.push(()=>{renderer.dispose();renderer.forceContextLoss();});
  const n=192;
  renderer.setSize(n,n,false);
  renderer.outputColorSpace=T.SRGBColorSpace;
  renderer.toneMapping=T.ACESFilmicToneMapping;
  renderer.toneMappingExposure=s.exposure;
  const room=createStudioEnvironment(s.environment.type);
  const pmrem=new T.PMREMGenerator(renderer);
  try{
    const env=pmrem.fromScene(room,s.environment.sigma);
    scene.environment=env.texture;
    cleanup.push(()=>env.dispose());
  } finally {room.dispose();pmrem.dispose();}
  scene.environmentIntensity=s.reflection.enabled?s.reflection.intensity:0;
  scene.background=new T.Color("#edf0f2");
  scene.add(root,new T.HemisphereLight(s.fillSky,s.fillGround,s.fill.enabled?s.fill.intensity:0));
  const lights=setupLights(scene,s);
  cleanup.push(()=>lights.dispose());
  const floor=createShadowFloor(scene,renderer);
  cleanup.push(()=>floor.dispose());
  floor.apply(lights.key,s.shadows,root);
  floor.fit(bounds);
  const pitch=T.MathUtils.degToRad(s.view.pitch),yaw=T.MathUtils.degToRad(s.view.front+s.view.yaw);
  const view=frameBounds(bounds,1,pitch);
  const camera=new T.PerspectiveCamera(40,1,view.near,view.far);
  camera.position.setFromSphericalCoords(view.distance,Math.PI/2-pitch,yaw);
  camera.lookAt(0,0,0);
  createDepthUpdater()(camera,bounds);
  const gl=renderer.getContext();
  function render(value:string,selected=indices){
    colors.apply(selected,value);
    renderer.render(scene,camera);
    if(gl.isContextLost())throw Error("3D 渲染已中断");
    const frame=new Uint8Array(n*n*4);
    gl.readPixels(0,0,n,n,gl.RGBA,gl.UNSIGNED_BYTE,frame);
    return frame;
  }
  function measure(open:boolean, selected=indices){
    anim?.sample(open?0:anim.getState().duration);
    const areas=selected.flatMap(index=>{
      const area=panel(render("#000000",[index]),render("#ffffff",[index]),n,open);
      return area?[{...area,index}]:[];
    }).sort((a,b)=>b.score-a.score);
    if(!areas.length || areas[1]?.score>=areas[0].score*.94)return;
    const {index,keys}=areas[0];
    function read(value:string){
      const frame=render(value);
      return trimmed(keys.map(k=>[frame[k],frame[k+1],frame[k+2]]));
    }
    return {index,read,match:(target:string)=>optimize(target,read)};
  }
  return {measure,lighting:lightingId(s)};
}

function observation(ref:Sample, material:number, lighting:string, match:{value:string;seen:string}):ModelSample {
  const {image,center,radius,target}=ref;
  const error=delta(target,match.seen);
  const state=error>8?"limit":error>4||!ref.quality?"review":"matched";
  return {image,center,radius,target,material,lighting,value:match.value,seen:match.seen,state};
}

export async function calibratePoint(model:ProductModelAsset, config:ProductModelConfig, pose:LidPose,
  ref:Sample, signal:AbortSignal, file?:File, index?:number){
  const indices=productModelMaterialIndices(config);
  const cleanup:Array<()=>void>=[];
  try {
    const studio=await setup(model,file,indices,signal,cleanup);
    const outer=pose==="open"?studio.measure(false):undefined;
    const area=studio.measure(pose==="open",index===undefined?indices:[index]);
    if(!area)throw Error("无法确定当前材质，请检查开合状态");
    if(pose==="open" && (!outer || area.index===outer.index))
      throw Error(outer?"内外盖共用材质，请在外盖调整基础色":"无法确认独立内盖材质");
    const best=area.match(ref.target);
    return observation(ref,area.index,studio.lighting,best);
  } finally {cleanup.reverse().forEach(dispose=>dispose());}
}

export type Calibration = {samples:ModelSamples; base:Record<string,string>; maps:Record<string,Record<string,string>>; review:string[]; missing:string[]};
export async function recalibrateSamples(model:ProductModelAsset, config:ProductModelConfig, rows:Row[],
  details:string[], lighting:string, signal:AbortSignal, progress:(s:string)=>void, file?:File):Promise<Calibration>{
  const result:Calibration={samples:{},base:{},maps:{},review:[],missing:[]};
  const cleanup:Array<()=>void>=[];
  try {
    const studio=await setup(model,file,productModelMaterialIndices(config),signal,cleanup);
    if(studio.lighting!==lighting)throw Error("灯光已变化，请重新打开工作台");
    // Keep each pose together: measuring changes the shared animation time.
    const pending=staleSamples(config,lighting);
    for(const pose of ["closed","open"] as const){
      const areas=new Map<number,ReturnType<typeof studio.measure>>();
      for(const item of pending){
        const {key,record,separate}=item;
        if(item.pose!==pose)continue;
        const row=rows.find(r=>r.key===key);
        if(!row)continue;
        const {material}=record;
        const name=row.name+(pose==="open"?"内盖":"外盖");
        if(!sampleImage(details,record.image)){result.missing.push(name);continue;}
        progress("重新校色 · "+name);
        await new Promise(resolve=>setTimeout(resolve,0));
        signal.throwIfAborted();
        if(!areas.has(material))areas.set(material,studio.measure(pose==="open",[material]));
        const area=areas.get(material);
        if(!area){result.missing.push(name);continue;}
        const match=area.match(record.target);
        const sample=observation({...record,quality:record.state==="review"?0:1},material,lighting,match);
        result.maps[key]??={...config.material_colors?.[key]};
        result.base[key]??=config.sku_colors[key];
        if(separate)result.maps[key][material]=sample.value;
        else result.base[key]=sample.value;
        result.samples[key]??={...config.samples?.[key]};
        result.samples[key][pose]=sample;
        if(sample.state!=="matched")result.review.push(name);
      }
    }
    return result;
  } finally {cleanup.reverse().forEach(dispose=>dispose());}
}

export async function calibrate(model:ProductModelAsset, config:ProductModelConfig, rows:Row[], details:string[],
  signal:AbortSignal, progress:(s:string)=>void, file?:File, palette=rows,
  onCandidate?:(key:string,sample:ModelSample)=>void):Promise<Calibration>{
  const indices=productModelMaterialIndices(config);
  if(!indices.length||indices.length>16)throw Error("请在设置颜色中确认换色材质");
  if(!rows.length||(!rows.some(r=>r.image || r.target)&&!details.length))throw Error("缺少颜色或实拍图");
  const result:Calibration={samples:{},base:{},maps:{},review:[],missing:[]};
  const cleanup:Array<()=>void>=[];
  const processed=new Map<string,string>();
  const studioTask=setup(model,file,indices,signal,cleanup).then(studio=>{
    signal.throwIfAborted();
    const closed=studio.measure(false);
    if(!closed)throw Error("无法确定主材质，请手动校色");
    return {closed,lighting:studio.lighting};
  }).catch((error:unknown)=>({error}));
  function process(key:string,ref:Sample,studio:Awaited<typeof studioTask>){
    if("error" in studio)throw studio.error;
    if(processed.get(key)===ref.image)return;
    signal.throwIfAborted();
    const {closed,lighting}=studio;
    const best=closed.match(ref.target);
    const sample=observation(ref,closed.index,lighting,best);
    result.base[key]=best.value;
    result.maps[key]={...config.material_colors?.[key]};
    delete result.maps[key][closed.index];
    const open=innerOverride(config.samples?.[key]?.open,closed.index,result.maps[key]);
    result.samples[key]={closed:sample,...(open?{open}:{})};
    processed.set(key,ref.image);
    onCandidate?.(key,sample);
  }
  try {
    let pipeline=Promise.resolve();
    const missing = rows.filter(r=>!r.target);
    const samples = missing.length && details.length
      ? await readLids(missing,details,signal,progress,palette,analyzer,(row,ref)=>{
      if(!onCandidate)return;
      pipeline=pipeline.then(async()=>{
        const studio=await studioTask;
        if(!signal.aborted && !("error" in studio))process(row.key,ref,studio);
      }).catch(()=>{ /* Retry failed frames in the final pass below. */ });
    }) : new Map<string, Sample>();
    // A stored target has no manual point. Use a distinct identifier and require review.
    for(const row of rows) if(row.target) {
      samples.set(row.key,{target:row.target,quality:0,image:photoId("flat:"+row.key+row.target),
        center:[500,500],radius:1});
    }
    await pipeline;
    signal.throwIfAborted();
    result.missing=rows.filter(r=>!samples.has(r.key)).map(r=>r.name);
    if(!rows.some(r=>samples.has(r.key)))return result;
    const studio=await studioTask;
    for(const row of rows){
      const ref=samples.get(row.key);
      if(!ref)continue;
      progress("校准外盖 · "+row.name);
      await new Promise(resolve=>setTimeout(resolve,0));
      process(row.key,ref,studio);
      if(result.samples[row.key].closed?.state!=="matched")result.review.push(row.name);
    }
    return result;
  } finally {await studioTask;cleanup.reverse().forEach(dispose=>dispose());}
}

