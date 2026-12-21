import {registerDesignManifest} from "./guide-axes.js";
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createEnvironments } from './environments.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { createIcons, Smartphone, Undo2, Redo2, Folders, Orbit, Clapperboard, Plus, Copy, Trash2, Crosshair, Camera, Play, Focus, Box, FolderOpen, RotateCcw, Rotate3d, Grid2x2, Maximize, Minimize, LoaderCircle, PackageOpen, Package, ArrowUpRight, SlidersHorizontal, Sun, Palette, X, Save, Upload, Download } from 'lucide';
import { validateGlb } from './viewer-math.js';
import { createBoxAnimation } from './box-animation.js';
import { DEFAULT_STUDIO } from './studio-profile.js';
import { createCameraRig } from './camera.js';
import { createRig } from './rig.js';
import { bindPanels } from './panels.js';
import { createLibrary } from './library.js';
import { createMaterialColors, MATERIAL_PALETTE } from './material-colors.js';
import './style.css';
import { Stamp, Type, ImagePlus, Image as Picture, Eye, EyeOff, ArrowUp, ArrowDown, Scan, Crop, ShoppingBag } from 'lucide';
import { measureClosedBox } from './paper-bag.js';
import { bindBagPanel } from './bag-panel.js';
import { createArtwork } from './artwork.js';
import './artwork.css';
import { connectProof, initProof } from './proof.js';
import { proofSource, studioModels } from './proof-library.js';
import { bindFaces } from './mapped-faces.js';
import { proofFaces, isolateInsert } from './proof-material.js';
import { namedRegions } from './design-region.js';
const proofMode = new URLSearchParams(location.search).get('panel')==='proof';
let disconnectProof;
let proofModel;

const $ = (id) => document.getElementById(id);
const icons = { Smartphone, Undo2, Redo2, Folders, Orbit, Clapperboard, Plus, Copy, Trash2, Crosshair, Camera, Play, Focus, Box, FolderOpen, RotateCcw, Rotate3d, Grid2x2, Maximize, Minimize, LoaderCircle, PackageOpen, Package, ArrowUpRight, SlidersHorizontal, Sun, Palette, X, Save, Upload, Download };
Object.assign(icons,{ Stamp, Type, ImagePlus, Image:Picture, Eye, EyeOff, ArrowUp, ArrowDown, Scan, Crop, ShoppingBag });
const updateIcons = () => createIcons({ icons });
updateIcons();

const viewer = $('viewer');
if(proofMode) initProof(updateIcons);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#edf0f2');
const camera = new THREE.PerspectiveCamera(40, 1, .01, 200);
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
} catch {
  $('status').hidden = true;
  $('error-message').textContent = '浏览器无法启用 3D 渲染，请开启硬件加速后重新打开网页。';
  $('error').hidden = false;
  throw new Error('WebGL initialization failed');
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 3));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = .85;
renderer.shadowMap.enabled = false;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.domElement.setAttribute('aria-label', '3D 模型');
renderer.domElement.setAttribute('tabindex', '0');
$('canvas-container').appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = .09;
controls.screenSpacePanning = true;

const environments = createEnvironments(renderer);

const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.ShadowMaterial({ opacity: .14 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);
const grid = new THREE.GridHelper(16, 32, 0xb8c4ca, 0xd1dadd);
grid.material.transparent = true;
grid.material.opacity = .45;
grid.visible = false;
scene.add(grid);

const manager = new THREE.LoadingManager();
manager.setURLModifier((url) => {
  if (/^(data:|blob:)/.test(url)) return url;
  if (new URL(url, location.href).origin !== location.origin) throw new Error('模型含外部资源，请导出贴图内嵌的 GLB 文件。');
  return url;
});
const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
let model = null;
let boxAnimation = null;
let materialColors = null;
let modelRadius = 2;
let loadVersion = 0;
let activeDownload = null;
let dragDepth = 0;

function disposeModel(root, borrowed) {
  const textures = new Set();
  const materials = new Set();
  const geometries = new Set();
  const skeletons = new Set();
  root.traverse((node) => {
    if (node.geometry) geometries.add(node.geometry);
    if (node.skeleton) skeletons.add(node.skeleton);
    for (const material of [node.material].flat().filter(Boolean)) {
      materials.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
    }
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
  skeletons.forEach((skeleton) => skeleton.dispose());
  const bitmaps = new Set();
  textures.forEach((texture) => {
    if (borrowed?.has(texture)) return;
    const image = texture.source?.data;
    if (image && typeof image.close === 'function') bitmaps.add(image);
    texture.dispose();
  });
  bitmaps.forEach((bitmap) => bitmap.close());
}

const cameraRig = createCameraRig(camera, controls, renderer, $('canvas-container'));
const bagPanel = !proofMode && bindBagPanel({
  scene, cameraRig, shot, profile: () => profile, disposeModel,
  onLayout(bounds) {
    ground.position.y = bounds.min.y - .025;
    grid.position.y = ground.position.y + .005;
    $('animation-controls').hidden = !boxAnimation || bagPanel.onlyBag;
    cameraRig.resize();
  },
});
const rig = createRig(scene,renderer,ground,environments);
let profile = structuredClone(DEFAULT_STUDIO);
let isolated = -1;
let delayTimer;
let artView;
const past = [], future = [];
let lastEdit = null;
let panels, library;
function cancelDemo() { clearTimeout(delayTimer); }
function replay() {
  cancelDemo();
  if (!boxAnimation) return;
  boxAnimation.seek(boxAnimation.getState().duration);
  updateAnimationControls();
  delayTimer = setTimeout(() => {
    boxAnimation?.toggle();
    updateAnimationControls();
  }, profile.motion.delay * 1000);
}
function shot() { return model ? cameraRig.snapshot(profile.view.front) : profile.view; }
function aim(view) {
  artView = null;
  if (profile.motion.spin) patch({motion:{...profile.motion,spin:false}});
  cameraRig.setView({...profile.view,...view, front:profile.view.front});
  panels.cameraUI();
}
function updateLightPositions() {
  if (model) rig.orient(THREE.MathUtils.radToDeg(controls.getAzimuthalAngle()),
    90 - THREE.MathUtils.radToDeg(controls.getPolarAngle()));
}
function draw() {
  rig.apply(profile,isolated);
  updateLightPositions();
  $('stage').style.background = profile.background;
  viewer.dataset.theme = scene.background.getHSL({}).l < .45 ? 'dark' : 'light';
  viewer.dataset.background = profile.background;
  controls.autoRotate = profile.motion.spin && !artView;
  controls.autoRotateSpeed = (profile.motion.reverse ? -1 : 1) * profile.motion.speed / 6;
  panels.refresh(profile);
}
function restore(next, record = true, compare = false, partial = false) {
  if (!partial) panels.clearSolo();
  if (record) {
    library.endCompare();
    const key = document.activeElement;
    const now = performance.now();
    if (!lastEdit || lastEdit.key !== key || now - lastEdit.time > 450) past.push(profile);
    lastEdit = key?.matches('input[type=range],input[type=color]') ? {key,time:now} : null;
    if (past.length > 80) past.shift();
    future.length = 0;
  }
  const previous = profile;
  profile = next;
  if (!compare) {
    if (previous.motion.spin !== next.motion.spin) artView = null;
    if (model && (!partial || (previous.view !== next.view && previous.view.locked === next.view.locked))) {
      artView = null;
      cameraRig.setView(next.view);
    }
    if (next.motion.autoOpen && (!previous.motion.autoOpen || previous.motion.delay !== next.motion.delay)) replay();
    if (!next.motion.autoOpen && previous.motion.autoOpen) cancelDemo();
  }
  draw();
  if (record) library.changed();
  $('undo').disabled = !past.length;
  $('redo').disabled = !future.length;
}
function patch(changes) {
  library.endCompare();
  const next = {...profile,...changes};
  restore(next,true,false,true);
}
function history(from,to) {
  if (!from.length) return;
  library.endCompare();
  lastEdit = null;
  to.push(profile);
  const next = from.pop();
  panels.clearSolo();
  restore(next,false,false,profile.view === next.view);
  library.changed();
}
$('undo').disabled = $('redo').disabled = true;
$('undo').onclick = () => history(past,future);
$('redo').onclick = () => history(future,past);
$('phone').onclick = () => {
  const phone = $('stage').classList.toggle('phone');
  $('phone').setAttribute('aria-pressed',String(phone));
  cameraRig.resize();
};
controls.addEventListener('change', () => {
  updateLightPositions();
  panels?.cameraUI();
});
controls.addEventListener('start', () => {
  artView = null;
  cancelDemo();
  if (profile.motion.spin) patch({motion:{...profile.motion,spin:false}});
});
function frameArtwork(openness) {
  if (!artView) return;
  if(artView.edit){
    const {part,height,width}=artView.edit;
    const span=Math.max(width/camera.aspect,height)*part.getWorldScale(new THREE.Vector3()).x;
    const zoom=THREE.MathUtils.clamp(controls.getDistance()*shot().zoom*1.75*Math.tan(THREE.MathUtils.degToRad(camera.fov/2))/span,1,7);
    cameraRig.setView({front:180,yaw:0,pitch:89.99,offset:artView.offset,zoom});
    return;
  }
  if(artView.inner && openness>.999){
    const {part,center,height,width}=artView.inner;
    const offset=part.localToWorld(center.clone()).divideScalar(modelRadius).toArray();
    const scale=part.getWorldScale(new THREE.Vector3()).x;
    const span=Math.max(width/camera.aspect,height)*scale;
    const zoom=THREE.MathUtils.clamp(controls.getDistance()*shot().zoom*1.42*Math.tan(THREE.MathUtils.degToRad(camera.fov/2))/span,1,7);
    cameraRig.setView({front:180,yaw:0,pitch:78,offset,zoom});
    return;
  }
  const {offset,yaw,pitch,zoom} = artView;
  if(artView.mapped){
    cameraRig.setView({front:180,yaw,pitch,zoom:1,offset:[0,0,0]});
    return;
  }
  const t = Math.sin(openness*Math.PI/2);
  const fitZoom=proofMode ? THREE.MathUtils.mapLinear(THREE.MathUtils.clamp(camera.aspect,.85,1.8),.85,1.8,1.12,1.49) : zoom;
  cameraRig.setView({front:180,yaw,pitch:THREE.MathUtils.lerp(pitch,27,t),
    zoom:THREE.MathUtils.lerp(fitZoom,proofMode?1.04:1.13,t),offset:offset.map(v=>v*(1-t))});
}
const artwork = createArtwork({renderer,camera,icons:updateIcons,focus(face,square) {
  cameraRig.setPrinting(true);
  cancelDemo();
  artView = null;
  if (boxAnimation) {
    boxAnimation.seek(face.open ? 0 : boxAnimation.getState().duration);
    updateAnimationControls();
  }
  const center = face.part.localToWorld(face.center.clone());
  const offset = center.divideScalar(modelRadius).toArray();
  // Aim the editing camera only. Never change the default view or saved motion.
  controls.autoRotate = false;
  artView = {yaw:face.yaw,pitch:face.pitch,offset,zoom:face.id==='lid'?1.29:1.45};
  if (face.open) Object.assign(artView,{offset:[0,-.27,0],pitch:36,zoom:1.27});
  frameArtwork(face.open);
  if (square) {
    const normal = face.z.clone().transformDirection(face.part.matrixWorld);
    const pitch = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(normal.y,-1,1)));
    const yaw = pitch>89.99 ? 0 : THREE.MathUtils.radToDeg(Math.atan2(normal.x,normal.z))-180;
    const scale = face.part.getWorldScale(new THREE.Vector3());
    const span = Math.max(face.width*scale.x/camera.aspect,face.height*scale.y);
    const distance = span/(1.8*Math.tan(THREE.MathUtils.degToRad(camera.fov/2)));
    const zoom = controls.getDistance()*shot().zoom/distance;
    cameraRig.setView({front:180,yaw,pitch,zoom,offset});
  }
  $('rotate').setAttribute('aria-pressed','false');
  panels.cameraUI();
}});
panels = bindPanels({get:()=>profile,angles:rig.angles,patch,shot,aim,solo:i=>{isolated=i;},draw,icons:updateIcons,replay,
  onPanel:key=>{
    if (key === 'bag') artView = null;
    if (bagPanel) bagPanel.enter(key);
    artwork.enter(key==='art');
    if (key!=='art' && artView) {
      controls.autoRotate = profile.motion.spin;
      $('rotate').setAttribute('aria-pressed',String(profile.motion.spin));
      if (controls.autoRotate) artView = null;
    }
  }});
library = createLibrary(()=>profile,restore);
draw();

function showStatus(message) {
  $('error').hidden = true;
  $('status').querySelector('span').textContent = message;
  $('status').hidden = false;
  viewer.dataset.state = 'loading';
}

function showError(error, version) {
  if (version !== loadVersion) return;
  $('status').hidden = true;
  $('error-message').textContent = error instanceof Error ? `无法读取模型：${error.message}` : '模型读取失败，请检查文件是否完整。';
  $('error').hidden = false;
  viewer.dataset.state = model ? 'ready' : 'error';
}

async function loadModel(buffer, filename, version, defaultPose = 'closed', legacyFront = false) {
  validateGlb(buffer);
  showStatus('正在读取材质与贴图…');
  const gltf = registerDesignManifest(await loader.parseAsync(buffer, ''));
  if (version !== loadVersion) { disposeModel(gltf.scene); return; }
  const nextAnimation = createBoxAnimation(gltf.scene, gltf.animations);
  let faces;
  try {
    if(proofMode) faces=proofModel.site?.mode==='mapped'?bindFaces(gltf.scene,proofModel.regions):proofFaces(gltf.scene,proofModel.id!=='xiyue');
    else namedRegions(gltf.scene);
  } catch(error){nextAnimation?.dispose();disposeModel(gltf.scene);throw error;}
  const closed = measureClosedBox(gltf.scene);
  const originalBounds = new THREE.Box3();
  if (nextAnimation) {
    const { duration } = nextAnimation.getState();
    const samples = Math.min(120, Math.max(24, Math.ceil(duration * 24)));
    // Include every component's motion in framing, not just the closed pose.
    for (let frame = 0; frame <= samples; frame++) {
      nextAnimation.sample(duration * frame / samples);
      originalBounds.union(new THREE.Box3().setFromObject(gltf.scene, true));
    }
    nextAnimation.seek(defaultPose === 'open' ? 0 : duration);
  } else {
    originalBounds.setFromObject(gltf.scene, true);
  }
  const size = originalBounds.getSize(new THREE.Vector3());
  const largest = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(largest) || largest <= 0) {
    nextAnimation?.dispose();
    disposeModel(gltf.scene);
    throw new Error('模型没有可显示的几何体。');
  }
  const center = originalBounds.getCenter(new THREE.Vector3());
  const pivot = new THREE.Group();
  pivot.position.copy(center).negate();
  pivot.add(gltf.scene);
  const nextModel = new THREE.Group();
  nextModel.add(pivot);
  // Only the bundled Huanxi sample faces +Z. Rotate its display group, not its tracks.
  if (legacyFront) nextModel.rotation.y = Math.PI;
  nextModel.scale.setScalar(4 / largest);
  let meshes = 0;
  let triangles = 0;
  const materials = new Set();
  nextModel.traverse((node) => {
    if (!node.isMesh || !node.visible) return;
    meshes++;
    node.castShadow = true;
    node.receiveShadow = false;
    triangles += Math.floor((node.geometry.index?.count ?? node.geometry.attributes.position?.count ?? 0) / 3);
    [node.material].flat().filter(Boolean).forEach((material) => materials.add(material));
  });
  cancelDemo();
  const view = model && profile.view.locked ? {...profile.view,...(bagPanel.originalView ?? shot())} : profile.view;
  const previous = model;
  artView = null;
  cameraRig.setPrinting(false);
  boxAnimation?.dispose();
  boxAnimation = nextAnimation;
  scene.add(nextModel);
  model = nextModel;
  materialColors = createMaterialColors(nextModel);
  updateMaterialOptions();
  if (previous) scene.remove(previous);
  const bounds = originalBounds.clone();
  bounds.min.sub(center).multiplyScalar(4 / largest);
  bounds.max.sub(center).multiplyScalar(4 / largest);
  modelRadius = bounds.getBoundingSphere(new THREE.Sphere()).radius;
  ground.position.y = bounds.min.y - .025;
  grid.position.y = ground.position.y + .005;
  cameraRig.setView(view,modelRadius,bounds);
  $('replay').disabled = !boxAnimation;
  if (profile.motion.autoOpen) replay();
  panels.cameraUI();
  $('filename').textContent = filename;
  $('filename').title = filename;
  document.title = `模型预览 · ${filename}`;
  $('model-name').textContent = filename.replace(/\.glb$/i, '');
  $('model-stats').textContent = `${meshes} 个部件 · ${boxAnimation ? `${boxAnimation.getState().clipCount} 段动画` : `${triangles.toLocaleString('zh-CN')} 个三角面`}`;
  $('model-size').textContent = `${(buffer.byteLength / 1024 / 1024).toFixed(2)} MB`;
  $('reset').disabled = false;
  $('rotate').disabled = false;
  $('status').hidden = true;
  viewer.dataset.state = 'ready';
  viewer.dataset.meshes = String(meshes);
  viewer.dataset.materials = String(materials.size);
  updateAnimationControls();
  cameraRig.resize();
  if (proofMode) {
    cancelDemo();
    profile={...profile,motion:{...profile.motion,spin:false,autoOpen:false}};
    controls.autoRotate=false;
    cameraRig.setPrinting(true);
    panels.open('');
    let restoreInsert;
    const bagContext={closed,model,scene,cameraRig,bounds,disposeModel,
      setGround(box){ground.position.y=box.min.y-.025;grid.position.y=ground.position.y+.005;},
      prepare(){
        restoreInsert?.();restoreInsert=null;
        artView=null;controls.autoRotate=false;profile.motion.spin=false;
        $('rotate').setAttribute('aria-pressed','false');
        updateAnimationControls();
      },
      restore(){
        model.visible=true;
        model.position.set(0,0,0);
        this.setGround(bounds);
        cameraRig.setView(profile.view,modelRadius,bounds,null);
      }};
    disconnectProof=connectProof({model,parser:gltf.parser,source:proofModel,faces,bagContext,focus(face,side,keepPose,editing){
      restoreInsert?.();restoreInsert=null;
      artView=null;
      profile.motion.spin=false;
      controls.autoRotate=false;
      $('rotate').setAttribute('aria-pressed','false');
      const mapped=proofModel.site?.mode==='mapped';
      const back=!mapped&&side==='back', inner=mapped?face.region.pose==='open':side.startsWith('inner');
      const pose=boxAnimation?.getState();
      if(keepPose) boxAnimation?.sample(pose.duration);
      else boxAnimation?.seek(inner?0:pose.duration);
      model.rotation.set(back?Math.PI:0,0,0);
      if(inner && !mapped){
        model.updateMatrixWorld(true);
        const normal=face.z.clone().transformDirection(face.part.matrixWorld);
        if(normal.y<.99)restoreInsert=isolateInsert(model,face);
      }
      if(mapped){
        model.updateMatrixWorld(true);
        const normal=face.z.clone().transformDirection(face.part.matrixWorld);
        const right=face.x.clone().transformDirection(face.part.matrixWorld);
        const up=new THREE.Vector3().crossVectors(normal,right);
        const basis=new THREE.Matrix4().makeBasis(right,up,normal);
        const flat=new THREE.Matrix4().makeBasis(new THREE.Vector3(-1,0,0),new THREE.Vector3(0,0,1),new THREE.Vector3(0,1,0));
        model.setRotationFromMatrix(flat.multiply(basis.invert()));
      }
      model.updateMatrixWorld(true);
      const offset=face.part.localToWorld(face.center.clone()).divideScalar(modelRadius).toArray();
      if(keepPose) boxAnimation?.sample(pose.time);
      updateAnimationControls();
      const angles=proofModel.site ? profile.view : {yaw:-16,pitch:55};
      artView={mapped,yaw:angles.yaw,pitch:angles.pitch,offset,inner:inner?face:null,edit:editing?face:null};
      frameArtwork(keepPose ? pose?.openness??0 : inner?1:0);
    }});
    cameraRig.resize();
    const fitObserver=new ResizeObserver(()=>frameArtwork(boxAnimation?.getState().openness??(artView?.inner?1:0)));
    fitObserver.observe($('canvas-container'));
    window.addEventListener('pagehide',()=>fitObserver.disconnect(),{once:true});
    return;
  }
  const hasArt = artwork.attach(model,filename+':'+buffer.byteLength);
  const directBag = version === 1 && new URLSearchParams(location.search).get('panel') === 'bag';
  bagPanel.attach({ model, closed, bounds, radius: modelRadius, fitBox: directBag || bagPanel.active });
  if (previous) disposeModel(previous);
  if (directBag) panels.open('bag');
  if (version===1 && hasArt && new URLSearchParams(location.search).get('panel')==='art') panels.open('art');
  if (!hasArt && !$('art-panel').hidden) panels.open('');
}

function updateAnimationControls() {
  $('animation-controls').hidden = !boxAnimation || !!bagPanel.onlyBag;
  viewer.dataset.animationCount = String(boxAnimation?.getState().clipCount || 0);
  if (!boxAnimation) { delete viewer.dataset.pose; delete viewer.dataset.animationTime; return; }
  const state = boxAnimation.getState();
  frameArtwork(state.openness);
  viewer.dataset.pose = state.pose;
  viewer.dataset.animationTime = state.time.toFixed(4);
  $('animation-status').textContent = { open: '已打开', closed: '已合上', opening: '正在打开', closing: '正在合上', paused: '已暂停' }[state.pose];
  $('animation-duration').textContent = `${state.duration.toFixed(2)} s`;
  const label = state.nextAction === 'open' ? '打开礼盒' : '合上礼盒';
  if ($('box-toggle-label').textContent !== label) {
    $('box-toggle-label').textContent = label;
    $('box-toggle').setAttribute('aria-label', label);
    $('box-toggle').querySelector('svg:first-child').replaceWith(document.createElement('i'));
    $('box-toggle').querySelector('i').setAttribute('data-lucide', state.nextAction === 'open' ? 'package-open' : 'package');
    updateIcons();
  }
  $('box-toggle').setAttribute('aria-pressed', String(state.openness > .5));
  $('animation-controls').dataset.moving = String(state.moving);
  $('openness').value = String(state.openness * 100);
  $('openness').style.setProperty('--progress', `${state.openness * 100}%`);
  $('openness-value').textContent = `${Math.round(state.openness * 100)}%`;
}

async function openFile(file) {
  if (!file) return;
  const version = ++loadVersion;
  activeDownload?.abort();
  showStatus('正在打开模型…');
  try {
    if (!/\.glb$/i.test(file.name)) throw new Error('请选择 .glb 格式的模型。');
    const buffer = await file.arrayBuffer();
    if (version !== loadVersion) return;
    await loadModel(buffer, file.name, version);
    if (version === loadVersion) $('model-select').value = 'custom';
  } catch (error) { showError(error, version); }
}

const builtInModels = {
  xiyue: { url: '/models/xiyue-half.glb', name: '喜悦半斤材质.glb', pose: 'open' },
  huanxi: { url: '/models/huanxi-current.glb', name: '【欢喜】一两.glb', pose: 'open', legacyFront: true },
  sample: { url: '/models/test.glb', name: '测试.glb', pose: 'closed' },
  'multi-uv': { url: '/models/multi-uv-sample.glb', name: '多 UV 对照样本.glb', pose: 'open' },
};
async function openDefault(key = 'xiyue') {
  let source = builtInModels[key];
  if (!source) return;
  $('model-select').value = key;
  const version = ++loadVersion;
  activeDownload?.abort();
  activeDownload = new AbortController();
  showStatus('正在加载模型…');
  try {
    if(proofMode){
      proofModel=await proofSource();
      if(proofModel.site){
        const response=await fetch('/__proof/render/'+proofModel.id,{cache:'no-store'});
        if(!response.ok) throw Error('网站渲染方案不可用，请重新选盒');
        const settings=await response.json();
        profile={...DEFAULT_STUDIO,...settings,view:{...DEFAULT_STUDIO.view,...settings.view},
          lights:settings.lights.map((light,i)=>({...light,name:'网站灯光 '+(i+1),enabled:true})),
          motion:{...DEFAULT_STUDIO.motion,autoOpen:false,spin:false}};
        draw();
      }
      source={...proofModel,pose:'closed'};
    }
    const response = await fetch(source.url, { signal: activeDownload.signal });
    if (!response.ok) throw new Error(`读取文件失败（${response.status}）。`);
    const total = Number(response.headers.get('Content-Length'));
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      if (version !== loadVersion) { await reader.cancel(); return; }
      showStatus(total > 0 ? `正在加载模型 ${Math.min(100, Math.round(loaded / total * 100))}%` : `已读取 ${(loaded / 1024 / 1024).toFixed(1)} MB`);
    }
    const bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    if (version === loadVersion) await loadModel(bytes.buffer, source.name, version, source.pose, source.legacyFront);
  } catch (error) { if (error.name !== 'AbortError') showError(error, version); }
}

$('open').addEventListener('click', () => $('file').click());
$('model-select').addEventListener('change', () => { void openDefault($('model-select').value); });
$('file').addEventListener('change', async () => { const file = $('file').files[0]; $('file').value = ''; await openFile(file); });
$('dismiss-error').addEventListener('click', () => { $('error').hidden = true; });
$('reset').addEventListener('click', () => {
  artView = null;
  if (bagPanel.active) bagPanel.resetView();
  else cameraRig.setView(profile.view);
});
$('grid').addEventListener('click', () => {
  grid.visible = !grid.visible;
  $('grid').setAttribute('aria-pressed', String(grid.visible));
});
$('box-toggle').addEventListener('click', () => {
  cancelDemo();
  boxAnimation?.toggle();
  updateAnimationControls();
});
$('openness').addEventListener('input', () => {
  if (!boxAnimation) return;
  cancelDemo();
  boxAnimation.seek(boxAnimation.getState().duration * (1 - Number($('openness').value) / 100));
  updateAnimationControls();
});

function updateMaterialOptions() {
  const entries = materialColors.list();
  const options = entries.map((entry) => new Option(entry.name, entry.id));
  if (entries.length > 1) options.push(new Option('全部材质', 'all'));
  $('material-target').replaceChildren(...options);
  $('colors-toggle').disabled = entries.length === 0;

  updateMaterialControls();
}

function updateMaterialControls() {
  if (bagPanel) bagPanel.repaint();
  const entries = materialColors?.list() || [];
  const selected = entries.filter((entry) => $('material-target').value === 'all' || entry.id === $('material-target').value);
  const first = selected[0];
  const mixed = selected.some((entry) => entry.color !== first.color);
  $('material-color').disabled = !first;
  $('material-hex').disabled = !first;
  $('material-color').value = first?.color || '#ffffff';
  $('material-hex').value = mixed ? '' : first?.color.toUpperCase() || '';
  $('material-hex').placeholder = mixed ? '多种颜色' : '#FFFFFF';
  $('material-hex').removeAttribute('aria-invalid');
  $('material-color-error').hidden = true;
  $('material-info').textContent = selected.length > 1 ? `${selected.length} 种材质` : first ? `${first.meshCount} 个部件${first.hasColorMap ? ' · 含底色贴图' : ''}` : '';
  const modified = entries.filter((entry) => entry.modified).length;
  $('material-color-state').textContent = modified ? `已调整 ${modified} 种材质` : '原始颜色';
  $('material-reset').disabled = !selected.some((entry) => entry.modified);
  $('materials-reset-all').disabled = !modified;
  document.querySelectorAll('.material-swatch').forEach((button) => button.setAttribute('aria-pressed', String(!mixed && button.dataset.materialColor === first?.color)));
}

function setMaterialColor(color) {
  if (!materialColors?.set($('material-target').value, color)) return false;
  updateMaterialControls();
  return true;
}

for (const { name, color } of MATERIAL_PALETTE) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'material-swatch';
  button.dataset.materialColor = color;
  button.style.setProperty('--swatch', color);
  button.setAttribute('aria-label', `${name}材质`);
  button.setAttribute('aria-pressed', 'false');
  button.title = `${name} ${color.toUpperCase()}`;
  button.addEventListener('click', () => setMaterialColor(color));
  $('material-palette').appendChild(button);
}

$('material-target').addEventListener('change', updateMaterialControls);
$('material-color').addEventListener('input', () => setMaterialColor($('material-color').value));
$('material-hex').addEventListener('input', () => {
  const value = $('material-hex').value;
  if (/^#[\da-f]{6}$/i.test(value)) setMaterialColor(value);
  else {
    $('material-hex').setAttribute('aria-invalid', 'true');
    $('material-color-error').hidden = false;
  }
});
$('material-hex').addEventListener('blur', updateMaterialControls);
$('material-hex').addEventListener('keydown', (event) => { if (event.key === 'Enter') $('material-hex').blur(); });
$('material-reset').addEventListener('click', () => { materialColors?.reset($('material-target').value); updateMaterialControls(); });
$('materials-reset-all').addEventListener('click', () => { materialColors?.reset('all'); updateMaterialControls(); });

$('fullscreen').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await viewer.requestFullscreen();
  } catch { showError(new Error('当前浏览器不支持全屏。'), loadVersion); }
});
document.addEventListener('fullscreenchange', () => {
  const full = Boolean(document.fullscreenElement);
  $('fullscreen').innerHTML = `<i data-lucide="${full ? 'minimize' : 'maximize'}"></i>`;
  $('fullscreen').setAttribute('aria-label', full ? '退出全屏' : '全屏');
  $('fullscreen').title = full ? '退出全屏' : '全屏';
  updateIcons();
  cameraRig.resize();
});

for (const name of ['dragenter', 'dragover', 'dragleave', 'drop']) {
  window.addEventListener(name, (event) => {
    event.preventDefault();
    if(proofMode) return;
    if (name === 'dragenter') dragDepth++;
    if (name === 'dragleave') dragDepth = Math.max(0, dragDepth - 1);
    if (name === 'drop') {
      dragDepth = 0;
      const files = [...event.dataTransfer.files];
      if (files.length > 1) showError(new Error('请一次打开一个 GLB 模型。'), loadVersion);
      else void openFile(files[0]);
    }
    $('drop-overlay').hidden = dragDepth === 0;
  });
}
window.addEventListener('blur', () => { dragDepth = 0; $('drop-overlay').hidden = true; });
renderer.domElement.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  showError(new Error('3D 渲染已中断，请刷新网页。'), loadVersion);
});

let previousTime = 0, measuredAt = 0, frames = 0;
renderer.setAnimationLoop((time) => {
  const delta = previousTime ? Math.min((time - previousTime) / 1000, .1) : 0;
  previousTime = time;
  if (boxAnimation?.update(delta * profile.motion.rate)) updateAnimationControls();
  controls.update(delta);
  renderer.render(scene, camera);
  frames++;
  if (time - measuredAt >= 750) {
    const count = isolated >= 0 ? 1 : profile.lights.filter(l=>l.enabled).length;
    const {width,height} = renderer.domElement;
    $('performance').textContent = `${count} 灯   ·   ${width} × ${height}   ·   ${Math.round(frames*1000/(time-measuredAt))} FPS`;
    measuredAt = time;
    frames = 0;
  }
});
window.addEventListener('pagehide', () => {
  loadVersion++;
  activeDownload?.abort();
  renderer.setAnimationLoop(null);
  disconnectProof?.();
  if (bagPanel) bagPanel.dispose();
  artwork.dispose();
  controls.dispose();
  cameraRig.dispose();
  cancelDemo();
  boxAnimation?.dispose();
  if (model) disposeModel(model);
  ground.geometry.dispose();
  ground.material.dispose();
  grid.geometry.dispose();
  grid.material.dispose();
  rig.dispose();
  environments.dispose();
  renderer.dispose();
});

const requestedModel = new URLSearchParams(location.search).get('model');
const localModels=()=>studioModels($('model-select'),builtInModels);
if(!proofMode) window.addEventListener('focus',localModels);
void Promise.all([library.ready,!proofMode && localModels()]).then(() => {
  if (!loadVersion) void openDefault(!proofMode && Object.hasOwn(builtInModels, requestedModel) ? requestedModel : 'xiyue');
});
