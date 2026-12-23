import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { parseStringPromise } from 'xml2js';

const base = new URL('../src/package-model/wxcomponents/three-scene/', import.meta.url);
const source = readFileSync(new URL('definition.js', base), 'utf8');
const wxml = readFileSync(new URL('index.wxml', base), 'utf8');
const wxss = readFileSync(new URL('index.wxss', base), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const tap = dataset => ({ currentTarget: { dataset } });

function fixture(properties = {}) {
  const events = [], calls = [], queries = [], scenes = [];
  const sandbox = { module: { exports: {} }, wx: {} };
  vm.runInNewContext(source, sandbox);
  const definition = sandbox.module.exports({ createScene(options) {
    scenes.push(options);
    return {
      dispose() { calls.push('dispose'); },
      command() { assert.fail('native controls must not command the runtime'); },
      setSku() { assert.fail('native colors must not mutate the runtime'); },
      setActive(value) { calls.push(['active', value]); },
      touch(event) { calls.push(['touch', event]); },
    };
  } });
  const instance = {
    properties: { ...Object.fromEntries(Object.entries(definition.properties).map(([key, prop]) => [key, prop.value])),
      src: 'wxfile://model.glb', ...properties },
    data: { ...definition.data },
    setData(value) { Object.assign(this.data, value); },
    triggerEvent(name, detail) { events.push([name, plain(detail)]); },
    createSelectorQuery() {
      return { select() { return this; }, fields() { return this; }, exec(fn) { queries.push(fn); } };
    },
    ...definition.methods,
  };
  const mount = () => {
    definition.lifetimes.ready.call(instance);
    queries.at(-1)([{ node: {} }]);
  };
  const ready = (detail = { hasAnimation: true }) => scenes.at(-1).onReady(detail);
  return { definition, instance, events, calls, queries, scenes, mount, ready };
}

function enabled() {
  const f = fixture({ controlsVisible: true, colors: [{ skuKey: 'red', hex: '#ff0000', label: 'Red' }] });
  f.mount(); f.ready(); f.events.length = 0;
  return f;
}

test('native control properties are opt-in and retain the existing selected SKU', () => {
  const { definition, instance } = fixture();
  assert.equal(definition.properties.colors?.type.name, 'Array');
  assert.deepEqual(plain(instance.properties.colors), []);
  assert.equal(definition.properties.controlsVisible?.type.name, 'Boolean');
  assert.equal(instance.properties.controlsVisible, false);
  assert.equal(definition.properties.openAction?.type.name, 'String');
  assert.equal(instance.properties.openAction, 'open');
  assert.equal(instance.properties.skuKey, '');
});

test('hidden retained canvases pause and resume the same controller without loading or disposing it', () => {
  const f=enabled();
  f.instance.properties.sceneHidden=true;f.definition.observers.sceneHidden.call(f.instance,true);
  f.definition.observers.active.call(f.instance,true);f.definition.pageLifetimes.show.call(f.instance);
  assert.ok(f.calls.every(([name,value])=>name==='active'&&value===false));
  f.instance.properties.sceneHidden=false;f.definition.observers.sceneHidden.call(f.instance,false);
  assert.deepEqual(f.calls.at(-1),['active',true]);assert.equal(f.scenes.length,1);
  assert.equal(f.calls.includes('dispose'),false);
});

test('valid native taps emit parent actions without changing selected SKU or scene state', () => {
  const f = enabled();
  assert.equal(typeof f.instance.onControlTap, 'function');
  assert.equal(typeof f.instance.onColorTap, 'function');
  for (const type of ['open', 'close', 'reset', 'collapse']) f.instance.onControlTap(tap({ action: type }));
  f.instance.onColorTap(tap({ sku: 'red' }));
  assert.deepEqual(f.events, [
    ...['open', 'close', 'reset', 'collapse'].map(type => ['control', { type }]),
    ['control', { type: 'color', skuKey: 'red' }],
  ]);
  assert.equal(f.instance.properties.skuKey, '');
  assert.deepEqual(f.calls, []);
});

for (const guard of ['detached', 'loading', 'hidden', 'sceneHidden']) {
  test(`both native tap handlers ignore ${guard} controls`, () => {
    const f = enabled();
    assert.equal(typeof f.instance.onControlTap, 'function');
    assert.equal(typeof f.instance.onColorTap, 'function');
    if (guard === 'detached') f.definition.lifetimes.detached.call(f.instance);
    if (guard === 'loading') f.instance.setData({ runtimeInfo: null });
    if (guard === 'hidden') f.instance.properties.controlsVisible = false;
    if (guard === 'sceneHidden') f.instance.properties.sceneHidden = true;
    for (const action of ['open', 'close', 'reset', 'collapse']) f.instance.onControlTap(tap({ action }));
    f.instance.onColorTap(tap({ sku: 'red' }));
    assert.deepEqual(f.events, []);
  });
}

test('native controls reject malformed events, invalid action types and unconfigured SKUs', () => {
  const f = enabled();
  assert.equal(typeof f.instance.onControlTap, 'function');
  assert.equal(typeof f.instance.onColorTap, 'function');
  for (const event of [undefined, null, {}, { target: { dataset: { action: 'open', sku: 'red' } } }]) {
    assert.doesNotThrow(() => f.instance.onControlTap(event));
    assert.doesNotThrow(() => f.instance.onColorTap(event));
  }
  for (const action of ['', 'toggle', 'capture', 'color', '__proto__', 'toString', 1, null, {}, ['open']]) {
    f.instance.onControlTap(tap({ action }));
  }
  for (const sku of ['', 'missing', 1, null, {}, ['red']]) f.instance.onColorTap(tap({ sku }));
  f.instance.properties.colors = [null, {}, { skuKey: 1 }];
  f.instance.onColorTap(tap({ sku: 'red' }));
  f.instance.properties.colors = null;
  f.instance.onColorTap(tap({ sku: 'red' }));
  assert.deepEqual(f.events, []);
});

test('nonanimated models reject open/close but retain reset, collapse and colors', () => {
  const f = enabled();
  f.instance.setData({ runtimeInfo: { hasAnimation: false } });
  assert.equal(typeof f.instance.onControlTap, 'function');
  assert.equal(typeof f.instance.onColorTap, 'function');
  for (const action of ['open', 'close', 'reset', 'collapse']) f.instance.onControlTap(tap({ action }));
  f.instance.onColorTap(tap({ sku: 'red' }));
  assert.deepEqual(f.events, [['control', { type: 'reset' }], ['control', { type: 'collapse' }],
    ['control', { type: 'color', skuKey: 'red' }]]);
});

test('restarting immediately hides stale controls and ignores obsolete selector and ready callbacks', () => {
  const f = enabled();
  const first = f.scenes[0];
  f.instance.startScene();
  assert.equal(f.instance.data.runtimeInfo, null);
  first.onReady({ hasAnimation: true });
  assert.equal(f.instance.data.runtimeInfo, null);
  const obsoleteQuery = f.queries.at(-1);
  f.instance.startScene();
  obsoleteQuery([{ node: {} }]);
  assert.equal(f.scenes.length, 1);
  f.queries.at(-1)([{ node: {} }]);
  f.ready({ hasAnimation: false });
  assert.deepEqual(plain(f.instance.data.runtimeInfo), { hasAnimation: false });
  const current = f.scenes.at(-1);
  f.definition.lifetimes.detached.call(f.instance);
  current.onReady({ hasAnimation: true });
  assert.deepEqual(plain(f.instance.data.runtimeInfo), { hasAnimation: false });
  assert.equal(f.events.filter(([name]) => name === 'ready').length, 1);
});

test('empty source also clears runtime metadata before the startScene early return', () => {
  const f = enabled();
  f.instance.properties.src = '';
  f.instance.startScene();
  assert.equal(f.instance.data.runtimeInfo, null);
  assert.equal(f.queries.length, 1);
});

function descendants(node) {
  return (node.$$ || []).flatMap(child => [child, ...descendants(child)]);
}
const hasClass = (node, name) => node.$?.class?.split(/\s+/).includes(name);
async function tree() {
  const parsed = await parseStringPromise(wxml, { explicitChildren: true, preserveChildrenOrder: true });
  const root = Object.values(parsed)[0];
  return { root, nodes: descendants(root) };
}
function style(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = wxss.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`));
  assert.ok(match, `missing style ${selector}`);
  return match[1];
}

test('always-mounted root keeps WebGL2/touch bindings and native cover-only overlay siblings', async () => {
  const { root, nodes } = await tree();
  assert.match(root.$?.class, /^three-scene\b/);
  const canvas = root.$$.find(node => node['#name'] === 'canvas');
  assert.equal(canvas?.$.type, 'webgl2');
  assert.equal(canvas.$.hidden, '{{sceneHidden}}');
  assert.equal(canvas.$['disable-scroll'], '{{true}}');
  for (const type of ['start', 'move', 'end', 'cancel']) assert.equal(canvas.$[`catchtouch${type}`], 'onTouch');
  assert.equal(canvas.$.binderror, 'onCanvasError');
  assert.ok(nodes.every(node => ['canvas', 'cover-view', 'cover-image', 'block'].includes(node['#name'])));
  assert.ok([root, canvas].every(node => !node.$?.['wx:if'] && !node.$?.['wx:elif'] && !node.$?.['wx:else']));
  const overlays = root.$$.filter(node => node['#name'] === 'cover-view');
  assert.equal(overlays.length, 5);
  for (const node of overlays) {
    assert.match(node.$.hidden, /!runtimeInfo/);
    assert.match(node.$.hidden, /!controlsVisible/);
  }
  const box = overlays.find(node => hasClass(node, 'model-preview__box'));
  assert.match(box?.$.hidden, /!runtimeInfo.hasAnimation/);
  assert.match(box.$['data-action'], /openAction/);
  for (const node of overlays.filter(node => hasClass(node, 'model-preview__actions'))) {
    assert.equal(node.$.catchtap, 'onControlTap');
  }
  assert.equal(overlays.find(node => hasClass(node, 'model-preview__collapse'))?.$['data-action'], 'collapse');
  assert.equal(overlays.find(node => hasClass(node, 'model-preview__reset'))?.$['data-action'], 'reset');
  const color = nodes.find(node => node.$?.catchtap === 'onColorTap');
  assert.equal(color?.$['data-sku'], '{{item.skuKey}}');
  assert.equal(color.$['wx:for'], '{{colors}}');
  assert.match(color.$.class, /skuKey === item.skuKey/);
  assert.ok(descendants(color).some(node => hasClass(node, 'model-color__ring')));
});

test('native icons use the four provided PNG assets with circle-up on both collapse sides', async () => {
  const { nodes } = await tree();
  const images = nodes.filter(node => node['#name'] === 'cover-image');
  assert.equal(images.length, 10, 'viewer, AR and diagnostic loading share existing cover icons with one native back icon');
  for (const name of ['model-box', 'model-box-open', 'model-reset', 'model-circle-arrow-up']) {
    assert.ok(images.some(node => node.$.src.includes(`/static/icons/lucide/${name}-cover.png`)), name);
  }
  const collapse = nodes.find(node => hasClass(node, 'model-preview__collapse'));
  assert.equal(descendants(collapse).filter(node => node['#name'] === 'cover-image').length, 2);
  assert.ok(wxml.includes('\u6536\u8d77\u6a21\u578b'));
  assert.doesNotMatch(wxml, /\.svg|<(?:button|scroll-view|text|image)\b/);
});

test('bounded native layout has horizontal colors, real selected ring, gray labels and 44px targets', () => {
  assert.match(style('.three-scene'), /position:\s*relative/);
  assert.match(style('.model-preview__colors'), /overflow-x:\s*scroll/);
  assert.match(style('.model-preview__color-track'), /white-space:\s*nowrap/);
  assert.match(style('.model-preview__top'), /text-align:\s*center/);
  assert.match(style('.model-color'), /min-width:\s*44px/);
  const colorHeight = Number(style('.model-color').match(/(?:^|;)\s*height:\s*(\d+)px/)[1]);
  assert.ok(colorHeight >= 44);
  assert.match(style('.model-color__ring'), /border:\s*2px solid transparent/);
  assert.match(style('.model-color--selected .model-color__ring'), /border-color:\s*#000(?:000)?\b/);
  assert.match(style('.model-color__label'), /margin-top:\s*8px/);
  assert.match(style('.model-color__label'), /color:\s*rgba\(113,\s*113,\s*122,\s*\.72\)/);
  assert.doesNotMatch(wxss, /::?before|::?after/);
  assert.match(style('.model-preview__actions'), /height:\s*48px/);
  assert.match(style('.model-preview__box'), /right:\s*0/);
  assert.match(style('.model-preview__ar'), /left:\s*0/);
  assert.match(style('.model-preview__reset'), /top:.*right:.*width:\s*48px/);
  assert.match(style('.model-preview__collapse'), /left: 29%; width: 42%/);
  assert.doesNotMatch(style('.model-preview__actions'), /width:\s*100%|background/);
  assert.doesNotMatch(wxml.replace(/<cover-view class="ar-loading"[^>]+>/g, ''), /catchtouch(?:start|move|end|cancel)="(?!onTouch)/);
});

test('poster capture preserves native export and stale-result guards while respecting hidden scenes', () => {
  const capture = source.slice(source.indexOf('      capturePoster(command) {'), source.indexOf('      onTouch(event) {'));
  assert.match(capture, /wx\.canvasToTempFilePath/);
  assert.match(capture, /controller\?\.setActive\(!this\.properties\.sceneHidden && this\.properties\.active\)/);
  assert.match(capture, /generation === this\._generation/);
  assert.match(capture, /this\._captureId === requestId/);
  assert.doesNotMatch(capture, /toDataURL|arrayBufferToBase64/);
});
