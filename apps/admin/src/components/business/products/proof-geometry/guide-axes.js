// Shared by the admin scanner and the design order viewer.
import { Triangle, Vector2, Vector3 } from 'three';
import { regionName } from './design-region.js';

import { anchors, motionClips } from '../../../../../../shared/packaging-v4.js';

const manifests = new WeakMap();
export function registerDesignManifest(gltf) {
  const {json, associations} = gltf.parser;
  const meta = json.asset?.extras;
  if (meta && (meta.designRegionVersion != null || meta.designAreas != null)) {
    const animated = new Set(json.animations?.flatMap(a=>a.channels.map(c=>c.target.node)));
    if (meta.schemaVersion === 4) {
      gltf.animations = motionClips(gltf.animations, meta);
      const {result} = anchors(gltf.scene, gltf.parser, meta.designAreas);
      manifests.set(gltf.scene, {meta, associations, animated, anchors: result});
    } else manifests.set(gltf.scene, {meta, associations, animated});
  }
  return gltf;
}

export function boxManifest(root) {
  const entry = manifests.get(root);
  if (entry?.meta.schemaVersion === 4) return entry;
  if (entry?.meta.schemaVersion === 3 && entry.meta.packageType === 'box') return entry;
}

export function manifestFor(root, count, issues) {
  const manifest = manifests.get(root);
  if (!manifest) return;
  const {meta} = manifest;
  if (meta.designRegionVersion != null && meta.designRegionVersion !== 2) throw Error('设计区域版本不支持');
  if (meta.designRegionVersion === 2 && (meta.frontAxis !== '-Z' || meta.insertCount !== count-2))
    throw Error('请核对调光版正向与小盒数量');
  if (!Array.isArray(meta.designAreas)) throw Error('缺少设计区域清单');
  if (meta.designAreas.length !== count) {
    if(!issues)throw Error('设计区域清单数量不一致');
    issues.push('设计区域清单数量不一致');
  }
  return manifest;
}

export function checkGuide(manifest, key, part, guide) {
  if (!manifest) return;
  const title = regionName(key);
  if (!guide) throw Error('缺少定位面，请检查编号');
  if (guide.parent !== part) throw Error('定位面须直接挂到对应实体');
  const node = manifest.associations.get(guide)?.nodes;
  const entry = manifest.meta.designAreas.find(a=>a?.name === title);
  const name = key === 'front' ? '顶盖' : key === 'back' ? '底盖' : '小盒子'+key.slice(5);
  if (node == null || entry?.node !== node || entry.part !== name || (part.userData.name??part.name) !== name ||
      guide.userData.part !== name || guide.userData.guideOnly !== true) throw Error('清单、定位面及实体绑定不一致');
  if (manifest.animated.has(node)) throw Error('定位面不能使用独立动画');
  return entry;
}

export function checkBoard(manifest, entry, key, guide, face) {
  if (!entry) return;
  const data = guide.userData;
  for (const spec of [data, entry]) {
    for (const [i,field] of ['width_mm','height_mm'].entries()) {
      if (!Number.isFinite(spec[field]) || Math.abs(spec[field]-face.region.board[i]) > .05)
        throw Error('声明画板与实测不符：'+field);
    }
  }
  if (manifest.meta.designRegionVersion !== 2) return;
  const matches = (a,v)=>Array.isArray(a) && a.length===3 && a.every(Number.isFinite)
    && new Vector3().fromArray(a).distanceTo(v) < .0001;
  if (entry.regionKey !== key || !entry.guideOnly || data.regionKey !== key ||
      !matches(data.normalLocal,face.z) || !matches(data.rightLocal,face.x))
    throw Error('区域键或声明的局部轴与实测不符');
}

// Resolve the printed face in the rigid part's coordinates. The world X
// axis may be parallel to the normal of an upright insert.
export function guideAxes(part, guide) {
  const transform = part.matrixWorld.clone().invert().multiply(guide.matrixWorld);
  const {index,attributes:{position,uv}} = guide.geometry;
  if (!uv || uv.count !== position.count) throw Error('缺少定位面 UV');
  const triangle = new Triangle();
  let normal, right;
  for (let i=0; i<(index?.count??position.count); i+=3) {
    const ids = [0,1,2].map(j=>index?index.getX(i+j):i+j);
    triangle.setFromAttributeAndIndices(position,...ids);
    const {a,b,c} = triangle;
    for (const v of [a,b,c]) v.applyMatrix4(transform);
    if (triangle.getArea()<1e-14) continue;
    const n = triangle.getNormal(new Vector3());
    const [s,t,u] = ids.map(j=>new Vector2().fromBufferAttribute(uv,j));
    t.sub(s);u.sub(s);
    const det = t.cross(u);
    if (!Number.isFinite(det) || Math.abs(det)<1e-12) throw Error('定位面 UV 退化');
    const x = b.sub(a).multiplyScalar(u.y).addScaledVector(c.sub(a),-t.y).multiplyScalar(1/det).normalize();
    normal ??= n;
    right ??= x;
    if (!(normal.dot(n)>.99999 && right.dot(x)>.9999)) throw Error('定位面绕序或 UV 横向不一致');
  }
  if (!normal) throw Error('定位面没有有效三角形');
  return {normal,right};
}
