import {registerDesignManifest} from "./guide-axes.js";
import {LoadingManager} from "three";
import {GLTFLoader} from "three/addons/loaders/GLTFLoader.js";
import {MeshoptDecoder} from "three/addons/libs/meshopt_decoder.module.js";
import {createBoxAnimation, createModelResources, embeddedResourceUrl, modelFetchRequest, validateEmbeddedGlb} from "../product-model-preview.helpers";
import {proofFaces} from "./proof-material.js";
import {modelMeshes} from "./mapped-faces.js";

export async function inspect(url: string, hash: string, signal: AbortSignal) {
  const source = modelFetchRequest(url, location.href);
  const res = await fetch(source.url, {signal, credentials:source.credentials, redirect:"error"});
  if (!res.ok) throw Error("无法读取已绑定模型");
  const bytes = await res.arrayBuffer();
  validateEmbeddedGlb(bytes);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  if (Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2,"0")).join("") !== hash)
    throw Error("模型文件与商品记录不符，请重新上传");
  signal.throwIfAborted();
  const {faces}=await inspectGeometry(bytes);
  signal.throwIfAborted();
  const regions=Object.values(faces).map(f=>f.region);
  if (regions.some(r=>r.outline.length > 4096 || r.size.some(v=>v<0.1))) throw Error("请检查轮廓复杂度及设计尺寸");
  return regions;
}

export async function inspectGeometry(bytes:ArrayBuffer, issues?:string[]) {
  const manager = new LoadingManager().setURLModifier(embeddedResourceUrl);
  const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
  loader.register(parser => ({name:"SJ_geometry_only", async beforeRoot() {
    if ([3,4].includes(parser.json.asset.extras?.schemaVersion)) return;
    for (const mesh of parser.json.meshes) for (const primitive of mesh.primitives) delete primitive.material;
  }}));
  const gltf = registerDesignManifest(await loader.parseAsync(bytes, ""));
  const resources = createModelResources();
  resources.track(gltf.scenes);
  const motion = createBoxAnimation(gltf.scene, gltf.animations, "closed");
  try {
    const meshes=modelMeshes(gltf.scene);
    const faces=Object.fromEntries(Object.entries(proofFaces(gltf.scene,true,issues)).map(([key,face])=>{
      const {center,x,y,z,width,height,part,region}=face;
      return [key,{center,x,y,z,width,height,region,mesh:meshes.indexOf(part),name:part.name}];
    }));
    return {faces,issues:issues??[],count:meshes.length};
  } finally {
    motion?.dispose();
    resources.dispose();
  }
}

export type GeometryScan=Awaited<ReturnType<typeof inspectGeometry>>;
