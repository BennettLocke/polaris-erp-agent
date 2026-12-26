import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { createModelResources, embeddedResourceUrl, modelFetchRequest, validateEmbeddedGlb } from "./product-model-preview.helpers";
import { filmSlots, inspectPouch } from "./pouch-model";

export async function preview(host: HTMLElement, url: string, signal: AbortSignal) {
  const dev = (import.meta as ImportMeta & {env:{DEV:boolean}}).env.DEV;
  const request = modelFetchRequest(url, location.href, dev);
  const response = await fetch(request.url, {signal, credentials:request.credentials, redirect:"error"});
  if (!response.ok) throw Error("读取泡袋模型失败");
  const bytes = await response.arrayBuffer();
  inspectPouch(validateEmbeddedGlb(bytes) as Parameters<typeof inspectPouch>[0]);
  const manager = new THREE.LoadingManager().setURLModifier(embeddedResourceUrl);
  const gltf = await new GLTFLoader(manager).parseAsync(bytes, "");
  const root = gltf.scene;
  const film = new Map<THREE.MeshStandardMaterial, THREE.Color>();
  const resources = createModelResources();
  resources.track(root);
  if (signal.aborted) { resources.dispose(); return; }
  signal.addEventListener("abort", resources.dispose, {once:true});
  root.traverse(obj => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.userData.guideOnly) obj.visible = false;
    for (const mat of [obj.material].flat()) {
      const index = gltf.parser.associations.get(mat)?.materials;
      if (index != null && filmSlots.includes(index)) film.set(mat, mat.color.clone());
    }
  });
  if (film.size < filmSlots.length) throw Error("未找到完整的外膜材质");
  const renderer = new THREE.WebGLRenderer({alpha:true, antialias:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const bounds = new THREE.Box3().setFromObject(root);
  root.position.sub(bounds.getCenter(new THREE.Vector3()));
  const key = new THREE.DirectionalLight(0xfff9f2, 2.5);
  key.position.set(2, 3, -4);
  const rim = new THREE.DirectionalLight(0xe5efff, 2);
  rim.position.set(-2, 2, 2);
  scene.add(root, key, rim, new THREE.HemisphereLight(0xffffff, 0xd8e0ec, 1.9));
  const camera = new THREE.PerspectiveCamera(29, 1, 0.001, 10);
  camera.position.set(-0.105, 0.04, -0.32);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = false;
  controls.minDistance = 0.14;
  controls.maxDistance = 0.6;
  const draw = () => renderer.render(scene, camera);
  controls.addEventListener("change", draw);
  const observer = new ResizeObserver(() => {
    if (!host.clientWidth || !host.clientHeight) return;
    camera.aspect = host.clientWidth / host.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(host.clientWidth, host.clientHeight);
    draw();
  });
  observer.observe(host);
  signal.addEventListener("abort", () => {
    observer.disconnect();
    controls.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  }, {once:true});
  return (hex?:string) => {
    film.forEach((original, mat) => mat.color.set(hex || original));
    draw();
  };
}
