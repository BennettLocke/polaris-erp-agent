import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { PerspectiveCamera, REVISION } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createViewController } from '../src/package-model/three/box-scene.js';
const module = await import('../src/package-model/three/wx-platform.js').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return null;
  throw error;
});

function fixture(webgl2 = true) {
  const files = new Map(), images = [];
  const context = { texStorage2D() {}, getParameter() {}, getContextAttributes: () => ({ antialias: true }) };
  const native = { width: 1, height: 1, getContext: type => type === 'webgl2' && webgl2 ? context : null,
    requestAnimationFrame: () => 17, cancelAnimationFrame() {}, createImage() { const image = {}; images.push(image); return image; } };
  const api = { env: { USER_DATA_PATH: 'wxfile://usr' }, getFileSystemManager: () => ({ mkdirSync() {}, writeFileSync(path, bytes) { files.set(path, bytes); }, unlinkSync(path) { files.delete(path); } }) };
  return { native, api, files, images, context };
}

function touch(identifier, x, y = 200) { return { identifier, x, y }; }

function controlsFixture(t) {
  const f = fixture();
  const descriptors = Object.getOwnPropertyDescriptors(f.native);
  const platform = module.createWechatPlatform(f.native, { api: f.api, width: 390, height: 500 });
  const camera = new PerspectiveCamera(45, 390 / 500, .1, 100);
  camera.position.set(0, 0, 10);
  const controls = new OrbitControls(camera, platform.canvas);
  controls.enablePan = false;
  const send = (type, changedTouches, touches = changedTouches) => platform.dispatchTouchEvent({ type, changedTouches, touches });
  t.after(() => {
    controls.dispose();
    platform.dispose();
    assert.deepEqual(Object.getOwnPropertyDescriptors(f.native), descriptors, 'touch handling must not patch the native canvas');
  });
  return { platform, camera, controls, send };
}

function assertIdle(controls, platform) {
  assert.deepEqual(controls._pointers, []);
  assert.deepEqual(controls._pointerPositions, {});
  assert.equal(controls.state, -1);
  assert.equal(platform.document.listeners.get('pointermove')?.has(controls._onPointerMove) ?? false, false);
  assert.equal(platform.document.listeners.get('pointerup')?.has(controls._onPointerUp) ?? false, false);
}

test('wx touch drag rotates the real pinned OrbitControls exactly once and releases pointer zero', t => {
  assert.equal(REVISION, '186');
  const { platform, camera, controls, send } = controlsFixture(t);
  const initialPosition = camera.position.clone(), initialRotation = camera.quaternion.clone();
  const update = t.mock.method(controls, 'update');
  let changes = 0;
  controls.addEventListener('change', () => changes++);
  send('touchstart', [touch(0, 100)]);
  assert.deepEqual(controls._pointers, [0]);
  send('touchmove', [touch(0, 160)]);
  assert.ok(camera.position.distanceTo(initialPosition) > 1, 'document pointermove must rotate the camera');
  assert.ok(camera.quaternion.angleTo(initialRotation) > .1);
  assert.ok(Math.abs(controls.getAzimuthalAngle() + 2 * Math.PI * 60 / 500) < 1e-10);
  assert.equal(changes, 1, 'one native move must cause one controls update');
  assert.equal(update.mock.calls.length, 1, 'the controls move listener must not run twice');
  send('touchend', [touch(0, 160)], []);
  assertIdle(controls, platform);
});

test('viewer two-finger translation survives resize and resets to the original centre', t => {
  const {camera, controls, send} = controlsFixture(t);
  const view = createViewController({ camera, controls, radius: 2 });
  const a = touch(1,100), b = touch(2,200);
  send('touchstart',[a]); send('touchstart',[b],[a,b]);
  const end = [touch(1,130,230),touch(2,230,230)];
  send('touchmove',end); send('touchend',end,[]);
  const state = view.getState();
  assert.ok(controls.target.length() > .01);
  assert.ok(Math.abs(state.zoom - 1) < 1e-6);
  view.resize(1);
  assert.deepEqual(view.getState().pan,state.pan);
  view.reset(); assert.equal(controls.target.length(),0);
});

test('wx two-finger pinch zooms then the remaining finger rotates after the first lifts', t => {
  const { platform, camera, controls, send } = controlsFixture(t);
  const a = touch(0, 100), b = touch(7, 200);
  const initialDistance = controls.getDistance();
  send('touchstart', [a], [a]);
  send('touchstart', [b], [a, b]);
  assert.deepEqual(controls._pointers, [0, 7]);
  const movedA = touch(0, 80), movedB = touch(7, 220);
  send('touchmove', [movedA, movedB], [movedA, movedB]);
  assert.ok(controls.getDistance() < initialDistance, 'spreading fingers must zoom in');
  assert.ok(Math.abs(initialDistance / controls.getDistance() - 1.4) < 1e-10);
  send('touchend', [movedA], [movedB]);
  assert.deepEqual(controls._pointers, [7]);
  const before = camera.position.clone(), yaw = controls.getAzimuthalAngle();
  send('touchmove', [touch(7, 250)], [touch(7, 250)]);
  assert.ok(camera.position.distanceTo(before) > .1, 'remaining finger must rotate');
  assert.ok(Math.abs(controls.getAzimuthalAngle() - yaw + 2 * Math.PI * 30 / 500) < 1e-10);
  send('touchend', [touch(7, 250)], []);
  assertIdle(controls, platform);
});

test('wx all-finger end and cancel leave no pointers and allow another real gesture', t => {
  const { platform, camera, controls, send } = controlsFixture(t);
  for (const [type, changed] of [
    ['touchend', [touch(0, 100), touch(1, 200)]],
    ['touchcancel', [touch(0, 100), touch(1, 200)]],
    ['touchcancel', []],
    ['touchcancel', undefined],
  ]) {
    send('touchstart', [touch(0, 100), touch(1, 200)]);
    send(type, changed, []);
    assertIdle(controls, platform);
    const before = camera.position.clone();
    send('touchstart', [touch(0, 100)]);
    send('touchmove', [touch(0, 120)]);
    assert.ok(camera.position.distanceTo(before) > .1, `gesture after ${type} must work`);
    send('touchend', [touch(0, 120)], []);
    assertIdle(controls, platform);
  }
});

test('pointer events bubble as one event with stable target and cancelable defaults', t => {
  const { platform, send } = controlsFixture(t);
  const { canvas, document } = platform;
  const calls = [];
  let dispatched;
  canvas.addEventListener('pointermove', function (event) {
    dispatched = event;
    calls.push('canvas');
    assert.equal(this, canvas);
    assert.equal(event.target, canvas);
    assert.equal(event.currentTarget, canvas);
    assert.equal(event.bubbles, true);
    assert.equal(event.cancelable, true);
    assert.equal(event.defaultPrevented, false);
    event.preventDefault();
  });
  document.addEventListener('pointermove', function (event) {
    calls.push('document');
    assert.equal(this, document);
    assert.equal(event, dispatched);
    assert.equal(event.target, canvas);
    assert.equal(event.currentTarget, document);
    assert.equal(event.defaultPrevented, true);
  });
  send('touchstart', [touch(0, 100)]);
  send('touchmove', [touch(0, 120)]);
  assert.deepEqual(calls, ['canvas', 'document']);
  assert.equal(dispatched.currentTarget, null);
  const event = { type: 'custom', bubbles: true, cancelable: false };
  canvas.addEventListener('custom', e => e.preventDefault());
  assert.equal(canvas.dispatchEvent(event), true);
  assert.equal(event.defaultPrevented, false);
  assert.equal(canvas.dispatchEvent({ ...event, cancelable: true }), false);
});

test('stopPropagation keeps canvas siblings but blocks document controls until removed', t => {
  const { platform, camera, controls, send } = controlsFixture(t);
  let siblingCalls = 0, documentCalls = 0;
  const stop = event => event.stopPropagation();
  platform.canvas.addEventListener('pointermove', stop);
  platform.canvas.addEventListener('pointermove', () => siblingCalls++);
  platform.document.addEventListener('pointermove', () => documentCalls++);
  send('touchstart', [touch(0, 100)]);
  const before = camera.position.clone();
  send('touchmove', [touch(0, 120)]);
  assert.ok(camera.position.equals(before));
  assert.equal(siblingCalls, 1);
  assert.equal(documentCalls, 0);
  platform.canvas.removeEventListener('pointermove', stop);
  send('touchmove', [touch(0, 140)]);
  assert.ok(camera.position.distanceTo(before) > .1);
  assert.equal(siblingCalls, 2);
  assert.equal(documentCalls, 1);
  send('touchend', [touch(0, 140)], []);
  assertIdle(controls, platform);
});

test('listener removal and stopImmediatePropagation apply within the current dispatch', t => {
  const { platform, send } = controlsFixture(t);
  const calls = [];
  const removed = () => calls.push('removed');
  platform.canvas.addEventListener('pointermove', () => {
    calls.push('first');
    platform.canvas.removeEventListener('pointermove', removed);
  });
  platform.canvas.addEventListener('pointermove', removed);
  platform.document.addEventListener('pointermove', event => {
    calls.push('document');
    event.stopImmediatePropagation();
  });
  platform.document.addEventListener('pointermove', removed);
  send('touchmove', [touch(0, 100)]);
  assert.deepEqual(calls, ['first', 'document']);
});

test('controls unmount during dispatch removes pending document listeners and stale effects', t => {
  const { platform, camera, controls, send } = controlsFixture(t);
  send('touchstart', [touch(0, 100)]);
  platform.document.addEventListener('pointermove', () => controls.dispose());
  // Reconnect so teardown runs before the controls listener in the same snapshot.
  controls.dispose();
  controls.connect(platform.canvas);
  send('touchstart', [touch(0, 100)]);
  const before = camera.position.clone();
  send('touchmove', [touch(0, 120)]);
  assert.ok(camera.position.equals(before));
  assertIdle(controls, platform);
  send('touchmove', [touch(0, 140)]);
  send('touchend', [touch(0, 140)], []);
  assert.ok(camera.position.equals(before));
  platform.dispose();
  send('touchstart', [touch(0, 100)]);
  send('touchmove', [touch(0, 160)]);
  assert.ok(camera.position.equals(before));
  assert.equal(platform.canvas.listeners.size, 0);
  assert.equal(platform.document.listeners.size, 0);
});

test('platform disposal at canvas stops bubbling and later changed touches', t => {
  const { platform, send } = controlsFixture(t);
  let calls = 0;
  platform.canvas.addEventListener('pointermove', () => { calls++; platform.dispose(); });
  platform.canvas.addEventListener('pointermove', () => calls++);
  platform.document.addEventListener('pointermove', () => calls++);
  send('touchmove', [touch(0, 100), touch(1, 200)]);
  assert.equal(calls, 1);
});

test('scoped ArrayBuffer uses a native brand check across realms, never a forged tag', () => {
  assert.ok(module);
  const foreign = vm.runInNewContext('new ArrayBuffer(8)');
  assert.equal(foreign instanceof module.ArrayBuffer, true);
  assert.equal(new module.ArrayBuffer(8).byteLength, 8);
  assert.equal(({ [Symbol.toStringTag]: 'ArrayBuffer', byteLength: 8 }) instanceof module.ArrayBuffer, false);
  assert.equal(Object.create(module.ArrayBuffer.prototype) instanceof module.ArrayBuffer, false);
});

test('scoped abort controllers compose cancellation once and expose the reason', () => {
  assert.equal(typeof module?.AbortController, 'function');
  const a = new module.AbortController(), b = new module.AbortController();
  const combined = module.AbortSignal.any([a.signal, b.signal]);
  let calls = 0;
  combined.addEventListener('abort', () => calls++);
  b.abort(new Error('cancelled'));
  a.abort();
  assert.equal(calls, 1);
  assert.equal(combined.aborted, true);
  assert.throws(() => combined.throwIfAborted(), /cancelled/);
});

test('native adapter requires real WebGL2 and separates display and drawing-buffer sizes', () => {
  assert.equal(typeof module?.createWechatPlatform, 'function', 'native Three platform is missing');
  const f = fixture();
  const platform = module.createWechatPlatform(f.native, { api: f.api, width: 390, height: 500 });
  module.bindPlatform(platform);
  assert.equal(platform.context, f.context);
  platform.canvas.width = 1170;
  assert.equal(f.native.width, 1170);
  assert.equal(platform.canvas.clientWidth, 390);
  platform.updateSize({ width: 420, height: 600 });
  assert.equal(platform.canvas.clientWidth, 420);
  platform.dispose();
  const unsupported = fixture(false);
  assert.throws(() => module.createWechatPlatform(unsupported.native, { api: unsupported.api, width: 390, height: 500 }), /WebGL2/);
});

test('embedded image bytes are written unchanged and object URLs are reclaimed', () => {
  assert.ok(module);
  const f = fixture();
  const platform = module.createWechatPlatform(f.native, { api: f.api, width: 390, height: 500 });
  module.bindPlatform(platform);
  const bytes = Uint8Array.of(0, 255, 17, 81);
  const blob = new module.Blob([bytes], { type: 'image/png' });
  const url = module.URL.createObjectURL(blob);
  assert.ok(url.startsWith('wxfile://usr/'));
  assert.deepEqual(new Uint8Array(f.files.get(url)), bytes);
  module.URL.revokeObjectURL(url);
  assert.equal(f.files.size, 0);
  const image = module.document.createElementNS('', 'img');
  let loadedThis;
  image.addEventListener('load', function () { loadedThis = this; });
  image.onload();
  assert.equal(loadedThis, image);
  const url2 = module.URL.createObjectURL(new module.Blob([bytes], { type: 'image/jpeg' }));
  assert.ok(f.files.has(url2));
  platform.dispose();
  assert.equal(f.files.size, 0);
  assert.throws(() => module.URL.createObjectURL(blob), /disposed|active/i);
});

test('touch bridge forwards every pointer and normalizes cancel, without mutating native canvas', () => {
  assert.ok(module);
  const f = fixture();
  const platform = module.createWechatPlatform(f.native, { api: f.api, width: 390, height: 500 });
  const events = [];
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) platform.canvas.addEventListener(type, event => events.push([type, event.pointerId, event.clientX, event.clientY]));
  platform.dispatchTouchEvent({ type: 'touchstart', changedTouches: [{ identifier: 0, x: 10, y: 20 }, { identifier: 1, x: 40, y: 50 }] });
  platform.dispatchTouchEvent({ type: 'touchmove', changedTouches: [{ identifier: 0, x: 15, y: 21 }, { identifier: 1, x: 42, y: 52 }] });
  platform.dispatchTouchEvent({ type: 'touchcancel', changedTouches: [] });
  assert.deepEqual(events.map(value => value.slice(0, 2)), [['pointerdown', 0], ['pointerdown', 1], ['pointermove', 0], ['pointermove', 1], ['pointercancel', 0], ['pointercancel', 1]]);
  assert.equal(f.native.addEventListener, undefined);
  platform.dispose();
});

test('teardown rejects pending images and old blob ownership cannot leak into a new scene', () => {
  assert.ok(module);
  const f = fixture();
  const first = module.createWechatPlatform(f.native, { api: f.api, width: 390, height: 500 });
  module.bindPlatform(first);
  const blob = new module.Blob([Uint8Array.of(1)], { type: 'image/png' });
  let errors = 0;
  const image = module.document.createElementNS('', 'img');
  image.addEventListener('error', () => errors++);
  first.dispose();
  assert.equal(errors, 1);
  const secondFixture = fixture();
  const second = module.createWechatPlatform(secondFixture.native, { api: secondFixture.api, width: 390, height: 500 });
  module.bindPlatform(second);
  assert.throws(() => module.URL.createObjectURL(blob), /disposed/);
  assert.equal(secondFixture.files.size, 0);
  second.dispose();
});
