import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { request } from "@/api";
import { suiteLighting } from "../../../../suite-lighting.js";
import { createModelResources, embeddedResourceUrl, modelFetchRequest, validateEmbeddedGlb } from "./product-model-preview.helpers";
import { previewSlots, protectedSlots, inspectPouch } from "./pouch-model";
import { pouchMaps, printFilm } from "./pouch-art.js";
import type { ProductModelAsset } from "@/types";

export type Artwork=Record<string,HTMLImageElement>;
export type Paint=(hex:string|undefined,images:Artwork,shared:boolean)=>void;

type Model = Pick<ProductModelAsset,"url"|"schemaVersion"|"auto_material_indices"|"linkedMaterialIndices">;

export async function preview(host: HTMLElement, model: Model, signal: AbortSignal, indices?: number[], captureSha?:string) {
  const dev = (import.meta as ImportMeta & {env:{DEV:boolean}}).env.DEV;
  const source = modelFetchRequest(model.url, location.href, dev);
  const [response,profile] = await Promise.all([
    fetch(source.url, {signal, credentials:source.credentials, redirect:"error"}),
    request<{current:object}>("/api/product/models/render-profile",{signal,cache:"no-store"}),
  ]);
  if (!response.ok) throw Error("读取泡袋模型失败");
  const bytes = await response.arrayBuffer();
  if(captureSha) {
    const hash=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
    if(Array.from(hash,n=>n.toString(16).padStart(2,"0")).join("")!==captureSha)throw Error("模型校验失败");
  }
  const doc=validateEmbeddedGlb(bytes) as Parameters<typeof inspectPouch>[0];
  const regions=inspectPouch(doc);
  const v3=model.schemaVersion===3||model.schemaVersion===4;
  const slots=previewSlots(doc,indices??model.linkedMaterialIndices??model.auto_material_indices);
  const blocked=protectedSlots(doc);
  const manager = new THREE.LoadingManager().setURLModifier(embeddedResourceUrl);
  const gltf = await new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes, "");
  const root = gltf.scene;
  const resources = createModelResources();
  resources.track(root);
  if (signal.aborted) { resources.dispose(); return; }
  signal.addEventListener("abort", resources.dispose, {once:true});
  const film = new Map<THREE.MeshStandardMaterial,{index:number;color:THREE.Color;map:THREE.Texture|null;vertexColors:boolean}>();
  root.traverse(obj => {
    if (obj.userData.guideOnly || doc.asset?.extras?.designAreas?.some(
      area=>area.guideNode && area.guideNode===(obj.userData.name || obj.name))) obj.visible = false;
  });
  root.traverseVisible(obj => {
    if (!(obj instanceof THREE.Mesh)) return;
    for (const mat of [obj.material].flat()) {
      const index = gltf.parser.associations.get(mat)?.materials;
      if (index!=null && !blocked.has(index) && (slots.includes(index)||regions.some(r=>r.materialIndex===index)))
        film.set(mat,{index,color:mat.color.clone(),map:mat.map,vertexColors:mat.vertexColors});
    }
  });
  if (slots.some(i=>![...film.values()].some(m=>m.index===i))) {resources.dispose();throw Error("未找到完整的外膜材质");}
  const renderer = new THREE.WebGLRenderer({alpha:true, antialias:true});
  renderer.setPixelRatio(captureSha ? 1 : Math.min(devicePixelRatio, 2));
  host.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const lighting=suiteLighting(scene,renderer);
  const modelYawRad = v3 ? Math.PI : 0;
  if (modelYawRad) root.rotateY(modelYawRad);
  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3();
  root.traverseVisible(obj=>{
    if(obj instanceof THREE.Mesh)bounds.expandByObject(obj);
  });
  root.position.sub(bounds.getCenter(new THREE.Vector3()));
  scene.add(root);
  const span=bounds.getSize(new THREE.Vector3()).length();
  const camera = new THREE.PerspectiveCamera(29, 1, span/100, span*20);
  camera.position.set(-.4,.2,v3?1:-1).normalize().multiplyScalar(span*2.2);
  if(captureSha) {
    renderer.setSize(512,512);
    scene.background=new THREE.Color().setRGB(.96,.96,.965,THREE.SRGBColorSpace);
    const size=bounds.getSize(new THREE.Vector3());
    const extent=Math.max(size.y,Math.hypot(size.x,size.z));
    const distance=extent*.59/Math.tan(THREE.MathUtils.degToRad(camera.fov/2))+size.z*.5;
    camera.position.set(.46,.08,1).normalize().multiplyScalar(distance);
  }
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = false;
  controls.minDistance = span*.5;
  controls.maxDistance = span*6;
  const draw = () => {lighting.orient(controls);renderer.render(scene, camera);};
  controls.addEventListener("change", draw);
  const observer = new ResizeObserver(() => {
    if (!host.clientWidth || !host.clientHeight) return;
    camera.aspect = host.clientWidth / host.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(host.clientWidth, host.clientHeight);
    draw();
  });
  const textures=new Map<HTMLImageElement,THREE.Texture>();
  signal.addEventListener("abort", () => {
    observer.disconnect();
    controls.dispose();
    textures.forEach(t=>t.dispose());
    lighting.dispose();
    renderer.dispose();
    if(captureSha)renderer.forceContextLoss();
    renderer.domElement.remove();
  }, {once:true});
  lighting.apply({ ...profile.current, modelYawRad });
  if(!captureSha)observer.observe(host);
  return (hex:string|undefined,images:Artwork,shared:boolean) => {
    const active=new Set(Object.values(images));
    textures.forEach((t,img)=>{if(!active.has(img)){t.dispose();textures.delete(img);}});
    const maps:Record<string,THREE.Texture>={};
    for(const [id,img] of Object.entries(images)){
      let texture=textures.get(img);
      if(!texture){
        texture=new THREE.Texture(img);
        texture.colorSpace=THREE.SRGBColorSpace;
        texture.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
        texture.needsUpdate=true;
        textures.set(img,texture);
      }
      maps[model.schemaVersion===4?id:id.toLowerCase()]=texture;
    }
    const prints=model.schemaVersion===4
      ? new Map(regions.map(r=>[r.materialIndex,maps[shared&&r.id==="right"?"left":r.id]]))
      : pouchMaps(regions,maps,shared);
    film.forEach(({index,color,map,vertexColors},mat)=>{
      const print=prints.get(index);
      if(print)printFilm(mat,print,slots.includes(index) ? hex : undefined);
      else {
        mat.onBeforeCompile=THREE.Material.prototype.onBeforeCompile;
        mat.map=map;mat.vertexColors=vertexColors;
        mat.color.set(hex&&slots.includes(index)?hex:color);
        mat.needsUpdate=true;
      }
    });
    draw();
  };
}

export async function appendThumbnail(form:FormData, source:File|string, color:string, slots:number[], sha:string) {
  const host=document.createElement("div");
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),20000);
  const url=typeof source==="string" ? source : URL.createObjectURL(source);
  try {
    if(!sha)throw Error("缺少模型校验信息");
    const paint=await preview(host,{url,schemaVersion:3},controller.signal,slots,sha);
    const canvas=host.querySelector("canvas");
    if(!paint || !canvas)throw Error("缩略图生成超时");
    for(const type of ["image/webp","image/jpeg"]) {
      // Read immediately after drawing. The default WebGL buffer is discarded at frame end.
      paint(color,{},false);
      const blob=await new Promise<Blob|null>(resolve=>{
        try {canvas.toBlob(resolve,type,.88);} catch {resolve(null);}
      });
      if(!blob || !blob.size || blob.size>150*1024)continue;
      form.set("thumbnail",blob,"pouch."+blob.type.split("/")[1]);
      form.set("sha256",sha);
      form.set("default_color",color);
      return;
    }
    throw Error("无法导出缩略图");
  } finally {
    clearTimeout(timer);
    controller.abort();
    if(typeof source!=="string")URL.revokeObjectURL(url);
  }
}
