import type { Box3, Material, Mesh, Object3D } from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import type { ProductModelAsset } from "@/types";
import type { Candidate } from "./product-model-sampling";

// A calibration view has its own transforms and materials. The live preview
// owns the textures and immutable buffers for the lifetime of this registration.
const previews=new Map<string,{source:GLTF;bounds:Box3}>();
export function publishPreview(key:string,source:GLTF,bounds:Box3){
  const entry={source,bounds:bounds.clone()};
  previews.set(key,entry);
  return ()=>{if(previews.get(key)===entry)previews.delete(key);};
}

export function borrowPreview(key:string,cleanup:Array<()=>void>){
  const entry=previews.get(key);
  if(!entry)return;
  const {source,bounds}=entry;
  const nodes:Object3D[]=[];
  source.scene.traverse(node=>nodes.push(node));
  if(nodes.some(n=>"isSkinnedMesh" in n))return;
  const scene=source.scene.clone(), materials=new Map<Material,Material>();
  const associations=new Map(source.parser.associations);
  const copy=(m:Material)=>{
    if(!materials.has(m)){
      const local=m.clone();
      materials.set(m,local);
      const ref=associations.get(m);
      if(ref)associations.set(local,ref);
    }
    return materials.get(m)!;
  };
  let i=0;
  scene.traverse(node=>{
    const ref=associations.get(nodes[i++]);
    if(ref)associations.set(node,ref);
    const mesh=node as Mesh;
    if(mesh.material)mesh.material=Array.isArray(mesh.material)?mesh.material.map(copy):copy(mesh.material);
  });
  cleanup.push(()=>materials.forEach(m=>m.dispose()));
  return {scene,animations:source.animations,parser:{associations,json:source.parser.json},bounds:bounds.clone()};
}

// One bounded worker per queue. Unsupported browsers retain the normal upload / canvas path.
export function analyzer(signal:AbortSignal){
  signal.throwIfAborted();
  let worker:Worker;
  try {worker=new Worker(new URL("./model-analysis.worker.ts",import.meta.url),{type:"module"});}
  catch {return;}
  let pending:((v:null)=>void)|undefined;
  let closed=false;
  function close(){
    closed=true;
    worker.terminate();pending?.(null);signal.removeEventListener("abort",close);
  }
  signal.addEventListener("abort",close,{once:true});
  function run<T>(input:object){
    signal.throwIfAborted();
    return new Promise<T|null>(resolve=>{
      if(closed)return resolve(null);
      pending=resolve;
      worker.onmessage=e=>{pending=undefined;resolve(e.data);};
      worker.onerror=close;
      worker.postMessage(input);
    });
  }
  return {close, model:(file:File)=>run<ProductModelAsset>({file}),
    photo:(blob:Blob,name?:string)=>run<{tone:Candidate;data:ImageData;jpeg:string}>({blob,name})};
}
