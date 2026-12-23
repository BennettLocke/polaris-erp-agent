import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, test } from 'node:test';
import { parse } from '@vue/compiler-sfc';
import { compile } from '@vue/compiler-dom';
import * as Vue from 'vue';
import * as handoff from '../src/utils/model-ar.js';
import * as routes from '../src/utils/route.js';
import { buildModelRenderConfig } from '../src/utils/model-render.js';
import { describeArFailure } from '../src/utils/model-ar-errors.js';

const file = new URL('../src/package-model/ar/index.vue', import.meta.url);
const source = () => existsSync(file) ? readFileSync(file, 'utf8') : '';
const model = { id: 7, url: 'https://img.513sjbz.com/a.glb', config: {}, arConfig: { version: 1 },
  defaultSkuKey: '11', colors: [{ skuKey: '11', hex: '#ff0000' }, { skuKey: '12', hex: '#00ff00' }] };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
afterEach(() => handoff.clearArHandoff?.());

function fixture(overrides = {}) {
  assert.ok(source(), 'AR page must exist');
  const calls = [], scripts = parse(source()).descriptor.script.content;
  const context = {
    ...handoff, ...routes, buildModelRenderConfig, describeArFailure, SjModelLoading: {}, console,
    getProductDetail: async id => { calls.push(['detail', id]); return { id, title: 'Box', modelData: model }; },
    getModelResource: async value => { calls.push(['resource', value.id]); return { path: 'wxfile://ar.glb' }; },
    invalidateModelResource: async () => calls.push(['invalidate']),
    acquireModelScene: (owner, revoke) => { calls.push(['acquire', owner]); context.revoke = revoke; return () => calls.push(['release']); },
    getCurrentPages: () => [], ...overrides,
    wx: { isVKSupport: () => true,
      createVKSession: () => { throw new Error('Only native runtime may create the VK session'); },
      requirePrivacyAuthorize: o => { calls.push(['privacy']); o.success({}); },
      getSetting: o => { calls.push(['setting']); o.success({ authSetting: {} }); },
      authorize: o => { calls.push(['authorize', o.scope]); o.success({}); },
      openSetting: o => { calls.push(['openSetting']); o.success({ authSetting: { 'scope.camera': true } }); },
      ...(overrides.wx || {}) },
    uni: { getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, pixelRatio: 3,
      statusBarHeight: 47, safeArea: { top: 47, bottom: 810 }, safeAreaInsets: { bottom: 34 } }),
      navigateBack: o => calls.push(['back', o]), redirectTo: o => calls.push(['redirect', o]),
      switchTab: o => calls.push(['home', o]), showToast: o => calls.push(['toast', o]), ...(overrides.uni || {}) },
  };
  vm.createContext(context);
  vm.runInContext(scripts.replace(/^import[\s\S]*?;\s*$/gm, '').replace('export default', 'globalThis.options ='), context);
  const options = context.options;
  const p = { ...options.data(), $nextTick: fn => Promise.resolve().then(fn) };
  for (const [key, method] of Object.entries(options.methods)) p[key] = method.bind(p);
  for (const [key, getter] of Object.entries(options.computed || {})) Object.defineProperty(p, key, { get: () => getter.call(p) });
  const load = async (query = { id: '42' }) => { await options.onLoad.call(p, query); await options.onShow.call(p); };
  const event = detail => ({ detail, currentTarget: { dataset: { generation: p.sceneToken } } });
  return { p, options, calls, context, load, event };
}
const previousDetail = () => [{ route: 'pages/product/detail', options: { id: '42' } }, { route: 'package-model/ar/index' }];

test('eligible phone gets product compatibility mode only after AR intent; no force via query or old SDK', async () => {
  const wx = { isVKSupport: v => v === 'v1', getAppBaseInfo: () => ({ SDKVersion: '3.6.5' }) };
  const f = fixture({ wx, getCurrentPages: previousDetail });
  await f.load({ id: '42', force: '1' });
  assert.equal(f.p.scenePath, ''); assert.equal(f.p.forceV2, false);
  await f.p.beginAr();
  assert.equal(f.p.forceV2, true); assert.equal(f.p.scenePath, 'wxfile://ar.glb');
  f.options.onHide.call(f.p);
  f.context.wx.getAppBaseInfo = () => ({ SDKVersion: '3.6.4' });
  await f.options.onShow.call(f.p);
  assert.equal(f.p.scenePath, ''); assert.equal(f.p.unsupported, true);
  handoff.stageDetailArState({productId:42, modelId:7, skuKey:'12', openness:.4});
  const g = fixture({ wx, getCurrentPages: previousDetail });
  await g.load();
  assert.equal(g.p.forceV2, true); assert.equal(g.p.skuKey, '12'); assert.equal(g.p.sceneOpenness, .4);
  await g.p.onLoadError(g.event({ stage: 'tracking', code: 'AR_PLANE_UNSTABLE' }));
  assert.equal(g.p.scenePath, ''); assert.equal(g.p.allowed, false);
  assert.match(g.p.errorText, /桌面/);
  assert.equal(g.calls.filter(c => c[0] === 'release').length, 1);
});

test('AR error entry can open camera-free device diagnostics without another product request', async () => {
  const navigations = [];
  const f = fixture({ uni: { navigateTo: value => navigations.push(value.url) } });
  await f.load(); const before = f.calls.length;
  assert.equal(typeof f.p.openDiagnostics, 'function'); f.p.openDiagnostics();
  assert.deepEqual(navigations, ['/package-model/ar/diagnostic?id=42']);
  assert.equal(f.calls.length, before);
});
const unsupportedText = '当前设备暂不支持 AR 实景，可返回查看 3D 模型';
function renderedButtonText(p) {
  const render = new Function('Vue', compile(parse(source()).descriptor.template.content,
    { mode: 'function', isCustomElement: () => true }).code)(Vue);
  const buttons = [];
  const textOf = node => typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('') : textOf(node?.children || '');
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'button') buttons.push(textOf(node));
    if (Array.isArray(node.children)) node.children.forEach(visit);
  };
  visit(render(p, []));
  return buttons;
}

test('unsupported VK capability stops before privacy, camera settings, authorization, lease or download', async () => {
  const cases = [
    { isVKSupport: undefined }, { createVKSession: undefined },
    { isVKSupport: () => false }, { isVKSupport: () => 'true' },
    { isVKSupport: () => { throw new Error('raw capability secret'); } },
  ];
  for (const wx of cases) {
    const f = fixture({ wx }); await f.load(); await f.p.beginAr();
    assert.equal(f.p.unsupported, true); assert.equal(f.p.errorText, unsupportedText);
    assert.equal(f.p.scenePath, ''); assert.equal(f.p.allowed, false);
    assert.deepEqual(f.calls.map(c => c[0]), ['detail']);
    assert.deepEqual(renderedButtonText(f.p), ['返回商品', 'AR 设备自检', '返回商品']);
    f.context.wx.isVKSupport = () => true; f.context.wx.createVKSession = () => {};
    await f.p.beginAr(); await f.p.openCameraSettings(); await f.p.loadProduct();
    f.options.onHide.call(f.p); await f.options.onShow.call(f.p);
    assert.equal(f.p.unsupported, true); assert.equal(f.p.errorText, unsupportedText);
    assert.deepEqual(f.calls.map(c => c[0]), ['detail'], 'unsupported is latched for this page instance');
  }
  const absent = fixture(); absent.context.wx = undefined; await absent.load(); await absent.p.beginAr();
  assert.equal(absent.p.unsupported, true); assert.deepEqual(absent.calls.map(c => c[0]), ['detail']);
});

test('staged detail entry also gates capabilities before consent; a fresh supported page can enter', async () => {
  handoff.stageDetailArState({ productId: 42, modelId: 7, skuKey: 11, openness: .5 });
  const f = fixture({ getCurrentPages: previousDetail, wx: { isVKSupport: () => false } });
  await f.load(); assert.equal(f.p.unsupported, true); assert.deepEqual(f.calls.map(c => c[0]), ['detail']);
  const fresh = fixture(); await fresh.load(); await fresh.p.beginAr();
  assert.equal(fresh.p.unsupported, false); assert.equal(fresh.p.scenePath, 'wxfile://ar.glb');
});

test('only metric v2 proceeds; v1-only direct entry stays camera-free with a return path', async () => {
  for (const version of ['v2', 'v1']) {
    const checks = [];
    const f = fixture({ wx: { isVKSupport: candidate => { checks.push(candidate); return candidate === version; } } });
    await f.load(); await f.p.beginAr();
    assert.deepEqual(checks, ['v2']);
    assert.equal(f.p.unsupported, version !== 'v2');
    assert.equal(f.p.scenePath, version === 'v2' ? 'wxfile://ar.glb' : '');
    assert.equal(f.calls.filter(c => c[0] === 'privacy').length, version === 'v2' ? 1 : 0);
    if (version === 'v1') assert.deepEqual(f.calls.map(c => c[0]), ['detail']);
  }
});

test('named native incompatibilities latch unsupported, retain diagnostic copy and never invalidate model cache', async () => {
  for (const code of ['AR_UNSUPPORTED', 'WEBGL2_UNSUPPORTED', 'AR_CAMERA_TEXTURE_UNSUPPORTED']) {
    const f = fixture(); await f.load(); await f.p.beginAr();
    await f.p.onLoadError(f.event({ stage: 'capability', code, message: 'raw private failure' }));
    assert.equal(f.p.unsupported, true); assert.equal(f.p.errorText, unsupportedText);
    assert.equal(f.p.scenePath, ''); assert.equal(f.p.allowed, false);
    assert.equal(f.calls.filter(c => c[0] === 'release').length, 1);
    assert.equal(f.calls.some(c => c[0] === 'invalidate'), false);
    assert.deepEqual(renderedButtonText(f.p), ['返回商品', '复制故障信息', 'AR 设备自检', '返回商品']);
    const count = f.calls.length;
    await f.p.beginAr(); f.options.onHide.call(f.p); await f.options.onShow.call(f.p);
    assert.equal(f.calls.length, count); assert.equal(f.p.errorText, unsupportedText);
  }
});

test('phone failure displays stage-specific support code and copies only sanitized diagnostics', async () => {
  let copied;
  const f = fixture({ uni: { setClipboardData: value => { copied = JSON.parse(value.data); value.success(); } } });
  await f.load(); await f.p.beginAr();
  await f.p.onLoadError(f.event({ stage: 'capability', code: 'AR_SESSION_START_FAILED', nativeCode: -1001, vkVersion: 'v2', message: 'bad context token=private' }));
  assert.equal(f.p.errorText, '相机初始化失败，请重试');
  assert.equal(f.p.failure.reference, 'AR_SESSION_START_FAILED (-1001)');
  f.p.copyFailure(); assert.equal(copied.vkVersion, 'v2'); assert.doesNotMatch(JSON.stringify(copied), /private/);
  assert.equal(f.calls.at(-1)[0], 'toast');
  await f.p.beginAr(); assert.equal(f.p.failure, null);
});

test('transient session startup failures remain retryable rather than disabling every capability failure', async () => {
  for (const code of ['AR_SESSION_START_FAILED', 'AR_SESSION_START_TIMEOUT']) {
    const f = fixture(); await f.load(); await f.p.beginAr();
    await f.p.onLoadError(f.event({ stage: 'capability', code }));
    assert.equal(f.p.unsupported, false); assert.match(f.p.errorText, /重试/);
    assert.ok(renderedButtonText(f.p).includes('开启AR实景'));
    assert.equal(f.calls.some(c => c[0] === 'invalidate'), false);
    await f.p.beginAr(); assert.equal(f.p.scenePath, 'wxfile://ar.glb');
  }
});

test('clipboard failure or missing clipboard API shows sanitized details and keeps them visible on screen', async () => {
  for (const setClipboardData of [undefined, value => value.fail({ errMsg: 'denied' })]) {
    let shown;
    const f = fixture({ uni: { setClipboardData, showModal: value => { shown = value; } } });
    await f.load(); await f.p.beginAr();
    await f.p.onLoadError(f.event({ stage: 'renderer', code: 'AR_GL_ERROR', glError: 1282, phase: 'camera-draw', vkVersion: 'v2' }));
    f.p.copyFailure();
    assert.match(shown.content, /camera-draw/); assert.match(shown.content, /1282/);
    assert.equal(shown.showCancel, false);
    assert.match(f.p.failure.screenDetails, /camera-draw/);
    assert.match(source(), /selectable[^>]*class="model-ar__diagnostic">\{\{ failure.screenDetails \}\}/);
  }
});

test('camera frame timeout stays retryable with a friendly timeout message and no asset invalidation', async () => {
  const f = fixture(); await f.load(); await f.p.beginAr();
  await f.p.onLoadError(f.event({ stage: 'capability', code: 'AR_CAMERA_FRAME_TIMEOUT', message: 'raw private failure' }));
  assert.equal(f.p.unsupported, false);
  assert.equal(f.p.errorText, '相机启动超时，请重试');
  assert.equal(f.p.scenePath, '');
  assert.equal(f.calls.filter(c => c[0] === 'release').length, 1);
  assert.equal(f.calls.some(c => c[0] === 'invalidate'), false);
  assert.ok(renderedButtonText(f.p).includes('开启AR实景'));
  await f.p.beginAr();
  assert.equal(f.p.unsupported, false); assert.equal(f.p.scenePath, 'wxfile://ar.glb');
  assert.equal(f.calls.filter(c => c[0] === 'resource').length, 2);
  assert.equal(f.calls.some(c => c[0] === 'invalidate'), false);
});

test('direct route fetches normalized product but requires explicit AR entry and ignores injected URL/intent', async () => {
  const f = fixture(); await f.load({ id: '42', sku_id: '12', url: 'https://evil.test', enteredFromDetail: '1' });
  assert.equal(f.p.model.id, 7); assert.equal(f.p.skuKey, '12'); assert.equal(f.p.scenePath, '');
  assert.equal(f.p.topInset, 47, 'direct-entry controls must clear the status bar before native mount');
  assert.deepEqual(f.calls.map(c => c[0]), ['detail']);
  await f.p.beginAr();
  assert.deepEqual(f.calls.map(c => c[0]), ['detail', 'privacy', 'setting', 'authorize', 'acquire', 'resource']);
  assert.equal(f.p.scenePath, 'wxfile://ar.glb'); assert.equal(f.p.controlsReady, false);
  f.p.onSceneReady(f.event({})); assert.equal(f.p.controlsReady, true);
  assert.equal(f.p.topInset, 47); assert.equal(f.p.bottomInset, 34);
});

test('staged explicit tap auto-enters only with exact fetched model and real previous detail', async () => {
  for (const [previous, assetId, expected] of [[previousDetail, 7, true], [() => [], 7, false], [previousDetail, 8, false]]) {
    handoff.stageDetailArState({ productId: 42, modelId: assetId, skuKey: 12, openness: .7 });
    const f = fixture({ getCurrentPages: previous }); await f.load();
    assert.equal(Boolean(f.p.scenePath), expected);
    if (expected) { assert.equal(f.p.openness, .7); assert.equal(f.p.skuKey, '12'); }
    assert.equal(handoff.consumeArEntry(42, assetId), null);
  }
});

test('invalid route IDs never fetch or authorize; missing model and fetch failure show sanitized errors', async () => {
  for (const id of ['https://evil.test', '-1', '1e2', '9007199254740992']) {
    const f = fixture(); await f.load({ id }); await f.p.beginAr(); assert.equal(f.calls.length, 0);
    assert.ok(f.p.errorText);
  }
  for (const getProductDetail of [async () => ({ id: 42, modelData: null }), async () => { throw new Error('secret token'); }, async () => ({ id: 99, modelData: model })]) {
    const f = fixture({ getProductDetail }); await f.load(); await f.p.beginAr();
    assert.ok(f.p.errorText); assert.doesNotMatch(f.p.errorText, /secret|token/); assert.equal(f.calls.length, 0);
  }
});

test('re-fetched explicitly hidden, deleted, unlisted or invalid-status products cannot authorize or download', async () => {
  const flags = [
    { is_shelves: 0 }, { is_shelves: '0' }, { is_shelves: false }, { is_listed: 0 }, { is_listed: '0' },
    { hidden: true }, { hidden: 1 }, { hidden: '1' }, { is_hidden: 1 },
    { deleted: true }, { is_delete: '1' }, { is_deleted: 1 }, { deleted_at: '2026-11-07' },
    { is_visible: 0 }, { visible: false }, { is_show: '0' }, { enabled: false },
    { status: 'deleted' }, { status: 'hidden' }, { status: 'unlisted' }, { status: 2 }, { status: false }, { status: null },
  ];
  for (const flag of flags) {
    const product = { id: 42, title: 'Box', modelData: model, ...flag }, original = structuredClone(product);
    let fetches = 0;
    const f = fixture({ getCurrentPages: previousDetail, getProductDetail: async () => { fetches++; return product; } });
    handoff.stageDetailArState({ productId: 42, modelId: 7, skuKey: 11, openness: .5 });
    await f.load(); await f.p.beginAr(); await f.p.openCameraSettings();
    assert.ok(fetches > 0); assert.equal(f.p.scenePath, ''); assert.ok(f.p.errorText, JSON.stringify(flag));
    assert.equal(f.p.model, null); assert.deepEqual(f.calls, [], JSON.stringify(flag));
    assert.equal(handoff.consumeArEntry(42, 7), null);
    assert.deepEqual(product, original, 'eligibility must not strip or mutate normalized product data');
  }
});

test('status zero and other explicitly live products retain their data and can start AR', async () => {
  for (const status of [0, '0', 1, '1', true, 'active', 'published', 'listed', 'enabled', 'on', 'available', 'normal', 'live', undefined]) {
    const product = { id: 42, title: 'Box', modelData: model, status,
      is_shelves: '1', is_listed: true, hidden: 0, deleted: false, deleted_at: '0' };
    const original = structuredClone(product);
    const f = fixture({ getProductDetail: async () => product }); await f.load(); await f.p.beginAr();
    assert.equal(f.p.scenePath, 'wxfile://ar.glb', String(status));
    assert.deepEqual(product, original); assert.equal(f.p.product, product);
  }
});

test('AR hides direct-message and timeline sharing on every show, including unsupported pages', async () => {
  const hidden = [];
  const f = fixture({ wx: { hideShareMenu: options => hidden.push(options) } }); await f.load();
  f.options.onHide.call(f.p); f.p.unsupported = true; await f.options.onShow.call(f.p);
  assert.equal(hidden.length, 2);
  for (const value of hidden) assert.deepEqual(Array.from(value.menus), ['shareAppMessage', 'shareTimeline']);
  const unavailable = fixture(); await unavailable.load();
  const failing = fixture({ wx: { hideShareMenu: () => { throw new Error('platform failure'); } } });
  await failing.load(); assert.equal(failing.p.errorText, '');
});

test('privacy decline never requests camera; onShow cannot repeat denied prompts', async () => {
  const f = fixture({ wx: { requirePrivacyAuthorize: o => o.fail({ errMsg: 'private raw' }) } });
  await f.load(); await f.p.beginAr(); await f.options.onShow.call(f.p);
  assert.deepEqual(f.calls.map(c => c[0]), ['detail']); assert.equal(f.p.scenePath, '');
  assert.doesNotMatch(f.p.errorText, /private raw/);
});

test('previous camera denial goes to explicit settings, never reauthorizes on foreground', async () => {
  const f = fixture({ wx: { getSetting: o => o.success({ authSetting: { 'scope.camera': false } }) } });
  await f.load(); await f.p.beginAr(); assert.equal(f.p.cameraDenied, true);
  f.options.onHide.call(f.p); await f.options.onShow.call(f.p);
  assert.equal(f.calls.some(c => c[0] === 'authorize'), false); assert.equal(f.p.scenePath, '');
  await f.p.openCameraSettings(); assert.equal(f.p.scenePath, 'wxfile://ar.glb');
  assert.equal(f.calls.filter(c => c[0] === 'openSetting').length, 1);
});

test('first camera denial has a settings action and no automatic repeated permission request', async () => {
  let authorize = 0;
  const f = fixture({ wx: { authorize: o => { authorize++; o.fail({ errMsg: 'raw denial' }); } } });
  await f.load(); await f.p.beginAr(); assert.equal(f.p.cameraDenied, true);
  await f.options.onShow.call(f.p); assert.equal(authorize, 1); assert.equal(f.p.scenePath, '');
});

test('settings recovery opens settings in the original tap before any asynchronous consent request', async () => {
  const f = fixture({ wx: { getSetting: o => o.success({ authSetting: { 'scope.camera': false } }) } });
  await f.load(); await f.p.beginAr(); const count = f.calls.length;
  let consent;
  f.context.wx.requirePrivacyAuthorize = o => { consent = o; };
  const recovering = f.p.openCameraSettings();
  assert.equal(f.calls[count]?.[0], 'openSetting', 'settings must not wait behind privacy authorization');
  for (let i = 0; i < 20 && !consent; i++) await Promise.resolve();
  assert.ok(consent); assert.equal(f.p.scenePath, '');
  consent.success({}); await recovering; assert.equal(f.p.scenePath, 'wxfile://ar.glb');
});

test('older privacy/settings/authorize callbacks cannot mount a scene after hide or back', async () => {
  for (const boundary of ['requirePrivacyAuthorize', 'getSetting', 'authorize']) {
    let callback;
    const f = fixture({ wx: { [boundary]: o => { callback = o; } } }); await f.load();
    const pending = f.p.beginAr();
    for (let i = 0; i < 20 && !callback; i++) await Promise.resolve();
    assert.ok(callback, boundary); f.options.onHide.call(f.p);
    callback.success(boundary === 'getSetting' ? { authSetting: {} } : {}); await pending;
    assert.equal(f.p.scenePath, ''); assert.equal(f.p.permissionBusy, false);
    assert.equal(f.calls.some(c => c[0] === 'resource'), false);
  }
});

test('hide actively settles a pending permission request even if the platform never calls back', async () => {
  let requested = false, finished = false;
  const f = fixture({ wx: { requirePrivacyAuthorize: () => { requested = true; } } }); await f.load();
  const pending = f.p.beginAr().then(() => { finished = true; });
  assert.equal(requested, true); f.options.onHide.call(f.p);
  for (let i = 0; i < 20 && !finished; i++) await Promise.resolve();
  assert.equal(finished, true); await pending;
  assert.equal(f.p.scenePath, ''); assert.equal(f.p.permissionBusy, false);
});

test('hide cancels in-flight product and resource use; foreground refetches interrupted details', async () => {
  const pendingDetail = deferred(); let fetches = 0;
  const f = fixture({ getProductDetail: () => ++fetches === 1 ? pendingDetail.promise : Promise.resolve({ id: 42, modelData: model }) });
  const loading = f.options.onLoad.call(f.p, { id: '42' }); f.options.onHide.call(f.p);
  pendingDetail.resolve({ id: 42, modelData: model }); await loading; assert.equal(f.p.model, null);
  await f.options.onShow.call(f.p); assert.equal(fetches, 2); assert.equal(f.p.model.id, 7);
  const resource = deferred(), g = fixture({ getModelResource: () => resource.promise }); await g.load();
  const starting = g.p.beginAr();
  for (let i = 0; i < 20 && !g.p.releaseScene; i++) await Promise.resolve();
  g.options.onHide.call(g.p); resource.resolve({ path: 'wxfile://old.glb' }); await starting;
  assert.equal(g.p.scenePath, ''); assert.equal(g.calls.filter(c => c[0] === 'release').length, 1);
});

test('foreground gets a new scene with SKU/openness but no anchors, scale or replayed commands', async () => {
  const f = fixture({ wx: { getSetting: o => { f.calls.push(['setting']); o.success({ authSetting: { 'scope.camera': true } }); } } });
  await f.load(); await f.p.beginAr(); f.p.onSceneReady(f.event({}));
  f.p.onNativeControl(f.event({ type: 'color', skuKey: '12' }));
  f.p.onSceneState(f.event({ openness: .8, scale: 2, placed: true, phase: 'placed', calibrated: true }));
  const oldToken = f.p.sceneToken; f.p.onNativeControl(f.event({ type: 're-place' }));
  f.options.onHide.call(f.p); assert.equal(f.p.scenePath, ''); assert.equal(f.p.placed, false); assert.equal(f.p.scale, 1);
  await f.options.onShow.call(f.p);
  assert.notEqual(f.p.sceneToken, oldToken); assert.equal(f.p.skuKey, '12'); assert.equal(f.p.openness, .8);
  assert.equal(f.p.phase, 'scanning'); assert.equal(f.p.calibrated, false); assert.equal(f.p.sceneCommand.type, undefined);
  assert.equal(f.calls.filter(c => c[0] === 'privacy').length, 1);
  f.p.onSceneState({ detail: { openness: 0 }, currentTarget: { dataset: { generation: oldToken } } });
  assert.equal(f.p.openness, .8);
});

test('foreground rechecks revoked camera without prompting or mounting', async () => {
  let granted = true;
  const f = fixture({ wx: { getSetting: o => o.success({ authSetting: { 'scope.camera': granted } }) } });
  await f.load(); await f.p.beginAr(); f.options.onHide.call(f.p); granted = false;
  await f.options.onShow.call(f.p); assert.equal(f.p.scenePath, ''); assert.equal(f.p.cameraDenied, true);
  assert.equal(f.calls.filter(c => c[0] === 'privacy').length, 1);
});

test('native animation state does not feed back into the input openness prop until a new scene mounts', async () => {
  const f = fixture({ wx: { getSetting: o => o.success({ authSetting: { 'scope.camera': true } }) } });
  await f.load(); await f.p.beginAr(); f.p.onSceneReady(f.event({}));
  assert.equal(f.p.sceneOpenness, 0);
  assert.equal(f.p.openAction, 'open');
  f.p.onNativeControl(f.event({ type: 'open' }));
  assert.equal(f.p.animationTarget, 1); assert.equal(f.p.openAction, 'close');
  f.p.onSceneState(f.event({ openness: .4 }));
  assert.equal(f.p.openness, .4); assert.equal(f.p.sceneOpenness, 0, 'state reports must not seek/stop the active animation');
  f.options.onHide.call(f.p); await f.options.onShow.call(f.p);
  assert.equal(f.p.sceneOpenness, .4);
  assert.equal(f.p.sceneCommand.type, undefined);
  f.p.onSceneReady(f.event({ hasAnimation: true })); assert.equal(f.p.sceneCommand.type, 'open');
  f.p.onNativeControl(f.event({ type: 'close' }));
  assert.equal(f.p.animationTarget, 0); assert.equal(f.p.openAction, 'open');
  f.p.onSceneState(f.event({ openness: 0 })); assert.equal(f.p.animationTarget, null);
  assert.match(parse(source()).descriptor.template.content, /:openness="sceneOpenness"/);
  assert.match(parse(source()).descriptor.template.content, /:open-action="openAction"/);
});

test('back during permission startup settles pending consent and never opens a late camera session', async () => {
  let callback;
  const f = fixture({ wx: { requirePrivacyAuthorize: o => { callback = o; } }, getCurrentPages: previousDetail });
  await f.load(); const starting = f.p.beginAr(); f.p.goBack();
  callback.success({}); await starting;
  assert.equal(f.calls.at(-1)[0], 'back'); assert.equal(f.p.scenePath, '');
  assert.equal(f.calls.some(c => c[0] === 'authorize' || c[0] === 'resource'), false);
});

test('controls route only supported commands, filter SKUs, permit loading back, use native calibrated state', async () => {
  const f = fixture(); await f.load(); await f.p.beginAr();
  assert.equal(f.p.calibrated, false, 'arConfig alone cannot promise real scale');
  f.p.onSceneReady(f.event({}));
  for (const type of ['open', 'close', 're-place', 'scale-reset']) {
    f.p.onNativeControl(f.event({ type })); assert.equal(f.p.sceneCommand.type, type);
  }
  const id = f.p.sceneCommand.id;
  for (const type of ['collapse', 'reset', 'capture']) f.p.onNativeControl(f.event({ type }));
  assert.equal(f.p.sceneCommand.id, id);
  f.p.onNativeControl(f.event({ type: 'color', skuKey: 'bad' })); assert.equal(f.p.skuKey, '11');
  f.p.onSceneState(f.event({ calibrated: false, phase: 'ready-to-place' })); assert.equal(f.p.calibrated, false);
  f.p.onSceneState(f.event({ calibrated: true, phase: 'placed', placed: true })); assert.equal(f.p.calibrated, true);
  f.p.onColorError(f.event({})); assert.equal(f.p.colors.length, 0); assert.equal(f.p.skuKey, '');
  f.p.sceneReady = false; f.p.onNativeControl(f.event({ type: 'back' })); assert.equal(f.calls.at(-1)[0], 'redirect');
});

test('only native asset parse errors invalidate cache; retries wait for invalidation', async () => {
  for (const detail of [{ stage: 'camera', code: 'DENIED' }, { stage: 'renderer', code: 'WEBGL2_REQUIRED' },
    { stage: 'configuration', code: 'AR_MODEL_SIZE_INVALID' }, { stage: 'configuration', code: 'AR_MODEL_CALIBRATION_INVALID' },
    { stage: 'asset', code: 'MODEL_PARSE_FAILED' }]) {
    const wait = deferred(); const f = fixture({ invalidateModelResource: () => { f.calls.push(['invalidate']); return wait.promise; } });
    await f.load(); await f.p.beginAr();
    const failing = f.p.onLoadError(f.event(detail));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const parseFailure = detail.stage === 'asset';
    assert.equal(f.calls.some(c => c[0] === 'invalidate'), parseFailure); assert.equal(f.p.scenePath, '');
    if (parseFailure) {
      const retrying = f.p.beginAr(); await Promise.resolve();
      assert.equal(f.calls.filter(c => c[0] === 'resource').length, 1);
      wait.resolve(); await failing; await retrying; assert.equal(f.p.scenePath, 'wxfile://ar.glb');
    } else { wait.resolve(); await failing; }
  }
});

test('scene lease revocation disposes AR; download failure never evicts the asset', async () => {
  const f = fixture(); await f.load(); await f.p.beginAr(); f.context.revoke();
  assert.equal(f.p.scenePath, ''); assert.equal(f.calls.filter(c => c[0] === 'release').length, 1);
  const g = fixture({ getModelResource: async () => { throw new Error('secret URL'); } });
  await g.load(); await g.p.beginAr(); assert.ok(g.p.errorText); assert.doesNotMatch(g.p.errorText, /secret/);
  assert.equal(g.calls.some(c => c[0] === 'invalidate'), false);
});

test('back returns state once to exact previous detail, otherwise redirects safely with home fallback', async () => {
  const f = fixture({ getCurrentPages: previousDetail }); await f.load();
  f.p.skuKey = '12'; f.p.openness = .5; f.p.goBack(); f.options.onUnload.call(f.p);
  assert.equal(f.calls.at(-1)[0], 'back');
  assert.deepEqual(handoff.consumeArReturn(42, 7), { productId: '42', modelId: '7', skuKey: '12', openness: .5 });
  assert.equal(handoff.consumeArReturn(42, 7), null);
  const g = fixture(); await g.load(); g.p.goBack();
  assert.equal(g.calls.at(-1)[1].url, '/pages/product/detail?id=42&model=1&sku_id=11');
  g.calls.at(-1)[1].fail(); assert.equal(g.calls.at(-1)[0], 'home');
  const h = fixture(); await h.load({ id: 'bad' }); h.p.goBack(); assert.equal(h.calls.at(-1)[0], 'home');
});

test('page registration and template keep ordinary overlays outside the native scene lifetime', () => {
  const parsed = parse(source()); assert.equal(parsed.errors.length, 0); assert.ok(parsed.descriptor.template);
  const text = parsed.descriptor.template.content;
  assert.match(text, /mode="ar"/); assert.match(text, /:ar-config="model.arConfig"/);
  assert.match(text, /v-else/); assert.match(text, /开启AR实景/); assert.match(text, /:controls-visible="controlsReady"/);
  assert.doesNotMatch(text, /capture|poster|upload|<camera|<canvas/);
  const pages = JSON.parse(readFileSync(new URL('../src/pages.json', import.meta.url), 'utf8'));
  const registration = pages.subPackages.find(p => p.root === 'package-model').pages.find(p => p.path === 'ar/index');
  assert.equal(registration.style.navigationStyle, 'custom'); assert.equal(registration.style.disableScroll, true);
  assert.equal(registration.style.usingComponents['sj-three-scene'], '/package-model/wxcomponents/three-scene/index');
  const manifest = JSON.parse(readFileSync(new URL('../src/manifest.json', import.meta.url), 'utf8'));
  assert.match(manifest['mp-weixin'].permission['scope.camera'].desc, /AR/);
});
