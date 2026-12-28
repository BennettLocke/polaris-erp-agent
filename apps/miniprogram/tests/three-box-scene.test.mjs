import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { runInNewContext } from 'node:vm';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import studio from '../src/config/model-render-profile.json' with { type: 'json' };

const base = new URL('../src/package-model/three/', import.meta.url);
const load = async (name) => existsSync(new URL(name, base)) ? import(new URL(name, base)) : {};
const animationApi = await load('box-animation.js');
const math = await load('scene-math.js');
const scene = await load('box-scene.js');
function helper(api, name) {
  assert.equal(typeof api[name], 'function', `${name} must be implemented`);
  return api[name];
}
const near = (a, b, epsilon = 1e-6) => assert.ok(Math.abs(a - b) < epsilon, `${a} != ${b}`);

test('anisotropy changes only shared original texture sampling, capped at eight and device max', () => {
  const apply = helper(scene, 'applyModelAnisotropy');
  for (const maximum of [1, 4, 16]) {
    const texture = new THREE.Texture(); texture.offset.set(.2, .3); texture.repeat.set(2, 3); texture.rotation = .7;
    texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.MeshPhysicalMaterial({ map: texture, normalMap: texture });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material), root = new THREE.Group(); root.add(mesh);
    const uv = mesh.geometry.attributes.uv, matrix = texture.matrix.clone(), version = texture.version;
    const expected = Math.min(maximum, 8);
    assert.equal(apply(root, { capabilities: { getMaxAnisotropy: () => maximum } }), expected);
    assert.equal(mesh.material, material); assert.equal(material.map, texture); assert.equal(material.normalMap, texture);
    assert.equal(texture.anisotropy, expected); assert.equal(texture.colorSpace, THREE.SRGBColorSpace);
    assert.equal(mesh.geometry.attributes.uv, uv); assert.ok(texture.matrix.equals(matrix));
    assert.deepEqual(texture.offset.toArray(), [.2, .3]); assert.deepEqual(texture.repeat.toArray(), [2, 3]); near(texture.rotation, .7);
    assert.equal(texture.version - version, expected === 1 ? 0 : 1);
  }
});

function animatedModel() {
  const root = new THREE.Group();
  const lid = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2)); lid.name = 'lid';
  const liner = new THREE.Object3D(); liner.name = 'liner';
  root.add(lid, liner);
  const clips = [
    new THREE.AnimationClip('lid', 4, [new THREE.NumberKeyframeTrack('lid.position[x]', [0, 4], [0, 8])]),
    new THREE.AnimationClip('liner', 2, [new THREE.NumberKeyframeTrack('liner.position[y]', [0, 2], [0, 4])]),
  ];
  return { root, lid, liner, clips };
}

test('animation uses absolute shared time and clamps short clips without looping', () => {
  const { root, lid, liner, clips } = animatedModel();
  const animation = helper(animationApi, 'createBoxAnimation')(root, clips);
  animation.seek(1); near(lid.position.x, 2); near(liner.position.y, 2);
  animation.seek(3); near(lid.position.x, 6); near(liner.position.y, 4);
  animation.seek(4); near(lid.position.x, 8); near(liner.position.y, 4);
  animation.seek(0); near(lid.position.x, 0); near(liner.position.y, 0);
  assert.equal(animation.getState().openness, 1);
  animation.dispose();
});

test('animation toggle reverses smoothly, invalid steps do not move, disposal is idempotent', () => {
  const { root, clips } = animatedModel();
  const animation = helper(animationApi, 'createBoxAnimation')(root, clips);
  animation.seek(0); animation.toggle(); animation.update(1);
  near(animation.getState().openness, .75);
  animation.toggle(); animation.update(.5); near(animation.getState().time, .5);
  for (const delta of [-1, NaN, Infinity]) animation.update(delta);
  near(animation.getState().time, .5);
  animation.update(9); assert.equal(animation.getState().pose, 'open');
  animation.dispose(); animation.dispose(); animation.seek(4); animation.update(1);
  near(animation.getState().time, 0);
});

test('empty and zero-duration clips are not presented as animation', () => {
  const create = helper(animationApi, 'createBoxAnimation');
  assert.equal(create(new THREE.Group(), []), null);
  assert.equal(create(new THREE.Group(), [new THREE.AnimationClip('empty', 0, [])]), null);
});

test('explicit open and close commands select an endpoint without accidentally reversing after recreation', () => {
  const { root, clips } = animatedModel();
  const animation = helper(animationApi, 'createBoxAnimation')(root, clips);
  animation.seek(4); animation.open(); animation.update(1);
  near(animation.getState().openness, .25);
  animation.open(); animation.update(1); near(animation.getState().openness, .5);
  animation.close(); animation.update(1); near(animation.getState().openness, .25);
  animation.update(3); near(animation.getState().openness, 0);
  animation.dispose();
});

test('framing fits the whole sphere at portrait, landscape, and extreme aspect ratios', () => {
  const fit = helper(math, 'frameSphere');
  for (const aspect of [.15, .5, 1, 2, 8]) {
    const frame = fit(2, aspect, 40);
    const angle = Math.min(40 * Math.PI / 360, Math.atan(Math.tan(40 * Math.PI / 360) * aspect));
    assert.ok(Math.asin(2 / frame.distance) < angle);
    assert.ok(frame.near > 0 && frame.far > frame.distance + 2);
  }
  for (const args of [[0, 1], [2, 0], [NaN, 1], [2, 1, 180]]) assert.throws(() => fit(...args));
});

test('animation bounds include the entire timeline, normalize once, and restore sampled pose', () => {
  const { root, clips } = animatedModel();
  const animation = helper(animationApi, 'createBoxAnimation')(root, clips);
  animation.seek(1.25);
  const bounds = helper(math, 'animationBounds')(root, animation);
  near(bounds.min.x, -1); near(bounds.max.x, 9);
  near(root.children[0].position.x, 2.5);
  const normalized = helper(math, 'normalizeBounds')(bounds);
  near(normalized.scale, .4); near(normalized.radius, normalized.bounds.getSize(new THREE.Vector3()).length() / 2);
  near(normalized.bounds.getSize(new THREE.Vector3()).x, 4);
  near(normalized.groundY, normalized.bounds.min.y - .025);
  assert.throws(() => math.normalizeBounds(new THREE.Box3()));
  animation.dispose();
});

test('timeline envelope includes keyframe extrema between regular samples', () => {
  const root = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)); mesh.name = 'moving'; root.add(mesh);
  const clip = new THREE.AnimationClip('spike', 1, [new THREE.NumberKeyframeTrack('moving.position[x]', [0, .0101, .0102, 1], [0, 100, 0, 0])]);
  const animation = helper(animationApi, 'createBoxAnimation')(root, [clip]);
  const bounds = helper(math, 'animationBounds')(root, animation);
  near(bounds.max.x, 100.5, .001);
  animation.dispose();
});

function materialsFixture() {
  const root = new THREE.Group();
  const map = new THREE.Texture(); map.channel = 1;
  const original = new THREE.MeshPhysicalMaterial({ color: '#123456', roughness: .37, metalness: .2, clearcoat: .8, opacity: .6, transparent: true, map });
  const clone = original.clone(); clone.name = 'misleading name';
  const wrong = original.clone(); wrong.name = original.name;
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), [wrong, original]), new THREE.Mesh(new THREE.BoxGeometry(), clone));
  const associations = new Map([[original, { materials: 0 }], [clone, { materials: 0 }], [wrong, { materials: 1 }]]);
  return { root, original, clone, wrong, map, parser: { associations } };
}

test('SKU colors select only parser material indices including primitive clones and index zero', () => {
  const { root, parser, original, clone, wrong, map } = materialsFixture();
  const wrongColor = wrong.color.clone();
  const colors = helper(scene, 'createMaterialColors')(root, parser, { material_index: 0, sku_colors: { red: '#ff0000' } });
  assert.equal(colors.setSku('red'), true);
  assert.equal(original.color.getHexString(), 'ff0000'); assert.equal(clone.color.getHexString(), 'ff0000');
  assert.ok(wrong.color.equals(wrongColor));
  assert.equal(original.clearcoat, .8); assert.equal(original.roughness, .37); assert.equal(original.metalness, .2);
  assert.equal(original.opacity, .6); assert.equal(original.map, map); assert.equal(map.channel, 1);
  assert.equal(clone.map, map);
});

test('unknown or malformed SKU restores each original base color without fallback or coercion', () => {
  const { root, parser, original, clone } = materialsFixture(); clone.color.set('#abcdef');
  const colors = helper(scene, 'createMaterialColors')(root, parser, { material_index: 0, default_sku_key: 'red', sku_colors: { red: '#ff0000', bad: 'red' } });
  colors.setSku('red'); colors.setSku('missing');
  assert.equal(original.color.getHexString(), '123456'); assert.equal(clone.color.getHexString(), 'abcdef');
  colors.setSku('red'); colors.setSku('bad'); assert.equal(original.color.getHexString(), '123456');
  colors.setSku('red'); colors.setSku(''); assert.equal(original.color.getHexString(), '123456');
});

test('missing mappings report color errors and never use array position or material names', () => {
  const { root, original, clone } = materialsFixture(); const errors = [];
  const colors = helper(scene, 'createMaterialColors')(root, { associations: new Map() }, { material_index: 0, sku_colors: { red: '#ff0000' } }, error => errors.push(error));
  assert.equal(colors.setSku('red'), false);
  assert.equal(errors.length, 1); assert.equal(errors[0].code, 'MATERIAL_MAPPING_MISSING');
  assert.equal(original.color.getHexString(), '123456'); assert.equal(clone.color.getHexString(), '123456');
});

test('v2 switches every selected index and clone together without changing unselected materials', () => {
  const { root, parser, original, clone, wrong, map } = materialsFixture();
  wrong.color.set('#abcdef');
  const untouched = new THREE.MeshPhysicalMaterial({ color: '#654321', roughness: .23 });
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), untouched));
  parser.associations.set(untouched, { materials: 2 });
  const colors = helper(scene, 'createMaterialColors')(root, parser, {
    version: 2, material_indices: [0, 1, 0], sku_colors: { red: '#ff0000', blue: '#0000ff' },
  });
  for (const key of ['red', 'blue']) {
    assert.equal(colors.setSku(key), true);
    for (const material of [original, clone, wrong]) assert.equal(material.color.getHexString(), key === 'red' ? 'ff0000' : '0000ff');
    assert.equal(untouched.color.getHexString(), '654321');
    assert.equal(original.map, map); assert.equal(map.channel, 1); assert.equal(original.clearcoat, .8);
  }
  assert.equal(colors.setSku('missing'), false);
  assert.equal(original.color.getHexString(), '123456');
  assert.equal(clone.color.getHexString(), '123456');
  assert.equal(wrong.color.getHexString(), 'abcdef');
});

test('v2 missing or malformed index sets fail atomically without falling back to the scalar index', () => {
  for (const indices of [[0, 77], [0, -1], [0, '1'], [], undefined]) {
    const { root, parser, original, clone, wrong } = materialsFixture(); const errors = [];
    const colors = helper(scene, 'createMaterialColors')(root, parser, {
      version: 2, material_indices: indices, material_index: 0, sku_colors: { red: '#ff0000' },
    }, detail => errors.push(detail));
    assert.equal(colors.setSku('red'), false);
    for (const material of [original, clone, wrong]) assert.equal(material.color.getHexString(), '123456');
    assert.equal(errors[0].code, 'MATERIAL_MAPPING_MISSING');
  }
});

const settings = {
  lighting: { azimuth: -65, elevation: 25, intensity: 2.6, color: '#fafafa', environment: .35, fill: .2 },
  enabled: { key: false, fill: true, environment: false },
  environment: { type: 'RoomEnvironment', sigma: .04 },
  fillSky: '#ffeeee', fillGround: '#d4dce0', exposure: 1.12, background: '#dddddd',
  shadows: { enabled: false, opacity: .23, type: 'PCF', mapSize: 2048, normalBias: .03, bias: -.0001, radius: 4 },
};

test('approved full profile prefers .settings and applies all switches without rewriting materials', () => {
  const apply = helper(scene, 'applyRenderProfile');
  const world = new THREE.Scene();
  const keyLight = new THREE.DirectionalLight(); const fillLight = new THREE.HemisphereLight();
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.ShadowMaterial());
  const renderer = { shadowMap: {} };
  apply({ scene: world, keyLight, fillLight, ground, renderer }, { settings, exposure: 99 });
  near(keyLight.position.length(), 10.7); near(keyLight.position.y, 10.7 * Math.sin(25 * Math.PI / 180));
  assert.equal(keyLight.intensity, 0); assert.equal(fillLight.intensity, .2); assert.equal(world.environmentIntensity, 0);
  assert.equal(renderer.toneMappingExposure, 1.12); assert.equal(renderer.outputColorSpace, THREE.SRGBColorSpace);
  assert.equal(renderer.toneMapping, THREE.ACESFilmicToneMapping); assert.equal(renderer.shadowMap.type, THREE.PCFShadowMap);
  assert.equal(keyLight.shadow.mapSize.x, 2048); assert.equal(keyLight.shadow.normalBias, .03);
  assert.equal(keyLight.shadow.bias, -.0001); assert.equal(keyLight.shadow.radius, 4);
  assert.equal(ground.material.opacity, .23); assert.equal(ground.visible, false);
  assert.equal(fillLight.color.getHexString(), 'ffeeee'); assert.equal(fillLight.groundColor.getHexString(), 'd4dce0');
  const enabled = { ...settings, enabled: { key: true, fill: false, environment: true }, shadows: { ...settings.shadows, enabled: true } };
  apply({ scene: world, keyLight, fillLight, ground, renderer }, enabled);
  assert.equal(keyLight.intensity, 2.6); assert.equal(fillLight.intensity, 0); assert.equal(world.environmentIntensity, .35);
  assert.equal(renderer.shadowMap.enabled, true); assert.equal(keyLight.castShadow, true); assert.equal(ground.visible, true);
  assert.throws(() => apply({ scene: world, keyLight, fillLight, ground, renderer }, undefined), /profile/i);
});

test('mini scene rotates key and environment once by 180 degrees without changing the approved profile', () => {
  const world = new THREE.Scene(), keyLight = new THREE.DirectionalLight(), fillLight = new THREE.HemisphereLight();
  const renderer = { shadowMap: {} }, before = JSON.stringify(settings);
  const oldAzimuth = settings.lighting.azimuth * Math.PI / 180, elevation = settings.lighting.elevation * Math.PI / 180;
  for (let i = 0; i < 3; i++) {
    scene.applyRenderProfile({ scene: world, keyLight, fillLight, renderer }, settings);
    near(keyLight.position.x, -10.7 * Math.cos(elevation) * Math.sin(oldAzimuth));
    near(keyLight.position.z, -10.7 * Math.cos(elevation) * Math.cos(oldAzimuth));
    near(keyLight.position.y, 10.7 * Math.sin(elevation));
    near(world.environmentRotation.x, 0); near(world.environmentRotation.y, Math.PI); near(world.environmentRotation.z, 0);
    assert.equal(renderer.toneMappingExposure, settings.exposure);
    assert.equal(fillLight.intensity, settings.lighting.fill);
    assert.equal(JSON.stringify(settings), before);
  }
});

test('gift soft light uses a fixed spot and foil light with one horizontal paper rim, without duplicates', () => {
  const world = new THREE.Scene(), keyLight = new THREE.DirectionalLight(), fillLight = new THREE.HemisphereLight();
  world.add(keyLight, fillLight);
  const renderer = { shadowMap: {} };
  for (let i = 0; i < 2; i++) {
    scene.applyRenderProfile({ scene: world, keyLight, fillLight, renderer }, studio);
    const lamps = world.children.filter(node => node.visible && node.isLight && node !== fillLight);
    assert.equal(lamps.length, 3);
    assert.ok(lamps[0].isSpotLight && lamps[1].isPointLight && lamps[2].isPointLight);
    near(THREE.MathUtils.radToDeg(lamps[0].angle), 28);
    near(lamps[0].penumbra, .55);
    const specs = [[-145,46,2.5,'fff3e5',6.9],[-153,-27,.46,'fffaf5',6.3],[-40,22,.43,'fff4e6',5.5]];
    lamps.forEach((lamp, index) => {
      const [yaw, pitch, intensity, color, distance] = specs[index];
      near(lamp.position.length(), distance);
      near(THREE.MathUtils.radToDeg(Math.atan2(lamp.position.x, lamp.position.z)), yaw);
      near(THREE.MathUtils.radToDeg(Math.asin(lamp.position.y / distance)), pitch);
      near(lamp.intensity, intensity * 49);
      assert.equal(lamp.color.getHexString(), color);
      assert.equal(lamp.castShadow, false);
    });
    const start = lamps.map(l => l.position.clone());
    const position = new THREE.Vector3().setFromSphericalCoords(4, 1, THREE.MathUtils.degToRad(184.6154));
    scene.orientLights(keyLight, {position}, new THREE.Vector3());
    assert.ok(lamps[0].position.equals(start[0]) && lamps[1].position.equals(start[1]));
    near(lamps[2].position.y, start[2].y);
    near(THREE.MathUtils.radToDeg(Math.atan2(lamps[2].position.x, lamps[2].position.z)), -10);
    near(world.environmentRotation.y, THREE.MathUtils.degToRad(174));
    near(world.environmentIntensity, .51);
    near(fillLight.intensity, .38);
    near(renderer.toneMappingExposure, .75);
  }
});

const studioPitch = THREE.MathUtils.degToRad(25.8462);
const studioDirection = new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2 - studioPitch, THREE.MathUtils.degToRad(154.6154));

function viewFixture(mode = 'viewer', viewState = {}, direction = [2, 1, 3]) {
  const listeners = new Map();
  const dom = { style: {}, clientWidth: 320, clientHeight: 240,
    addEventListener(name, cb) { listeners.set(name, cb); }, removeEventListener(name) { listeners.delete(name); },
    getRootNode() { return this.ownerDocument; } };
  dom.ownerDocument = { addEventListener() {}, removeEventListener() {} };
  const camera = new THREE.PerspectiveCamera(40, 1, .01, 200);
  const controls = new OrbitControls(camera, dom);
  const view = helper(scene, 'createViewController')({ camera, controls, radius: 2, direction, mode, viewState });
  return { view, controls, camera, listeners };
}

test('all initial views ignore configured direction and keep the fixed front elevation and fit', () => {
  const expected = studioDirection;
  for (const direction of [null, [], [0, 0, 0], [NaN, 1, 2], [2, 1, 3], [0, 1, -2]]) {
    const { view, controls, camera } = viewFixture('viewer', {}, direction);
    try {
      assert.ok(camera.position.clone().normalize().distanceTo(expected) < 1e-6);
      near(view.getState().pitch, studioPitch);
      near(view.getState().zoom, 1);
      near(camera.position.length(), math.frameSphere(2 * 1.02, 1).distance);
      controls.rotateLeft(.4); view.reset(); controls.update(0);
      assert.ok(camera.position.clone().normalize().distanceTo(expected) < 1e-6);
    } finally { controls.dispose(); }
  }
  const restored = { yaw: .7, pitch: .3, zoom: 1.4 };
  const { view, controls } = viewFixture('viewer', restored, null);
  try { for (const key of Object.keys(restored)) near(view.getState()[key], restored[key]); }
  finally { controls.dispose(); }
});

test('view uses radians and relative fit zoom, preserving restored values through aspect changes', () => {
  const { view, controls, camera } = viewFixture('viewer', { yaw: .7, pitch: -.3, zoom: 1.5 });
  for (const aspect of [.5, 2, .5]) {
    view.resize(aspect); const state = view.getState();
    near(state.yaw, .7); near(state.pitch, -.3); near(state.zoom, 1.5);
    near(camera.position.length(), math.frameSphere(2 * 1.02, aspect).distance / 1.5);
    assert.ok(camera.far > camera.position.length() + 2);
  }
  assert.equal(controls.enablePan, true); assert.equal(controls.touches.ONE, THREE.TOUCH.ROTATE);
  assert.equal(controls.touches.TWO, THREE.TOUCH.DOLLY_PAN);
  controls.dispose();
});

test('reset removes damping drift and restores the unified direction rather than configured or stale views', () => {
  const { view, controls, camera } = viewFixture('viewer', { yaw: 1, pitch: .2, zoom: 2 });
  controls.rotateLeft(.4); view.reset(); controls.update(0);
  assert.ok(camera.position.clone().normalize().distanceTo(studioDirection) < 1e-6);
  near(view.getState().zoom, 1); assert.equal(controls.enableDamping, true);
  controls.dispose();
});

test('preview and interaction rotate slowly only while active, without blocking preview swipes', () => {
  for (const mode of ['preview', 'viewer']) {
    const { view, controls } = viewFixture(mode); const yaw = view.getState().yaw;
    assert.equal(controls.autoRotateSpeed, .2);
    assert.equal(controls.enabled, mode === 'viewer'); view.update(1); assert.notEqual(view.getState().yaw, yaw);
    assert.ok(Math.abs(view.getState().yaw - yaw) < .03);
    view.setActive(false); const stopped = view.getState().yaw; view.update(1); near(view.getState().yaw, stopped);
    view.setActive(true); view.update(1); assert.notEqual(view.getState().yaw, stopped);
    controls.dispose();
  }
});

test('disposal deduplicates textures, shared bitmaps, geometries, materials and skeletons', () => {
  const dispose = helper(scene, 'createResourceDisposer')(); const calls = {};
  const track = (name) => () => { calls[name] = (calls[name] || 0) + 1; };
  const bitmap = { close: track('bitmap') };
  const texture = new THREE.Texture(bitmap); texture.addEventListener('dispose', track('texture'));
  const secondTexture = new THREE.Texture([bitmap]); secondTexture.addEventListener('dispose', track('secondTexture'));
  const geometry = new THREE.BoxGeometry(); geometry.addEventListener('dispose', track('geometry'));
  const material = new THREE.MeshPhysicalMaterial({ map: texture, clearcoatMap: secondTexture }); material.addEventListener('dispose', track('material'));
  const root = new THREE.Group(); const first = new THREE.Mesh(geometry, material); const second = new THREE.Mesh(geometry, [material]);
  const skeleton = { boneTexture: texture, dispose: track('skeleton') }; first.skeleton = second.skeleton = skeleton;
  root.add(first, second); dispose(root); dispose(root); dispose(material);
  assert.deepEqual(calls, { geometry: 1, material: 1, skeleton: 1, texture: 1, secondTexture: 1, bitmap: 1 });
});

test('disposal continues releasing resources even if one resource throws', () => {
  const dispose = helper(scene, 'createResourceDisposer')(); let closed = false;
  const texture = new THREE.Texture({ close() { closed = true; } }); texture.dispose = () => { throw new Error('lost device'); };
  const root = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ map: texture }));
  assert.doesNotThrow(() => dispose(root)); assert.equal(closed, true);
});

test('GLTF disposal includes parser-owned original materials not attached to primitive clones', () => {
  const dispose = helper(scene, 'createResourceDisposer')(); let released = 0;
  const material = new THREE.MeshPhysicalMaterial(); material.addEventListener('dispose', () => released++);
  const gltf = { scene: new THREE.Group(), scenes: [new THREE.Group()], parser: { associations: new Map([[material, { materials: 0 }]]) } };
  dispose(gltf); dispose(gltf); assert.equal(released, 1);
});

function glb(json, binary = null) {
  const bytes = new TextEncoder().encode(JSON.stringify(json)); const length = Math.ceil(bytes.length / 4) * 4;
  const binaryLength = binary ? Math.ceil(binary.byteLength / 4) * 4 : 0;
  const buffer = new ArrayBuffer(20 + length + (binary ? 8 + binaryLength : 0)); const header = new DataView(buffer);
  header.setUint32(0, 0x46546c67, true); header.setUint32(4, 2, true); header.setUint32(8, buffer.byteLength, true);
  header.setUint32(12, length, true); header.setUint32(16, 0x4e4f534a, true);
  const output = new Uint8Array(buffer, 20, length); output.fill(32); output.set(bytes);
  if (binary) {
    header.setUint32(20 + length, binaryLength, true); header.setUint32(24 + length, 0x004e4942, true);
    new Uint8Array(buffer, 28 + length, binary.byteLength).set(new Uint8Array(binary));
  }
  return buffer;
}

function triangleGlb(broken = false) {
  const binary = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer;
  return glb({ asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    buffers: [{ byteLength: binary.byteLength }], bufferViews: [{ buffer: 0, byteLength: binary.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    materials: [{ extensions: { KHR_materials_clearcoat: { clearcoatFactor: .7 } }, pbrMetallicRoughness: { baseColorFactor: [.2, .3, .4, .5], roughnessFactor: .27 } }],
    extensionsUsed: ['KHR_materials_clearcoat'],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    ...(broken ? { animations: [{ channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }], samplers: [{ input: 99, output: 99 }] }] } : {}),
  }, binary);
}

test('real GLTFLoader primitive clones retain material-index mapping and physical effects', async () => {
  const gltf = await helper(scene, 'parseBoxModel')(triangleGlb());
  const mesh = gltf.scene.children[0];
  assert.equal(gltf.parser.associations.get(mesh.material).materials, 0);
  const material = mesh.material; const base = material.color.clone();
  const colors = scene.createMaterialColors(gltf.scene, gltf.parser, { material_index: 0, sku_colors: { red: '#ff0000' } });
  colors.setSku('red'); assert.equal(material.color.getHexString(), 'ff0000');
  near(material.clearcoat, .7); near(material.roughness, .27); near(material.opacity, .5);
  colors.setSku('missing'); assert.ok(material.color.equals(base));
  scene.createResourceDisposer()(gltf);
});

test('parse failure releases dependencies even if sibling promises complete after rejection', async () => {
  const materialDispose = THREE.Material.prototype.dispose;
  const geometryDispose = THREE.BufferGeometry.prototype.dispose;
  let materials = 0, geometries = 0;
  THREE.Material.prototype.dispose = function () { materials++; materialDispose.call(this); };
  THREE.BufferGeometry.prototype.dispose = function () { geometries++; geometryDispose.call(this); };
  try {
    await assert.rejects(helper(scene, 'parseBoxModel')(triangleGlb(true)));
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(materials > 0, 'parsed materials must be released after failure');
    assert.ok(geometries > 0, 'late geometry must be released after failure');
  } finally {
    THREE.Material.prototype.dispose = materialDispose;
    THREE.BufferGeometry.prototype.dispose = geometryDispose;
  }
});

test('resource URL policy checks shared abort state on every request and rejects remote paths', () => {
  const signal = { aborted: false }; let predicateCalls = 0;
  const owned = new Set(['wxfile://usr/sj-three-textures/session-1.png', 'http://usr/sj-three-textures/session-2.png']);
  const resolve = helper(scene, 'createResourceURLModifier')(signal, url => { predicateCalls++; return owned.has(url); });
  for (const url of ['data:image/png;base64,AAAA', ...owned, 'blob:nodedata:generated']) assert.equal(resolve(url), url);
  for (const url of ['https://remote/a.png', 'http://example/a', '/a.png', '../a.png', '//remote/a.png', 'http://usr/unowned.png', 'wxfile://usr/unowned.png']) assert.throws(() => resolve(url), /external/i);
  const noPredicate = scene.createResourceURLModifier(signal);
  for (const url of owned) assert.throws(() => noPredicate(url), /external/i);
  signal.aborted = true;
  const beforeAbort = predicateCalls;
  for (const url of ['data:image/png;base64,AAAA', 'wxfile://usr/a.png']) assert.throws(() => resolve(url), { name: 'AbortError' });
  assert.equal(predicateCalls, beforeAbort);
});

test('GLB validation rejects external declarations, including untrusted blob URLs', () => {
  const validate = helper(scene, 'validateBoxGlb');
  for (const uri of ['https://remote/image.png', 'blob:external', '../image.png']) {
    assert.throws(() => validate(glb({ asset: { version: '2.0' }, images: [{ uri }] })), /external/i);
  }
  assert.throws(() => validate(new ArrayBuffer(30)), /GLB/);
  const good = glb({ asset: { version: '2.0' }, scenes: [{ nodes: [] }] }); assert.doesNotThrow(() => validate(good));
});

test('GLB validation accepts only exact adapter-owned native declarations', () => {
  const validate = helper(scene, 'validateBoxGlb');
  const uri = 'http://usr/sj-three-textures/session-1.png';
  const data = glb({ asset: { version: '2.0' }, images: [{ uri }] });
  assert.throws(() => validate(data), /external/i);
  assert.doesNotThrow(() => validate(data, url => url === uri));
  assert.throws(() => validate(data, () => false), /external/i);
});

test('actual GLTFLoader parse is cancellable before and immediately after async parsing', async () => {
  const parse = helper(scene, 'parseBoxModel');
  const data = glb({ asset: { version: '2.0' }, scenes: [{ nodes: [] }] });
  await assert.rejects(parse(data, { aborted: true }), { name: 'AbortError' });
  const signal = { aborted: false }; const pending = parse(data, signal); signal.aborted = true;
  await assert.rejects(pending, { name: 'AbortError' });
  const result = await parse(data, { aborted: false }); assert.ok(result.scene.isObject3D);
});

test('foreign-realm native FS ArrayBuffers are copied locally before standard GLTFLoader parsing', async () => {
  const bytes = triangleGlb();
  const foreign = runInNewContext('new ArrayBuffer(size)', { size: bytes.byteLength });
  new Uint8Array(foreign).set(new Uint8Array(bytes));
  assert.equal(foreign instanceof ArrayBuffer, false);
  assert.doesNotThrow(() => scene.validateBoxGlb(foreign));
  const normalize = helper(scene, 'normalizeGlbBuffer');
  const local = normalize(foreign);
  assert.equal(local instanceof ArrayBuffer, true); assert.notEqual(local, foreign);
  assert.deepEqual(new Uint8Array(local), new Uint8Array(bytes));
  const result = await scene.parseBoxModel(foreign); assert.ok(result.scene.children[0].isMesh);
  new Uint8Array(foreign)[0] = 0; assert.equal(new Uint8Array(local)[0], 0x67);
  scene.createResourceDisposer()(result);
});

test('buffer normalization preserves subarray byte offsets and rejects non-buffers', () => {
  const normalize = helper(scene, 'normalizeGlbBuffer');
  const bytes = triangleGlb(); const padded = new Uint8Array(bytes.byteLength + 16);
  padded.set(new Uint8Array(bytes), 8);
  assert.deepEqual(new Uint8Array(normalize(padded.subarray(8, -8))), new Uint8Array(bytes));
  for (const value of [null, {}, 'glb', [1, 2, 3]]) assert.throws(() => normalize(value), /GLB/);
});

test('scene rejects cancellation and invalid data before allocating GPU resources', async () => {
  const create = helper(scene, 'createBoxScene');
  await assert.rejects(create({ signal: { aborted: true } }), { name: 'AbortError' });
  await assert.rejects(create({ buffer: new ArrayBuffer(0) }), /GLB/);
});

// Replace only the GPU boundary; exercise the actual scene, loader and controls.
const gpuShimURL = 'data:text/javascript,' + encodeURIComponent(`
  import * as Real from ${JSON.stringify(import.meta.resolve('three'))};
  export * from ${JSON.stringify(import.meta.resolve('three'))};
  export const renderers = [], generators = [], environments = [], fault = { pmrem: false, renderer: false, pmremConstructor: false, shader: false, pmremShader: false, draw: false };
  const gl = { getProgramInfoLog: () => 'link-log'.repeat(2000), getShaderInfoLog: shader => shader + '-log'.repeat(2000) };
  export class WebGLRenderer {
    constructor(options) { if (fault.renderer) throw new Error('WebGL allocation failed'); this.options = options; this.debug = {}; this.shadowMap = {}; this.info = {}; this.sizes = []; this.targets = []; this.target = null; this.capabilities = { getMaxAnisotropy: () => 16 }; this.renderLists = { dispose: () => this.listsDisposed = true }; renderers.push(this); }
    setPixelRatio(value) { this.pixelRatio = value; }
    getPixelRatio() { return this.pixelRatio; }
    getContext() { return this.options.context; }
    getRenderTarget() { return this.target; }
    getClearColor(value) { return value.copy(this.clearColor || new Real.Color(0)); }
    getClearAlpha() { return 1; }
    setClearColor(value) { this.clearColor = value.clone(); }
    setRenderTarget(value) { this.target = value; if (value && !this.targets.includes(value)) this.targets.push(value); }
    clear() {}
    setSize(...args) { this.sizes.push(args); this.options.canvas.width = args[0]; this.options.canvas.height = args[1]; }
    render(scene, camera) { if (fault.draw) throw new Error('OUT_OF_MEMORY'); if (fault.shader && this.debug.onShaderError) this.debug.onShaderError(gl, 'program', 'vertex', 'fragment'); this.scene = scene; this.camera = camera; this.renders = (this.renders || 0) + 1; }
    dispose() { this.disposed = (this.disposed || 0) + 1; }
  }
  export class PMREMGenerator {
    constructor(renderer) { if (fault.pmremConstructor) throw new Error('PMREM allocation failed'); this.renderer = renderer; generators.push(this); }
    fromScene(room, sigma) {
      if (fault.pmrem) throw new Error('PMREM failed');
      if (fault.pmremShader && this.renderer.debug.onShaderError) this.renderer.debug.onShaderError(gl, 'program', 'vertex', 'fragment');
      const target = new Real.WebGLRenderTarget(1, 1); target.sigma = sigma;
      target.addEventListener('dispose', () => target.disposed = (target.disposed || 0) + 1);
      environments.push(target); return target;
    }
    dispose() { this.disposed = true; }
  }
`);
const gpu = await import(gpuShimURL);
const lifecycleURL = new URL('box-scene.js?cpu-lifecycle', base).href;
const hook = registerHooks({ resolve(specifier, context, next) {
  return next(specifier === 'three' && context.parentURL === lifecycleURL ? gpuShimURL : specifier, context);
} });
let lifecycle;
try { lifecycle = await import(lifecycleURL); } finally { hook.deregister(); }

function runtimeCanvas() {
  const listeners = new Map();
  const canvas = { style: {}, clientWidth: 320, clientHeight: 240,
    addEventListener(name, cb) { listeners.set(name, cb); }, removeEventListener(name) { listeners.delete(name); },
    getRootNode() { return this.ownerDocument; } };
  canvas.ownerDocument = { addEventListener() {}, removeEventListener() {} };
  return { canvas, listeners };
}

test('runtime passes normalized model bounds to adaptive framing for initial, resize and reset views', async () => {
  const runtime = await lifecycle.createBoxScene({ canvas: runtimeCanvas().canvas, context: {}, buffer: triangleGlb(),
    width: 320, height: 320, profile: settings, postprocessing: false });
  try {
    const { camera, scene: world } = gpu.renderers.at(-1);
    const model = world.children.find(node => node.isGroup);
    const bounds = new THREE.Box3().setFromObject(model, true);
    const radius = bounds.getBoundingSphere(new THREE.Sphere()).radius;
    assert.ok(camera.position.length() < math.frameSphere(radius * 1.02, 1, 40).distance * .99,
      'production must use model bounds instead of the legacy sphere fit');
    const pitch = Math.asin(studioDirection.y);
    for (const aspect of [.35, 1, 2.5]) {
      runtime.resize({ width: aspect * 1000, height: 1000 });
      runtime.command({ type: 'reset' });
      near(camera.position.length(), math.frameYawBounds(bounds, aspect, 40, pitch).distance);
      near(runtime.getState().zoom, 1);
    }
  } finally { runtime.dispose(); }
});

test('runtime keeps actual/CSS dimensions separate and preserves SKU/pose/view through resize', async () => {
  const { canvas } = runtimeCanvas(); const states = [];
  const context = { actualWebGL2: true };
  const runtime = await lifecycle.createBoxScene({ canvas, context, buffer: triangleGlb(), width: 640, height: 480,
    displayWidth: 320, displayHeight: 240, profile: { settings }, openness: .4,
    config: { default_pose: 'closed', camera_direction: [2, 1, 3], material_index: 0, sku_colors: { red: '#ff0000' } },
    skuKey: 'red', viewState: { yaw: .7, pitch: -.3, zoom: 1.5 }, onState: state => states.push(state) });
  const renderer = gpu.renderers.at(-1);
  assert.deepEqual(renderer.options, { canvas, context, antialias: true, alpha: false, preserveDrawingBuffer: true });
  assert.equal(renderer.pixelRatio, 1); assert.deepEqual(renderer.sizes[0], [640, 480, false]);
  assert.equal(canvas.style.width, '320px'); assert.equal(canvas.style.height, '240px');
  near(gpu.environments.at(-1).sigma, .04);
  let material; renderer.scene.traverse(node => { if (node.material?.isMeshPhysicalMaterial) material = node.material; });
  assert.equal(material.color.getHexString(), 'ff0000');
  runtime.resize({ width: 600, height: 1000, displayWidth: 300, displayHeight: 500 });
  assert.equal(canvas.style.width, '300px'); assert.equal(canvas.style.height, '500px');
  near(runtime.getState().yaw, .7); near(runtime.getState().pitch, -.3); near(runtime.getState().zoom, 1.5); near(runtime.getState().openness, .4);
  assert.equal(material.color.getHexString(), 'ff0000');
  runtime.command({ type: 'reset' }); near(runtime.getState().openness, .4); near(runtime.getState().zoom, 1);
  assert.equal(material.color.getHexString(), 'ff0000');
  const stateCount = states.length; runtime.render(16); runtime.render(32); assert.ok(states.length > stateCount);
  runtime.setActive(false); assert.equal(runtime.render(48), false);
  runtime.setActive(true); assert.equal(runtime.render(10000), true);
  runtime.setSku('invalid'); assert.notEqual(material.color.getHexString(), 'ff0000');
  runtime.command({ type: 'seek', value: .6 }); near(runtime.getState().openness, .6);
  runtime.dispose(); runtime.dispose(); assert.equal(renderer.disposed, 1); assert.equal(renderer.listsDisposed, true);
  assert.equal(gpu.environments.at(-1).disposed, 1); assert.equal(runtime.render(10001), false);
});

test('runtime honors default open and explicit openness while cancellation tears down listeners', async () => {
  const { canvas, listeners } = runtimeCanvas(); const signal = { aborted: false };
  const runtime = await lifecycle.createBoxScene({ canvas, context: {}, buffer: triangleGlb(), width: 320, height: 240, profile: settings, signal });
  near(runtime.getState().openness, 1); assert.equal(runtime.hasAnimation, false);
  assert.ok(listeners.size > 0); signal.aborted = true; assert.equal(runtime.render(16), false);
  assert.equal(listeners.size, 0); assert.equal(gpu.renderers.at(-1).disposed, 1);
});

test('runtime initialization failure releases renderer, model and PMREM generator', async () => {
  const { canvas } = runtimeCanvas(); gpu.fault.pmrem = true;
  try {
    await assert.rejects(lifecycle.createBoxScene({ canvas, context: {}, buffer: triangleGlb(), width: 320, height: 240, profile: settings }), /PMREM failed/);
    assert.equal(gpu.renderers.at(-1).disposed, 1); assert.equal(gpu.generators.at(-1).disposed, true);
  } finally { gpu.fault.pmrem = false; }
});

test('renderer and PMREM allocation failures are renderer-stage errors, not model failures', async () => {
  for (const kind of ['renderer', 'pmremConstructor', 'pmrem']) {
    gpu.fault[kind] = true;
    try {
      await assert.rejects(lifecycle.createBoxScene({ canvas: runtimeCanvas().canvas, context: {}, buffer: triangleGlb(), width: 320, height: 240, profile: settings }), error => {
        assert.equal(error.stage, 'renderer'); return true;
      });
      if (kind !== 'renderer') assert.equal(gpu.renderers.at(-1).disposed, 1);
    } finally { gpu.fault[kind] = false; }
  }
  const count = gpu.renderers.length;
  await assert.rejects(lifecycle.createBoxScene({ buffer: triangleGlb(true) }), error => {
    assert.equal(error.stage, undefined); return true;
  });
  assert.equal(gpu.renderers.length, count);
});

test('shader failures reject readiness with bounded diagnostics and retain shader stage inside PMREM', async () => {
  for (const kind of ['shader', 'pmremShader']) {
    gpu.fault[kind] = true;
    const { canvas, listeners } = runtimeCanvas();
    try {
      await assert.rejects(lifecycle.createBoxScene({ canvas, context: {}, buffer: triangleGlb(), width: 320, height: 240, profile: settings }), error => {
        assert.equal(error.stage, 'shader'); assert.match(error.message, /shader/i);
        assert.match(error.message, /link-log/); assert.match(error.message, /vertex/); assert.match(error.message, /fragment/);
        assert.ok(error.message.length <= 4096); return true;
      });
      const renderer = gpu.renderers.at(-1);
      assert.equal(renderer.debug.checkShaderErrors, true); assert.equal(renderer.disposed, 1);
      assert.equal(listeners.size, 0); assert.equal(gpu.generators.at(-1).disposed, true);
    } finally { gpu.fault[kind] = false; }
  }
});

test('first-frame allocation failure stays a renderer error and releases the initialized scene', async () => {
  gpu.fault.draw = true;
  const { canvas, listeners } = runtimeCanvas();
  try {
    await assert.rejects(lifecycle.createBoxScene({ canvas, context: {}, buffer: triangleGlb(), width: 320, height: 240, profile: settings }), error => {
      assert.equal(error.stage, 'renderer'); assert.match(error.message, /OUT_OF_MEMORY/); return true;
    });
    assert.equal(gpu.renderers.at(-1).disposed, 1);
    assert.equal(gpu.environments.at(-1).disposed, 1);
    assert.equal(listeners.size, 0);
  } finally { gpu.fault.draw = false; }
});

test('precomputed half-float environment avoids PMREM allocation and no-shadow profiles allocate no floor', async () => {
  const { canvas } = runtimeCanvas();
  gpu.fault.pmrem = true;
  const generatorCount = gpu.generators.length;
  const profile = { ...settings, shadows: { ...settings.shadows, enabled: false } };
  try {
    const runtime = await lifecycle.createBoxScene({ canvas, context: {}, buffer: triangleGlb(), width: 320, height: 240,
      profile, environmentData: { pixels: new Uint16Array(336 * 64 * 4), width: 336, height: 64 } });
    const renderer = gpu.renderers.at(-1); let floors = 0;
    renderer.scene.traverse(node => { if (node.material?.isShadowMaterial) floors++; if (node.isMesh) assert.equal(node.castShadow, false); });
    assert.equal(floors, 0); assert.equal(renderer.shadowMap.enabled, false);
    assert.equal(gpu.generators.length, generatorCount);
    assert.equal(runtime.lightingDiagnostics.source, 'precomputed');
    assert.equal(runtime.lightingDiagnostics.exposure, settings.exposure);
    const environment = renderer.scene.environment;
    let disposed = 0; environment.addEventListener('dispose', () => disposed++);
    runtime.dispose(); assert.equal(disposed, 1);
  } finally { gpu.fault.pmrem = false; }
});

function floatContext() {
  return { RENDERBUFFER: 0x8d41, RGBA16F: 0x881a, DEPTH_COMPONENT24: 0x81a6, SAMPLES: 0x80a9,
    FRAMEBUFFER: 0x8d40, FRAMEBUFFER_COMPLETE: 0x8cd5, OUT_OF_MEMORY: 0x505,
    getExtension: name => name === 'EXT_color_buffer_float' ? {} : null,
    getInternalformatParameter: () => new Int32Array([4, 2]), getError: () => 0,
    getContextAttributes: () => ({ antialias: true }), getParameter: () => 4,
    checkFramebufferStatus: () => 0x8cd5 };
}

test('scene uses postprocessing by default, resizes backing targets and exposes actual diagnostics', async () => {
  const { canvas } = runtimeCanvas(), context = floatContext();
  const runtime = await lifecycle.createBoxScene({ canvas, context, buffer: triangleGlb(), width: 640, height: 480,
    displayWidth: 320, displayHeight: 240, profile: settings });
  const renderer = gpu.renderers.at(-1);
  assert.deepEqual(runtime.renderingDiagnostics, { width: 640, height: 480, pipeline: 'postprocess', effectiveSamples: 4,
    antialias: true, anisotropy: 8, quality:'native', sceneWidth:640, sceneHeight:480 });
  assert.equal(renderer.targets.length, 2);
  runtime.resize({ width: 900, height: 1200, displayWidth: 300, displayHeight: 400 });
  assert.equal(runtime.renderingDiagnostics.width, 900); assert.equal(runtime.renderingDiagnostics.height, 1200);
  assert.equal(canvas.style.width, '300px'); assert.equal(canvas.style.height, '400px');
  renderer.targets.forEach(target => { assert.equal(target.width, 900); assert.equal(target.height, 1200); });
  for (let i=1; i<=70; i++) runtime.render(i*16);
  assert.equal(runtime.renderingDiagnostics.quality, 'enhanced');
  assert.equal(runtime.renderingDiagnostics.width, 900);
  assert.equal(runtime.renderingDiagnostics.sceneWidth, 1125);
  assert.equal(runtime.idle, false, 'automatic orbit must continue');
  runtime.command({type:'seek',value:.5});
  runtime.render(71*16);
  assert.equal(runtime.renderingDiagnostics.quality, 'native');
  let releases = 0; renderer.targets.forEach(target => target.addEventListener('dispose', () => releases++));
  runtime.dispose(); runtime.dispose(); assert.equal(releases, 2);
});

test('explicit direct and unsupported capability paths preserve dimensions and honor no-AA compatibility', async () => {
  for (const [context, postprocessing, antialias, samples] of [[floatContext(), false, true, 4], [{}, true, true, 0], [floatContext(), false, false, 4]]) {
    const runtime = await lifecycle.createBoxScene({ canvas: runtimeCanvas().canvas, context, buffer: triangleGlb(), width: 640, height: 480,
      postprocessing, antialias, profile: settings });
    const renderer = gpu.renderers.at(-1);
    assert.equal(renderer.options.antialias, antialias);
    assert.equal(renderer.targets.length, 0);
    assert.equal(runtime.renderingDiagnostics.pipeline, 'direct');
    assert.equal(runtime.renderingDiagnostics.width, 640); assert.equal(runtime.renderingDiagnostics.height, 480);
    assert.equal(runtime.renderingDiagnostics.effectiveSamples, samples);
    runtime.dispose();
  }
});

test('postprocess allocation failure retains its stage and tears down scene, passes and targets', async () => {
  const context = floatContext(); context.getError = () => context.OUT_OF_MEMORY;
  const { canvas, listeners } = runtimeCanvas();
  await assert.rejects(lifecycle.createBoxScene({ canvas, context, buffer: triangleGlb(), width: 640, height: 480, profile: settings }), error => {
    assert.equal(error.stage, 'postprocess'); assert.equal(error.code, 'OUT_OF_MEMORY'); return true;
  });
  assert.equal(gpu.renderers.at(-1).disposed, 1); assert.equal(listeners.size, 0);
});

test('A7 product normalization to native scene preserves SKU, overrides, fixed lining and empty scope',async()=>{
  const {normalizeProductModel}=await import('../src/utils/product-model.js');
  for(const selection of [
    {material_indices:[0,1,2],material_colors:{7:{1:'#00CC00',2:'#111111'}}},
    {material_indices:[0,1],material_colors:{7:{1:'#00CC00'}},lining:{indices:[2],color:'#111111'}},
    {material_indices:[]},
  ]){
    const {config}=normalizeProductModel({id:7,model:{id:8,url:'https://img.513sjbz.com/box.glb',
      config:{version:2,asset_id:8,sku_colors:{7:'#AB1234'},...selection}}});
    const mats=[0,1,2].map(()=>new THREE.MeshStandardMaterial({color:'#9A9A9A'}));
    const root=new THREE.Group();
    mats.forEach(m=>root.add(new THREE.Mesh(new THREE.BoxGeometry(),m)));
    const parser={associations:new Map(mats.map((m,materials)=>[m,{materials}]))};
    const colors=scene.createMaterialColors(root,parser,config);
    colors.setSku('7');
    assert.deepEqual(mats.map(m=>m.color.getHexString()),selection.material_indices.length?
      ['ab1234','00cc00','111111']:Array(3).fill('9a9a9a'));
  }
});
