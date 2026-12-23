import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PerspectiveCamera } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createWechatPlatform } from '../src/package-model/three/wx-platform.js';
import { createViewController } from '../src/package-model/three/box-scene.js';
const api = await import('../src/package-model/three/native-controller.js').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return null;
  throw error;
});

function fixture() {
  const frames = new Map(), calls = [], events = [];
  let id = 0;
  const native = { requestAnimationFrame(fn) { frames.set(++id, fn); return id; }, cancelAnimationFrame(id) { frames.delete(id); } };
  const platform = { context: { getContextAttributes: () => ({ antialias: true }) }, canvas: {}, disposed: false,
    dispose() { this.disposed = true; calls.push('platform-dispose'); }, updateSize() {}, dispatchTouchEvent(e) { calls.push(e.type); }, ownsObjectURL: () => true };
  const scene = { hasAnimation: true, dispose: () => calls.push('scene-dispose'), render: () => calls.push('render'),
    setActive: value => calls.push(value), setSku: value => calls.push(value), setOpenness: value => calls.push(value), resize: value => calls.push(value), command: value => calls.push(value.type), getState: () => ({ yaw: 1, pitch: .5, zoom: 2, openness: .7 }), diagnostics: { memory: { textures: 5, geometries: 7 }, render: { calls: 8, triangles: 100 } } };
  const options = { canvas: native, api: { getFileSystemManager: () => ({ readFile: ({ success }) => success({ data: new ArrayBuffer(20) }) }) },
    src: 'wxfile://cached.glb', width: 780, height: 1000, displayWidth: 390, displayHeight: 500,
    mode: 'viewer', active: true, onReady: value => events.push(['ready', value]), onLoadError: value => events.push(['error', value]), onState: value => events.push(['state', value]) };
  const dependencies = { createPlatform: () => platform, bindPlatform() {}, createScene: async () => scene, profile: { engine: { version: '0.186.1' } } };
  return { frames, calls, events, platform, scene, options, dependencies };
}

test('probe never reads a model file and pauses by revoking camera ownership, even during startup', async () => {
  const f = fixture(); f.options.mode = 'probe'; f.options.src = '';
  f.options.api.getFileSystemManager = () => { throw Error('probe must not read GLBs'); };
  let params;
  f.dependencies.createScene = async value => { params = value; return f.scene; };
  const controller = api.createNativeController(f.options, f.dependencies);
  await controller.ready;
  assert.equal(params.mode, 'probe'); assert.equal(params.buffer, undefined);
  controller.setActive(false); controller.setActive(true);
  assert.equal(f.platform.disposed, true); assert.equal(f.frames.size, 0);
});

test('unexpected probe initialization errors are renderer failures, never corrupt-model failures', async () => {
  const f = fixture(); f.options.mode = 'probe'; f.options.src = '';
  f.dependencies.createScene = async () => { throw Error('native camera implementation failed'); };
  const controller = api.createNativeController(f.options, f.dependencies); await controller.ready;
  const error = f.events.find(([name]) => name === 'error')[1];
  assert.equal(error.stage, 'renderer'); assert.notEqual(error.code, 'MODEL_PARSE_FAILED');
  assert.equal(f.platform.disposed, true);
});

test('AR forwards its mode and native touch to the runtime, not OrbitControls', async t => {
  const f = fixture(), touches = []; let params;
  f.options.mode = 'ar';
  f.scene.touch = event => touches.push(event.type);
  f.dependencies.createScene = async options => { params = options; return f.scene; };
  const controller = api.createNativeController(f.options, f.dependencies);
  t.after(() => controller.dispose()); await controller.ready;
  assert.equal(params.mode, 'ar');
  controller.touch({ type: 'touchstart' });
  assert.deepEqual(touches, ['touchstart']); assert.ok(!f.calls.includes('touchstart'));
  let cancelled = false; params.signal.addEventListener('abort', () => { cancelled = true; });
  controller.dispose(); assert.equal(cancelled, true);
});

test('AR only announces ready after a rendered compatible camera frame', async t => {
  const f = fixture(); f.options.mode = 'ar'; f.scene.ready = false;
  const controller = api.createNativeController(f.options, f.dependencies);
  t.after(() => controller.dispose()); await controller.ready;
  assert.equal(f.events.filter(([name]) => name === 'ready').length, 0);
  f.scene.ready = true;
  const [id, frame] = [...f.frames][0]; f.frames.delete(id); frame(50);
  assert.equal(f.events.filter(([name]) => name === 'ready').length, 1);
});

test('AR initial clear diagnostics keep the exact native call all the way to the page', async t => {
  const f = fixture(); f.options.mode = 'ar';
  f.scene.render = () => { throw Object.assign(new Error('native clear fault'), { stage: 'renderer', code: 'AR_GL_ERROR',
    phase: 'camera-clear-reset', vkVersion: 'v1', glError: 1282, glCall: 'pixelStorei', glArguments: '3317,4' }); };
  const controller = api.createNativeController(f.options, f.dependencies); t.after(() => controller.dispose());
  await controller.ready;
  const detail = f.events.find(([name]) => name === 'error')[1];
  assert.equal(detail.glCall, 'pixelStorei'); assert.equal(detail.glArguments, '3317,4');
  assert.equal(detail.phase, 'camera-clear-reset'); assert.equal(detail.vkVersion, 'v1');
  assert.equal(f.events.some(([name]) => name === 'ready'), false);
  assert.equal(f.platform.disposed, true);
});

test('pausing AR aborts even pending initialization; it cannot resume an old camera session', async t => {
  const f = fixture(); f.options.mode = 'ar'; let params, finish;
  f.dependencies.createScene = value => { params = value; return new Promise(resolve => { finish = resolve; }); };
  const controller = api.createNativeController(f.options, f.dependencies); t.after(() => controller.dispose());
  await new Promise(resolve => setImmediate(resolve));
  controller.setActive(false);
  assert.equal(params.signal.aborted, true);
  finish(f.scene); await controller.ready;
  controller.setActive(true);
  assert.equal(f.frames.size, 0); assert.equal(f.events.filter(([name]) => name === 'ready').length, 0);
  assert.ok(f.calls.includes('scene-dispose')); assert.equal(f.platform.disposed, true);
});

test('native controller starts one RAF and pauses, resumes and disposes resources', async () => {
  assert.equal(typeof api?.createNativeController, 'function', 'native Three controller is missing');
  const f = fixture(), controller = api.createNativeController(f.options, f.dependencies);
  await controller.ready;
  assert.equal(f.frames.size, 1);
  assert.equal(f.events.find(([type]) => type === 'ready')[1].hasAnimation, true);
  controller.setActive(false);
  assert.equal(f.frames.size, 0);
  controller.setActive(true);
  assert.equal(f.frames.size, 1);
  controller.dispose(); controller.dispose();
  assert.equal(f.frames.size, 0);
  assert.deepEqual(f.calls.filter(x => typeof x === 'string' && x.endsWith('dispose')), ['scene-dispose', 'platform-dispose']);
});

test('settled proofs stop scheduling and wake on input, changes, resize or resume without duplicate RAF', async () => {
  const f = fixture();
  f.scene.idle = true;
  const controller = api.createNativeController(f.options, f.dependencies);
  await controller.ready;
  function drawOnce() {
    assert.equal(f.frames.size, 1);
    const [id, draw] = [...f.frames][0];
    f.frames.delete(id); draw(20);
    assert.equal(f.frames.size, 0);
  }
  drawOnce();
  for (const wake of [
    () => controller.touch({ type:'touchstart' }), () => controller.command({type:'open'}),
    () => controller.setSku('2'), () => controller.setOpenness(.5),
    () => controller.resize({width:400,height:540}),
  ]) {
    wake(); wake(); drawOnce();
  }
  controller.setActive(false); controller.setSku('3');
  assert.equal(f.frames.size, 0);
  controller.setActive(true); drawOnce();
  controller.dispose();
});

test('initial inactive models render a valid frame after resize and before pausing for a static poster', async () => {
  const f = fixture(); let active = true, painted = false;
  f.options.active = false;
  f.scene.resize = () => { painted = false; };
  f.scene.setActive = value => { active = value; };
  f.scene.render = () => { if (active) painted = true; };
  f.options.onReady = () => assert.equal(painted, true, 'resize must not leave a blank paused canvas');
  const controller = api.createNativeController(f.options, f.dependencies);
  await controller.ready;
  assert.equal(painted, true); assert.equal(active, false); assert.equal(f.frames.size, 0);
  controller.dispose();
});

test('pause cancels platform pointers before disabling the scene and ignores late touch events', async t => {
  const f = fixture();
  const createScene = t.mock.method(f.dependencies, 'createScene');
  const controller = api.createNativeController(f.options, f.dependencies);
  t.after(() => controller.dispose());
  await controller.ready;
  const before = { ...controller.state };
  f.calls.length = 0;
  controller.touch({ type: 'touchstart', changedTouches: [{ identifier: 0, x: 100, y: 200 }] });
  controller.setActive(false);
  assert.deepEqual(f.calls, ['touchstart', 'touchcancel', false]);
  assert.equal(f.frames.size, 0);
  assert.deepEqual(controller.state, before);
  assert.deepEqual(f.events.filter(([type]) => type === 'state').at(-1)[1], before);
  for (const type of ['touchend', 'touchcancel', 'touchstart', 'touchmove']) controller.touch({ type });
  assert.deepEqual(f.calls, ['touchstart', 'touchcancel', false], 'hidden input must stay ignored');
  controller.setActive(false);
  assert.equal(f.calls.filter(value => value === 'touchcancel').length, 1, 'repeated pause must not recancel');
  controller.setActive(true);
  assert.equal(f.frames.size, 1);
  assert.equal(createScene.mock.calls.length, 1, 'resume must retain the scene');
  assert.equal(f.platform.disposed, false);
});

test('pause during loading still cancels the platform and resumes the same pending scene', async t => {
  const f = fixture();
  let finish;
  f.dependencies.createScene = () => new Promise(resolve => { finish = resolve; });
  const controller = api.createNativeController(f.options, f.dependencies);
  t.after(() => controller.dispose());
  await new Promise(resolve => setImmediate(resolve));
  controller.touch({ type: 'touchstart', changedTouches: [{ identifier: 0, x: 100, y: 200 }] });
  controller.setActive(false);
  assert.ok(f.calls.includes('touchcancel'));
  finish(f.scene);
  await controller.ready;
  assert.equal(f.frames.size, 0);
  assert.equal(f.calls.filter(value => value === false).length, 1);
  assert.equal(f.platform.disposed, false);
  controller.setActive(true);
  assert.equal(f.frames.size, 1);
});

test('real adapter and OrbitControls clear one or two paused pointers without changing pose', async t => {
  const f = fixture();
  let platform, controls, view, camera, sceneCount = 0;
  f.options.canvas.width = 1; f.options.canvas.height = 1;
  f.options.canvas.getContext = () => ({ texStorage2D() {}, getContextAttributes: () => ({ antialias: true }) });
  f.options.api.env = { USER_DATA_PATH: 'wxfile://controller-test' };
  f.options.api.getFileSystemManager = () => ({ mkdirSync() {}, readFile: ({ success }) => success({ data: new ArrayBuffer(20) }) });
  f.dependencies.createPlatform = (native, options) => (platform = createWechatPlatform(native, options));
  f.dependencies.createScene = async ({ canvas }) => {
    sceneCount++;
    camera = new PerspectiveCamera(40, 390 / 500, .01, 200);
    controls = new OrbitControls(camera, canvas);
    view = createViewController({ camera, controls, radius: 1 });
    controls.autoRotate = false;
    return { ...f.scene, getState: () => ({ ...view.getState(), openness: .7 }),
      setActive(value) { view.setActive(value); f.calls.push(value); },
      dispose() { controls.dispose(); f.calls.push('scene-dispose'); } };
  };
  const controller = api.createNativeController(f.options, f.dependencies);
  t.after(() => controller.dispose());
  await controller.ready;
  const touch = (identifier, x) => ({ identifier, x, y: 200 });
  const send = (type, changedTouches) => controller.touch({ type, changedTouches });
  let cancels = 0;
  platform.canvas.addEventListener('pointercancel', () => cancels++);
  for (const count of [1, 2]) {
    const fingers = [touch(0, 100), ...(count === 2 ? [touch(7, 200)] : [])];
    send('touchstart', fingers);
    send('touchmove', [touch(0, 120)]);
    const before = { ...controller.state }, position = camera.position.clone(), rotation = camera.quaternion.clone();
    const previousCancels = cancels;
    controller.setActive(false);
    assert.equal(cancels - previousCancels, count, 'all tracked fingers must be cancelled');
    assert.deepEqual(controls._pointers, []);
    assert.deepEqual(controls._pointerPositions, {});
    assert.equal(controls.state, -1);
    assert.equal(platform.document.listeners.get('pointermove')?.size ?? 0, 0);
    assert.equal(platform.document.listeners.get('pointerup')?.size ?? 0, 0);
    assert.equal(controls.enabled, false);
    assert.equal(f.frames.size, 0);
    assert.deepEqual(controller.state, before, 'pause must preserve yaw, pitch, zoom and openness');
    assert.ok(camera.position.equals(position));
    assert.ok(camera.quaternion.equals(rotation));
    send('touchend', fingers);
    send('touchcancel', []);
    send('touchmove', [touch(0, 180)]);
    controller.setActive(true);
    assert.equal(controls.enabled, true);
    assert.equal(f.frames.size, 1);
    assert.deepEqual(controller.state, before);
    // Disable inertia only for the measurement, after checking production pause behavior.
    controls.enableDamping = false;
    controls.update(0);
    const resumed = { ...controller.state };
    send('touchstart', [touch(9, 100)]);
    assert.deepEqual(controls._pointers, [9]);
    send('touchmove', [touch(9, 140)]);
    assert.ok(Math.abs(controller.state.yaw - resumed.yaw) > .1, 'fresh single finger must rotate, not pinch');
    assert.ok(Math.abs(controller.state.zoom - resumed.zoom) < 1e-10);
    send('touchend', [touch(9, 140)]);
    assert.deepEqual(controls._pointers, []);
    assert.deepEqual(controls._pointerPositions, {});
    controls.enableDamping = true;
  }
  assert.equal(sceneCount, 1);
  assert.equal(platform.disposed, false);
  controller.dispose();
  controller.setActive(false);
  assert.equal(cancels, 3, 'disposed controller must not dispatch more cancellation');
  assert.equal(platform.disposed, true);
  assert.equal(f.frames.size, 0);
  assert.deepEqual(f.calls.filter(value => value === 'scene-dispose'), ['scene-dispose']);
});

test('a new native scene revokes the previous active scene', async () => {
  assert.ok(api);
  const first = fixture(), second = fixture();
  const a = api.createNativeController(first.options, first.dependencies);
  await a.ready;
  const b = api.createNativeController(second.options, second.dependencies);
  await b.ready;
  assert.equal(first.platform.disposed, true);
  assert.equal(first.frames.size, 0);
  b.dispose();
});

test('a disposed pending initialization never emits ready or starts a frame', async () => {
  assert.ok(api);
  const f = fixture();
  let finish;
  f.dependencies.createScene = () => new Promise(resolve => { finish = resolve; });
  const controller = api.createNativeController(f.options, f.dependencies);
  await new Promise(resolve => setImmediate(resolve));
  controller.dispose();
  finish(f.scene);
  await controller.ready;
  assert.equal(f.frames.size, 0);
  assert.equal(f.events.length, 0);
  assert.ok(f.calls.includes('scene-dispose'));
});

test('color, pose and size changes made during loading apply before ready', async () => {
  assert.ok(api);
  const f = fixture();
  let finish;
  f.dependencies.createScene = () => new Promise(resolve => { finish = resolve; });
  const controller = api.createNativeController(f.options, f.dependencies);
  await new Promise(resolve => setImmediate(resolve));
  controller.setSku('blue');
  controller.setOpenness(.2);
  controller.resize({ width: 900, height: 1200, displayWidth: 300, displayHeight: 400 });
  finish(f.scene);
  await controller.ready;
  assert.ok(f.calls.includes('blue'));
  assert.ok(f.calls.includes(.2));
  assert.ok(f.calls.some(value => value.width === 900));
  assert.equal(f.events.find(([type]) => type === 'ready')[1].width, 900);
  controller.dispose();
});

test('throttled final scene state is flushed even when the next frame has no changes', async t => {
  assert.ok(api);
  let clock = 1000, notify;
  t.mock.method(Date, 'now', () => clock);
  const f = fixture();
  f.dependencies.createScene = async options => { notify = options.onState; return f.scene; };
  const controller = api.createNativeController(f.options, f.dependencies);
  await controller.ready;
  notify({ yaw: 1, pitch: .5, zoom: 2, openness: .7 });
  clock = 1001;
  notify({ yaw: 1, pitch: .5, zoom: 2, openness: .2 });
  clock = 1110;
  const [id, callback] = [...f.frames][0]; f.frames.delete(id); callback(16);
  assert.equal(f.events.filter(([type]) => type === 'state').at(-1)[1].openness, .2);
  controller.dispose();
});

test('capability and model failures stay distinct and do not silently downgrade', async () => {
  assert.ok(api);
  for (const [stage, code] of [['capability', 'WEBGL2_UNSUPPORTED'], ['asset', 'MODEL_PARSE_FAILED']]) {
    const f = fixture();
    f.dependencies.createScene = async () => { throw Object.assign(new Error('broken'), { stage, code }); };
    const controller = api.createNativeController(f.options, f.dependencies);
    await controller.ready;
    assert.equal(f.events[0][0], 'error');
    assert.equal(f.events[0][1].code, code);
    assert.equal(f.events[0][1].stage, stage);
    assert.equal(f.frames.size, 0);
  }
});

test('commands, size, SKU and all touch gestures reach only the active viewer', async () => {
  assert.ok(api);
  const f = fixture(), controller = api.createNativeController(f.options, f.dependencies);
  await controller.ready;
  controller.setSku('23'); controller.command({ type: 'toggle' }); controller.setOpenness(.3);
  controller.resize({ width: 900, height: 1200, displayWidth: 300, displayHeight: 400 });
  controller.touch({ type: 'touchend' });
  assert.ok(f.calls.includes('23') && f.calls.includes('toggle') && f.calls.includes(.3) && f.calls.includes('touchend'));
  assert.ok(f.events.some(([type]) => type === 'state'));
  controller.dispose();
  const preview = fixture(); preview.options.mode = 'preview';
  const p = api.createNativeController(preview.options, preview.dependencies);
  await p.ready; p.touch({ type: 'touchmove' });
  assert.ok(preview.calls.includes('touchmove'));
  p.dispose();
});

test('native controller forwards explicit pipeline options and actual ready diagnostics', async () => {
  const f = fixture(); let received;
  f.options.mode = 'preview'; f.options.postprocessing = false; f.options.antialias = false;
  f.scene.renderingDiagnostics = { width: 778, height: 998, pipeline: 'direct', effectiveSamples: 0, antialias: false, anisotropy: 8 };
  f.dependencies.createScene = async options => { received = options; return f.scene; };
  const controller = api.createNativeController(f.options, f.dependencies);
  await controller.ready;
  assert.equal(received.mode, 'viewer');
  assert.equal(received.postprocessing, false); assert.equal(received.antialias, false);
  const ready = f.events.find(([type]) => type === 'ready')[1];
  for (const [key, value] of Object.entries(f.scene.renderingDiagnostics)) assert.equal(ready[key], value);
  controller.dispose();
});

test('postprocess initialization and allocation errors retain classification without internal retries', async () => {
  for (const code of ['POSTPROCESS_INIT_FAILED', 'OUT_OF_MEMORY']) {
    const f = fixture(); let attempts = 0;
    f.dependencies.createScene = async () => { attempts++; throw Object.assign(new Error('failed'), { stage: 'postprocess', phase: 'init', code }); };
    const controller = api.createNativeController(f.options, f.dependencies); await controller.ready;
    assert.equal(attempts, 1);
    assert.deepEqual(f.events[0], ['error', { stage: 'postprocess', phase: 'init', code, message: 'failed' }]);
    assert.equal(f.platform.disposed, true);
  }
});

test('reset and seek immediately publish their final state before a resize can snapshot it', async t => {
  t.mock.method(Date, 'now', () => 1000);
  for (const type of ['reset', 'seek']) {
    const f = fixture(); let state = { yaw: 1, pitch: .5, zoom: 2, openness: .7 }, notify;
    f.scene.getState = () => state;
    f.scene.command = command => {
      state = command.type === 'reset' ? { ...state, yaw: 0, pitch: .2, zoom: 1 } : { ...state, openness: command.value };
      notify(state);
    };
    f.dependencies.createScene = async options => { notify = options.onState; return f.scene; };
    const controller = api.createNativeController(f.options, f.dependencies); await controller.ready;
    controller.command({ type, value: .3 });
    const last = f.events.filter(([event]) => event === 'state').at(-1)[1];
    assert.deepEqual(last, state, `${type} state must bypass the 100ms throttle`);
    controller.dispose();
  }
});
