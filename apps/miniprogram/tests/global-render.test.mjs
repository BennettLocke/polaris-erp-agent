import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createLightingLoader } from '../src/package-model/three/lighting-assets.js';
import * as THREE from 'three';
import { normalizeProductModel } from '../src/utils/product-model.js';
import { resolveProfile } from '../src/package-model/three/global-profile.js';
import { setupLights } from '../src/package-model/three/global-lights.js';
import { createViewController } from '../src/package-model/three/box-scene.js';

function profile() {
  const value = structuredClone(resolveProfile(null));
  Object.assign(value.settings, { exposure: 1.1, view: { front: 180, yaw: -50, pitch: 20 },
    shadows: { enabled: true }, motion: { spin: false } });
  Object.assign(value.settings.reflection, { mode: 'follow', anchorYaw: 130 });
  value.settings.lights.forEach((light, i) => Object.assign(light, {
    type: ['directional', 'point', 'spot'][i], kelvin: 0, cone: 30,
    follow: ['horizontal', 'fixed', 'full'][i], anchorYaw: 130, anchorPitch: 20
  }));
  return value;
}

async function device() {
  const binary = async path => Uint8Array.from(await readFile(new URL(path, import.meta.url))).buffer;
  const files = new Map([
    ['temp', await binary('../scripts/studio-map.bin')],
    ['package-model/wxcomponents/three-scene/room-environment.bin',
      await binary('../src/package-model/wxcomponents/three-scene/room-environment.bin')],
  ]);
  const fs = {
    readFile: ({ filePath, success, fail }) => files.has(filePath) ? success({data: files.get(filePath)}) : fail(),
    writeFile: ({ filePath, data, success }) => { files.set(filePath, data); success(); },
  };
  return {
    files, fs, downloads: [], env: { USER_DATA_PATH: 'user' }, getFileSystemManager: () => fs,
    downloadFile({url, success, fail}) {
      this.downloads.push(url);
      if (this.offline) fail();
      else success({statusCode: 200, tempFilePath: 'temp'});
    },
  };
}

test('only the original mall light rig upgrades to gift soft light; edited lights and frozen proofs stay exact', async () => {
  const original = structuredClone(resolveProfile(null));
  const settings = original.settings;
  Object.assign(settings, {
    fillSky: '#ffffff', fillGround: '#d4dce0', exposure: .7,
    reflection: { enabled: true, mode: 'soft', yaw: 180, intensity: .8, anchorYaw: 0 },
    fill: { enabled: true, intensity: .32 },
    lights: [[154.5005,38,1.35,'#ffffff'],[-118,-40,.65,'#e6efff'],[-30,42,1.15,'#fff0dc']]
      .map(([azimuth,elevation,intensity,color]) => ({ azimuth, elevation, intensity, color, distance: 7,
        kelvin: 0, cone: 30, type: 'directional', follow: 'fixed', anchorYaw: 154.6154, anchorPitch: 25.8462 })),
  });
  settings.view.yaw = -19;
  const api = await device(), load = createLightingLoader();
  const current = await load({renderProfile: original}, api);
  assert.deepEqual(current.profile.settings.lights, resolveProfile(null).settings.lights);
  assert.equal(current.profile.settings.exposure, .75);
  assert.equal(current.profile.settings.view.yaw, -19);
  assert.equal(settings.exposure, .7);
  assert.equal(api.downloads.length, 0);
  for (const change of [s => s.lights[2].intensity = 1.16, s => s.exposure = .72, s => s.reflection.yaw = 178]) {
    const custom = structuredClone(original);
    change(custom.settings);
    assert.deepEqual((await load({renderProfile:custom}, api)).profile.settings, custom.settings);
  }
  const meta = JSON.parse(await readFile(new URL('../src/package-model/three/room-environment.json', import.meta.url)));
  api.files.set('snapshot', new TextEncoder().encode(JSON.stringify(original)).buffer);
  const lighting = { profile:'snapshot', environment:'package-model/wxcomponents/three-scene/room-environment.bin', meta };
  const proof = await load({config:{proof:{lighting}}}, api);
  assert.deepEqual(proof.profile, original);
});

test('soft is bundled; studio and follow share the unchanged map across scenes and launches', async () => {
  const api = await device();
  const load = createLightingLoader();
  assert.equal((await load({}, api)).environmentData.metadata.environment, 'SoftStudio');
  assert.equal(api.downloads.length, 0);
  const follow = profile(), studio = profile();
  studio.settings.reflection.mode = 'studio';
  const [a,b] = await Promise.all([load({renderProfile:follow}, api), load({renderProfile:studio}, api)]);
  assert.equal(a.environmentData, b.environmentData);
  assert.equal(a.profile.settings.reflection.mode, 'follow');
  assert.equal(b.profile.settings.reflection.mode, 'studio');
  const digest = bytes => createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
  assert.deepEqual(api.downloads, ['https://img.513sjbz.com/model_environments/' + digest(api.files.get('temp')) + '.bin']);
  assert.equal(digest(a.environmentData.pixels.buffer), '939b4597f9e575809348035c12f1470988fcfe101baa686e39e943220ec46cbb');
  api.offline = true;
  const cached = await createLightingLoader()({renderProfile:studio}, api);
  assert.deepEqual(cached.environmentData.pixels, a.environmentData.pixels);
  assert.equal(api.downloads.length, 1);
});

test('corrupt cache or download and offline startup do not poison future loads', async () => {
  const api = await device();
  const load = createLightingLoader(), params = {renderProfile:profile()};
  const good = api.files.get('temp'), bad = good.slice(0);
  new Uint8Array(bad)[0] ^= 1;
  api.files.set('user/sj-studio-map.bin', bad);
  api.files.set('temp', bad);
  const fallback = await load(params, api);
  assert.equal(fallback.environmentData.metadata.environment, 'SoftStudio');
  assert.equal(fallback.profile.settings.exposure, 1.1);
  assert.deepEqual(fallback.profile.settings.view, params.renderProfile.settings.view);
  api.offline = true;
  assert.equal((await load(params, api)).environmentData.metadata.environment, 'SoftStudio');
  api.offline = false;
  api.files.set('temp', good);
  assert.equal((await load(params, api)).environmentData.metadata.environment, 'RoomEnvironment');
  assert.equal(api.files.get('user/sj-studio-map.bin'), good);
  assert.equal(api.downloads.length, 3);
});

test('storage quota does not change the verified environment', async () => {
  const api = await device();
  api.fs.writeFile = ({fail}) => fail();
  const {environmentData} = await createLightingLoader()({renderProfile:profile()}, api);
  assert.equal(environmentData.metadata.environment, 'RoomEnvironment');
});

test('detail carries global lights but cannot override animation or shadows', () => {
  const raw = profile();
  const model = normalizeProductModel({ model_id: 1, model_url: 'https://img.513sjbz.com/a.glb', render_profile: raw });
  const { settings } = resolveProfile(model.renderProfile);
  assert.equal(settings.exposure, 1.1);
  assert.equal(settings.shadows.enabled, false);
  assert.equal(settings.motion, undefined);
  assert.equal(settings.environment.type, 'RoomEnvironment');
  raw.settings.reflection.mode = 'soft';
  assert.equal(resolveProfile(raw).settings.environment.type, 'SoftStudio');
  raw.settings.reflection.mode = 'studio';
  assert.equal(resolveProfile(raw).settings.environment.type, 'RoomEnvironment');
});

test('unsupported, empty or corrupt settings use original profile without partial updates', () => {
  for (const bad of [{ lights: [null] }, {lights: Array(7).fill(profile().settings.lights[0])},
    { view: {} }, { reflection: {} }, { fillSky: 'red' }, { exposure: 0 }]) {
    const raw = profile();
    Object.assign(raw.settings, bad);
    assert.equal(resolveProfile(raw), resolveProfile(null));
  }
  assert.equal(resolveProfile({...profile(), engine: { version: 'old' }}), resolveProfile(null));
});

test('different light types follow absolute angles without accumulating or moving fixed lights', () => {
  const scene = new THREE.Scene();
  const rig = setupLights(scene, resolveProfile(profile()).settings);
  const [key, point, spot] = scene.children;
  assert.ok(key.isDirectionalLight && point.isPointLight && spot.isSpotLight);
  const start = scene.children.map(l => l.position.clone());
  rig.orient(-45, 10);
  assert.ok(!key.position.equals(start[0]) && point.position.equals(start[1]) && !spot.position.equals(start[2]));
  rig.orient(130, 20);
  assert.equal(scene.environmentRotation.y, THREE.MathUtils.degToRad(profile().settings.reflection.yaw));
  scene.children.forEach((l,i) => assert.ok(l.position.distanceTo(start[i]) < 1e-6));
  rig.dispose();
  assert.equal(scene.children.length, 0);
});

test('reset uses global initial view, resume and resize retain manual view and spin', () => {
  const camera = new THREE.PerspectiveCamera(40, 1, .1, 100);
  const controls = { touches: {}, target: new THREE.Vector3(), update() {} };
  const view = createViewController({ camera, controls, radius: 2, initialView: resolveProfile(profile()).settings.view,
    viewState: { yaw: .5, pitch: .2, zoom: 1.1 } });
  view.resize(.6);
  assert.ok(Math.abs(view.getState().yaw - .5) < 1e-6);
  view.reset();
  assert.ok(Math.abs(THREE.MathUtils.radToDeg(view.getState().yaw) - 130) < 1e-6);
  assert.ok(Math.abs(THREE.MathUtils.radToDeg(view.getState().pitch) - 20) < 1e-6);
  assert.equal(controls.autoRotate, true);
});

test('individual disabled lamps survive validation and do not illuminate the product', () => {
  const raw = profile();
  raw.settings.lights[1].enabled = false;
  const {settings} = resolveProfile(raw);
  assert.equal(settings.lights[1].enabled, false);
  const scene = new THREE.Scene();
  const rig = setupLights(scene, settings);
  assert.equal(scene.children.filter(l => l.isLight).length, 2);
  assert.ok(!scene.children.some(l => l.isPointLight));
  rig.dispose();
});
