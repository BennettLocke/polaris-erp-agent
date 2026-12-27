import * as T from 'three';
import { bagDimensions, createPaperBag, defaultStrap } from './src/components/business/products/carry-bag/paper-bag.js';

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

// A soft contact shadow anchors both bases to the same floor. It is outside
// the model bounds so it never changes the camera distance or orbit target.
export function contactShadow(width, depth) {
  const pad = Math.max(width, depth) * .1;
  const geometry = new T.PlaneGeometry(width + 2 * pad, depth + 2 * pad);
  const material = new T.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { halfSize: { value: new T.Vector2(width / 2, depth / 2) }, pad: { value: pad } },
    vertexShader: `
      varying vec2 point;
      void main() {
        point = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 point;
      uniform vec2 halfSize;
      uniform float pad;
      void main() {
        float edge = length(max(abs(point) - halfSize, 0.0)) / pad;
        gl_FragColor = vec4(0., 0., 0., .22 * exp(-5. * edge * edge));
      }`,
  });
  const shadow = new T.Mesh(geometry, material);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = -pad * .01;
  return shadow;
}
