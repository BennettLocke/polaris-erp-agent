import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import * as THREE from 'three';
import { buildModelRenderConfig } from '../src/utils/model-render.js';

const load = async name => {
  const url = new URL(`../src/package-model/three/${name}.js`, import.meta.url);
  return existsSync(url) ? import(url) : {};
};
const renderer = await load('ar-scene');
const tracking = await load('ar-tracking');
const background = await load('ar-background');
const helper = (api, key) => { assert.equal(typeof api[key], 'function', `${key} must exist`); return api[key]; };
const cameraFrame = () => {
  const source = new THREE.PerspectiveCamera(55, .6, .01, 100);
  source.position.set(.2, .4, 1); source.lookAt(0, 0, 0); source.updateMatrixWorld();
  return { camera: { viewMatrix: source.matrixWorldInverse.toArray(), getProjectionMatrix: () => source.projectionMatrix.toArray() } };
};

test('AR receives VK view/projection directly and never applies ordinary viewer framing', () => {
  const apply = helper(renderer, 'applyArCamera'), target = new THREE.PerspectiveCamera(), frame = cameraFrame();
  assert.equal(apply(target, frame), true);
  assert.deepEqual(target.matrixWorldInverse.toArray(), frame.camera.viewMatrix);
  assert.deepEqual(target.projectionMatrix.toArray(), frame.camera.getProjectionMatrix());
  assert.ok(Math.abs(target.position.x - .2) < 1e-6);
  const identity = target.matrixWorld.clone().multiply(target.matrixWorldInverse);
  identity.elements.forEach((value, index) => assert.ok(Math.abs(value - (index % 5 === 0 ? 1 : 0)) < 1e-6));
});

test('invalid camera or singular matrices cannot produce misleading AR positioning', () => {
  const apply = helper(renderer, 'applyArCamera'), target = new THREE.PerspectiveCamera();
  for (const frame of [null, {}, { camera: {} }, { camera: { viewMatrix: Array(16).fill(0), getProjectionMatrix: () => Array(16).fill(0) } }]) {
    assert.equal(apply(target, frame), false);
  }
  const frame = cameraFrame(); frame.camera.viewMatrix[2] = NaN;
  assert.equal(apply(target, frame), false);
});

test('AR density caps at two and two million pixels without changing layout aspect', () => {
  for (const [width, height] of [[390, 844], [1200, 2400], [844, 390]]) {
    const size = buildModelRenderConfig({ width, height, pixelRatio: 4, mode: 'ar' });
    assert.ok(size.pixelRatio <= 2); assert.ok(size.width * size.height <= 2000000);
    assert.ok(Math.abs(size.width / size.height - width / height) < .003);
  }
});

test('tracking hides stale placement and requires new confirmation after frame interruption', () => {
  const state = helper(tracking, 'createArTracking')({ now: () => 0 });
  assert.equal(state.update({ valid: true, timestamp: 1, hit: true, now: 0 }).phase, 'ready-to-place');
  state.place();
  assert.equal(state.update({ valid: true, timestamp: 2, hit: false, now: 34 }).phase, 'placed');
  assert.equal(state.update({ valid: true, timestamp: 2, hit: false, now: 900 }).phase, 'lost');
  assert.equal(state.getState().showModel, false);
  assert.equal(state.update({ valid: true, timestamp: 3, hit: true, now: 1000 }).phase, 'ready-to-place');
  assert.equal(state.getState().showModel, false, 'recovered camera must not silently revive an old anchor');
  state.place(); assert.equal(state.getState().showModel, true);
  state.rePlace(); assert.equal(state.getState().showModel, false);
});

test('tracking timeout does not become a device capability failure and is retryable', () => {
  const state = helper(tracking, 'createArTracking')({ now: () => 0 });
  assert.equal(state.update({ valid: true, timestamp: 1, hit: false, now: 21000 }).phase, 'scan-timeout');
  state.rePlace(21001);
  assert.equal(state.update({ valid: true, timestamp: 2, hit: false, now: 21002 }).phase, 'scanning');
  assert.equal(state.update({ valid: true, timestamp: 3, hit: true, now: 21035 }).phase, 'ready-to-place');
});

test('a repeated stale camera frame cannot keep readiness or allow the first placement', () => {
  const state = helper(tracking, 'createArTracking')({ now: () => 0 });
  state.update({ valid: true, timestamp: 1, hit: true, now: 0 });
  const stale = state.update({ valid: true, timestamp: 1, hit: true, now: 900 });
  assert.equal(stale.phase, 'lost'); assert.equal(state.place(), false);
  assert.equal(state.update({ valid: true, timestamp: 2, hit: true, now: 934 }).phase, 'ready-to-place');
  assert.equal(state.getState().showModel, false);
});

test('a renderer construction failure after parsing a valid GLB is not classified as asset corruption', async () => {
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }] }));
  const length = Math.ceil(json.length / 4) * 4, buffer = new ArrayBuffer(20 + length), header = new DataView(buffer);
  for (const [offset, value] of [[0, 0x46546c67], [4, 2], [8, buffer.byteLength], [12, length], [16, 0x4e4f534a]]) header.setUint32(offset, value, true);
  const content = new Uint8Array(buffer, 20); content.fill(32); content.set(json);
  await assert.rejects(renderer.createArScene({ buffer, width: 320, height: 700,
    canvas: { width: 1, height: 1, style: {}, addEventListener() {}, removeEventListener() {} },
    context: { getContextAttributes() { throw new Error('GPU allocation failed'); } } }), error => {
    assert.equal(error.stage, 'renderer'); assert.equal(error.code, 'AR_RENDERER_INIT_FAILED'); return true;
  });
});

test('camera compositor uses WebGL2 YUV shaders without model exposure or tone mapping', () => {
  const shaders = helper(background, 'arBackgroundShaders')();
  assert.match(shaders.vertex, /#version 300 es/);
  assert.match(shaders.fragment, /yTexture/); assert.match(shaders.fragment, /uvTexture/);
  assert.doesNotMatch(shaders.fragment, /ACES|exposure|toneMapping|FXAA/);
});

test('native camera textures explicitly request the official YUV format', () => {
  const gl = {};
  for (const name of ['createProgram', 'createShader', 'createVertexArray', 'createBuffer', 'getUniformLocation']) gl[name] = () => ({});
  for (const name of ['shaderSource', 'compileShader', 'attachShader', 'linkProgram', 'bindVertexArray', 'bindBuffer', 'bufferData',
    'enableVertexAttribArray', 'vertexAttribPointer', 'deleteShader', 'deleteBuffer', 'deleteVertexArray', 'deleteProgram']) gl[name] = () => {};
  gl.getShaderParameter = gl.getProgramParameter = () => true; gl.getAttribLocation = () => 0;
  gl.getParameter = () => null; gl.getError = () => 0; gl.NO_ERROR = 0;
  const compositor = background.createArBackground(gl);
  let called = false;
  assert.equal(compositor.render({ getCameraTexture(context, format) {
    called = true; assert.equal(context, gl); assert.equal(format, 'yuv'); return null;
  }, getDisplayTransform: () => [1,0,0,0,1,0,0,0,1] }, 390, 844), false);
  assert.equal(called, true); compositor.dispose();
});
