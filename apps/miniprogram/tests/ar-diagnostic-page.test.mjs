import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import * as diagnostic from '../src/utils/model-ar-diagnostic.js';
import { checkMotionTiming } from '../src/package-model/ar/motion-check.js';
import * as routes from '../src/utils/route.js';
import { normalizeArId } from '../src/utils/model-ar.js';
import { buildModelRenderConfig } from '../src/utils/model-render.js';
import { describeArFailure } from '../src/utils/model-ar-errors.js';
const url = new URL('../src/package-model/ar/diagnostic.vue', import.meta.url);
function fixture(overrides = {}) {
  assert.ok(existsSync(url), 'independent AR diagnostic page must exist');
  const calls = [], context = { ...diagnostic, ...routes, normalizeArId, buildModelRenderConfig, describeArFailure, checkMotionTiming,
    SjModelLoading: {}, console, setTimeout, clearTimeout,
    acquireModelScene: (owner, revoke) => { calls.push('lease'); context.revoke = revoke; return () => calls.push('release'); },
    wx: { getDeviceInfo: () => ({ brand: 'Xiaomi', model: 'test', system: 'Android' }),
      getAppBaseInfo: () => ({ version: '8.0.test', SDKVersion: '3.6.5' }), isVKSupport: () => true, createVKSession() { calls.push('forbidden-page-session'); },
      requirePrivacyAuthorize: o => { calls.push('privacy'); o.success({}); }, getSetting: o => { calls.push('setting'); o.success({ authSetting: {} }); },
      authorize: o => { calls.push('authorize'); o.success({}); }, hideShareMenu: () => calls.push('hide-share') },
    uni: { getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, pixelRatio: 3, statusBarHeight: 44, safeArea: { bottom: 810 } }),
      showModal: o => { calls.push('confirm'); o.success({ confirm: true }); }, showToast: o => calls.push(['toast', o.title]),
      setClipboardData: o => { calls.push(['copy', o.data]); o.success({}); }, navigateBack: () => calls.push('back'),
      redirectTo: o => calls.push(['redirect', o.url]), switchTab: () => calls.push('home') },
    getCurrentPages: () => [{ route: 'pages/product/detail', options: { id: '13' } }, { route: 'package-model/ar/diagnostic' }],
  };
  Object.assign(context.wx, overrides.wx); Object.assign(context.uni, overrides.uni);
  if (overrides.getCurrentPages) context.getCurrentPages = overrides.getCurrentPages;
  const source = readFileSync(url, 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  vm.createContext(context); vm.runInContext(source.replace(/^import[\s\S]*?;\s*$/gm, '').replace('export default', 'globalThis.options ='), context);
  const options = context.options, p = { ...options.data(), $nextTick: () => Promise.resolve() };
  for (const [key, value] of Object.entries(options.methods)) p[key] = value.bind(p);
  for (const [key, value] of Object.entries(options.computed)) Object.defineProperty(p, key, { get: () => value.call(p) });
  options.onLoad.call(p, { id: '13', force: '1', autostart: '1', url: 'https://evil.test' });
  return { p, options, calls, context, event: detail => ({ detail, currentTarget: { dataset: { generation: p.sceneToken } } }) };
}
test('IMU timing only counts samples, never reports raw motion and does not conflate arrival with capture', async () => {
  let time=0;
  const callbacks={}, stopped=[], api={};
  for (const name of ['Accelerometer','Gyroscope']) {
    api['on'+name+'Change']=fn=>{ callbacks[name]=fn; };
    api['off'+name+'Change']=fn=>assert.equal(fn,callbacks[name]);
    api['start'+name]=opts=>opts.success();
    api['stop'+name]=()=>stopped.push(name);
  }
  const test=checkMotionTiming(api,{now:()=>time});
  for (;time<100;time+=20) {
    callbacks.Accelerometer({x:12121,y:0,z:0,timestamp:time});
    callbacks.Gyroscope({x:12121,y:0,z:0});
  }
  test.stop();test.stop();
  const result=await test.result;
  assert.equal(result.Accelerometer.hz,50); assert.equal(result.Accelerometer.timestamps,true);
  assert.equal(result.Gyroscope.timestamps,false); assert.equal(result.Gyroscope.samples,5);
  assert.doesNotMatch(JSON.stringify(result),/12121/); assert.equal(stopped.length,2);
  const f=fixture({wx:api});
  const pending=f.p.testMotion(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.p.checkingMotion,true); f.options.onHide.call(f.p); await pending;
  assert.equal(stopped.length,4); assert.equal(f.p.motion,null);
  assert.deepEqual(f.calls,['privacy']);
  const denied=fixture({wx:{...api, requirePrivacyAuthorize:o=>o.fail({})}});
  await denied.p.testMotion(); assert.equal(stopped.length,4);
  assert.equal(denied.p.busy,false);
});
test('opening or resuming diagnostics only reads local capabilities; URL flags can never request a camera', () => {
  const f = fixture(); f.options.onShow.call(f.p);
  assert.equal(f.p.device.v2, 'supported'); assert.equal(f.p.probing, false);
  assert.deepEqual(f.calls, ['hide-share']);
  f.p.refresh(); assert.deepEqual(f.calls, ['hide-share']);
});
test('standard unsupported tests stop before authorization, while force is separately confirmed and version gated', async () => {
  const f = fixture({ wx: { isVKSupport: v => v === 'v1' } });
  await f.p.startProbe(); assert.equal(f.p.probing, false); assert.equal(f.calls.includes('privacy'), false);
  await f.p.startProbe(true); assert.equal(f.calls[1], 'confirm');
  assert.equal(f.p.probing, true); assert.equal(f.p.probeForce, true);
  assert.deepEqual(f.calls.filter(v => typeof v === 'string'), ['confirm', 'privacy', 'setting', 'authorize', 'lease']);
  f.p.stopProbe(); assert.equal(f.calls.filter(v => v === 'release').length, 1);
  const old = fixture({ wx: { isVKSupport: () => false, getAppBaseInfo: () => ({ SDKVersion: '3.6.4' }) } });
  await old.p.startProbe(true); assert.equal(old.calls.includes('confirm'), false); assert.equal(old.calls.includes('privacy'), false);
});
test('cancelled compatibility confirmation and privacy refusal never request camera or create a lease', async () => {
  const f = fixture({ uni: { showModal: o => o.success({ cancel: true }) } });
  await f.p.startProbe(true); assert.equal(f.calls.includes('privacy'), false);
  const denied = fixture({ wx: { requirePrivacyAuthorize: o => o.fail({ errMsg: 'declined' }) } });
  await denied.p.startProbe(); assert.equal(denied.calls.includes('setting'), false); assert.equal(denied.p.probing, false);
});
test('late permission callbacks after hide cannot mount or reopen a camera on show', async () => {
  let privacy;
  const f = fixture({ wx: { requirePrivacyAuthorize: o => { privacy = o; } } });
  const pending = f.p.startProbe(); await Promise.resolve();
  f.options.onHide.call(f.p); privacy.success({}); await pending; f.options.onShow.call(f.p);
  assert.equal(f.p.probing, false); assert.equal(f.calls.includes('authorize'), false); assert.equal(f.calls.includes('lease'), false);
});
test('camera denial requires explicit settings; settings opens in the original tap and never on foreground', async () => {
  const f = fixture({ wx: { getSetting: o => o.success({ authSetting: { 'scope.camera': false } }),
    openSetting: o => { f.calls.push('open-setting'); o.success({ authSetting: { 'scope.camera': true } }); } } });
  await f.p.startProbe(); assert.equal(f.p.cameraDenied, true); assert.equal(f.calls.includes('authorize'), false);
  f.calls.length = 0; await f.p.openCameraSettings();
  assert.equal(f.calls[0], 'open-setting'); assert.equal(f.p.probing, true); f.p.stopProbe();
});

test('cancelled force confirmation cannot leak into a later camera-settings retry', async () => {
  const f = fixture({ wx: { getSetting: o => o.success({ authSetting: { 'scope.camera': false } }),
    openSetting: o => o.success({ authSetting: { 'scope.camera': true } }) },
    uni: { showModal: o => o.success({ cancel: true }) } });
  await f.p.startProbe(); assert.equal(f.p.cameraDenied, true); assert.equal(f.p.probeForce, false);
  await f.p.startProbe(true); assert.equal(f.p.probeForce, false);
  await f.p.openCameraSettings(); assert.equal(f.p.probing, true); assert.equal(f.p.probeForce, false);
  f.p.stopProbe();
});
test('current-generation native state, stop, renderer failure, report copy fallback and safe navigation work without model access', async () => {
  const f = fixture(); await f.p.startProbe();
  const old = f.event({ cameraDisplayed: true, planeSeen: true, phase: 'plane-found', actualVersion: 'v2', frames: 10 });
  f.p.onProbeState(old); assert.equal(f.p.result.planeSeen, true);
  f.p.onProbeReady(f.event({ width: 780, height: 1688, actualVersion: 'v2' }));
  f.p.onProbeControl(f.event({ type: 'probe-stop' })); assert.equal(f.p.probing, false);
  f.p.onProbeState({ ...old, detail: { planeSeen: false } }); assert.equal(f.p.result.planeSeen, true);
  await f.p.startProbe(); f.p.onProbeError(f.event({ stage: 'renderer', code: 'AR_GL_ERROR', glError: 1282, phase: 'probe-camera-clear' }));
  assert.equal(f.p.probing, false); assert.match(f.p.failure.reference, /1282/);
  f.context.uni.setClipboardData = o => o.fail({}); f.p.copyReport(); assert.equal(f.p.reportVisible, true);
  assert.doesNotMatch(f.p.reportText, /cameraBuffer|https?:\/\/|openid|token|"frame"/);
  f.p.goBack(); assert.equal(f.calls.at(-1), 'back');
  const direct = fixture({ getCurrentPages: () => [] }); direct.p.goBack();
  assert.deepEqual(direct.calls.at(-1), ['redirect', '/pages/product/detail?id=13&model=1']);
});
test('registered diagnostic page uses the existing native component and contains no product requests or image capture', () => {
  const source = readFileSync(url, 'utf8');
  const pages = JSON.parse(readFileSync(new URL('../src/pages.json', import.meta.url), 'utf8'));
  assert.ok(pages.subPackages.find(v => v.root === 'package-model').pages.some(p => p.path === 'ar/diagnostic'));
  assert.match(source, /mode="probe"/); assert.match(source, /selectable/);
  assert.doesNotMatch(source, /getProductDetail|getModelResource|canvasToTempFilePath|saveImageToPhotosAlbum|request\(|uploadFile/);
});
