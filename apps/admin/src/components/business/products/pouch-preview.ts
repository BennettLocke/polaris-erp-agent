import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { request } from "@/api";
import { suiteLighting } from "../../../../suite-lighting.js";
import { createModelResources, embeddedResourceUrl, modelFetchRequest, validateEmbeddedGlb } from "./product-model-preview.helpers";
import { filmSlots, inspectPouch } from "./pouch-model";
import { pouchMaps, printFilm } from "./pouch-art.js";
import type { ProductModelAsset } from "@/types";

export type Artwork=Record<string,HTMLImageElement>;
export type Paint=(hex:string|undefined,images:Artwork,shared:boolean)=>void;

export async function preview(host: HTMLElement, model: Pick<ProductModelAsset,"url"|"schemaVersion"|"auto_material_indices">, signal: AbortSignal, indices?: number[]) {
  const dev = (import.meta as ImportMeta & {env:{DEV:boolean}}).env.DEV;
  const source = modelFetchRequest(model.url, location.href, dev);
  const [response,profile] = await Promise.all([
    fetch(source.url, {signal, credentials:source.credentials, redirect:"error"}),
    request<{current:object}>("/api/product/models/render-profile",{signal,cache:"no-store"}),
  ]);
  if (!response.ok) throw Error("读取泡袋模型失败");
  const bytes = await response.arrayBuffer();
  const doc=validateEmbeddedGlb(bytes) as Parameters<typeof inspectPouch>[0];
  const regions=inspectPouch(doc);
  const v3=model.schemaVersion===3;
  const slots=indices??model.auto_material_indices??filmSlots;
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
    if (!(obj instanceof THREE.Mesh)) return;
    for (const mat of [obj.material].flat()) {
      const index = gltf.parser.associations.get(mat)?.materials;
      if (index!=null && (slots.includes(index)||regions.some(r=>r.materialIndex===index)))
        film.set(mat,{index,color:mat.color.clone(),map:mat.map,vertexColors:mat.vertexColors});
    }
  });
  if (slots.some(i=>![...film.values()].some(m=>m.index===i))) {resources.dispose();throw Error("未找到完整的外膜材质");}
  const renderer = new THREE.WebGLRenderer({alpha:true, antialias:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const lighting=suiteLighting(scene,renderer);
  const modelYawRad = v3 ? Math.PI : 0;
  if (modelYawRad) root.rotateY(modelYawRad);
  const bounds = new THREE.Box3().setFromObject(root);
  root.position.sub(bounds.getCenter(new THREE.Vector3()));
  scene.add(root);
  const span=bounds.getSize(new THREE.Vector3()).length();
  const camera = new THREE.PerspectiveCamera(29, 1, span/100, span*20);
  camera.position.set(-.4,.2,v3?1:-1).normalize().multiplyScalar(span*2.2);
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
    renderer.domElement.remove();
  }, {once:true});
  lighting.apply({ ...profile.current, modelYawRad });
  observer.observe(host);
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
      maps[id.toLowerCase()]=texture;
    }
    const prints=pouchMaps(regions,maps,shared);
    film.forEach(({index,color,map,vertexColors},mat)=>{
      const print=prints.get(index);
      if(print)printFilm(mat,print);
      else {
        mat.map=map;mat.vertexColors=vertexColors;
        mat.color.set(hex&&slots.includes(index)?hex:color);
        mat.needsUpdate=true;
      }
    });
    draw();
  };
}
