import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { Matrix4 } from 'three';
import { AbortController as NativeAbortController } from '../src/package-model/three/wx-platform.js';

const url = new URL('../src/package-model/three/vk-session.js', import.meta.url);
const apiModule = existsSync(url) ? await import(url) : {};
function create(options) {
  assert.equal(typeof apiModule.createVkSession, 'function', 'createVkSession must be implemented');
  return apiModule.createVkSession(options);
}
const matrix = () => new Matrix4().toArray();
function fixture(supported = ['v2', 'v1'], deferred = false) {
  const listeners = new Map(), history = [], tracking = [], errors = [], resizes = [];
  let startCallback, frame = { camera: { viewMatrix: matrix(), transform: matrix(), getProjectionMatrix: () => matrix() }, timestamp: 100 }, results = [{ transform: matrix() }];
  const session = {
    start(callback) { history.push(['start']); startCallback = callback; if (!deferred) callback(); },
    on(name, callback) { listeners.set(name, callback); history.push(['on', name]); },
    off(name, callback) { assert.equal(listeners.get(name), callback); listeners.delete(name); history.push(['off', name]); },
    stop() { history.push(['stop']); }, destroy() { history.push(['destroy']); },
    getVKFrame(w, h) { history.push(['frame', w, h]); return frame; },
    hitTest(x, y, reset) { history.push(['hit', x, y, reset]); return results; },
  };
  const gl = {};
  const api = { isVKSupport(version) { history.push(['support', version]); return supported.includes(version); }, createVKSession(config) { history.push(['create', config]); return session; } };
  return { api, gl, session, history, listeners, tracking, errors, resizes,
    options: { api, gl, onTracking: value => tracking.push(value), onError: error => errors.push(error), onResize: size => resizes.push(size) },
    start: error => startCallback(error), setFrame: value => { frame = value; }, get frame() { return frame; }, setResults: value => { results = value; } };
}

test('native startup error code and requested VK version survive classification and cleanup', async () => {
  const f = fixture(['v2'], true), pending = create(f.options);
  f.start({ errCode: -1001, errMsg: 'VK native initialization failed' });
  await assert.rejects(pending, error => {
    assert.equal(error.code, 'AR_SESSION_START_FAILED'); assert.equal(error.nativeCode, -1001);
    assert.equal(error.vkVersion, 'v2'); return true;
  });
  assert.equal(f.history.filter(row => row[0] === 'stop').length, 1);
  assert.equal(f.history.filter(row => row[0] === 'destroy').length, 1);
});

test('select v2 first, bind supplied GL and horizontal mode, and return the actual VKFrame unchanged', async () => {
  const f = fixture(), service = await create(f.options);
  assert.equal(service.version, 'v2'); assert.equal(service.metric, true);
  assert.deepEqual(f.history.find(row => row[0] === 'create')[1], { version: 'v2', track: { plane: { mode: 1 } }, gl: f.gl });
  assert.equal(service.getFrame(800, 600), f.frame);
  assert.ok(f.history.some(row => row[0] === 'frame' && row[1] === 800 && row[2] === 600));
  assert.deepEqual(f.history.filter(row => row[0] === 'support'), [['support', 'v2']]);
  service.dispose();
});

test('v1-only devices cannot create an effect-scale AR session', async () => {
  const f = fixture(['v1']);
  await assert.rejects(create(f.options), { code: 'AR_UNSUPPORTED', stage: 'capability' });
  assert.equal(f.history.some(row => row[0] === 'create'), false);
  assert.deepEqual(f.history.filter(row => row[0] === 'support'), [['support', 'v2']]);
});

test('forced V2 is explicit, SDK-gated and reports the actual native version rather than assuming it', async () => {
  const f = fixture(['v1']); f.api.getAppBaseInfo = () => ({ SDKVersion: '3.6.5' }); f.session.version = 'v2';
  const service = await create({ ...f.options, forceV2: true });
  assert.equal(service.actualVersion, 'v2');
  assert.equal(f.history.find(row => row[0] === 'create')[1].track.plane.force, true);
  service.dispose();
  for (const sdk of ['3.6.4', '', 'bad']) {
    const old = fixture(['v1']); old.api.getAppBaseInfo = () => ({ SDKVersion: sdk });
    await assert.rejects(create({ ...old.options, forceV2: true }), { code: 'AR_UNSUPPORTED' });
    assert.equal(old.history.some(row => row[0] === 'create'), false);
  }
});

test('forced sessions need a matching V2 horizontal anchor; request options and hits alone are not evidence', async () => {
  const f = fixture(['v1']); f.api.getAppBaseInfo = () => ({ SDKVersion: '3.6.5' });
  f.session.config = { version: 'v2' };
  const service = await create({ ...f.options, forceV2: true });
  assert.equal(service.metric, false);
  const a = { id: 0, type: 0, transform: matrix() };
  f.listeners.get('addAnchors')([a]);
  assert.equal(service.metric, true);
  assert.equal(service.matchesPlane(matrix()), true);
  assert.equal(service.matchesPlane(new Matrix4().makeTranslation(0, .12, 0).toArray()), false);
  f.listeners.get('updateAnchors')([{ ...a, transform: new Matrix4().makeRotationX(Math.PI / 2).toArray() }]);
  assert.equal(service.metric, false);
  f.listeners.get('addAnchors')([a]);
  f.listeners.get('removeAnchors')([a]);
  assert.equal(service.metric, false);
  service.dispose();
});

test('missing capability function or no supported version explicitly reject without creating a fake camera', async () => {
  for (const mutate of [f => { delete f.api.isVKSupport; }, () => {}]) {
    const f = fixture([]); mutate(f);
    await assert.rejects(() => create(f.options), /support|capability/i);
    assert.equal(f.history.some(row => row[0] === 'create'), false); assert.equal(f.errors.length, 1);
  }
});

test('hitTest clamps normalized coordinates and returns only the first valid horizontal transform', async () => {
  const f = fixture(), service = await create(f.options);
  const horizontal = matrix(), vertical = new Matrix4().makeRotationX(Math.PI / 2).toArray();
  f.setResults([{ transform: vertical }, { transform: [NaN] }, { transform: horizontal }, { transform: matrix() }]);
  assert.deepEqual(service.hitTest(-2, 3), horizontal);
  assert.deepEqual(f.history.find(row => row[0] === 'hit'), ['hit', 0, 1, false]);
  const count = f.history.length; assert.equal(service.hitTest(NaN, .5), null); assert.equal(f.history.length, count);
  f.setResults([{ matrix: matrix() }, { transform: vertical }]); assert.equal(service.hitTest(.5, .5), null);
  service.dispose();
});

test('tracking false conservatively follows each known plane removal, never null frames or invented camera confidence', async () => {
  const f = fixture(), service = await create(f.options);
  const a = { id: 1, type: 0, transform: matrix() }, b = { id: 2, type: 0, transform: matrix() };
  f.listeners.get('addAnchors')([a, b]); assert.deepEqual(f.tracking, [true]);
  f.setFrame(null); assert.equal(service.getFrame(10, 10), null); assert.deepEqual(f.tracking, [true]);
  f.listeners.get('removeAnchors')([a]); assert.deepEqual(f.tracking, [true, false]);
  f.listeners.get('removeAnchors')([b]); assert.deepEqual(f.tracking, [true, false]);
  f.listeners.get('updateAnchors')([a]); assert.deepEqual(f.tracking, [true, false, true]);
  service.dispose(); assert.deepEqual(f.tracking, [true, false, true, false]);
});

test('removing a known plane invalidates placement even while another survives; unrelated and duplicate removals do nothing', async () => {
  const f = fixture(), service = await create(f.options);
  const a = { id: 0, type: 0, transform: matrix() }, b = { id: 2, type: 0, transform: matrix() };
  f.listeners.get('addAnchors')([a, b]);
  f.listeners.get('removeAnchors')([{ id: 0 }]); assert.deepEqual(f.tracking, [true, false]);
  f.listeners.get('updateAnchors')([b]); assert.deepEqual(f.tracking, [true, false, true]);
  f.listeners.get('removeAnchors')([{ id: 0 }, { id: 99 }]); assert.deepEqual(f.tracking, [true, false, true]);
  f.listeners.get('addAnchors')([{ id: 3, type: 1, transform: matrix() }]);
  f.listeners.get('removeAnchors')([{ id: 3 }]); assert.deepEqual(f.tracking, [true, false, true]);
  f.listeners.get('removeAnchors')([{ id: 2 }]); assert.deepEqual(f.tracking, [true, false, true, false]);
  service.dispose();
});

test('resize forwards the verified event payload, disposal removes listeners and guards queued callbacks', async () => {
  const f = fixture(), service = await create(f.options), queued = [...f.listeners.values()];
  const size = { width: 640, height: 480 }; f.listeners.get('resize')(size); assert.equal(f.resizes[0], size);
  service.dispose(); service.dispose(); queued.forEach(callback => callback([{ id: 3, type: 0, transform: matrix() }]));
  assert.equal(f.resizes.length, 1); assert.equal(f.listeners.size, 0);
  assert.equal(f.history.filter(row => row[0] === 'stop').length, 1); assert.equal(f.history.filter(row => row[0] === 'destroy').length, 1);
  const count = f.history.length; assert.equal(service.getFrame(10, 10), null); assert.equal(service.hitTest(.5, .5), null); service.resetPlane();
  assert.equal(f.history.length, count);
});

test('failed starts stop and destroy, suppress late callbacks, and never downgrade v2', async () => {
  const f = fixture(['v2', 'v1'], true), pending = create(f.options), error = new Error('camera texture unavailable');
  f.start(error); await assert.rejects(pending, /camera texture/); f.start();
  assert.equal(f.errors.length, 1); assert.equal(f.listeners.size, 0);
  assert.equal(f.history.filter(row => row[0] === 'create').length, 1);
  assert.equal(f.history.filter(row => row[0] === 'destroy').length, 1);
});

test('synchronous native creation/start/listener failures reject once and clean partial subscriptions', async () => {
  for (const stage of ['create', 'start', 'on']) {
    const f = fixture();
    const fail = () => { throw new Error(`native ${stage} failure`); };
    if (stage === 'create') f.api.createVKSession = fail;
    else if (stage === 'start') f.session.start = fail;
    else {
      const on = f.session.on;
      f.session.on = (name, callback) => { on(name, callback); if (name === 'updateAnchors') fail(); };
    }
    await assert.rejects(() => create(f.options), new RegExp(stage));
    assert.equal(f.errors.length, 1); assert.equal(f.listeners.size, 0);
    assert.equal(f.history.filter(row => row[0] === 'destroy').length, stage === 'create' ? 0 : 1);
  }
});

test('v2 resetPlane never sends reset true; empty hit results do not fabricate tracking loss', async () => {
  const f = fixture(), service = await create(f.options);
  service.hitTest(.5, .5); service.resetPlane(); f.setResults([]); service.hitTest(.5, .5);
  assert.deepEqual(f.tracking, [true]);
  assert.equal(f.history.filter(row => row[0] === 'hit').every(row => row[3] === false), true);
  service.dispose();
});

test('in-flight creation is cancellable through promise.dispose and cannot revive on late success', async () => {
  const f = fixture(['v2'], true), pending = create(f.options);
  assert.equal(typeof pending.dispose, 'function'); pending.dispose();
  await assert.rejects(pending, { name: 'AbortError' }); f.start();
  assert.equal(f.listeners.size, 0); assert.equal(f.errors.length, 0);
  assert.equal(f.history.filter(row => row[0] === 'destroy').length, 1);
});

test('frame/hit failures report the error and dispose instead of silently falling back', async () => {
  for (const method of ['getVKFrame', 'hitTest']) {
    const f = fixture(), service = await create(f.options); f.session[method] = () => { throw new Error('texture failure'); };
    assert.equal(method === 'hitTest' ? service.hitTest(.5, .5) : service.getFrame(10, 10), null);
    assert.equal(f.errors.length, 1); assert.equal(f.history.filter(row => row[0] === 'create').length, 1);
    assert.equal(f.history.filter(row => row[0] === 'destroy').length, 1);
  }
});

test('invalid frame sizes do not call VK and cleanup still destroys if stop throws', async () => {
  const f = fixture(), service = await create(f.options);
  for (const [w, h] of [[0, 1], [1, NaN], [-1, 2]]) assert.equal(service.getFrame(w, h), null);
  assert.equal(f.history.some(row => row[0] === 'frame'), false);
  f.session.stop = () => { throw new Error('already stopped'); }; service.dispose();
  assert.equal(f.history.filter(row => row[0] === 'destroy').length, 1);
});

test('unsupported and native startup failures are classified as capability errors, not model parse errors', async () => {
  const unsupported = fixture([]);
  await assert.rejects(() => create(unsupported.options), { stage: 'capability', code: 'AR_UNSUPPORTED' });
  assert.equal(unsupported.errors[0].stage, 'capability'); assert.equal(unsupported.errors[0].code, 'AR_UNSUPPORTED');
  for (const stage of ['support', 'create', 'start', 'callback', 'on']) {
    const f = fixture(['v2'], stage === 'callback');
    const error = Object.assign(new Error(`native ${stage} failure`), { code: 17 });
    const fail = () => { throw error; };
    if (stage === 'support') f.api.isVKSupport = fail;
    if (stage === 'create') f.api.createVKSession = fail;
    if (stage === 'start') f.session.start = fail;
    if (stage === 'on') f.session.on = fail;
    const pending = create(f.options);
    if (stage === 'callback') f.start(error);
    await assert.rejects(pending, { stage: 'capability', code: stage === 'support' ? 'AR_UNSUPPORTED' : 'AR_SESSION_START_FAILED' });
    assert.equal(f.errors.length, 1);
  }
});

test('already-aborted native and standard signals reject silently without touching VK', async () => {
  for (const Controller of [NativeAbortController, AbortController]) {
    const f = fixture(), controller = new Controller(); controller.abort();
    await assert.rejects(() => create({ ...f.options, signal: controller.signal }), { name: 'AbortError' });
    assert.equal(f.history.length, 0); assert.equal(f.errors.length, 0);
  }
});

test('abort during pending start stops immediately, detaches the shim listener and ignores late success', async () => {
  const f = fixture(['v2'], true), controller = new NativeAbortController();
  const pending = create({ ...f.options, signal: controller.signal });
  assert.equal(controller.signal.listeners.get('abort')?.size, 1);
  controller.abort();
  assert.equal(f.history.filter(row => row[0] === 'destroy').length, 1);
  await assert.rejects(pending, { name: 'AbortError' }); f.start();
  assert.equal(controller.signal.listeners.get('abort')?.size, 0);
  assert.equal(f.listeners.size, 0); assert.equal(f.errors.length, 0);
});

test('abort after successful start stops the service and detaches queued callbacks', async () => {
  const f = fixture(), controller = new NativeAbortController();
  const service = await create({ ...f.options, signal: controller.signal });
  const queued = [...f.listeners.values()]; service.hitTest(.5, .5);
  controller.abort(); queued.forEach(callback => callback([{ id: 5, type: 0, transform: matrix() }]));
  assert.equal(controller.signal.listeners.get('abort')?.size, 0); assert.equal(f.listeners.size, 0);
  assert.equal(service.getFrame(10, 10), null); assert.equal(service.hitTest(.5, .5), null);
  assert.deepEqual(f.tracking, [true, false]); assert.equal(f.errors.length, 0);
});

test('aborting inside a native frame/hit call never returns stale results or emits tracking after shutdown', async () => {
  for (const method of ['getVKFrame', 'hitTest']) {
    const f = fixture(), controller = new NativeAbortController();
    const service = await create({ ...f.options, signal: controller.signal });
    f.session[method] = () => { controller.abort(); return method === 'hitTest' ? [{ transform: matrix() }] : f.frame; };
    assert.equal(method === 'hitTest' ? service.hitTest(.5, .5) : service.getFrame(10, 10), null);
    assert.deepEqual(f.tracking, [false]); assert.equal(f.errors.length, 0);
  }
});

test('manual disposal and startup failure remove their native abort listeners', async () => {
  const manual = fixture(), first = new NativeAbortController();
  const service = await create({ ...manual.options, signal: first.signal }); service.dispose();
  assert.equal(first.signal.listeners.get('abort')?.size, 0);
  const failed = fixture(['v2'], true), second = new NativeAbortController();
  const pending = create({ ...failed.options, signal: second.signal });
  failed.start(new Error('native startup failed')); await assert.rejects(pending, /native startup failed/);
  assert.equal(second.signal.listeners.get('abort')?.size, 0);
  second.abort(); assert.equal(failed.history.filter(row => row[0] === 'destroy').length, 1);
});

test('pending VK start times out at ten seconds with capability classification and cannot revive', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(['v2'], true), controller = new NativeAbortController();
  const pending = create({ ...f.options, signal: controller.signal });
  const rejected = assert.rejects(pending, { stage: 'capability', code: 'AR_SESSION_START_TIMEOUT' });
  t.mock.timers.tick(9999); assert.equal(f.errors.length, 0);
  t.mock.timers.tick(1);
  assert.equal(f.errors.length, 1);
  await rejected; f.start();
  assert.equal(f.listeners.size, 0); assert.equal(controller.signal.listeners.get('abort')?.size, 0);
  assert.equal(f.history.filter(row => row[0] === 'destroy').length, 1);
});

test('start timer clears on success, failure, and abort without late notifications', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const success = fixture(), service = await create(success.options);
  const failure = fixture(['v2'], true), failed = create(failure.options);
  failure.start(new Error('startup failed')); await assert.rejects(failed, /startup failed/);
  const cancelled = fixture(['v2'], true), controller = new NativeAbortController();
  const pending = create({ ...cancelled.options, signal: controller.signal });
  controller.abort(); assert.equal(cancelled.history.filter(row => row[0] === 'destroy').length, 1);
  await assert.rejects(pending, { name: 'AbortError' });
  t.mock.timers.tick(20000);
  assert.equal(success.errors.length, 0); assert.equal(failure.errors.length, 1); assert.equal(cancelled.errors.length, 0);
  assert.equal(service.getFrame(10, 10), success.frame); service.dispose();
});
