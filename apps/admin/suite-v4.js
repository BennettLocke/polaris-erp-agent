import * as T from 'three';
import { anchors, overlay, poseFraction, isPrintedFace } from '../shared/packaging-v4.js';
import { suiteMaterial } from './suite-art.js';
import { printLayers, withArtwork } from './suite-scene.js';

// Resolve the signed artwork URLs by exact regionKey, sharing texture loads per print sheet.
export async function loadV4Maps(item, load) {
  const requests = new Map(), maps = Object.create(null);
  await Promise.all(item.modelLayout.surfaces.map(async surface => {
    const key = surface.regionKey;
    if (item.compositePreviews?.includes(key)) return;
    if (!isPrintedFace(item, surface) || !Object.hasOwn(item.face_urls ?? {}, key) || !item.face_urls[key]) return;
    const sheet = item.faceSheets?.[key] ?? key;
    if (!requests.has(sheet)) requests.set(sheet, load(item.face_urls[key]));
    maps[key] = await requests.get(sheet);
  }));
  return maps;
}

export async function pinnedGlb(loader, item) {
  const response = await fetch(item.glb_url, { credentials: 'omit' });
  if (!response.ok || !item.modelSha256) throw Error('模型已失效');
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(hash, v => v.toString(16).padStart(2, '0')).join('') !== item.modelSha256)
    throw Error('归档模型不匹配');
  return loader.parseAsync(bytes, '');
}

function clipMask(area) {
  const {widthMm:w, heightMm:h} = area;
  const canvas = document.createElement('canvas');
  const scale = 2048 / Math.max(w,h);
  canvas.width = Math.ceil(w*scale);
  canvas.height = Math.ceil(h*scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(canvas.width/w,canvas.height/h);
  ctx.fillStyle = 'white';
  for (const ring of [area.outline, ...area.holes]) {
    ring.forEach(([x,y],i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
    ctx.closePath();
  }
  ctx.fill('evenodd');
  const mask = new T.CanvasTexture(canvas);
  mask.flipY = false;
  return mask;
}

export function applyV4(root, parser, item, maps, layers) {
  if (parser.json.asset.extras?.schemaVersion !== 4) throw Error('模型版本不匹配');
  const {result} = anchors(root, parser, item.modelLayout.surfaces);
  root.traverseVisible(mesh => {
    if (!mesh.isMesh) return;
    const paint = material => suiteMaterial(material, mesh.name, parser, item, false);
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(paint) : paint(mesh.material);
  });
  for (const [key, {area,meshes}] of result) {
    // A full preview must never be stretched onto the moving lid if a layer failed.
    const map = maps[key] ?? layers[key]?.art;
    if (!map || !isPrintedFace(item, area)) continue;
    maps[key] = map;
    map.channel = 0;
    map.flipY = false;
    const physical = item.designAreas.find(a => a.regionKey === key);
    const clipped = JSON.stringify([area.outline,area.holes]) !== JSON.stringify([physical.outline,physical.holes]);
    const mask = clipped ? clipMask(area) : null;
    const proof = withArtwork(layers[key], map);
    for (const source of meshes) {
      let material = source.parent.material.clone();
      if (proof?.art) material = printLayers(material, proof);
      else {
        material.map = map;
        material.color.set(0xffffff);
        material.vertexColors = false;
        material.transparent = true;
      }
      if (mask) { material.alphaMap = mask; material.alphaTest = .5; }
      overlay(T.Mesh, source, material);
    }
  }
  return result;
}

export function faceSelector(entries, maps, item, animation, onView) {
  const select = document.createElement('select');
  select.setAttribute('aria-label','查看印刷面');
  select.add(new Option('查看印刷面', ''));
  for (const [key, {area}] of entries) if (maps[key]) select.add(new Option(area.label, key));
  select.onchange = () => {
    const entry = entries.get(select.value);
    if (!entry) return;
    const {area,part} = entry;
    if (animation) animation.seek(animation.duration * poseFraction(area.pose, item));
    part.updateWorldMatrix(true,false);
    onView(area.normalLocal ? new T.Vector3(...area.normalLocal).transformDirection(part.matrixWorld).toArray()
      : new T.Box3().setFromObject(part).getCenter(new T.Vector3()).normalize().toArray());
  };
  return select;
}
