import * as T from 'three';
import { bagDimensions, createPaperBag, defaultStrap } from './src/components/business/products/carry-bag/paper-bag.js';

// The closed lid and guide share world X/Z, but their UVs have different scales.
// Keep ink on its own channel and sample paper at the same points as the rim.
export function suiteArtworkMaterial(mesh, map, closed) {
  const paper = closed?.cover?.isMeshStandardMaterial ? closed.cover.clone() : new T.MeshStandardMaterial();
  const basis = closed?.basis?.uv;
  if (basis && mesh.geometry.attributes.uv) {
    const geometry = mesh.geometry.clone();
    const center = closed.bounds.getCenter(new T.Vector3());
    const point = new T.Vector3();
    const uv = new T.Vector2();
    const grain = [];
    for (let i = 0; i < geometry.attributes.position.count; i++) {
      mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld).sub(center);
      uv.copy(basis.center).addScaledVector(basis.right, point.x * 1000).addScaledVector(basis.up, -point.z * 1000);
      grain.push(uv.x, uv.y);
    }
    geometry.setAttribute('uv1', geometry.attributes.uv);
    geometry.setAttribute('uv', new T.Float32BufferAttribute(grain, 2));
    geometry.deleteAttribute('tangent');
    if (geometry.index && geometry.attributes.normal) geometry.computeTangents();
    mesh.geometry = geometry;
    map = map.clone();
    map.channel = 1;
  }
  paper.color.set(0xffffff);
  paper.map = map;
  paper.vertexColors = paper.wireframe = false;
  paper.transparent = true;
  paper.side = T.DoubleSide;
  paper.polygonOffset = true;
  paper.polygonOffsetFactor = paper.polygonOffsetUnits = -2;
  return paper;
}

export function createSuiteBag(item, closed, sweep, artwork) {
  const spec = item.bag ?? {};
  const dimensions = spec.dimensions ?? bagDimensions(closed.size);
  const strap = spec.strap ?? defaultStrap(dimensions);
  const { group, paper, color } = createPaperBag(dimensions, spec.extra, {
    source: closed, finish: spec.finish, strap,
  });
  color((spec.finish?.mode === 'custom' && spec.body) || item.base_color_hex || closed.cover?.color || 0xffffff,
    strap.color, strap.metal);
  // Replace only the panel's colour map. Keep the paper relief on UV0 and
  // composite transparent PNG ink over the body colour on the same surface.
  for (const [i, name] of ['正面设计区域', '背面设计区域'].entries()) {
    const material = i ? paper.clone() : paper;
    const map = artwork[i];
    map.wrapS = map.wrapT = T.ClampToEdgeWrapping;
    map.channel = 1;
    map.flipY = true;
    map.needsUpdate = true;
    material.map = map;
    material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
        vec4 ink = texture2D(map, vMapUv);
        diffuseColor.rgb = mix(diffuseColor.rgb, ink.rgb, ink.a);
      `);
    };
    group.getObjectByName(name).material = material;
  }

  // The box GLB is in metres. Calibrate against the pinned length when available.
  const span = closed.bounds.getSize(new T.Vector3());
  const mm = item.productPreview?.dimensions?.[0] > 0 ? span.x / item.productPreview.dimensions[0] : .001;
  group.scale.setScalar(mm);
  group.rotation.y = Math.PI + .32;
  const bag = new T.Box3().setFromObject(group, true);
  // Keep even the outermost handle left of every sampled pose of the lid.
  group.position.set(sweep.min.x - span.x * .09 - bag.max.x,
    closed.bounds.min.y - bag.min.y, closed.bounds.min.z);
  group.visible = false;
  return group;
}

// Fit the two boxes individually to avoid reserving empty diagonal corners.
// For each corner, account for perspective using its depth toward the camera.
export function fitSuiteCamera(camera, target, direction, box, bag) {
  const view = new T.Vector3(...direction).normalize();
  const right = new T.Vector3().crossVectors(camera.up, view).normalize();
  const up = new T.Vector3().crossVectors(view, right);
  const tan = Math.tan(T.MathUtils.degToRad(camera.fov / 2));
  const total = box.clone();
  if (bag) total.union(bag);
  total.getCenter(target);
  const p = new T.Vector3();
  let distance = 0;
  for (const bounds of bag ? [box, bag] : [box]) {
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        p.set(x, y, z).sub(target);
        const radius = Math.max(Math.abs(p.dot(right)) / camera.aspect, Math.abs(p.dot(up)));
        distance = Math.max(distance, p.dot(view) + 1.1 * radius / tan);
      }
    }
  }
  camera.near = distance / 1000;
  camera.far = distance * 16;
  camera.position.copy(target).addScaledVector(view, distance);
  camera.lookAt(target);
  camera.updateProjectionMatrix();
  return distance;
}

export { contactShadow } from './src/components/business/products/global-lights.js';
