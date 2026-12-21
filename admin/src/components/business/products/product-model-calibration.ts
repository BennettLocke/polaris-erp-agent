import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import type { ProductModelAsset, ProductModelConfig, ModelSamples, ModelSample, LidPose } from "@/types";
import { request } from "@/api";
import { setupLights } from "./global-lights";
import { createStudioEnvironment, frameBounds } from "./studio-render";
import { createBoxAnimation, animationEnvelope, createModelResources, embeddedResourceUrl,
  modelFetchRequest, validateEmbeddedGlb } from "./product-model-preview.helpers";
import { createModelColorController } from "./product-model-color-config.helpers";
import type { Profile } from "./global-render-controls";
import { productModelMaterialIndices } from "./product-model-material-selection";
import { delta, readLids, trimmed, signature, type Sample, type Row } from "./product-model-lids";
import { rgb, hex, type RGB } from "./product-model-sampling";

export function chooseMaterials(materials:ProductModelAsset["materials"]){
  return materials.filter(({name})=>/主材质|主颜色|主体色|盒面|盒身|盒盖|外壳|侧边|侧面|外盒|外皮|外盖|内盖|面纸|封面|^(main|lid|cover|side|shell|body)([. _-]?\d+)?$/i.test(name)
    && !/内衬|内托|烫金|标志|logo|图案|拉手|五金|装饰|文字|贴花|边框|磁铁|锁扣|底纹/i.test(name)).map(m=>m.index);
}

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
  const source=modelFetchRequest(model.url,location.href);
  const bytes=file?await file.arrayBuffer():await fetch(source.url,{signal,credentials:source.credentials,redirect:"error"})
    .then(r=>{if(!r.ok)throw Error("模型下载失败");return r.arrayBuffer();});
  signal.throwIfAborted();
  validateEmbeddedGlb(bytes);
  const manager=new T.LoadingManager().setURLModifier(embeddedResourceUrl);
  let failed=false;
  manager.onError=()=>{failed=true;};
  const resources=createModelResources();
  cleanup.push(()=>resources.dispose());
  const gltf=await new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes,"");
  resources.track(gltf.scenes);
  signal.throwIfAborted();
  const colors=createModelColorController(gltf.scene,gltf.parser.associations,gltf.parser.json);
  if(failed||!colors.hasAll(indices))throw Error("无法确认模型材质");
  const anim=createBoxAnimation(gltf.scene,gltf.animations);
  cleanup.push(()=>anim?.dispose());
  const bounds=animationEnvelope(gltf.scene,gltf.animations,anim);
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
  const pitch=T.MathUtils.degToRad(s.view.pitch),yaw=T.MathUtils.degToRad(s.view.front+s.view.yaw);
  const view=frameBounds(bounds,1,pitch);
  const camera=new T.PerspectiveCamera(40,1,view.near,view.far);
  camera.position.setFromSphericalCoords(view.distance,Math.PI/2-pitch,yaw);
  camera.lookAt(0,0,0);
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
  return {measure,animated:!!anim,lighting:signature(JSON.stringify(s))};
}

function observation(ref:Sample, material:number, lighting:string, match:{value:string;seen:string}):ModelSample {
  const {image,center,radius,target}=ref;
  return {image,center,radius,target,material,lighting,value:match.value,seen:match.seen};
}

export async function calibratePoint(model:ProductModelAsset, config:ProductModelConfig, pose:LidPose,
  ref:Sample, signal:AbortSignal, file?:File, index?:number){
  const indices=productModelMaterialIndices(config);
  const cleanup:Array<()=>void>=[];
  try {
    const studio=await setup(model,file,indices,signal,cleanup);
    const area=studio.measure(pose==="open",index===undefined?indices:[index]);
    if(!area)throw Error("无法确定当前材质，请检查开合状态");
    const best=area.match(ref.target);
    return observation(ref,area.index,studio.lighting,best);
  } finally {cleanup.reverse().forEach(dispose=>dispose());}
}

export type Calibration = {samples:ModelSamples; base:Record<string,string>; maps:Record<string,Record<string,string>>; review:string[]};
export async function calibrate(model:ProductModelAsset, config:ProductModelConfig, rows:Row[], details:string[],
  signal:AbortSignal, progress:(s:string)=>void, file?:File, palette=rows):Promise<Calibration>{
  const indices=productModelMaterialIndices(config);
  if(!indices.length||indices.length>16)throw Error("请在设置颜色中确认换色材质");
  if(!rows.length||(!rows.some(r=>r.image)&&!details.length))throw Error("缺少颜色或实拍图");
  const result:Calibration={samples:{},base:{},maps:{},review:[]};
  const cleanup:Array<()=>void>=[];
  try {
    const samples=await readLids(rows,details,signal,progress,palette);
    signal.throwIfAborted();
    if(!rows.some(r=>samples.has(r.key)))throw Error("未找到可靠的实拍图");
    progress("检查模型材质");
    const studio=await setup(model,file,indices,signal,cleanup);
    const closed=studio.measure(false);
    if(!closed)throw Error("无法确定主材质，请手动校色");
    for(const row of rows){
      const pair=samples.get(row.key);
      const ref=pair?.closed??pair?.open;
      if(!ref){result.review.push(row.name);continue;}
      progress("校准外盖 · "+row.name);
      await new Promise(resolve=>setTimeout(resolve,0));
      signal.throwIfAborted();
      const best=closed.match(ref.target);
      if(best.error>4){result.review.push(row.name);continue;}
      result.base[row.key]=best.value;
      const key=row.key;
      result.maps[key]={...config.material_colors?.[key]};
      delete result.maps[key][closed.index];
      result.samples[key]=pair?.closed?{closed:observation(ref,closed.index,studio.lighting,best)}:{};
      if(!pair?.closed?.quality)result.review.push(row.name);
    }
    if(studio.animated){
      const open=studio.measure(true);
      for(const row of rows){
        if(!result.base[row.key])continue;
        const ref=samples.get(row.key)?.open;
        if(!open||!ref){result.review.push(row.name);continue;}
        if(open.index===closed.index || config.version===1){
          const value=result.base[row.key],seen=open.read(value);
          result.samples[row.key].open=observation(ref,open.index,studio.lighting,{value,seen});
          if(delta(seen,ref.target)>4)result.review.push(row.name);
          continue;
        }
        progress("校准内盖 · "+row.name);
        await new Promise(resolve=>setTimeout(resolve,0));
        signal.throwIfAborted();
        const best=open.match(ref.target);
        if(best.error<=4){
          result.maps[row.key][open.index]=best.value;
          result.samples[row.key].open=observation(ref,open.index,studio.lighting,best);
          if(!ref.quality)result.review.push(row.name);
        }
        else result.review.push(row.name);
      }
    }
    result.review=[...new Set(result.review)];
    return result;
  } finally {cleanup.reverse().forEach(dispose=>dispose());}
}

