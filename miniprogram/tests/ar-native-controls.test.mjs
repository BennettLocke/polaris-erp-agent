import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
const base = new URL('../src/package-model/wxcomponents/three-scene/', import.meta.url);
function fixture(mode = 'ar') {
  const events = [], scenes = [], touches = [], sandbox = { module: { exports: {} }, wx: {} };
  vm.runInNewContext(readFileSync(new URL('definition.js', base), 'utf8'), sandbox);
  const engine = { createScene(options) { scenes.push(['viewer', options]); return { dispose() {}, setActive() {} }; },
    createARProbe(options) { scenes.push(['probe', options]); return { dispose() {}, setActive() {} }; },
    createARScene(options) { scenes.push(['ar', options]); return { dispose() {}, setActive() {}, touch(event) { touches.push(event); } }; } };
  const definition = sandbox.module.exports(engine);
  const instance = { properties: { ...Object.fromEntries(Object.entries(definition.properties).map(([key, value]) => [key, value.value])),
    mode, src: 'wxfile://box.glb', colors: [{ skuKey: 'red', hex: '#ff0000', label: '红色' }], controlsVisible: true },
    data: { ...definition.data }, setData(value) { Object.assign(this.data, value); },
    triggerEvent(name, value) { events.push([name, JSON.parse(JSON.stringify(value))]); },
    createSelectorQuery() { return { select() { return this; }, fields() { return this; }, exec(fn) { fn([{ node: {} }]); } }; }, ...definition.methods };
  definition.lifetimes.ready.call(instance);
  return { definition, instance, events, scenes, touches };
}
const tap = type => ({ currentTarget: { dataset: { action: type } } });

test('viewer reports unscaled closed pose and compatibility AR does not promise verified scale', () => {
  const viewer = fixture('viewer'), ar = fixture();
  viewer.scenes[0][1].onReady({ dimensionsMm: [350,223,72] });
  assert.equal(viewer.instance.data.sizeLabel, undefined);
  assert.deepEqual(viewer.instance.data.runtimeInfo.dimensionsMm, [350,223,72]);
  ar.scenes[0][1].onState({compatible:true,metric:true,scale:1,dimensionsMm:[350,223,72]});
  assert.match(ar.instance.data.arScaleLabel, /比例仅供参考/);
});

test('probe has no GLB source and always exposes stop during loading through native controls', () => {
  const f = fixture('probe'); f.instance.properties.src = ''; f.instance.startScene();
  assert.equal(f.scenes.at(-1)[0], 'probe'); assert.equal(f.scenes.at(-1)[1].mode, 'probe');
  f.instance.onControlTap(tap('probe-stop')); assert.deepEqual(f.events.at(-1), ['control', { type: 'probe-stop' }]);
  f.scenes.at(-1)[1].onState({ phase: 'plane-found', cameraDisplayed: true, actualVersion: 'v2' });
  assert.match(f.instance.data.probeStatus, /桌面/);
});

test('ending a probe flushes the latest unthrottled state and disposes camera before returning the report', () => {
  const f = fixture('probe'); let disposed = false;
  f.instance._controller.state = { phase: 'plane-found', planeSeen: true, cameraDisplayed: true };
  f.instance._controller.dispose = () => { disposed = true; };
  f.instance.onControlTap(tap('probe-stop'));
  assert.equal(disposed, true);
  assert.deepEqual(f.events.map(v => v[0]), ['state', 'control']);
  assert.equal(f.events[0][1].planeSeen, true);
});

test('native AR uses the same engine component but a distinct session renderer', () => {
  const f = fixture(); assert.equal(f.scenes[0][0], 'ar'); assert.equal(f.scenes[0][1].mode, 'ar');
  assert.equal(f.definition.properties.arConfig.type.name, 'Object');
});
test('AR back stays available during initialization, all manipulation waits for readiness', () => {
  const f = fixture();
  for (const type of ['back', 'open', 're-place', 'scale-reset']) f.instance.onControlTap(tap(type));
  assert.deepEqual(f.events, [['control', { type: 'back' }]]);
  f.scenes[0][1].onReady({ hasAnimation: true }); f.events.length = 0;
  for (const type of ['open', 'close', 're-place', 'scale-reset', 'retry']) f.instance.onControlTap(tap(type));
  assert.equal(f.events.length, 5);
  f.instance.onControlTap(tap('collapse')); assert.equal(f.events.length, 5);
  f.instance.onColorTap({ currentTarget: { dataset: { sku: 'red' } } });
  assert.deepEqual(f.events.at(-1), ['control', { type: 'color', skuKey: 'red' }]);
});
test('AR labels require metric geometry, show the selected percentage, and reset with each scene', () => {
  const f = fixture();
  f.scenes[0][1].onState({ phase: 'ready-to-place', scale: 1, calibrated: false, openness: 0 });
  assert.equal(f.instance.data.arStatus, '点击定位环摆放礼盒');
  assert.equal(f.instance.data.arScaleLabel, '尺寸暂不可用');
  const state = { phase: 'placed', scale: 1, metric: true, calibrated: false, scaleSource: 'model', dimensionsMm: [350, 223, 72], openness: 0 };
  f.scenes[0][1].onState(state);
  assert.equal(f.instance.data.arScaleLabel, '100% · 模型原尺寸');
  f.scenes[0][1].onState({ ...state, scale: 1.5, openness: 1 });
  assert.equal(f.instance.data.arScaleLabel, '150% · 已缩放');
  f.scenes[0][1].onState({ ...state, calibrated: true, scaleSource: 'calibration' });
  assert.equal(f.instance.data.arScaleLabel, '100% · 已校准尺寸');
  for (const invalid of [{ metric: false }, { scale: NaN }, { dimensionsMm: [0, 223, 72] }, { dimensionsMm: [350, Infinity, 72] }]) {
    f.scenes[0][1].onState({ ...state, ...invalid });
    assert.equal(f.instance.data.arScaleLabel, '尺寸暂不可用');
  }
  f.scenes[0][1].onState(state);
  f.instance.startScene();
  assert.equal(f.instance.data.arScaleLabel, '尺寸暂不可用');
});
test('detail AR action is opt-in and visible only in the expanded ready model controls', () => {
  const f = fixture('viewer'); f.scenes[0][1].onReady({ hasAnimation: true });
  f.instance.onControlTap(tap('ar')); assert.deepEqual(f.events.filter(([name]) => name === 'control'), []);
  f.instance.properties.arAvailable = true; f.instance.onControlTap(tap('ar'));
  assert.deepEqual(f.events.at(-1), ['control', { type: 'ar' }]);
  const wxml = readFileSync(new URL('index.wxml', base), 'utf8');
  assert.match(wxml, /data-action="ar"/); assert.match(wxml, /data-action="back"/);
  assert.match(wxml, /ar-loading/); assert.match(wxml, /恢复原尺寸/);
  assert.doesNotMatch(wxml, /arDimensionsLabel|sizeLabel|闭盒长/);
  assert.doesNotMatch(wxml, /cameraToTemp|saveImageToPhotosAlbum/);
});
test('AR forwards only fingers that started on canvas and cancels them before a color action', () => {
  const f = fixture(); f.scenes[0][1].onReady({ hasAnimation: true });
  const finger = identifier => ({ identifier, x: identifier + 20, y: 200 });
  f.instance.onTouch({ type: 'touchstart', touches: [finger(1)], changedTouches: [finger(1)] });
  f.instance.onTouch({ type: 'touchmove', touches: [finger(1), finger(99)], changedTouches: [finger(1)] });
  assert.deepEqual(Array.from(f.touches.at(-1).touches, item => item.identifier), [1]);
  f.instance.onColorTap({ currentTarget: { dataset: { sku: 'red' } } });
  assert.equal(f.touches.at(-1).type, 'touchcancel');
  const count = f.touches.length;
  f.instance.onTouch({ type: 'touchend', touches: [], changedTouches: [finger(1)] });
  assert.equal(f.touches.length, count, 'a cancelled finger must not later place the model');
});
