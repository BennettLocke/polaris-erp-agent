import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const root = new URL('../src/package-model/wxcomponents/three-scene/', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');

function fixture() {
  const sandbox = { module: { exports: {} }, wx: {} };
  vm.runInNewContext(read('definition.js'), sandbox);
  const created = [], emitted = [], queries = [], calls = [];
  const definition = sandbox.module.exports({ createScene(options) {
    const controller = { dispose: () => calls.push('dispose'), setActive: value => calls.push(['active', value]),
      setSku: value => calls.push(['sku', value]), setOpenness: value => calls.push(['open', value]),
      resize: value => calls.push(['resize', value]), command: value => calls.push(['command', value]), touch: value => calls.push(['touch', value]) };
    created.push({ options, controller }); return controller;
  } });
  const instance = { properties: { src: 'wxfile://one.glb', active: true, mode: 'viewer', command: { id: 0 } },
    createSelectorQuery: () => ({ select() { return this; }, fields() { return this; }, exec(callback) { queries.push(callback); } }),
    setData() {}, triggerEvent: (...args) => emitted.push(args), ...definition.methods,
  };
  return { definition, instance, queries, created, emitted, calls };
}

test('native component always exposes one interactive WebGL2 viewer', () => {
  const json = JSON.parse(read('index.json'));
  assert.equal(json.component, true);
  assert.equal(json.renderer, undefined);
  const wxml = read('index.wxml');
  assert.equal((wxml.match(/type="webgl2"/g) || []).length, 1);
  assert.match(wxml, /catchtouchmove="onTouch"/);
  assert.doesNotMatch(wxml.match(/<canvas\b[^>]+>/)?.[0] || '', /wx:if|wx:else/);
  assert.match(wxml, /<block wx:if="\{\{mode === 'ar'\}\}">/);
  assert.match(read('index.js'), /require\('\.\/engine\.cjs\.js'\)/);
});

test('native component discards late selector callbacks and late events after removal', () => {
  const f = fixture();
  f.definition.lifetimes.ready.call(f.instance);
  f.instance.properties.src = 'wxfile://two.glb';
  f.definition.observers['src,mode,antialias,postprocessing'].call(f.instance);
  f.queries[0]([{ node: {} }]);
  assert.equal(f.created.length, 0);
  f.queries[1]([{ node: {} }]);
  assert.equal(f.created.length, 1);
  f.definition.lifetimes.detached.call(f.instance);
  f.created[0].options.onReady({ hasAnimation: true });
  assert.deepEqual(f.emitted, []);
  assert.ok(f.calls.includes('dispose'));
});

test('adaptive diagnostics update the active component without repeating ready or losing existing information', () => {
  const f = fixture();
  f.instance.data = {};
  f.instance.setData = value => Object.assign(f.instance.data, value);
  f.definition.lifetimes.ready.call(f.instance); f.queries[0]([{node:{}}]);
  const callbacks = f.created[0].options;
  callbacks.onReady({ hasAnimation:true, effectiveSamples:4, quality:'native' });
  callbacks.onQualityChange({ quality:'enhanced', sceneWidth:1000 });
  assert.equal(f.instance.data.runtimeInfo.hasAnimation, true);
  assert.equal(f.instance.data.runtimeInfo.effectiveSamples, 4);
  assert.equal(f.instance.data.runtimeInfo.sceneWidth, 1000);
  assert.equal(f.emitted.length, 1);
  f.definition.lifetimes.detached.call(f.instance);
  callbacks.onQualityChange({ quality:'native' });
  assert.equal(f.instance.data.runtimeInfo.quality, 'enhanced');
});

test('scene properties and page lifecycle reach the active native controller', () => {
  const f = fixture();
  f.definition.lifetimes.ready.call(f.instance); f.queries[0]([{ node: {} }]);
  f.definition.observers.skuKey.call(f.instance, '19');
  f.definition.observers.openness.call(f.instance, .5);
  f.definition.observers.command.call(f.instance, { id: 1, type: 'toggle' });
  f.definition.observers.command.call(f.instance, { id: 1, type: 'toggle' });
  f.definition.pageLifetimes.hide.call(f.instance);
  f.definition.pageLifetimes.show.call(f.instance);
  assert.equal(f.calls.filter(value => value[0] === 'command').length, 1);
  assert.ok(f.calls.some(value => value[0] === 'sku' && value[1] === '19'));
  assert.ok(f.calls.some(value => value[0] === 'active' && value[1] === false));
});

test('native viewer remains interactive even with a legacy preview mode value', () => {
  const f = fixture();
  f.definition.lifetimes.ready.call(f.instance); f.queries[0]([{ node: {} }]);
  f.instance.onTouch({ type: 'touchstart' });
  assert.equal(f.emitted.filter(value => value[0] === 'interaction').length, 1);
  f.instance.onTouch({ type: 'touchmove' });
  assert.equal(f.emitted.filter(value => value[0] === 'interaction').length, 1);
  f.instance.properties.mode = 'preview';
  f.instance.onTouch({ type: 'touchstart' });
  assert.equal(f.emitted.filter(value => value[0] === 'interaction').length, 2);
});

test('postprocessing defaults on and changes recreate the native viewer', () => {
  const f = fixture();
  assert.equal(f.definition.properties.postprocessing.type.name, 'Boolean');
  assert.equal(f.definition.properties.postprocessing.value, true);
  f.instance.properties.mode = 'preview';
  f.definition.lifetimes.ready.call(f.instance); f.queries[0]([{ node: {} }]);
  assert.equal(f.created[0].options.mode, 'viewer');
  f.instance.properties.postprocessing = false;
  f.definition.observers['src,mode,antialias,postprocessing'].call(f.instance);
  f.queries[1]([{ node: {} }]);
  assert.equal(f.created[1].options.postprocessing, false);
  assert.ok(f.calls.includes('dispose'));
});

test('old XR stays removed while explicit Three AR owns the camera permission', () => {
  for (const name of ['model-scene', 'model-ar-scene']) assert.equal(existsSync(new URL(`../src/wxcomponents/${name}/index.json`, import.meta.url)), false);
  const manifest = JSON.parse(readFileSync(new URL('../src/manifest.json', import.meta.url)));
  assert.match(manifest['mp-weixin'].permission?.['scope.camera']?.desc, /AR.*不保存或上传/);
  const page = readFileSync(new URL('../src/components/SjProductModelPreview.vue', import.meta.url), 'utf8');
  assert.match(page, /enterAR/);
  assert.doesNotMatch(page, /scope\.camera|createVKSession/);
});
