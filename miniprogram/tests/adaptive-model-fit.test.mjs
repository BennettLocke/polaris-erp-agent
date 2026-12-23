import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as math from '../src/package-model/three/scene-math.js';
import { createBoxAnimation } from '../src/package-model/three/box-animation.js';
import { createResourceDisposer, createViewController } from '../src/package-model/three/box-scene.js';

const pitch = THREE.MathUtils.degToRad(25.8462);
const direction = new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2 - pitch, THREE.MathUtils.degToRad(154.6154));
const near = (a, b, epsilon = 1e-8) => assert.ok(Math.abs(a - b) <= epsilon, `${a} != ${b}`);
const box = size => new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(...size));
function corners(bounds) {
  const result = [];
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) result.push(new THREE.Vector3(x, y, z));
    }
  }
  return result;
}
function sweep(bounds, camera, distance, elevation = pitch, steps = 720) {
  let extent = 0;
  const points = corners(bounds);
  for (let step = 0; step < steps; step++) {
    const yaw = step * 2 * Math.PI / steps;
    camera.position.set(distance * Math.cos(elevation) * Math.sin(yaw), distance * Math.sin(elevation), distance * Math.cos(elevation) * Math.cos(yaw));
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    for (const point of points) {
      const projected = point.clone().project(camera);
      assert.ok(projected.z >= -1 && projected.z <= 1, 'near/far planes must not clip the envelope');
      extent = Math.max(extent, Math.abs(projected.x), Math.abs(projected.y));
    }
  }
  return extent;
}
function fixture(bounds, aspect = 1, viewState = {}, mode = 'viewer', model) {
  const dom = { style: {}, clientWidth: 320, clientHeight: 320, addEventListener() {}, removeEventListener() {},
    getRootNode() { return this.ownerDocument; }, ownerDocument: { addEventListener() {}, removeEventListener() {} } };
  const radius = bounds.getBoundingSphere(new THREE.Sphere()).radius;
  const camera = new THREE.PerspectiveCamera(40, aspect, .01, 200);
  const controls = new OrbitControls(camera, dom);
  const view = createViewController({ camera, controls, radius, bounds, viewState, mode, model });
  return { camera, controls, view, radius };
}

test('foil precision uses the animation radius without changing fit or lens at rest', t => {
  const bounds = box([4, 2, 1]);
  for (const mode of ['viewer', 'preview', 'proof']) {
    const { camera, controls, view, radius } = fixture(bounds, 1, {}, mode);
    t.after(() => controls.dispose());
    for (const aspect of [1, .48, 2]) {
      view.resize(aspect);
      const fit = math.frameYawBounds(bounds, aspect, camera.fov, pitch);
      near(camera.position.length(), fit.distance);
      near(camera.far, fit.far);
      near(camera.near, radius * .025);
      near(camera.projectionMatrix.elements[10], -(camera.far + camera.near)/(camera.far - camera.near));
    }
    let updates = 0;
    const project = camera.updateProjectionMatrix.bind(camera);
    camera.updateProjectionMatrix = () => { updates++; project(); };
    for (let i = 0; i < 30; i++) view.update(.05);
    assert.equal(updates, 0);
  }
});

test('close-up depth follows a panned eye, permits entry and recovers after reset', t => {
  const { camera, controls, view, radius } = fixture(box([4,2,1]));
  t.after(() => controls.dispose());
  controls.autoRotate = false;
  controls.target.set(.25, .15, -1);
  camera.position.set(.25, .15, .54);
  view.update(0);
  near(camera.near, .02);
  camera.position.z = .48;
  view.update(0);
  near(camera.near, radius / 1000);
  assert.ok(camera.near > 0 && camera.near < camera.far);
  view.reset();
  near(camera.near, radius * .025);
  near(view.getState().zoom, 1);
});

test('proof flip uses the translated, rotated envelope without applying GLB scale twice', t => {
  const bounds = box([4,2,1]);
  const model = new THREE.Group();
  model.scale.setScalar(12);
  const { camera, controls, view } = fixture(bounds, 1, {}, 'proof', model);
  t.after(() => controls.dispose());
  const center = new THREE.Vector3(.6,-.6,.2);
  for (const angle of [0, .42, Math.PI/2, Math.PI]) {
    model.rotation.x = angle;
    model.position.copy(center).applyQuaternion(model.quaternion).negate().add(center);
    const front = Math.max(...corners(bounds).map(p => p.applyQuaternion(model.quaternion).add(model.position).z));
    controls.target.set(0,0,-1);
    camera.position.set(0,0,front + .04);
    view.update(0);
    near(camera.near,.02);
  }
});

for (const [name, bounds] of [
  ['skinny', box([.2, 4, .15])],
  ['flat', box([4, .08, 3])],
  ['long', box([4, .25, .12])],
  ['cube', box([4, 4, 4])],
  ['planar', box([4, 0, 2])],
  ['vertical line', box([0, 4, 0])],
  ['offset', box([1, 3, 2]).translate(new THREE.Vector3(.6, -.9, -.4))],
]) {
  for (const aspect of [.35, 1, 2.5]) {
    test(`${name} at aspect ${aspect} fits a full yaw turn tightly with four-percent edge margins`, () => {
      const { camera, controls, view } = fixture(bounds, aspect);
      try {
        assert.ok(camera.position.clone().normalize().distanceTo(direction) < 1e-8);
        near(view.getState().zoom, 1);
        const extent = sweep(bounds, camera, camera.position.length());
        assert.ok(extent <= .92 + 1e-8, `clips the safe frame: ${extent}`);
        assert.ok(extent >= .91998, `wastes space beyond the requested margin: ${extent}`);
      } finally { controls.dispose(); }
    });
  }
}

test('bounds fit is scale-invariant and does not mutate the source Box3', () => {
  assert.equal(typeof math.frameYawBounds, 'function');
  for (const aspect of [.35, 1, 2.5]) {
    const bounds = box([.7, 4, 2]), before = bounds.clone();
    const fit = math.frameYawBounds(bounds, aspect, 40, pitch);
    assert.ok(bounds.equals(before));
    for (const scale of [.0001, .01, 100, 10000]) {
      const scaled = new THREE.Box3(bounds.min.clone().multiplyScalar(scale), bounds.max.clone().multiplyScalar(scale));
      near(math.frameYawBounds(scaled, aspect, 40, pitch).distance / scale, fit.distance);
    }
    for (const scale of [.001, 1000]) {
      const source = new THREE.Box3(bounds.min.clone().multiplyScalar(scale), bounds.max.clone().multiplyScalar(scale));
      source.translate(new THREE.Vector3(20, -30, 50));
      const normalized = math.normalizeBounds(source);
      near(math.frameYawBounds(normalized.bounds, aspect, 40, pitch).distance, fit.distance, 1e-7);
    }
  }
});

test('analytic fit projects correctly for other pitches and fields of view', () => {
  assert.equal(typeof math.frameYawBounds, 'function');
  const bounds = box([2, 4, 1]).translate(new THREE.Vector3(.2, .3, -.6));
  for (const elevation of [-.35, 0, 1.2]) {
    for (const fov of [25, 40, 65]) {
      const fit = math.frameYawBounds(bounds, .35, fov, elevation);
      const camera = new THREE.PerspectiveCamera(fov, .35, fit.near, fit.far);
      const extent = sweep(bounds, camera, fit.distance, elevation);
      assert.ok(extent <= .92 + 1e-8 && extent >= .91998, `incorrect projection: ${extent}`);
    }
  }
});

test('missing, empty, degenerate or non-finite bounds retain the radius-only fallback', () => {
  const invalid = [undefined, null, {}, { isBox3: true }, new THREE.Box3(null, null), new THREE.Box3(), box([0, 0, 0]),
    new THREE.Box3(new THREE.Vector3(NaN, -1, -1), new THREE.Vector3(1, 1, 1)),
    new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(Infinity, 1, 1))];
  for (const bounds of invalid) {
    const { camera, controls } = fixture(box([2, 2, 2]));
    try {
      const radius = 2;
      const view = createViewController({ camera, controls, radius, bounds });
      for (const aspect of [.35, 1, 2.5]) {
        view.resize(aspect);
        near(camera.position.length(), math.frameSphere(radius * 1.02, aspect, 40).distance);
        near(view.getState().zoom, 1);
      }
    } finally { controls.dispose(); }
  }
});

test('bounds-aware reset and resize preserve zoom semantics and restored manual angles', () => {
  const bounds = box([.6, 4, 1.5]);
  const manual = { yaw: .7, pitch: -.3, zoom: 1.6 };
  const { camera, controls, view } = fixture(bounds, 1, manual);
  try {
    controls.autoRotate = false;
    const initial = camera.position.clone();
    for (let i = 0; i < 20; i++) view.update(.1);
    assert.ok(camera.position.distanceTo(initial) < 1e-8, 'update must not reframe the manual view');
    for (const aspect of [.35, 1, 2.5, 1]) {
      view.resize(aspect);
      const state = view.getState();
      for (const key of Object.keys(manual)) near(state[key], manual[key]);
      assert.equal(typeof math.frameYawBounds, 'function');
      near(camera.position.length(), math.frameYawBounds(bounds, aspect, 40, pitch).distance / manual.zoom);
    }
    controls.rotateLeft(.4);
    view.reset();
    controls.update(0);
    near(view.getState().zoom, 1);
    assert.ok(camera.position.clone().normalize().distanceTo(direction) < 1e-8);
    near(camera.position.length(), math.frameYawBounds(bounds, 1, 40, pitch).distance);
    view.resize(.35);
    near(view.getState().zoom, 1);
    assert.ok(sweep(bounds, camera, camera.position.length()) <= .92 + 1e-8);
  } finally { controls.dispose(); }
});

test('slow auto-yaw keeps default pitch, zoom and distance without moving-camera refits', () => {
  const { camera, controls, view } = fixture(box([4, .4, 2]), .35);
  try {
    const distance = camera.position.length(), initialYaw = view.getState().yaw;
    for (let i = 0; i < 100; i++) {
      view.update(.1);
      near(camera.position.length(), distance);
      near(view.getState().pitch, pitch);
      near(view.getState().zoom, 1);
    }
    assert.ok(Math.abs(view.getState().yaw - initialYaw) > .01);
  } finally { controls.dispose(); }
});

test('manual orbit and dolly survive updates and resize without an automatic reset', () => {
  const { camera, controls, view } = fixture(box([4, 1, 2]));
  try {
    controls.autoRotate = false;
    controls.enableDamping = false;
    controls.rotateLeft(.6); controls.rotateUp(.2); controls.dollyIn(.8); view.update(0);
    const manual = view.getState(), position = camera.position.clone();
    assert.ok(Math.abs(manual.pitch - pitch) > .1);
    assert.ok(Math.abs(manual.zoom - 1) > .1);
    for (let frame = 0; frame < 20; frame++) view.update(.1);
    assert.ok(camera.position.distanceTo(position) < 1e-8);
    for (const aspect of [.35, 1, 2.5]) {
      view.resize(aspect);
      for (const key of Object.keys(manual)) near(view.getState()[key], manual[key]);
    }
  } finally { controls.dispose(); }
});

test('one animation-envelope fit covers closed, open and intermediate extrema without changing distance', () => {
  const root = new THREE.Group();
  const lid = new THREE.Mesh(new THREE.BoxGeometry(4, .2, 2)); lid.name = 'lid'; root.add(lid);
  const clip = new THREE.AnimationClip('open-close', 2, [
    new THREE.NumberKeyframeTrack('lid.position[y]', [0, .71, 2], [0, 6, 1]),
    new THREE.NumberKeyframeTrack('lid.position[z]', [0, 1.13, 2], [0, -4, 0]),
  ]);
  const animation = createBoxAnimation(root, [clip]); animation.seek(.4);
  const normalized = math.normalizeBounds(math.animationBounds(root, animation));
  near(animation.getState().time, .4);
  const { camera, controls, view } = fixture(normalized.bounds, 1);
  try {
    const distance = camera.position.length();
    view.setActive(false);
    for (let frame = 0; frame <= 100; frame++) {
      animation.seek(frame * .02);
      const pose = new THREE.Box3().setFromObject(root, true);
      pose.min.sub(normalized.center).multiplyScalar(normalized.scale);
      pose.max.sub(normalized.center).multiplyScalar(normalized.scale);
      assert.ok(normalized.bounds.containsBox(pose));
      assert.ok(sweep(pose, camera, distance, pitch, 72) <= .92 + 1e-8);
      view.update(.1);
      near(camera.position.length(), distance);
    }
  } finally { controls.dispose(); animation.dispose(); lid.geometry.dispose(); lid.material.dispose(); }
});

function projectedBounds(points, camera) {
  camera.updateMatrixWorld(true);
  const result = new THREE.Box2();
  for (const point of points) {
    const projected = point.clone().project(camera);
    result.expandByPoint(new THREE.Vector2(projected.x, projected.y));
  }
  return result;
}

// Opt in with ADAPTIVE_MODEL_FIXTURES=1; cached assets are never rewritten or downloaded.
for (const [productId, modelId] of [[13, 10], [652, 6], [742, 7]]) {
  test(`cached GLB ${modelId} covers its animation/yaw envelope and reports full-canvas occupancy`,
    { skip: process.env.ADAPTIVE_MODEL_FIXTURES !== '1' }, async t => {
      const root = new URL('../.tmp/full-frame-validation/', import.meta.url);
      const assets = JSON.parse(await readFile(new URL('current-assets.json', root), 'utf8'));
      const asset = assets.find(value => value.id === productId);
      const product = JSON.parse(await readFile(new URL(`product-${productId}.json`, root), 'utf8'));
      assert.equal(asset.modelId, modelId); assert.equal(product.model.id, modelId); assert.equal(product.model.url, asset.url);
      const file = new URL(asset.file, root), bytes = await readFile(file);
      const hash = value => createHash('sha256').update(value).digest('hex');
      assert.equal(hash(bytes), asset.sha256); assert.equal(bytes.length, asset.byteSize);
      const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
      // Geometry/projection validation only: no image decoding, GPU or source material edits.
      loader.register(() => ({ name: 'CPU_ONLY_TEXTURES', loadTexture: () => Promise.resolve(new THREE.Texture()) }));
      const gltf = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
      const animation = createBoxAnimation(gltf.scene, gltf.animations);
      try {
        const normalized = math.normalizeBounds(math.animationBounds(gltf.scene, animation));
        const duration = animation.getState().duration, results = [];
        for (const aspect of [.35, 1, 2.5]) {
          const fit = math.frameYawBounds(normalized.bounds, aspect, 40, pitch);
          const old = math.frameSphere(normalized.radius * 1.02, aspect, 40);
          const camera = new THREE.PerspectiveCamera(40, aspect, fit.near, fit.far);
          assert.ok(sweep(normalized.bounds, camera, fit.distance) <= .92 + 1e-8);
          for (let frame = 0; frame <= 120; frame++) {
            animation.sample(duration * frame / 120);
            gltf.scene.traverse(node => { if (node.isSkinnedMesh) node.boundingBox = null; });
            const pose = new THREE.Box3().setFromObject(gltf.scene, true);
            pose.min.sub(normalized.center).multiplyScalar(normalized.scale);
            pose.max.sub(normalized.center).multiplyScalar(normalized.scale);
            assert.ok(sweep(pose, camera, fit.distance, pitch, 72) <= .9201,
              'animation interpolation must stay inside the safe frame through a full yaw turn');
          }
          const points = corners(normalized.bounds);
          const coverage = (distance, fullYaw = false) => {
            const projected = new THREE.Box2();
            for (let step = 0; step < (fullYaw ? 720 : 1); step++) {
              const yaw = step * Math.PI / 360;
              if (fullYaw) camera.position.set(distance * Math.cos(pitch) * Math.sin(yaw), distance * Math.sin(pitch), distance * Math.cos(pitch) * Math.cos(yaw));
              else camera.position.copy(direction).multiplyScalar(distance);
              camera.lookAt(0, 0, 0);
              projected.union(projectedBounds(points, camera));
            }
            const size = projected.getSize(new THREE.Vector2());
            return { width: size.x / 2, height: size.y / 2, area: size.x * size.y / 4,
              top: (1 - projected.max.y) / 2, bottom: (1 + projected.min.y) / 2 };
          };
          const before = coverage(old.distance), after = coverage(fit.distance);
          // 76px top / 56px bottom are overlays on a 364px-wide canvas, never reserved space.
          const height = 364 / aspect;
          const overlap = value => ({ topPx: Math.max(0, 76 - value.top * height), bottomPx: Math.max(0, 56 - value.bottom * height) });
          assert.equal(camera.aspect, aspect);
          assert.ok(after.area > before.area);
          results.push({ aspect, oldDistance: old.distance, distance: fit.distance, before, after,
            areaGain: after.area / before.area - 1, overlayBefore: overlap(before), overlayAfter: overlap(after),
            fullYawOverlayBefore: overlap(coverage(old.distance, true)), fullYawOverlayAfter: overlap(coverage(fit.distance, true)) });
        }
        t.diagnostic(JSON.stringify({ modelId, sweptBounds: normalized.bounds.getSize(new THREE.Vector3()).toArray(), results }));
        assert.equal(hash(await readFile(file)), asset.sha256);
      } finally { animation?.dispose(); createResourceDisposer()(gltf); }
    });
}
