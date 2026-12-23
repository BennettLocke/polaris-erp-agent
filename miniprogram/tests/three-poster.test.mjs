import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { createNativeController } from '../src/package-model/three/native-controller.js';

const source = readFileSync(new URL('../src/package-model/wxcomponents/three-scene/definition.js', import.meta.url), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function fixture(properties = {}, createScene) {
  const exports = [], unlinked = [], events = [], calls = [], queries = [], created = [];
  const wx = {
    canvasToTempFilePath(options) { calls.push(['export']); exports.push(options); },
    getFileSystemManager: () => ({
      readFile: ({ success }) => success({ data: new ArrayBuffer(8) }),
      unlink(options) { unlinked.push(options.filePath); options.fail?.({ errMsg: 'optional cleanup failure' }); },
    }),
    saveImageToPhotosAlbum() { assert.fail('capture must not save to the photo album'); },
    previewImage() { assert.fail('capture must not preview photos'); },
    downloadFile() { assert.fail('capture must not download or overwrite originals'); },
    arrayBufferToBase64() { assert.fail('capture must not cross the bridge as base64'); },
  };
  const sandbox = { module: { exports: {} }, wx };
  vm.runInNewContext(source, sandbox);
  const definition = sandbox.module.exports({ createScene(options) {
    const controller = createScene ? createScene(options) : {
      state: { yaw: 1, pitch: .5, zoom: 2, openness: .7 },
      setActive(value) { calls.push(['active', value]); },
      command(value) { calls.push(['command', value]); },
      touch(value) { calls.push(['touch', value]); },
      dispose() { calls.push(['dispose']); },
    };
    created.push({ controller, options });
    return controller;
  } });
  const instance = {
    properties: { src: 'wxfile://original.glb', width: 781, height: 1003, displayWidth: 260, displayHeight: 334,
      active: true, command: {}, ...properties },
    createSelectorQuery: () => ({ select() { return this; }, fields() { return this; }, exec(callback) { queries.push(callback); } }),
    setData() {}, triggerEvent: (name, detail) => events.push([name, plain(detail)]), ...definition.methods,
  };
  const canvas = { width: 781, height: 1003, toDataURL() { assert.fail('native export must not use DataURL'); } };
  definition.lifetimes.ready.call(instance);
  queries[0]([{ node: canvas }]);
  const send = command => { instance.properties.command = command; definition.observers.command.call(instance, command); };
  const detach = () => definition.lifetimes.detached.call(instance);
  const replace = () => {
    instance.properties.src = 'wxfile://replacement.glb';
    definition.observers['src,mode,antialias,postprocessing'].call(instance);
  };
  return { instance, definition, wx, canvas, exports, unlinked, events, calls, queries, created, send, detach, replace };
}

test('capture uses the native canvas and exact backing dimensions with an immutable request-state snapshot', () => {
  const f = fixture();
  const before = { ...f.created[0].controller.state };
  f.send({ id: 'poster-1', type: 'capture' });
  assert.equal(f.exports.length, 1, 'capture must reach the native export API');
  const options = f.exports[0];
  assert.equal(options.canvas, f.canvas);
  assert.deepEqual(plain({ ...options, canvas: undefined, success: undefined, fail: undefined }), {
    width: 781, height: 1003, destWidth: 781, destHeight: 1003, fileType: 'png',
  });
  assert.deepEqual(f.calls, [['active', false], ['export']]);
  f.created[0].controller.state.yaw = 9;
  f.instance.properties.width = 999;
  options.success({ tempFilePath: 'wxfile://poster.png' });
  assert.deepEqual(f.events, [['poster', { requestId: 'poster-1', path: 'wxfile://poster.png', width: 781, height: 1003, state: before }]]);
  assert.deepEqual(f.calls, [['active', false], ['export'], ['active', true]]);
  assert.deepEqual(f.unlinked, []);
  assert.equal(f.created.length, 1);
  assert.equal(f.instance.properties.src, 'wxfile://original.glb');
  f.detach();
  assert.deepEqual(f.unlinked, [], 'a delivered poster belongs to the parent, including after detach');
});

test('cancel-capture resumes the retained scene and cleans a late export without recreating it', () => {
  const f = fixture(); f.send({id:1,type:'capture'});
  f.send({id:2,type:'cancel-capture',requestId:999}); assert.equal(f.instance._captureId,1);
  f.send({id:3,type:'cancel-capture',requestId:1}); assert.equal(f.instance._captureId,undefined);
  assert.equal(f.created.length,1); assert.equal(f.calls.at(-1)[1],true);
  f.exports[0].success({tempFilePath:'wxfile://tmp_late.png'});
  assert.deepEqual(f.events,[]); assert.deepEqual(f.unlinked,['wxfile://tmp_late.png']);
  assert.equal(f.calls.some(([type])=>type==='command'),false);
});

test('capture IDs are deduplicated by the existing bridge and normal commands remain unchanged', () => {
  const f = fixture();
  f.send({ id: 1, type: 'reset' });
  f.send({ id: 1, type: 'reset' });
  f.send({ type: 'capture' });
  f.send({ id: 2, type: 'capture' });
  f.send({ id: 2, type: 'capture' });
  assert.equal(f.exports.length, 1);
  f.exports[0].success({ tempFilePath: 'wxfile://one.png' });
  f.send({ id: 2, type: 'capture' });
  f.send({ id: 3, type: 'seek', value: .2 });
  assert.deepEqual(f.calls.filter(([type]) => type === 'command'), [
    ['command', { id: 1, type: 'reset' }], ['command', { id: 3, type: 'seek', value: .2 }],
  ]);
  assert.equal(f.exports.length, 1);
});

for (const active of [true, false]) {
  test(`native failure restores current active=${active} and never downgrades the model renderer`, () => {
    const f = fixture();
    f.send({ id: 'failed', type: 'capture' });
    assert.equal(f.exports.length, 1);
    f.instance.properties.active = active;
    f.exports[0].fail({ errMsg: 'canvasToTempFilePath:fail snapshot unavailable', tempFilePath: 'wxfile://original.glb' });
    assert.deepEqual(f.events, [['postererror', {
      requestId: 'failed', code: 'MODEL_POSTER_FAILED', message: 'canvasToTempFilePath:fail snapshot unavailable',
    }]]);
    assert.deepEqual(f.calls, [['active', false], ['export'], ['active', active]]);
    assert.deepEqual(f.unlinked, [], 'failure data is not proof of a capture-created file');
    assert.equal(f.created.length, 1);
  });
}

for (const failure of ['throws', 'missing API', 'state throws', 'no valid frame', 'empty path']) {
  test(`capture ${failure} reports only a poster error and leaves the scene usable`, () => {
    const f = fixture();
    const controller = f.created[0].controller;
    if (failure === 'throws') f.wx.canvasToTempFilePath = () => { throw new Error('snapshot threw'); };
    if (failure === 'missing API') delete f.wx.canvasToTempFilePath;
    if (failure === 'state throws') Object.defineProperty(controller, 'state', { get() { throw new Error('state unavailable'); } });
    if (failure === 'no valid frame') controller.state = null;
    f.send({ id: failure, type: 'capture' });
    if (failure === 'empty path') {
      assert.equal(f.exports.length, 1);
      f.exports[0].success({});
    }
    assert.equal(f.events.length, 1);
    assert.equal(f.events[0][0], 'postererror');
    assert.equal(f.events[0][1].requestId, failure);
    assert.equal(f.events[0][1].code, 'MODEL_POSTER_FAILED');
    assert.ok(f.events[0][1].message.length > 0);
    assert.deepEqual(f.calls.filter(([type]) => type === 'active'), [['active', false], ['active', true]]);
    assert.equal(f.instance._controller, controller);
    assert.deepEqual(f.unlinked, []);
  });
}

for (const initial of [true, false]) {
  test(`active=${initial} changes stay paused until capture completes and restore the latest property`, () => {
    const f = fixture({ active: initial });
    f.send({ id: 'active-change', type: 'capture' });
    assert.equal(f.exports.length, 1);
    for (const active of [false, true, !initial]) {
      f.instance.properties.active = active;
      f.definition.observers.active.call(f.instance, active);
    }
    f.definition.pageLifetimes.show.call(f.instance);
    assert.ok(f.calls.filter(([type]) => type === 'active').every(([, value]) => value === false));
    f.exports[0].success({ tempFilePath: 'wxfile://active.png' });
    assert.deepEqual(f.calls.at(-1), ['active', !initial]);
    assert.equal(f.events.at(-1)[0], 'poster');
    f.instance.properties.active = true;
    f.definition.observers.active.call(f.instance, true);
    assert.deepEqual(f.calls.at(-1), ['active', true]);
  });
}

const invalidations = {
  detach(f) { f.detach(); assert.equal(f.instance._canvas, null); },
  'model replacement pending selector'(f) { f.replace(); assert.equal(f.instance._canvas, null); },
  'model replacement completed'(f) { f.replace(); f.queries[1]([{ node: { width: 781, height: 1003 } }]); },
  'controller identity'(f) { f.instance._controller = { setActive() { assert.fail('stale capture must not resume a different controller'); } }; },
  'canvas identity'(f) { f.instance._canvas = {}; },
  generation(f) { f.instance._generation++; },
  attachment(f) { f.instance._attached = false; },
};
for (const [name, invalidate] of Object.entries(invalidations)) {
  for (const result of ['success', 'fail']) {
    test(`late ${result} after ${name} never emits or resumes any scene`, () => {
      const f = fixture();
      f.send({ id: 'stale', type: 'capture' });
      assert.equal(f.exports.length, 1);
      invalidate(f);
      const before = f.calls.slice();
      f.exports[0][result]({ tempFilePath: 'wxfile://stale-capture.png', errMsg: 'late failure' });
      assert.deepEqual(f.events, []);
      assert.deepEqual(f.calls, before);
      assert.deepEqual(f.unlinked, result === 'success' ? ['wxfile://stale-capture.png'] : []);
    });
  }
}

for (const result of ['success', 'fail']) {
  test(`a newer capture owns pause/resume and supersedes the previous ${result} callback`, () => {
    const f = fixture();
    f.send({ id: 'old', type: 'capture' });
    f.send({ id: 'new', type: 'capture' });
    assert.equal(f.exports.length, 2);
    const before = f.calls.slice();
    f.exports[0][result]({ tempFilePath: 'wxfile://old.png', errMsg: 'old failure' });
    assert.deepEqual(f.calls, before);
    assert.deepEqual(f.events, []);
    f.exports[1].success({ tempFilePath: 'wxfile://new.png' });
    assert.deepEqual(f.events.map(([name, detail]) => [name, detail.requestId]), [['poster', 'new']]);
    assert.deepEqual(f.calls.at(-1), ['active', true]);
    assert.deepEqual(f.unlinked, result === 'success' ? ['wxfile://old.png'] : []);
  });
}

for (const result of ['success', 'fail']) {
  for (const change of ['detach', 'replace', 'new capture']) {
    test(`a synchronous ${change} during ${result} restoration suppresses the old result`, () => {
      const f = fixture({ active: false });
      const controller = f.created[0].controller;
      let activations = 0;
      controller.setActive = value => {
        f.calls.push(['active', value]);
        if (++activations !== 2) return;
        if (change === 'detach') f.detach();
        if (change === 'replace') f.replace();
        if (change === 'new capture') f.send({ id: 'reentrant', type: 'capture' });
      };
      f.send({ id: 'old', type: 'capture' });
      f.exports[0][result]({ tempFilePath: 'wxfile://undelivered.png', errMsg: 'failed' });
      assert.deepEqual(f.events, [], 'restoring active=false may synchronously notify the parent and invalidate the capture');
      assert.deepEqual(f.unlinked, result === 'success' ? ['wxfile://undelivered.png'] : []);
      if (change === 'new capture') {
        assert.equal(f.exports.length, 2);
        f.instance.properties.active = true;
        f.exports[1].success({ tempFilePath: 'wxfile://reentrant.png' });
        assert.deepEqual(f.calls.at(-1), ['active', true]);
        assert.deepEqual(f.events.map(([name, detail]) => [name, detail.requestId]), [['poster', 'reentrant']]);
      }
    });
  }
}

for (const cleanup of ['missing manager', 'manager throws', 'missing unlink', 'unlink throws']) {
  test(`stale capture cleanup is optional and safe when ${cleanup}`, () => {
    const f = fixture();
    f.send({ id: cleanup, type: 'capture' });
    assert.equal(f.exports.length, 1);
    f.detach();
    if (cleanup === 'missing manager') delete f.wx.getFileSystemManager;
    if (cleanup === 'manager throws') f.wx.getFileSystemManager = () => { throw new Error('unavailable'); };
    if (cleanup === 'missing unlink') f.wx.getFileSystemManager = () => ({});
    if (cleanup === 'unlink throws') f.wx.getFileSystemManager = () => ({ unlink() { throw new Error('unavailable'); } });
    const before = f.calls.slice();
    assert.doesNotThrow(() => f.exports[0].success({ tempFilePath: 'wxfile://stale-only.png' }));
    assert.deepEqual(f.events, []);
    assert.deepEqual(f.calls, before);
  });
}

test('duplicate native callbacks never reclaim a delivered parent-owned poster or resume twice', () => {
  const f = fixture();
  f.send({ id: 'once', type: 'capture' });
  assert.equal(f.exports.length, 1);
  f.exports[0].success({ tempFilePath: 'wxfile://parent-owned.png' });
  const before = f.calls.slice();
  f.exports[0].success({ tempFilePath: 'wxfile://parent-owned.png' });
  f.exports[0].fail({ errMsg: 'duplicate callback' });
  assert.equal(f.events.length, 1);
  assert.deepEqual(f.calls, before);
  assert.deepEqual(f.unlinked, []);
});

test('capture before a canvas/controller exists reports no renderer error and never forwards to Three', () => {
  const f = fixture();
  f.replace();
  f.send({ id: 'not-ready', type: 'capture' });
  assert.equal(f.exports.length, 0);
  assert.deepEqual(f.events.map(([name, detail]) => [name, detail.code]), [['postererror', 'MODEL_POSTER_FAILED']]);
  assert.equal(f.calls.filter(([type]) => type === 'command').length, 0);
});

for (const active of [true, false]) {
  test(`real native controller active=${active} captures its existing frame without duplicate touch cancellation or rerendering`, async t => {
    const frames = new Map(), dispatched = [], rendered = [];
    let frameId = 0;
    const state = { yaw: 1, pitch: .5, zoom: 2, openness: .7 };
    const f = fixture({ active }, options => createNativeController(options, {
      profile: { engine: { version: 'test' } }, bindPlatform() {},
      createPlatform: () => ({ context: { getContextAttributes: () => ({ antialias: true }) }, canvas: {},
        updateSize() {}, dispose() {}, dispatchTouchEvent: event => dispatched.push(event.type) }),
      createScene: async () => ({ getState: () => state, render: time => rendered.push(time),
        resize() {}, setSku() {}, setActive() {}, dispose() {},
        command() { assert.fail('capture must not reach the Three runtime'); } }),
    }));
    t.after(() => f.detach());
    f.canvas.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
    f.canvas.cancelAnimationFrame = id => frames.delete(id);
    f.wx.getFileSystemManager = () => ({ readFile: ({ success }) => success({ data: new ArrayBuffer(8) }) });
    await f.created[0].controller.ready;
    assert.equal(rendered.length, 1, 'initialization already creates the first valid frame, even when inactive');
    assert.equal(frames.size, active ? 1 : 0);
    f.instance.onTouch({ type: 'touchstart', changedTouches: [{ identifier: 0, x: 10, y: 20 }] });
    f.send({ id: 'real', type: 'capture' });
    assert.equal(f.exports.length, 1);
    assert.equal(frames.size, 0);
    f.instance.onTouch({ type: 'touchend', changedTouches: [{ identifier: 0, x: 10, y: 20 }] });
    f.send({ id: 'real', type: 'capture' });
    assert.deepEqual(dispatched, active ? ['touchstart', 'touchcancel'] : []);
    assert.equal(rendered.length, 1, 'export must not repaint or alter the captured frame');
    f.exports[0].success({ tempFilePath: 'wxfile://real.png' });
    assert.equal(frames.size, active ? 1 : 0);
    assert.equal(rendered.length, 1);
    const poster = f.events.find(([name]) => name === 'poster');
    assert.deepEqual(poster?.[1].state, state);
    assert.equal(f.events.filter(([name]) => name === 'interaction').length, 1);
    assert.equal(f.events.filter(([name]) => name === 'loaderror').length, 0);
  });
}
