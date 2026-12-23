import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene, DirectionalLight, HemisphereLight } from 'three';

const lighting = await import('../src/lighting.js').catch((error) => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return null;
  throw error;
});

test('custom lighting controls have an independent state module', () => {
  assert.equal(typeof lighting?.applyLighting, 'function', 'lighting controls are not implemented');
});

test('light azimuth and elevation produce correct world-space directions', () => {
  assert.ok(lighting, 'lighting module must exist');
  const front = lighting.lightPosition(0, 30, 10);
  assert.ok(Math.abs(front.x) < 1e-8 && Math.abs(front.y - 5) < 1e-8 && front.z > 8);
  const right = lighting.lightPosition(90, 30, 10);
  assert.ok(right.x > 8 && Math.abs(right.z) < 1e-8);
  const back = lighting.lightPosition(180, 30, 10);
  assert.ok(back.z < -8);
  assert.ok(Math.abs(Math.hypot(...Object.values(back)) - 10) < 1e-8);
});

test('lighting values are bounded and invalid stored values cannot break rendering', () => {
  assert.ok(lighting, 'lighting module must exist');
  const state = lighting.normalizeLighting({ azimuth: 500, elevation: -40, intensity: 20, environment: -1, fill: Infinity, color: 'red' });
  assert.equal(state.azimuth, 180);
  assert.equal(state.elevation, 5);
  assert.equal(state.intensity, 5);
  assert.equal(state.environment, 0);
  assert.equal(state.fill, lighting.DEFAULT_LIGHTING.fill);
  assert.equal(state.color, '#ffffff');
  assert.deepEqual(lighting.normalizeLighting(null), lighting.DEFAULT_LIGHTING);
});

test('controls update the actual Three lights, independent of model materials', () => {
  assert.ok(lighting, 'lighting module must exist');
  const scene = new Scene();
  const key = new DirectionalLight();
  const fill = new HemisphereLight();
  const state = lighting.applyLighting(scene, key, fill, { azimuth: -90, elevation: 30, intensity: 3, environment: 0, fill: 0, color: '#ffe0aa' });
  assert.equal(key.intensity, 3);
  assert.equal(key.color.getHexString(), 'ffe0aa');
  assert.ok(key.position.x < 0 && Math.abs(key.position.z) < 1e-8);
  assert.equal(scene.environmentIntensity, 0);
  assert.equal(fill.intensity, 0);
  assert.equal(state.color, '#ffe0aa');
});

test('lighting preferences round-trip without leaking an invalid schema', () => {
  assert.ok(lighting, 'lighting module must exist');
  const values = new Map();
  const storage = { setItem: (key, value) => values.set(key, value), getItem: (key) => values.get(key) ?? null };
  assert.equal(lighting.writeLighting(storage, { ...lighting.DEFAULT_LIGHTING, azimuth: -120 }), true);
  assert.equal(lighting.readLighting(storage).azimuth, -120);
  for (const value of ['broken', '{"version":9,"settings":{"intensity":0}}', 'null']) {
    const bad = { getItem: () => value };
    assert.deepEqual(lighting.readLighting(bad), lighting.DEFAULT_LIGHTING);
  }
  const unavailable = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } };
  assert.deepEqual(lighting.readLighting(unavailable), lighting.DEFAULT_LIGHTING);
  assert.equal(lighting.writeLighting(unavailable, lighting.DEFAULT_LIGHTING), false);
});

test('presets contain different reproducible angles and reset matches the miniapp', () => {
  assert.ok(lighting, 'lighting module must exist');
  const { studio, side, rim } = lighting.LIGHTING_PRESETS;
  assert.deepEqual(lighting.LIGHTING_PRESETS.miniapp, lighting.DEFAULT_LIGHTING);
  assert.equal(lighting.oppositeAzimuth(studio.azimuth), 45);
  assert.equal(lighting.oppositeAzimuth(side.azimuth), -65);
  assert.equal(lighting.oppositeAzimuth(rim.azimuth), -145);
  assert.notEqual(side.azimuth, studio.azimuth);
  assert.notEqual(rim.azimuth, side.azimuth);
  for (const state of [studio, side, rim]) assert.deepEqual(lighting.normalizeLighting(state), state);
});
