import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import { Matrix4 } from 'three';
const url = new URL('../src/package-model/three/ar-probe.js', import.meta.url);
const probe = existsSync(url) ? await import(url) : {};
const identity = () => new Matrix4().toArray();
function fixture() {
  const calls = [], states = []; let time = 0, painted = true, timestamp = 1, hit = identity(), frameEnabled = true, nativeVersion = 'v2';
  const frame = () => ({ timestamp, camera: { viewMatrix: identity(), getProjectionMatrix: () => identity() } });
  const session = { version: 'v2', get actualVersion() { return nativeVersion; },
    getFrame: () => frameEnabled ? frame() : null, hitTest: () => hit, dispose: () => calls.push('session-dispose') };
  const gl = { FRAMEBUFFER: 1, COLOR_BUFFER_BIT: 2, DEPTH_BUFFER_BIT: 4, NO_ERROR: 0,
    DRAW_BUFFER0: 5, NONE: 0, BACK: 6, SCISSOR_TEST: 7, getParameter: () => 6, isEnabled: () => false, disable() {}, enable() {},
    bindFramebuffer() {}, viewport() {}, clearColor() {}, colorMask() {}, clear() { calls.push('clear'); }, getError: () => 0 };
  const canvas = {};
  const options = { canvas, context: gl, width: 780, height: 1440, displayWidth: 390, displayHeight: 720,
    onState: value => states.push(value) };
  const dependencies = { now: () => time, createSession: async value => { calls.push(['session', value]); return session; },
    createBackground: () => ({ render: () => painted, dispose: () => calls.push('background-dispose') }),
    createReticle: () => ({ render: matrix => calls.push(['reticle', matrix]), dispose: () => calls.push('reticle-dispose') }) };
  return { options, dependencies, calls, states, canvas, session, gl,
    set time(value) { time = value; }, set timestamp(value) { timestamp = value; }, set painted(value) { painted = value; },
    set hit(value) { hit = value; }, set frameEnabled(value) { frameEnabled = value; }, set nativeVersion(value) { nativeVersion = value; } };
}
async function create(f) { assert.equal(typeof probe.createArProbeScene, 'function'); return probe.createArProbeScene(f.options, f.dependencies); }
test('minimal probe measures backing canvas before startup and only reports ready after a compatible painted fresh frame', async () => {
  const f = fixture(), runtime = await create(f);
  assert.equal(f.canvas.width, 780); assert.equal(f.canvas.height, 1440);
  assert.equal(runtime.ready, false); assert.equal(f.calls.filter(v => Array.isArray(v) && v[0] === 'session').length, 1);
  runtime.render(0);
  assert.equal(runtime.ready, true); assert.equal(runtime.getState().phase, 'plane-found');
  assert.equal(runtime.getState().cameraDisplayed, true); assert.equal(runtime.getState().planeSeen, true);
  assert.equal(runtime.getState().actualVersion, 'v2');
  assert.equal(f.calls.filter(v => Array.isArray(v) && v[0] === 'reticle').length, 1);
  runtime.dispose(); runtime.dispose();
  for (const key of ['session-dispose', 'background-dispose', 'reticle-dispose']) assert.equal(f.calls.filter(v => v === key).length, 1);
});
test('camera success without a hit is not plane success; timeout or stale frames never certify hardware unsupported', async () => {
  const f = fixture(); f.hit = null; const runtime = await create(f); runtime.render(0);
  assert.equal(runtime.getState().phase, 'camera-ready'); assert.equal(runtime.getState().planeSeen, false);
  f.time = 21000; f.timestamp = 2; runtime.render(21000);
  assert.equal(runtime.getState().phase, 'scan-timeout'); assert.equal(runtime.getState().cameraDisplayed, true);
  f.time = 22000; runtime.render(22000); assert.equal(runtime.getState().phase, 'stale');
  assert.equal(runtime.getState().currentCamera, false);
  runtime.dispose();
});
test('missing camera textures cannot pass and first-frame timeout disposes without hiding the actual phase', async () => {
  const f = fixture(); f.painted = false; const runtime = await create(f);
  runtime.render(0); assert.equal(runtime.ready, false); assert.equal(runtime.getState().cameraDisplayed, false);
  f.time = 11000;
  assert.throws(() => runtime.render(11000), { code: 'AR_CAMERA_FRAME_TIMEOUT', phase: 'probe-camera-frame' });
  runtime.dispose();
});
test('probe pause/abort releases the session and cannot render or resume later', async () => {
  const f = fixture(), abort = new AbortController(); f.options.signal = abort.signal;
  const runtime = await create(f); runtime.render(0); abort.abort();
  const count = f.calls.length; assert.equal(runtime.render(40), false); runtime.setActive(true);
  assert.equal(f.calls.length, count);
});
test('an explicitly forced request returning V1 is rejected, never labeled true physical AR', async () => {
  const f = fixture(); f.options.probeForce = true; f.nativeVersion = 'v1';
  await assert.rejects(create(f), { code: 'AR_VERSION_MISMATCH', stage: 'capability' });
  assert.ok(f.calls.includes('session-dispose'));
});

test('SDK-disabled draw buffers recover only when required, and the clear cannot be clipped by SDK scissor state', async () => {
  const f = fixture(); let draw = f.gl.NONE, scissor = true; const restores = [];
  f.gl.getParameter = () => draw; f.gl.isEnabled = () => scissor;
  f.gl.drawBuffers = values => { restores.push(values); draw = values[0]; };
  f.gl.disable = () => { scissor = false; }; f.gl.enable = () => { scissor = true; };
  f.gl.clear = () => assert.equal(scissor, false);
  const runtime = await create(f); runtime.render(0); f.time = 40; f.timestamp = 2; runtime.render(40);
  assert.deepEqual(restores, [[f.gl.BACK]]); assert.equal(scissor, true); runtime.dispose();
});
