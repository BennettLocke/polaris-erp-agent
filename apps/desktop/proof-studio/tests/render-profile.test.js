import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene, DirectionalLight, HemisphereLight, Mesh, PlaneGeometry, ShadowMaterial, ACESFilmicToneMapping, SRGBColorSpace } from 'three';

const profile = await import('../src/render-profile.js').catch((error) => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return null;
  throw error;
});

test('portable profile preserves the miniapp defaults and pinned engine', () => {
  assert.equal(typeof profile?.serializeProfile, 'function', 'standalone render profile is missing');
  const saved = JSON.parse(profile.serializeProfile(profile.DEFAULT_PROFILE));
  assert.deepEqual(saved.engine, { name: 'three', version: '0.186.1' });
  assert.equal(saved.settings.exposure, .85);
  assert.equal(saved.settings.environment.type, 'RoomEnvironment');
  assert.equal(saved.settings.environment.sigma, .04);
  assert.equal(saved.settings.toneMapping, 'ACESFilmic');
  assert.equal(saved.settings.outputColorSpace, 'srgb');
  assert.deepEqual(profile.parseProfile(JSON.stringify(saved)), profile.DEFAULT_PROFILE);
});

test('light switches preserve intensities and update the actual scene', () => {
  assert.ok(profile, 'render profile must exist');
  const scene = new Scene();
  const key = new DirectionalLight();
  const fill = new HemisphereLight();
  const ground = new Mesh(new PlaneGeometry(), new ShadowMaterial());
  const renderer = { shadowMap: {} };
  const settings = profile.normalizeProfile({ ...profile.DEFAULT_PROFILE, enabled: { key: false, fill: false, environment: false }, lighting: { intensity: 2.8, fill: .9, environment: 1.4 }, shadows: { enabled: false } });
  profile.applyProfile({ scene, keyLight: key, fillLight: fill, ground, renderer }, settings);
  assert.equal(key.intensity, 0);
  assert.equal(fill.intensity, 0);
  assert.equal(scene.environmentIntensity, 0);
  assert.equal(settings.lighting.intensity, 2.8);
  assert.equal(ground.visible, false);
  assert.equal(renderer.shadowMap.enabled, false);
  assert.equal(renderer.toneMapping, ACESFilmicToneMapping);
  assert.equal(renderer.outputColorSpace, SRGBColorSpace);
  profile.applyProfile({ scene, keyLight: key, fillLight: fill, ground, renderer }, { ...settings, enabled: { key: true, fill: true, environment: true }, shadows: { enabled: true, opacity: .23 } });
  assert.equal(key.intensity, 2.8);
  assert.equal(fill.intensity, .9);
  assert.equal(scene.environmentIntensity, 1.4);
  assert.equal(ground.material.opacity, .23);
  ground.geometry.dispose(); ground.material.dispose();
});

test('all tunable settings survive a complete JSON round-trip', () => {
  assert.ok(profile);
  const values = profile.normalizeProfile({ lighting: { azimuth: -123, elevation: 66, color: '#eebb88', intensity: 3.25, fill: 1.25, environment: .75 }, enabled: { key: true, fill: false, environment: true }, fillSky: '#abcdef', fillGround: '#123456', exposure: 1.2, background: '#112233', shadows: { enabled: false, opacity: .3 } });
  assert.deepEqual(profile.parseProfile(profile.serializeProfile(values)), values);
});

test('bad versions, malformed files, non-finite values and unsupported renderers are rejected', () => {
  assert.ok(profile);
  const valid = JSON.parse(profile.serializeProfile(profile.DEFAULT_PROFILE));
  for (const changed of [null, {}, { ...valid, version: 9 }, { ...valid, engine: { name: 'three', version: '0.187.0' } }, { ...valid, settings: { ...valid.settings, exposure: 999 } }, { ...valid, settings: { ...valid.settings, enabled: { key: 'false' } } }, { ...valid, settings: { ...valid.settings, toneMapping: 'Linear' } }]) {
    assert.throws(() => profile.parseProfile(JSON.stringify(changed)));
  }
  assert.throws(() => profile.parseProfile('broken'));
  const bounded = profile.normalizeProfile({ exposure: Infinity, shadows: { opacity: 7 }, background: 'red' });
  assert.equal(bounded.exposure, .85);
  assert.equal(bounded.shadows.opacity, 1);
  assert.equal(bounded.background, '#edf0f2');
});

test('new browser drafts round-trip independently of old studio preferences', () => {
  assert.ok(profile);
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  storage.setItem('glb-preview:lighting:v1', JSON.stringify({ version: 1, settings: { intensity: 2.7 } }));
  storage.setItem('glb-preview:render-profile:v1', profile.serializeProfile({ exposure: 1.5 }));
  assert.deepEqual(profile.readProfile(storage), profile.DEFAULT_PROFILE);
  assert.equal(profile.writeProfile(storage, { ...profile.DEFAULT_PROFILE, exposure: 1.1 }), true);
  assert.equal(profile.readProfile(storage).exposure, 1.1);
  const blocked = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } };
  assert.deepEqual(profile.readProfile(blocked), profile.DEFAULT_PROFILE);
  assert.equal(profile.writeProfile(blocked, profile.DEFAULT_PROFILE), false);
});

test('miniapp yaw offset applies once and never changes serialized angles', () => {
  const scene = new Scene(), keyLight = new DirectionalLight(), fillLight = new HemisphereLight();
  const ground = new Mesh(new PlaneGeometry(), new ShadowMaterial()), renderer = { shadowMap: {} };
  for (let i = 0; i < 3; i++) {
    const result = profile.applyProfile({scene, keyLight, fillLight, ground, renderer}, profile.DEFAULT_PROFILE);
    assert.equal(result.lighting.azimuth, -27);
    assert.equal(scene.environmentRotation.y, Math.PI);
    assert.ok(Math.abs(Math.atan2(keyLight.position.x, keyLight.position.z)*180/Math.PI - 153) < 1e-8);
    assert.equal(ground.visible, false);
    assert.equal(keyLight.castShadow, false);
    assert.equal(renderer.shadowMap.enabled, false);
  }
});
