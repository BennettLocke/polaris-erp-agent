import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { registerThreeComponent } from '../scripts/model-component-plugin.mjs';
import { describe, it } from 'node:test';
import { parse as parseTemplate } from '@vue/compiler-dom';
import postcss from 'postcss';
import { reactive } from 'vue';
import * as routes from '../src/utils/route.js';
import * as arHandoff from '../src/utils/model-ar.js';
const renderPath = new URL('../src/utils/model-render.js', import.meta.url);
const renderTools = existsSync(renderPath) ? await import(renderPath) : {};

const root = new URL('../', import.meta.url);
const source = (path) => existsSync(new URL(path, root)) ? readFileSync(new URL(path, root), 'utf8') : '';
const modelRenderProfile = JSON.parse(source('src/config/model-render-profile.json'));
const previewPath = 'src/components/SjProductModelPreview.vue';
const viewerPath = 'src/package-model/viewer/index.vue';
const previewStyle = (selector) => {
  const declarations = {};
  postcss.parse(source(previewPath).match(/<style scoped>([\s\S]*?)<\/style>/)[1]).walkRules(rule => {
    if (rule.selector.split(',').map(value => value.trim()).includes(selector)) {
      rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
    }
  });
  return declarations;
};
const model = { id: 'asset', url: 'https://example.com/a.glb', config: {}, arConfig: null,
  animationCount: 1, colors: [{ skuKey: 'red', label: 'Red', hex: '#ff0000' }], defaultSkuKey: 'red' };
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
async function settleUntil(predicate) {
  for (let i = 0; i < 40 && !predicate(); i++) await Promise.resolve();
  assert.ok(predicate(), 'expected the measurement boundary to be reached');
}
const measurementApi = (rect = { width: 320, height: 240 }, pixelRatio = 3) => ({
  getWindowInfo: () => ({ pixelRatio }),
  createSelectorQuery: () => ({ in() { return this; }, select() { return this; },
    boundingClientRect(callback) { this.callback = callback; return this; },
    exec() { this.callback(typeof rect === 'function' ? rect() : rect); } }),
});

// Execute the actual Options API script with only platform/service boundaries replaced.
function loadOptions(path, overrides = {}) {
  const text = source(path);
  assert.ok(text, `${path} must exist`);
  const script = text.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, 'Options API script is present');
  const context = {
    ...routes, ...renderTools, ...arHandoff, modelRenderProfile, SjModelLoading: {}, console, setTimeout, clearTimeout,
    getProductDetail: async () => ({ id: '42', title: 'Box', modelData: model }),
    getModelResource: async () => ({ path: 'wxfile://cached.glb', metadata: { clips: [] } }),
    acquireModelScene: () => () => {},
    invalidateModelResource: async () => {},
    enablePageShare: () => {}, buildShareOptions: (value) => value,
    buildTimelineShareOptions: (value) => value,
    productShareImage: () => '/cover.png', productShareTitle: () => 'Box',
    uni: {}, wx: undefined, getCurrentPages: () => [],
    ...overrides,
    uni: { ...measurementApi(), ...(overrides.uni || {}) },
  };
  vm.createContext(context);
  vm.runInContext(script.replace(/^import[\s\S]*?;\s*$/gm, '').replace('export default', 'globalThis.options ='), context);
  const options = context.options;
  const instance = { ...(options.data?.() || {}), $nextTick: (callback) => Promise.resolve().then(callback),
    $emit: () => {}, selected: true, transitionReady: true, requestedSku: '', expanded: true, posterReady: false, ...overrides.props };
  for (const [key, value] of Object.entries(options.methods || {})) instance[key] = value.bind(instance);
  for (const [key, value] of Object.entries(options.computed || {})) {
    Object.defineProperty(instance, key, { get: () => value.call(instance), configurable: true });
  }
  return { instance, options, context };
}

describe('inline model preview integration', () => {
  it('AR entry releases the ordinary canvas before navigation and stages only product state', async () => {
    const navigations = [];
    const f = clockFixture({ wx: { isVKSupport: version => version === 'v2', createVKSession() {} }, uni: { navigateTo: value => navigations.push(value) },
      props: { pageActive: true, productId: '13', model: { ...model, id: '10', colors: [{ skuKey: '42', label: '红色', hex: '#ff0000' }], defaultSkuKey: '42' } } });
    const p = f.instance;
    await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(180);
    p.onSceneState({ detail: { yaw: 1, pitch: .3, zoom: 1.2, openness: .6 } });
    assert.equal(typeof p.enterAR, 'function'); await p.enterAR();
    assert.equal(p.scenePath, ''); assert.equal(navigations.length, 1);
    assert.equal(navigations[0].url, '/package-model/ar/index?id=13&sku_id=42');
    const handoff = arHandoff.consumeArEntry('13', '10'); assert.equal(handoff.openness, .6); assert.equal(handoff.skuKey, '42');
    p.stopScene(); arHandoff.clearArHandoff();
  });
  it('eligible compatibility device enters the actual product without arbitrary URL flags', async () => {
    const calls = [];
    const f = clockFixture({ wx: { isVKSupport: v => v === 'v1', createVKSession() {}, getAppBaseInfo: () => ({ SDKVersion:'3.10.0' }) },
      uni: { navigateTo: value => calls.push(value.url) }, props: { pageActive: true, productId: '13', model: { ...model, id: '10' } } });
    const p = f.instance;
    await p.startScene(); p.onSceneReady({detail:{hasAnimation:true}}); f.advance(180);
    await p.enterAR();
    assert.equal(calls.length, 1); assert.match(calls[0], /^\/package-model\/ar\/index\?id=13(&sku_id=\d+)?$/);
    assert.equal(arHandoff.consumeArEntry('13','10').enteredFromDetail, true);
  });
  it('v1-only devices keep the AR entry and route to camera-free diagnostics without staging product AR', async () => {
    const calls = [];
    const f = clockFixture({ wx: { isVKSupport: version => version === 'v1', createVKSession() {} },
      uni: { navigateTo: value => calls.push(value.url), showToast: () => calls.push('toast') },
      props: { pageActive: true, productId: '13', model: { ...model, id: '10' } } });
    const p = f.instance;
    await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(180);
    const scenePath = p.scenePath;
    await p.enterAR();
    assert.equal(p.scenePath, scenePath);
    assert.equal(p.arAvailable, true);
    assert.deepEqual(calls, ['/package-model/ar/diagnostic?id=13']);
    assert.equal(arHandoff.consumeArEntry('13', '10'), null);
    p.stopScene();
  });
  it('AR return restores color and openness but preserves the ordinary viewing pose', () => {
    const f = clockFixture({ props: { productId: '13', model: { ...model, id: '10', colors: [{ skuKey: '42' }] } } });
    const p = f.instance; p.viewState = { yaw: .4, pitch: .3, zoom: 2, openness: 0 };
    arHandoff.saveArReturn({ productId: '13', modelId: '10', skuKey: '42', openness: .8 });
    assert.equal(typeof p.restoreArReturn, 'function'); p.restoreArReturn();
    assert.deepEqual(JSON.parse(JSON.stringify(p.viewState)), { yaw: .4, pitch: .3, zoom: 2, openness: .8 });
    assert.equal(p.skuKey, '42'); assert.equal(p.autoOpenPending, false); assert.equal(p.animationTarget, null);
    p.stopScene(); arHandoff.clearArHandoff();
  });
  it('a newly mounted detail consumes redirected AR return before observing or auto-opening', () => {
    const f = clockFixture({ props: { pageActive: true, productId: '13', model: { ...model, id: '10', colors: [{ skuKey: '42' }] } } });
    arHandoff.saveArReturn({ productId: '13', modelId: '10', skuKey: '42', openness: .65 });
    let observed = false;
    f.instance.observeVisibility = () => { observed = true; assert.equal(f.instance.openness, .65); assert.equal(f.instance.autoOpenPending, false); };
    f.options.mounted.call(f.instance);
    assert.equal(observed, true); assert.equal(f.instance.sceneOpenness, .65);
    assert.equal(arHandoff.consumeArReturn('13', '10'), null);
    f.instance.stopScene();
  });
  it('silently completes a cancelled final size retry after a newer measurement succeeds', async () => {
    let empty=false;
    const f=clockFixture({uni:{createSelectorQuery:()=>({in(){return this;},select(){return this;},boundingClientRect(cb){this.cb=cb;return this;},exec(){this.cb(empty?{width:0,height:0}:{width:320,height:600});}})}});
    const p=f.instance;await p.startScene();p.onSceneReady({detail:{hasAnimation:true}});f.advance(180);p.onManualInput();empty=true;
    const old=p.resumeRetainedScene().then(()=>null,error=>error);
    for(let attempt=0;attempt<10;attempt++){await settleUntil(()=>p.measureTimer!==null);if(attempt<9)f.advance(80);}
    empty=false;await p.resumeRetainedScene();assert.equal(await old,null);assert.equal(p.sceneHeight,600);
    p.stopScene();assert.equal(f.timers.size,0);
  });
  it('ignores an older retained-scene size callback after a newer measurement has applied', async () => {
    const callbacks=[];let initial=true;
    const f=clockFixture({uni:{createSelectorQuery:()=>({in(){return this;},select(){return this;},boundingClientRect(cb){this.cb=cb;return this;},exec(){if(initial)this.cb({width:320,height:600});else callbacks.push(this.cb);}})}});
    const p=f.instance;await p.startScene();p.onSceneReady({detail:{hasAnimation:true}});f.advance(180);initial=false;
    const token=p.sceneToken;
    const old=p.resumeRetainedScene();await settleUntil(()=>callbacks.length===1);
    const latest=p.resumeRetainedScene();await settleUntil(()=>callbacks.length===2);
    callbacks[1]({width:320,height:600});await latest;
    callbacks[0]({width:320,height:320});await old;
    assert.equal(p.sceneHeight,600);assert.equal(p.sceneToken,token);p.stopScene();assert.equal(f.timers.size,0);
  });
  it('retains the ready native scene and one resource lease across repeated collapse and expand transitions', async () => {
    let loads = 0, leases = 0, releases = 0;
    const f = clockFixture({ getModelResource: async () => { loads++; return {path:'wxfile://retained.glb'}; },
      acquireModelScene: () => { leases++; return () => releases++; } });
    const p = f.instance;
    await p.startScene(); p.onSceneReady({detail:{hasAnimation:true}}); f.advance(180);
    p.onSceneState({detail:{yaw:.8,pitch:.2,zoom:1.4,openness:.6}});
    const token = p.sceneToken;
    for (let i=0;i<3;i++) {
      p.collapseModel(); p.onPoster({detail:{requestId:p.sceneCommand.id,path:`wxfile://tmp_keep_${i}.png`}});
      p.expanded=false; f.options.watch.expanded.call(p,false);
      p.transitionReady=false; f.options.watch.transitionReady.call(p,false);
      p.posterReady=true; f.options.watch.posterReady.call(p,true);
      p.transitionReady=true; await f.options.watch.transitionReady.call(p,true);
      assert.equal(p.sceneToken,token); assert.equal(p.sceneReady,true); assert.equal(p.coverVisible,false);
      p.expanded=true; f.options.watch.expanded.call(p,true);
      p.transitionReady=false; f.options.watch.transitionReady.call(p,false);
      p.transitionReady=true; await f.options.watch.transitionReady.call(p,true);
      assert.equal(p.controlsReady,true); assert.equal(p.sceneToken,token);
      assert.equal(p.viewState.zoom,1.4); assert.equal(p.openness,.6);
      assert.equal(loads,1); assert.equal(leases,1); assert.equal(releases,0);
    }
    p.selected=false; f.options.watch.selected.call(p,false); assert.equal(releases,1);
  });
  it('routes native overlay controls through the existing Vue actions, ignoring stale and disabled events', async () => {
    const f = clockFixture(); const p = f.instance;
    await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } });
    p.onNativeControl({detail:{type:'open'}}); assert.notEqual(p.sceneCommand.type, 'open', 'loading cover still blocks actions');
    f.advance(180);
    p.onNativeControl({detail:{type:'color',skuKey:'red'}}); assert.equal(p.skuKey, 'red');
    p.onNativeControl({detail:{type:'open'}}); assert.equal(p.sceneCommand.type, 'open');
    p.onNativeControl({detail:{type:'close'}}); assert.equal(p.sceneCommand.type, 'close');
    p.onNativeControl({detail:{type:'reset'}}); assert.equal(p.sceneCommand.type, 'reset');
    const id = p.sceneCommand.id;
    p.onNativeControl({detail:{type:'delete'}}); assert.equal(p.sceneCommand.id, id);
    p.onNativeControl({currentTarget:{dataset:{generation:'stale'}},detail:{type:'open'}}); assert.equal(p.sceneCommand.id, id);
    p.onNativeControl({detail:{type:'collapse'}}); assert.equal(p.sceneCommand.type, 'capture');
    const tag = source(previewPath).match(/<sj-three-scene\b[\s\S]*?\/>/)[0];
    assert.match(tag, /:colors="colors"/); assert.match(tag, /:controls-visible="controlsReady"/);
    assert.match(tag, /:open-action="openAction"/); assert.match(tag, /@control="onNativeControl"/);
  });
  it('captures a square static model without controls or delayed opening until explicitly expanded', async () => {
    const f = clockFixture({ props: { model, pageActive: true, expanded: false } });
    const p = f.instance; const events = []; p.$emit = (...args) => events.push(args);
    await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } });
    assert.equal(p.sceneCommand.type, 'capture'); assert.equal(p.controlsReady, false);
    const requestId = p.sceneCommand.id;
    p.onPoster({ detail: { requestId, path: 'wxfile://compact.png', state: { yaw: .3, pitch: .2, zoom: 1, openness: 0 } } });
    assert.equal(events.find(e => e[0] === 'poster-change')[1].path, 'wxfile://compact.png');
    f.advance(2000); assert.notEqual(p.sceneCommand.type, 'open');
    assert.ok(p.scenePath, 'keep frozen canvas until bitmap decoding completes');
    p.posterReady = true; f.options.watch.posterReady.call(p, true);
    assert.ok(p.scenePath, 'retain the paused native scene after the static poster takes over');
    p.expanded = true; await f.options.watch.expanded.call(p, true); await settleUntil(() => p.scenePath);
    p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(1000);
    assert.equal(p.sceneCommand.type, 'open');
  });

  it('keeps the captured image during height transitions and hides native drawing without a loading cover', async () => {
    const f=clockFixture(); const p=f.instance; await p.startScene();p.onSceneReady({detail:{hasAnimation:true}});f.advance(180);
    p.collapseModel();p.onPoster({detail:{requestId:p.sceneCommand.id,path:'wxfile://tmp_transition.png'}});
    p.expanded=false;f.options.watch.expanded.call(p,false);
    p.transitionReady=false;f.options.watch.transitionReady.call(p,false);
    assert.equal(p.sceneHidden,true);assert.equal(p.coverVisible,false);assert.equal(p.posterPath,'wxfile://tmp_transition.png');
    p.expanded=true;f.options.watch.expanded.call(p,true);
    assert.equal(p.sceneHidden,true);assert.equal(p.posterPath,'wxfile://tmp_transition.png');
    p.transitionReady=true;await f.options.watch.transitionReady.call(p,true);
    assert.equal(p.sceneHidden,false);assert.equal(p.posterPath,'');assert.equal(p.coverVisible,false);
    p.stopScene();
  });

  it('captures the current pose before collapsing and rejects old snapshot completions', async () => {
    const f = clockFixture(); const p = f.instance; const events = []; p.$emit = (...args) => events.push(args);
    await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(180);
    p.onSceneState({ detail: { yaw: .4, pitch: .1, zoom: 2, openness: .6 } });
    p.collapseModel(); const requestId = p.sceneCommand.id;
    assert.equal(p.sceneCommand.type, 'capture'); assert.equal(p.capturingPoster, true);
    assert.equal(events.some(e => e[0] === 'collapse'), false);
    p.onPoster({ detail: { requestId, path: 'wxfile://collapsed.png', state: { yaw: .5, pitch: .2, zoom: 1.8, openness: .7 } } });
    assert.equal(events.filter(e => e[0] === 'collapse').length, 1);
    assert.equal(p.viewState.yaw, .5); assert.equal(p.openness, .7); assert.equal(p.autoOpenPending, false);
    p.onPoster({ detail: { requestId, path: 'wxfile://stale.png' } });
    assert.equal(events.filter(e => e[0] === 'poster-change').length, 1);
    p.stopScene(); assert.equal(f.timers.size, 0);
  });

  it('does not trap the user when snapshot export fails or times out, without a rendering downgrade', async () => {
    for (const timeout of [false, true]) {
      const f = clockFixture(); const p = f.instance; const events = []; p.$emit = (...args) => events.push(args);
      await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(180);
      p.collapseModel(); const requestId = p.sceneCommand.id;
      if (timeout) f.advance(1500); else p.onPosterError({ detail: { requestId } });
      assert.equal(events.filter(e => e[0] === 'collapse').length, 1);
      assert.equal(p.capturingPoster, false); assert.equal(p.renderRetried, false);
      p.stopScene(); assert.equal(f.timers.size, 0);
    }
  });

  it('times out a capture with real Vue reactive request identity rather than comparing a proxy with its raw object', async () => {
    const f = clockFixture(); const p = reactive(f.instance); const events = []; p.$emit = (...args) => events.push(args);
    for (const [key, method] of Object.entries(f.options.methods)) p[key] = method.bind(p);
    await p.startScene(); p.onSceneReady({detail:{hasAnimation:true}}); f.advance(180);
    p.collapseModel(); assert.equal(p.capturingPoster, true); f.advance(1200);
    assert.equal(p.capturingPoster, false);
    assert.equal(events.filter(e => e[0] === 'collapse').length, 1);
    p.stopScene(); assert.equal(f.timers.size, 0);
  });

  it('cancels capture and late collapse when leaving the model, hiding or disposing', async () => {
    for (const action of ['photo', 'hide', 'dispose']) {
      const f = clockFixture(); const p = f.instance; const events = []; p.$emit = (...args) => events.push(args);
      await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(180);
      p.collapseModel(); const requestId = p.sceneCommand.id;
      if (action === 'photo') { p.selected = false; f.options.watch.selected.call(p, false); }
      if (action === 'hide') { p.pageActive = false; f.options.watch.pageActive.call(p, false); }
      if (action === 'dispose') f.options.beforeUnmount.call(p);
      p.onPoster({ detail: { requestId, path: 'wxfile://late.png' } }); f.advance(2000);
      assert.equal(events.filter(e => e[0] === 'collapse').length, 0);
      assert.equal(events.filter(e => e[0] === 'poster-change' && e[1].path).length, 0);
      assert.equal(p.capturingPoster, false); assert.equal(f.timers.size, 0);
    }
  });

  it('disposes only self-created poster files, retaining the current and preceding bitmap until disposal', async () => {
    const deleted = [];
    const f = clockFixture({ uni: { getFileSystemManager: () => ({ unlink: ({ filePath }) => deleted.push(filePath) }) } });
    const p = f.instance; await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(180);
    for (const path of ['wxfile://one.png', 'wxfile://two.png', 'wxfile://three.png']) {
      p.capturePoster('static'); p.onPoster({ detail: { requestId: p.sceneCommand.id, path } });
    }
    assert.deepEqual(deleted, ['wxfile://one.png']);
    f.options.beforeUnmount.call(p);
    assert.deepEqual(deleted, ['wxfile://one.png', 'wxfile://two.png', 'wxfile://three.png']);
  });

  it('invalidates the old bitmap when expanding so photo-to-model swipes never show the previous color or pose', async () => {
    const f = clockFixture({ props: { model, pageActive: true, expanded: false } }); const p = f.instance;
    await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } });
    p.onPoster({ detail: { requestId: p.sceneCommand.id, path: 'wxfile://old-red.png' } });
    p.posterReady = true; f.options.watch.posterReady.call(p, true);
    p.expanded = true; await f.options.watch.expanded.call(p, true); await settleUntil(() => p.scenePath);
    assert.equal(p.posterPath, '');
    p.selected = false; f.options.watch.selected.call(p, false);
    p.expanded = false; f.options.watch.expanded.call(p, false);
    p.selected = true; f.options.watch.selected.call(p, true); await settleUntil(() => p.scenePath);
    p.onSceneReady({ detail: { hasAnimation: true } }); assert.equal(p.sceneCommand.type, 'capture');
  });

  it('a failed current bitmap decode clears stale state and shows a recoverable expand action rather than an endless spinner', async () => {
    const f = clockFixture({ props: { model, pageActive: true, expanded: false } }); const p = f.instance;
    await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } });
    p.onPoster({ detail: { requestId: p.sceneCommand.id, path: 'wxfile://broken.png' } });
    f.options.watch.posterError.call(p, 'wxfile://old.png'); assert.equal(p.posterPath, 'wxfile://broken.png');
    f.options.watch.posterError.call(p, 'wxfile://broken.png');
    assert.equal(p.posterPath, ''); assert.ok(p.scenePath); assert.match(p.errorText, /点击展开模型/);
    p.expanded = true; f.options.watch.expanded.call(p, true); await settleUntil(() => p.scenePath);
    assert.equal(p.errorText, '');
  });

  it('cleans a delivered late temp PNG only with a matching issued native request and scene token', async () => {
    const deleted = [];
    const f = clockFixture({ uni: { getFileSystemManager: () => ({ unlink: ({filePath}) => deleted.push(filePath) }) } });
    const p = f.instance; await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(180);
    p.collapseModel(); const requestId = p.sceneCommand.id, token = p.sceneToken;
    p.selected = false; f.options.watch.selected.call(p, false);
    const late = path => ({ currentTarget: {dataset:{generation:token}}, detail:{requestId,path} });
    p.onPoster(late('https://img.513sjbz.com/product-original.png'));
    p.onPoster({...late('wxfile://tmp_foreign.png'),detail:{requestId:999,path:'wxfile://tmp_foreign.png'}});
    assert.deepEqual(deleted, []);
    p.onPoster(late('wxfile://tmp_model_late.png'));
    assert.deepEqual(deleted, ['wxfile://tmp_model_late.png']);
  });
  it('separates muted color labels from swatches and draws a circular selection without outline', () => {
    const text = source(previewPath);
    const label = text.match(/\.model-color\s+text\s*\{([^}]+)\}/)?.[1] || '';
    assert.match(label, /margin-top:\s*8px/);
    assert.match(label, /color:\s*rgba\(113,\s*113,\s*122,\s*\.72\)/);
    const ring = text.match(/\.model-color--selected\s+\.model-color__swatch::after\s*\{([^}]+)\}/)?.[1] || '';
    assert.match(ring, /border:\s*2px solid #111/);
    assert.match(ring, /border-radius:\s*50%/);
    assert.doesNotMatch(text, /outline:\s*2px solid #111/);
  });


  it('inserts exactly one preview inside the gallery model slot before product information', () => {
    const page = source('src/pages/product/detail.vue');
    const gallery = page.indexOf(':images="detail.galleryImages"');
    const preview = page.indexOf('<sj-product-model-preview');
    assert.ok(preview > gallery);
    assert.equal((page.match(/<sj-product-model-preview\b/g) || []).length, 1);
    assert.match(page, /:has-model="Boolean\(product\.modelData\)"/);
    assert.match(page, /:model-height="modelPreviewHeight"/);
    assert.match(page, /<template #model>/);
    assert.match(page, /@settled="onGallerySettled"/);
    assert.match(page, /@change="onGalleryChange"/);
    assert.ok(page.indexOf('</sj-product-gallery>', preview) > preview);
    const previewTag = page.match(/<sj-product-model-preview\b[\s\S]*?\/>/)[0];
    assert.match(previewTag, /style="height:100%"/);
    assert.match(previewTag, /:transition-ready="galleryModelSettled"/);
    assert.doesNotMatch(previewTag, /display:block/);
    assert.ok(page.indexOf('<view class="summary-card">', gallery) > preview);
    assert.match(page, /:model="product\.modelData"/);
    assert.match(page, /:page-active="modelPageActive"/);
    assert.match(page, /:selected="modelPreviewSelected"/);
    assert.match(page, /:requested-sku="modelRequestedSku"/);
    assert.match(page, /onHide\(\)\s*\{\s*this\.modelPageActive = false/);
    assert.match(page, /:colors="detail.colorSwatches"/);
    assert.match(page, /:actions="detailBottomActions"/);
  });


  it('uses the shared loader, never a product photo, in the inline 3D loading cover', () => {
    for (const path of [previewPath]) {
      const text = source(path);
      assert.match(text, /<sj-model-loading\b/);
      assert.doesNotMatch(text, /class="model-(?:preview|viewer)__image"/);
    }
    const loader = source('src/components/SjModelLoading.vue');
    assert.match(loader, /model-box\.svg/);
    assert.match(loader, /animation:.*spin/);
  });



  for (const path of [previewPath]) {
    it(`${path}: never restores a stale scene path after measurement resolves during cancellation`, async () => {
      const { instance } = loadOptions(path, { props: { model, productId: '42', pageActive: true } });
      instance.pageActive = true; instance.visible = true; instance.id = '42';
      instance.measureScene = async () => {
        instance.sceneMeasured = true;
        Promise.resolve().then(() => instance.stopScene());
        return true;
      };
      await (instance.startScene());
      assert.equal(instance.scenePath, ''); assert.equal(instance.sceneMeasured, false);
    });
  }

  it('resolves preview height to two thirds of the current usable window height', () => {
    const text = source('src/pages/product/detail.vue');
    assert.match(text, /onResize\(/);
    const method = text.match(/updateModelPreviewHeight\(\)\s*\{([\s\S]*?)\n    \},/)?.[1];
    assert.ok(method);
    const context = { uni: { getWindowInfo: () => ({ windowHeight: 750 }) }, instance: { modelPreviewHeight: 0 } };
    vm.runInNewContext(`(function(){${method}}).call(instance)`, context);
    assert.equal(context.instance.modelPreviewHeight, 500);
    context.uni.getWindowInfo = () => ({ windowHeight: 360 });
    vm.runInNewContext(`(function(){${method}}).call(instance)`, context);
    assert.equal(context.instance.modelPreviewHeight, 240);
  });

  it('fills the entire gallery frame with an absolute surface and matches its rounded clipping without another border', () => {
    const text = source(previewPath);
    const frame = previewStyle('.model-preview__frame');
    assert.equal(frame.position, 'relative');
    assert.equal(frame.width, '100%');
    assert.equal(frame['aspect-ratio'], '4 / 3');
    assert.equal(frame.padding, '0');
    assert.equal(frame.overflow, 'hidden');
    const radius = 'calc(var(--sj-product-gallery-radius, 14px) * var(--sj-product-gallery-scale, 1))';
    assert.equal(frame['border-radius'], `${radius} ${radius} 0 0`);
    assert.equal(previewStyle('.model-preview').border, '0');
    assert.equal(frame.border || '0', '0');
    assert.equal(frame['grid-template-rows'], undefined, 'floating actions must not consume canvas height');
    assert.equal(frame['grid-template-columns'], undefined);
    const fill = previewStyle('.model-preview--fill .model-preview__frame');
    assert.equal(fill.height, '100%');
    assert.equal(fill['min-height'], '0');
    assert.equal(fill['aspect-ratio'], 'auto');
    const surface = previewStyle('.model-preview__surface');
    assert.equal(surface.position, 'absolute');
    assert.equal(surface.inset, '0');
    assert.equal(surface['z-index'], '0');
    assert.equal(surface.width, '100%');
    assert.equal(surface.height, '100%');
    assert.equal(previewStyle('.model-preview__scene')['pointer-events'], 'auto');
    assert.ok([...text.matchAll(/box-shadow:\s*([^;]+);/g)].every((match) => match[1].trim() === 'none'));
    assert.equal(loadOptions(previewPath).options.options?.virtualHost, true);
    assert.match(source('src/pages/product/detail.vue'), /style="display:block;height:100%"/);
  });

  it('overlays transparent controls while passing empty top and bottom regions through to the canvas', () => {
    for (const selector of ['.model-preview__top', '.model-preview__actions']) {
      const rule = previewStyle(selector);
      assert.equal(rule.position, 'absolute', selector);
      assert.equal(rule['z-index'], '2', selector);
      assert.equal(rule['pointer-events'], 'none', selector);
      assert.equal(rule.background, 'transparent', selector);
      assert.equal(rule.left, '8px', selector);
      assert.equal(rule.right, '8px', selector);
    }
    assert.equal(previewStyle('.model-preview__top').top, '8px');
    assert.equal(previewStyle('.model-preview__actions').bottom, '8px');
    assert.equal(previewStyle('.model-preview__actions')['grid-template-columns'], '64px minmax(0, 1fr) 64px');
    assert.equal(previewStyle('.model-preview__collapse')['grid-column'], '2');
    assert.equal(previewStyle('.model-preview__box')['margin-right'], 'auto');
    assert.equal(previewStyle('.model-preview__reset')['margin-left'], 'auto');
    for (const selector of ['.model-preview__colors', '.model-tool', '.model-color']) {
      assert.equal(previewStyle(selector)['pointer-events'], 'auto', selector);
    }
    for (const selector of ['.model-tool', '.model-color']) {
      const rule = previewStyle(selector);
      assert.ok(parseFloat(rule['min-width']) >= 44, selector);
      assert.ok(parseFloat(rule['min-height']) >= 44, selector);
    }
    assert.match(source(previewPath), /class="model-preview__colors" scroll-x/);
  });

  it('centers loading across the full frame above the canvas and control overlays', () => {
    const text = source(previewPath);
    assert.match(text, /v-if="coverVisible"/);
    assert.doesNotMatch(text, /model-preview__rail|model-preview__divider|scroll-y/);
    assert.match(text, /:center-symbol="true"/);
    const cover = previewStyle('.model-preview__cover');
    assert.equal(cover.position, 'absolute');
    assert.equal(cover.inset, '0');
    assert.equal(cover['z-index'], '3');
    assert.equal(cover['align-items'], 'center');
    assert.equal(cover['justify-content'], 'center');
    assert.equal(cover.transition, 'opacity 180ms ease');
    assert.match(text, /@ready="onSceneReady"/);
    assert.match(text, /@touchmove\.stop/);
  });

  it('starts preview downloads only after a visible intersection without forwarding metadata', async () => {
    let downloads = 0; let observe; let disconnected = 0;
    const { instance, options } = loadOptions(previewPath, {
      props: { model, productId: '42', cover: '/cover', pageActive: true },
      uni: { createIntersectionObserver: () => ({ relativeToViewport() { return this; },
        observe(_selector, callback) { observe = callback; }, disconnect() { disconnected++; } }) },
      getModelResource: async () => { downloads++; return { path: '/cached', metadata: { bounds: 'box' } }; },
    });
    options.mounted.call(instance);
    await Promise.resolve();
    assert.equal(downloads, 0);
    await observe({ intersectionRatio: 1 });
    assert.equal(downloads, 1);
    assert.equal(instance.scenePath, '/cached');
    assert.equal(instance.sceneMetadata, undefined);
    assert.equal(instance.sceneReady, false);
    instance.onSceneReady({ detail: { hasAnimation: true } });
    assert.equal(instance.sceneReady, true);
    observe({ intersectionRatio: 0 });
    assert.equal(instance.scenePath, '');
    options.beforeUnmount.call(instance);
    assert.ok(disconnected > 0);
  });

  it('invalidates a pending preview download and releases its lease offscreen', async () => {
    const pending = deferred(); let released = 0;
    const { instance } = loadOptions(previewPath, {
      props: { model, pageActive: true, visible: true },
      getModelResource: () => pending.promise,
      acquireModelScene: () => () => { released++; },
    });
    instance.visible = true;
    const task = instance.startScene();
    instance.stopScene();
    pending.resolve({ path: '/late', metadata: {} });
    await task;
    assert.equal(instance.scenePath, '');
    assert.equal(instance.sceneReady, false);
    assert.equal(released, 1);
  });

  it('revokes preview rendering immediately when another owner takes the scene', async () => {
    let revoke; let released = 0;
    const { instance } = loadOptions(previewPath, { props: { model, pageActive: true },
      acquireModelScene: (_owner, callback) => { revoke = callback; return () => { released++; }; } });
    instance.visible = true;
    await instance.startScene();
    revoke();
    assert.equal(instance.scenePath, '');
    assert.equal(released, 1);
  });










  it('removes the AR-only privacy section without rewriting shared policy data', () => {
    const text = source('src/pages/policy/index.vue');
    assert.doesNotMatch(text, /摄像头|AR 产品|退出.*AR/);
    assert.match(text, /getPolicyDocument\(this\.type\)/);
  });

  it('passes the complete native renderer contract inline', () => {
    for (const path of [previewPath]) {
      const text = source(path);
      assert.match(text, /<sj-three-scene/);
      assert.doesNotMatch(text, /:metadata=|:fxaa=|sj-model-scene|sj-model-ar-scene|from ['"][^'"]*three/);
      assert.match(text, /:ar-config="model.arConfig"/);
      for (const prop of ['src', 'config', 'sku-key', 'active', 'openness', 'width', 'height', 'display-width', 'display-height', 'antialias', 'view-state']) {
        assert.ok(text.includes(`:${prop}="`), `${path}: ${prop}`);
      }
      assert.match(text, /@loaderror="onLoadError"/);
      assert.match(text, /@colorerror="onColorError"/);
    }
    assert.match(source(previewPath), /:command="sceneCommand"/);
    assert.match(source(previewPath), /mode="viewer"/);
  });


  for (const [path, classes] of [
    [previewPath, ['model-preview', 'model-preview__frame', 'model-preview__cover']],
  ]) {
    it(`${path}: binds the exact approved JSON background to the root, stage and loading surfaces`, () => {
      const { instance } = loadOptions(path);
      assert.equal(modelRenderProfile.settings.background, '#edf0f2');
      assert.equal(instance.backgroundStyle?.backgroundColor, modelRenderProfile.settings.background);
      const { instance: alternate } = loadOptions(path, { modelRenderProfile: { settings: { background: '#123456' } } });
      assert.equal(alternate.backgroundStyle.backgroundColor, '#123456', 'read from JSON rather than duplicate a preset');
      assert.match(source(path), /import modelRenderProfile from ['"][^'"]*config\/model-render-profile\.json['"]/);
      const found = new Map();
      const visit = (node) => {
        const className = node.props?.find((prop) => prop.name === 'class')?.value?.content;
        if (classes.includes(className)) found.set(className, node.props.find((prop) => prop.name === 'bind' && prop.arg?.content === 'style')?.exp?.content);
        for (const child of node.children || []) visit(child);
      };
      visit(parseTemplate(source(path).match(/<template>([\s\S]*?)<\/template>/)[1]));
      for (const name of classes) assert.equal(found.get(name), 'backgroundStyle', name);
    });
  }



  it('stops preview on page hide and observes a fresh intersection when shown again', async () => {
    let disconnected = 0; let observed = 0;
    const { instance, options } = loadOptions(previewPath, { props: { model, pageActive: true },
      uni: { createIntersectionObserver: () => ({ relativeToViewport() { return this; },
        observe() { observed++; }, disconnect() { disconnected++; } }) } });
    options.mounted.call(instance); instance.visible = true; await instance.startScene();
    instance.pageActive = false; options.watch.pageActive.call(instance, false);
    assert.equal(instance.scenePath, ''); assert.equal(instance.visible, false);
    assert.equal(disconnected, 1);
    instance.pageActive = true; options.watch.pageActive.call(instance, true); await Promise.resolve();
    assert.equal(instance.scenePath, ''); assert.equal(observed, 2);
  });

  it('ignores late invisible callbacks from an observer replaced across hide and show', async () => {
    const callbacks = [];
    const { instance:p, options } = loadOptions(previewPath, { props: { model, pageActive: true },
      uni: { createIntersectionObserver: () => ({ relativeToViewport() { return this; },
        observe(_selector, callback) { callbacks.push(callback); }, disconnect() {} }) } });
    options.mounted.call(p); await callbacks[0]({ intersectionRatio: 1 });
    p.pageActive = false; options.watch.pageActive.call(p, false);
    p.pageActive = true; options.watch.pageActive.call(p, true); await Promise.resolve();
    await callbacks[1]({ intersectionRatio: 1 }); await settleUntil(() => p.scenePath);
    const token = p.sceneToken, path = p.scenePath;
    callbacks[0]({ intersectionRatio: 0 });
    assert.equal(p.scenePath, path); assert.equal(p.sceneToken, token); assert.equal(p.visible, true);
    options.beforeUnmount.call(p);
  });



  it('shows direct viewer tools without guide, secondary modes or navigation and keeps explicit retry', async () => {
    const text = source(previewPath);
    assert.doesNotMatch(text, /点击查看模型|退出操作|openViewer|exitInteraction|changeMode|changingMode/);
    assert.match(text, /class="model-preview__top"/);
    assert.match(text, /scroll-x/);
    assert.match(text, /min-height:\s*44px/);
    assert.match(text, /:postprocessing="renderPostprocessing"/);
    assert.doesNotMatch(text, /全屏查看|3D 产品/);
    assert.match(text, /<button[^>]*v-if="!unsupported"[^>]*@tap\.stop="startScene"[^>]*>重试<\/button>/);
    let navigation = 0; let downloads = 0;
    const { instance } = loadOptions(previewPath, { props: { model, productId: '42', pageActive: true },
      navigateToPage: () => { navigation++; },
      getModelResource: async () => { downloads++; return { path: '/cached', metadata: {} }; } });
    instance.visible = true; instance.onLoadError(); await instance.startScene();
    assert.equal(downloads, 1); assert.equal(navigation, 0); assert.equal(instance.errorText, '');
  });

  for (const path of [previewPath]) {
    it(`${path}: shows indeterminate loading and ignores percentages without genuine byte totals`, async () => {
      let report; const pending = deferred();
      const { instance, options } = loadOptions(path, { props: { model, productId: '42', pageActive: true },
        getModelResource: (_model, { onProgress }) => { report = onProgress; return pending.promise; } });
      assert.equal(instance.progress, null);
      instance.pageActive = true; instance.visible = true; instance.id = '42';
      instance.product = { id: '42', modelData: model };
      const task = instance.startScene();
      assert.equal(instance.loadingText, '模型加载中');
      for (const event of [35, { progress: 35 }, { progress: 35, totalBytesWritten: 35, totalBytesExpectedToWrite: 0 }]) {
        report(event); assert.equal(instance.progress, null); assert.equal(instance.loadingText, '模型加载中');
      }
      report({ progress: 99, totalBytesWritten: 25, totalBytesExpectedToWrite: 100 });
      assert.equal(instance.progress, 25); assert.equal(instance.loadingText, '模型加载中 25%');
      pending.resolve({ path: '/cached', metadata: {} }); await task;
    });

    it(`${path}: stays loading after the resource arrives until native ready`, async () => {
      const { instance, options } = loadOptions(path, { props: { model, productId: '42', pageActive: true } });
      instance.pageActive = true; instance.visible = true; instance.id = '42';
      await (instance.startScene());
      assert.ok(instance.scenePath); assert.equal(instance.sceneReady, false);
      assert.equal(instance.loading, true);
      instance.onSceneReady(); assert.equal(instance.loading, false); assert.equal(instance.sceneReady, true);
    });
  }







  for (const path of [previewPath]) {
    it(`${path}: measures CSS dimensions before exposing a scene and caps the physical buffer ratio`, async () => {
      let complete; let selector;
      const { instance, options } = loadOptions(path, { props: { model, pageActive: true }, uni: {
        getWindowInfo: () => ({ pixelRatio: 3 }),
        createSelectorQuery: () => ({ in(owner) { assert.equal(owner, instance); return this; },
          select(value) { selector = value; return this; }, boundingClientRect(callback) { complete = callback; return this; }, exec() {} }),
      } });
      instance.visible = true; instance.id = '42'; instance.product = { id: '42', modelData: model };
      assert.equal(instance.renderWidth, 1); assert.equal(instance.renderHeight, 1);
      const task = instance.startScene();
      await settleUntil(() => complete);
      assert.equal(instance.scenePath, ''); assert.equal(instance.sceneMeasured, false);
      complete({ width: 320, height: 500 }); await task;
      assert.equal(selector, '.model-preview__surface');
      const ratio = 3;
      assert.equal(instance.renderWidth, 320 * ratio); assert.equal(instance.renderHeight, 500 * ratio);
      assert.equal(instance.sceneStyle.width, '320px'); assert.equal(instance.sceneStyle.height, '500px');
      assert.equal(instance.sceneMeasured, true); assert.ok(instance.scenePath);
      const text = source(path);
      assert.match(text, /:width="renderWidth"/); assert.match(text, /:height="renderHeight"/);
      assert.match(text, /:style="sceneStyle"/);
      assert.match(text, /:disable-scroll="expanded"/);
      assert.match(text, /:display-width="sceneWidth"/);
      assert.match(text, /:display-height="sceneHeight"/);
    });

    it(`${path}: retries a zero stage while visible and stops pending measurement retries on hide`, async () => {
      let reads = 0; const timers = new Map(); let nextId = 0;
      const { instance, options } = loadOptions(path, { props: { model, pageActive: true },
        setTimeout: (callback) => { timers.set(++nextId, callback); return nextId; },
        clearTimeout: (id) => timers.delete(id),
        uni: measurementApi(() => ++reads === 1 ? { width: 0, height: 0 } : { width: 300, height: 200 }),
      });
      instance.visible = true; instance.id = '42'; instance.product = { id: '42', modelData: model };
      const task = instance.startScene();
      await settleUntil(() => timers.size);
      assert.equal(instance.scenePath, ''); assert.equal(instance.sceneMeasured, false);
      const callback = timers.values().next().value; timers.clear(); callback(); await task;
      assert.equal(reads, 2); assert.equal(instance.sceneMeasured, true);
      instance.stopScene(); reads = 0;
      const pending = instance.startScene();
      await settleUntil(() => timers.size);
      instance.pageActive = false; instance.stopScene(); await pending;
      assert.equal(timers.size, 0); assert.equal(instance.scenePath, ''); assert.equal(instance.sceneMeasured, false);
    });

    it(`${path}: destroys the old scene before resizing and recreates it with new dimensions`, async () => {
      let rect = { width: 320, height: 240 }; let released = 0;
      const { instance, options } = loadOptions(path, { props: { model, pageActive: true },
        uni: measurementApi(() => rect), acquireModelScene: () => () => { released++; } });
      instance.visible = true; instance.id = '42'; instance.product = { id: '42', modelData: model };
      await (instance.startScene());
      rect = { width: 400, height: 300 };
      const task = instance.resizeScene();
      assert.equal(instance.scenePath, ''); assert.equal(released, 1);
      const ratio = 3;
      await task; assert.equal(instance.renderWidth, 400 * ratio); assert.equal(instance.renderHeight, 300 * ratio);
      assert.ok(instance.scenePath);
      assert.match(source(path), /onWindowResize/); assert.match(source(path), /offWindowResize/);
    });
  }

  for (const path of [previewPath]) {
    it(`${path}: retries an explicit GPU failure once without redownloading or losing state`, async () => {
      let downloads = 0;
      const { instance, options } = loadOptions(path, { props: { model, pageActive: true },
        getModelResource: async () => { downloads++; return { path: '/cached', metadata: {} }; } });
      instance.visible = true; instance.id = '42'; instance.product = { id: '42', modelData: model };
      await (instance.startScene());
      const snapshot = { yaw: 0.6, pitch: -0.2, zoom: 1.8, openness: 0.3 };
      instance.onSceneState({ detail: snapshot });
      const oldToken = instance.sceneToken;
      await instance.onLoadError({ detail: { stage: 'renderer', code: 'OUT_OF_MEMORY' } });
      assert.equal(downloads, 1);
      assert.equal(instance.renderWidth, 480);
      assert.equal(instance.renderAntialias, false);
      assert.equal(instance.scenePath, '/cached');
      assert.equal(instance.viewState.yaw, 0.6);
      assert.notEqual(instance.sceneToken, oldToken);
      await instance.onLoadError({ currentTarget: { dataset: { generation: oldToken } }, detail: { stage: 'model' } });
      assert.equal(instance.scenePath, '/cached', 'late error from destroyed scene is ignored');
      await instance.onLoadError({ detail: { stage: 'renderer', code: 'OUT_OF_MEMORY' } });
      assert.equal(instance.scenePath, '');
      assert.ok(instance.errorText);
    });

    it(`${path}: preserves view and pose across resize but never downgrades for model failures`, async () => {
      const { instance, options } = loadOptions(path, { props: { model, pageActive: true } });
      instance.visible = true; instance.id = '42'; instance.product = { id: '42', modelData: model };
      await (instance.startScene());
      instance.onSceneState({ detail: { yaw: 1.2, pitch: 0.3, zoom: 2, openness: 0.4 } });
      await instance.resizeScene();
      assert.equal(instance.viewState.yaw, 1.2);
      assert.equal(instance.viewState.zoom, 2);
      assert.equal(instance.sceneOpenness, 0.4);
      await instance.onLoadError({ detail: { stage: 'model', message: 'OUT_OF_MEMORY while parsing' } });
      assert.equal(instance.renderCompatibility, false);
      assert.equal(instance.scenePath, '');
    });
  }




  for (const path of [previewPath]) {
    it(`${path}: snapshots native input only when mounting, without echoing state into a running tween`, async () => {
      const { instance, options } = loadOptions(path, { props: { model, pageActive: true } });
      instance.visible = true; instance.id = '42';
      await (instance.startScene());
      const input = instance.sceneViewState;
      assert.ok(input, 'native view-state input is a mount snapshot');
      instance.onSceneState({ detail: { yaw: 1.2, pitch: 0.3, zoom: 1.5, openness: 0.7 } });
      assert.equal(instance.sceneViewState, input);
      assert.equal(instance.sceneViewState.openness, undefined);
      await instance.resizeScene();
      assert.equal(instance.sceneViewState.openness, 0.7);
      assert.equal(instance.sceneViewState.yaw, 1.2);
      assert.match(source(path), /:view-state="sceneViewState"/);
    });

    it(`${path}: reports unsupported WebGL2 clearly without compatibility downgrade`, async () => {
      const { instance, options } = loadOptions(path, { props: { model, pageActive: true } });
      instance.visible = true; instance.id = '42';
      await (instance.startScene());
      await instance.onLoadError({ detail: { stage: 'capability', code: 'WEBGL2_UNSUPPORTED' } });
      assert.equal(instance.renderCompatibility, false);
      assert.equal(instance.scenePath, '');
      assert.match(instance.errorText, /WebGL2/);
      assert.match(source(path), /v-if="coverVisible"/);
    });

    it(`${path}: invalidates only GLTF asset parse failures and waits before retrying`, async () => {
      const pending = deferred(); const calls = [];
      const { instance, options } = loadOptions(path, { props: { model, pageActive: true },
        getModelResource: async () => { calls.push('download'); return { path: '/cached' }; },
        invalidateModelResource: (target) => { assert.equal(target, model); calls.push('invalidate'); return pending.promise; },
      });
      instance.visible = true; instance.id = '42';
      await (instance.startScene());
      const failure = instance.onLoadError({ detail: { stage: 'asset', code: 'MODEL_PARSE_FAILED' } });
      await settleUntil(() => calls.includes('invalidate'));
      assert.equal(instance.scenePath, '');
      const retry = instance.startScene();
      await Promise.resolve();
      assert.deepEqual(calls, ['download', 'invalidate']);
      pending.resolve(); await failure; await retry;
      assert.deepEqual(calls, ['download', 'invalidate', 'download']);
      for (const detail of [{ stage: 'asset', code: 'DOWNLOAD_FAILED' },
        { stage: 'renderer', code: 'MODEL_PARSE_FAILED' }, { stage: 'model', code: 'MODEL_PARSE_FAILED' }]) {
        instance.scenePath = '/cached';
        await instance.onLoadError({ detail });
      }
      assert.equal(calls.filter((call) => call === 'invalidate').length, 1);
    });

    it(`${path}: never revives a hidden page after parse-cache invalidation finishes`, async () => {
      const pending = deferred(); let invalidations = 0; let downloads = 0;
      const { instance, options } = loadOptions(path, { props: { model, pageActive: true },
        getModelResource: async () => { downloads++; return { path: '/cached' }; },
        invalidateModelResource: () => { invalidations++; return pending.promise; },
      });
      instance.visible = true; instance.id = '42';
      await (instance.startScene());
      const oldToken = instance.sceneToken;
      const failure = instance.onLoadError({ detail: { stage: 'asset', code: 'MODEL_PARSE_FAILED' } });
      await settleUntil(() => invalidations === 1);
      const retry = instance.startScene();
      instance.pageActive = false; instance.stopScene();
      pending.resolve(); await failure; await retry;
      assert.equal(downloads, 1); assert.equal(instance.scenePath, '');
      await instance.onLoadError({ currentTarget: { dataset: { generation: oldToken } },
        detail: { stage: 'asset', code: 'MODEL_PARSE_FAILED' } });
      assert.equal(invalidations, 1);
    });
  }
});

function clockFixture(extra = {}) {
  let now = 0, next = 0;
  const timers = new Map();
  const fixture = loadOptions(previewPath, { props: { model, productId: '42', pageActive: true, ...extra.props },
    setTimeout: (callback, delay) => { timers.set(++next, { callback, at: now + delay }); return next; },
    clearTimeout: (id) => timers.delete(id), ...extra });
  fixture.instance.visible = true;
  return { ...fixture, timers, advance(ms) {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); }
  } };
}

describe('inline model behavior', () => {
  it('only fades the loading cover after a current first frame, and removes it after 180ms', async () => {
    const f = clockFixture(); const p = f.instance;
    await p.startScene(); f.advance(2000);
    assert.equal(p.coverVisible, true); assert.equal(p.coverRevealing, false);
    p.onSceneReady({ detail: { hasAnimation: false } });
    assert.equal(p.coverVisible, true); assert.equal(p.coverRevealing, true);
    f.advance(179); assert.equal(p.coverVisible, true);
    f.advance(1); assert.equal(p.coverVisible, false);
    p.stopScene(); assert.equal(p.coverVisible, true); assert.equal(p.coverRevealing, false);
  });

  it('retries postprocess initialization once at the same density, while allocation errors use the low-resource path', async () => {
    for (const [detail, compatible] of [[{stage:'postprocess',message:'shader initialization failed'},false],
      [{stage:'postprocess',code:'OUT_OF_MEMORY'},true]]) {
      const f = clockFixture(); const p = f.instance;
      await p.startScene(); const width = p.renderWidth;
      await p.onLoadError({ detail });
      assert.equal(p.renderPostprocessing, false); assert.equal(p.renderCompatibility, compatible);
      assert.equal(p.renderRetried, true);
      assert.equal(p.renderWidth, compatible ? 480 : width);
      const revision = p.renderRevision;
      await p.onLoadError({ detail });
      assert.equal(p.renderRevision, revision); assert.equal(p.scenePath, '');
    }
  });

  it('waits for native ready, then a full second, regardless of download time', async () => {
    const f = clockFixture(); const p = f.instance;
    await p.startScene();
    assert.equal(p.sceneOpenness, 0);
    f.advance(10000); assert.notEqual(p.sceneCommand.type, 'open');
    p.onSceneReady({ detail: { hasAnimation: true } });
    f.advance(999); assert.notEqual(p.sceneCommand.type, 'open');
    f.advance(1); assert.equal(p.sceneCommand.type, 'open');
    assert.equal(p.animationTarget, 1);
    const id = p.sceneCommand.id;
    p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(2000);
    assert.equal(p.sceneCommand.id, id, 'duplicate ready must not replay opening');
  });

  it('starts directly interactive and recolors without recreating the scene or changing pose', async () => {
    const f = clockFixture(); const p = f.instance;
    await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } });
    p.onSceneState({ detail: { yaw: 1, pitch: .2, zoom: 1.4, openness: .3 } });
    const old = p.sceneToken;
    p.selectColor('red');
    assert.equal(p.sceneToken, old);
    assert.equal(p.openness, .3); assert.equal(p.viewState.yaw, 1);
    assert.equal(p.skuKey, 'red');
    assert.equal(p.openViewer, undefined); assert.equal(p.exitInteraction, undefined);
    const text = source(previewPath);
    assert.equal((text.match(/<sj-three-scene\b/g) || []).length, 1);
    assert.match(text, /mode="viewer"/);
    assert.match(text, /@interaction="onManualInput"/);
    assert.doesNotMatch(text, /navigateToPage|buildModelViewerUrl|<slider|__percent|command\('toggle'/);
    const ast = parseTemplate(text.match(/<template>([\s\S]*?)<\/template>/)[1]);
    let actions;
    const visit = n => { if (n.props?.some(p => p.value?.content === 'model-preview__actions')) actions = n; for (const child of n.children || []) visit(child); };
    visit(ast);
    assert.ok(actions.children.some(n => n.tag === 'button' && n.props.some(p => p.exp?.content === 'hasAnimation')),
      'open/close belongs to the bottom controls, outside the canvas');
  });

  it('shows controls only after the loading cover leaves and keeps all operation containers free of touch blockers', async () => {
    const f = clockFixture(); const p = f.instance;
    await p.startScene(); assert.equal(p.controlsReady, false);
    p.onSceneReady({detail:{hasAnimation:true}}); assert.equal(p.controlsReady, false);
    f.advance(179); assert.equal(p.controlsReady, false);
    f.advance(1); assert.equal(p.controlsReady, true);
    const ast = parseTemplate(source(previewPath).match(/<template>([\s\S]*?)<\/template>/)[1]);
    const controls = [];
    const visit = n => { if(n.props?.some(p=>['model-preview__top','model-preview__actions'].includes(p.value?.content)))controls.push(n);for(const child of n.children||[])visit(child); };
    visit(ast); assert.equal(controls.length,2);
    for(const node of controls)assert.equal(node.props.some(p=>p.name==='on'&&/^touch/.test(p.arg?.content||'')),false);
    p.stopScene(); assert.equal(p.controlsReady,false);
  });

  it('cancels an unfinished transition load but retains a ready scene when its height changes', async () => {
    const f = clockFixture({ props: { model, pageActive: true, transitionReady: false } });
    const p = f.instance;
    await p.startScene(); assert.equal(p.scenePath, '');
    p.transitionReady = true; f.options.watch.transitionReady.call(p, true); await settleUntil(() => p.scenePath);
    p.transitionReady = false; f.options.watch.transitionReady.call(p, false);
    assert.equal(p.scenePath, ''); assert.equal(f.timers.size, 0);
    p.transitionReady = true; f.options.watch.transitionReady.call(p, true); await settleUntil(() => p.scenePath);
    p.onSceneReady({ detail: { hasAnimation: true } });
    p.transitionReady = false; f.options.watch.transitionReady.call(p, false);
    assert.ok(p.scenePath); assert.equal(f.timers.size, 0); assert.equal(p.coverVisible, false);
  });

  it('does not download a visible but unselected slide, and releases delayed resources on disposal', async () => {
    let downloads = 0, released = 0;
    const pending = deferred();
    const f = clockFixture({ props: { model, pageActive: true, selected: false },
      getModelResource: () => { downloads++; return pending.promise; },
      acquireModelScene: () => () => { released++; },
    });
    const p = f.instance;
    await p.startScene(); assert.equal(downloads, 0);
    p.selected = true;
    const loading = p.startScene(); assert.equal(downloads, 1);
    f.options.beforeUnmount.call(p);
    pending.resolve({ path: '/late' }); await loading;
    assert.equal(p.scenePath, ''); assert.equal(released, 1);
  });

  it('uses explicit commands and cancels delayed opening on manual open, close, reset, color or touch', async () => {
    for (const action of ['openModel', 'closeModel', 'resetScene', 'onManualInput', 'selectColor']) {
      const f = clockFixture(); const p = f.instance; await p.startScene();
      p.onSceneReady({ detail: { hasAnimation: true } });
      p[action]('red'); const id = p.sceneCommand.id; f.advance(2000);
      assert.equal(p.sceneCommand.id, id, action);
      assert.equal(p.autoOpenPending, false, action);
      if (action === 'openModel') assert.equal(p.sceneCommand.type, 'open');
      if (action === 'closeModel') assert.equal(p.sceneCommand.type, 'close');
    }
  });

  it('uses only actual parsed animation capability, never backend animation counts', async () => {
    const f = clockFixture(); const p = f.instance; await p.startScene();
    assert.equal(p.hasAnimation, false);
    p.onSceneReady({ detail: { hasAnimation: false } });
    assert.equal(p.hasAnimation, false);
    const id = p.sceneCommand.id; p.openModel(); p.closeModel(); f.advance(5000);
    assert.equal(p.sceneCommand.id, id);
    assert.equal(f.timers.size, 0);
  });

  it('preserves manual pose, openness and selected SKU across resize, hide/show and photo-to-model reselect', async () => {
    const alternate = { ...model, colors: [...model.colors, { skuKey: 'blue', label: 'Blue', hex: '#0000ff' }] };
    const f = clockFixture({ props: { model: alternate, pageActive: true } }); const p = f.instance;
    await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } });
    p.selectColor('blue');
    const pose = { yaw: .7, pitch: .1, zoom: 2, openness: .4 };
    p.onSceneState({ detail: pose });
    await p.resizeScene(); assert.equal(p.sceneOpenness, .4);
    p.pageActive = false; f.options.watch.pageActive.call(p, false);
    assert.equal(p.viewState.openness, .4); assert.equal(f.timers.size, 0);
    p.pageActive = true; p.visible = true; await p.startScene();
    p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(2000);
    assert.equal(p.sceneOpenness, .4); assert.equal(p.autoOpenPending, false);
    assert.equal(p.skuKey, 'blue');
    p.selected = false; f.options.watch.selected.call(p, false);
    assert.equal(p.scenePath, '');
    p.selected = true; f.options.watch.selected.call(p, true);
    await settleUntil(() => p.scenePath);
    assert.equal(p.sceneOpenness, .4);
    assert.deepEqual({ ...p.sceneViewState }, pose);
    p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(1000);
    assert.notEqual(p.sceneCommand.type, 'open');
    assert.equal(p.autoOpenPending, false);
    assert.equal(p.skuKey, 'blue');
  });

  it('a newly opened detail instance starts closed and auto-opens after its own first ready', async () => {
    const old = clockFixture(); const p = old.instance;
    await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } });
    p.closeModel(); p.onSceneState({ detail: { yaw: .7, pitch: .1, zoom: 2, openness: .4 } });
    old.options.beforeUnmount.call(p);
    const fresh = clockFixture({ props: { model, pageActive: true, selected: false } });
    const next = fresh.instance;
    next.selected = true; fresh.options.watch.selected.call(next, true);
    await settleUntil(() => next.scenePath);
    assert.equal(next.sceneOpenness, 0);
    assert.deepEqual({ ...next.sceneViewState }, {});
    next.onSceneReady({ detail: { hasAnimation: true } });
    fresh.advance(999); assert.notEqual(next.sceneCommand.type, 'open');
    fresh.advance(1); assert.equal(next.sceneCommand.type, 'open');
  });

  it('cancels all timers on unselect, hide, offscreen, or disposal and rejects captured stale callbacks', async () => {
    for (const action of ['unselect', 'hide', 'offscreen', 'dispose']) {
      const f = clockFixture(); const p = f.instance; await p.startScene();
      p.onSceneReady({ detail: { hasAnimation: true } });
      const stale = f.timers.get(p.autoOpenTimer).callback;
      if (action === 'unselect') { p.selected = false; f.options.watch.selected.call(p, false); }
      if (action === 'hide') { p.pageActive = false; f.options.watch.pageActive.call(p, false); }
      if (action === 'offscreen') { p.visible = false; p.stopScene(); }
      if (action === 'dispose') f.options.beforeUnmount.call(p);
      const id = p.sceneCommand.id; stale(); f.advance(2000);
      assert.equal(p.sceneCommand.id, id, action); assert.equal(f.timers.size, 0);
    }
  });

  it('restarts an interrupted delay only after fresh ready without resetting the saved pose', async () => {
    const f = clockFixture(); const p = f.instance; await p.startScene();
    p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(900);
    await p.resizeScene(); f.advance(10000);
    assert.notEqual(p.sceneCommand.type, 'open');
    p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(999);
    assert.notEqual(p.sceneCommand.type, 'open'); f.advance(1);
    assert.equal(p.sceneCommand.type, 'open');
  });

  it('a queued old timer cannot erase the handle of a new ready delay', async () => {
    const f = clockFixture(); const p = f.instance; await p.startScene();
    p.onSceneReady({ detail: { hasAnimation: true } });
    const stale = f.timers.get(p.autoOpenTimer).callback;
    await p.resizeScene(); p.onSceneReady({ detail: { hasAnimation: true } });
    stale(); p.onManualInput(); f.advance(180);
    assert.equal(f.timers.size, 0, 'the current timer must still be cancellable');
  });

  it('never reveals a hidden scene when a captured old cover callback is delivered', async () => {
    const f = clockFixture(); const p = f.instance; await p.startScene(); p.onSceneReady({ detail: { hasAnimation: true } });
    const stale = f.timers.get(p.coverTimer).callback;
    p.pageActive = false; f.options.watch.pageActive.call(p, false);
    stale(); f.advance(2000);
    assert.equal(p.scenePath, ''); assert.equal(p.coverVisible, true);
    assert.equal(p.coverRevealing, false); assert.equal(f.timers.size, 0);
  });

  it('resumes interrupted explicit animation targets at fresh ready using a new command ID', async () => {
    for (const interruption of ['resize', 'reselect', 'hide/show']) {
      for (const action of ['openModel', 'closeModel']) {
        const f = clockFixture(); const p = f.instance; await p.startScene();
        p.onSceneReady({ detail: { hasAnimation: true } }); p[action]();
        const id = p.sceneCommand.id;
        p.onSceneState({ detail: { yaw: .1, pitch: .2, zoom: 1, openness: .6 } });
        if (interruption === 'resize') await p.resizeScene();
        if (interruption === 'reselect') {
          p.selected = false; f.options.watch.selected.call(p, false);
          p.selected = true; f.options.watch.selected.call(p, true);
          await settleUntil(() => p.scenePath);
        }
        if (interruption === 'hide/show') {
          p.pageActive = false; f.options.watch.pageActive.call(p, false);
          p.pageActive = true; p.visible = true; await p.startScene();
        }
        assert.equal(p.sceneOpenness, .6);
        assert.equal(p.animationTarget, action === 'openModel' ? 1 : 0, interruption);
        assert.equal(p.sceneCommand.type, undefined, 'mounting must not replay the old command');
        p.onSceneReady({ detail: { hasAnimation: true } });
        assert.ok(p.sceneCommand.id > id);
        assert.equal(p.sceneCommand.type, action === 'openModel' ? 'open' : 'close');
        p.onSceneState({ detail: { openness: action === 'openModel' ? 1 : 0 } });
        assert.equal(p.animationTarget, null);
      }
    }
  });

  it('snapshots pose before GPU retry revision and resumes the explicit target only after new ready', async () => {
    const f = clockFixture(); const p = f.instance; await p.startScene();
    p.onSceneReady({ detail: { hasAnimation: true } }); p.openModel();
    p.onSceneState({ detail: { yaw: .8, pitch: .2, zoom: 1.7, openness: .3 } });
    let revision = p.renderRevision;
    Object.defineProperty(p, 'renderRevision', { get: () => revision, set(value) {
      assert.equal(p.sceneViewState.openness, .3);
      assert.equal(p.sceneViewState.yaw, .8);
      assert.equal(p.sceneOpenness, .3);
      revision = value;
    } });
    await p.onLoadError({ detail: { stage: 'renderer', code: 'OUT_OF_MEMORY' } });
    const id = p.sceneCommand.id;
    assert.equal(p.animationTarget, 1); assert.equal(p.hasAnimation, false);
    p.onSceneReady({ detail: { hasAnimation: true } });
    assert.equal(p.sceneCommand.type, 'open'); assert.ok(p.sceneCommand.id > id);
  });

  it('does not replay completed opening through reset, resize, or page hide/show', async () => {
    const f = clockFixture(); const p = f.instance; await p.startScene();
    p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(1000);
    p.onSceneState({ detail: { yaw: .8, pitch: .2, zoom: 1.7, openness: 1 } });
    p.resetScene(); await p.resizeScene(); p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(180);
    assert.equal(p.sceneOpenness, 1); assert.equal(f.timers.size, 0);
    assert.notEqual(p.sceneCommand.type, 'open');
    await p.resizeScene(); p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(180);
    assert.equal(f.timers.size, 0);
    p.pageActive = false; f.options.watch.pageActive.call(p, false);
    p.pageActive = true; p.visible = true; await p.startScene();
    p.onSceneReady({ detail: { hasAnimation: true } }); f.advance(2000);
    assert.equal(p.sceneOpenness, 1); assert.notEqual(p.sceneCommand.type, 'open');
  });

  it('retains configured SKU choices, rejects invalid choices, and restores original materials for unsupported colors', async () => {
    for (const [requestedSku, expected] of [['', 'red'], ['red', 'red'], ['removed', '']]) {
      const f = clockFixture({ props: { model, pageActive: true, selected: true, requestedSku } });
      const p = f.instance; await p.startScene(); assert.equal(p.skuKey, expected); p.onSceneReady({ detail: { hasAnimation: true } });
      p.selectColor('unconfigured'); assert.equal(p.skuKey, expected);
      p.selectColor('red'); assert.equal(p.skuKey, 'red');
      const token = p.sceneToken; p.onColorError({ detail: {} });
      assert.equal(p.skuKey, ''); assert.equal(p.sceneToken, token);
      assert.ok(p.scenePath); assert.equal(p.colors.length, 0);
      await p.resizeScene(); assert.equal(p.skuKey, '');
    }
  });

  it('ignores stale ready/state/error/interaction events after a remount', async () => {
    const f = clockFixture(); const p = f.instance; await p.startScene();
    const event = { currentTarget: { dataset: { generation: p.sceneToken } }, detail: { hasAnimation: true, openness: .9 } };
    await p.resizeScene();
    p.onSceneReady(event); p.onSceneState(event); p.onManualInput(event); await p.onLoadError(event);
    assert.equal(p.sceneReady, false); assert.equal(p.openness, 0); assert.equal(p.autoOpenPending, true);
    assert.ok(p.scenePath);
  });
});

describe('legacy redirect and detail entry', () => {
  it('builds identifier-only model links to detail rather than the old viewer', () => {
    assert.equal(routes.buildModelViewerUrl('42', 'a/b'), '/pages/product/detail?id=42&model=1&sku_id=a%2Fb');
    assert.equal(routes.buildModelViewerUrl('42'), '/pages/product/detail?id=42&model=1');
    assert.equal(routes.buildModelViewerUrl(''), '');
  });

  it('keeps the subpackage route but performs no fetching, sharing or GL rendering', () => {
    const text = source(viewerPath);
    assert.doesNotMatch(text, /sj-three-scene|three\/|getProductDetail|getModelResource|onShare|slider|scenePath|<button/);
    assert.ok(text.split('\n').length < 50);
    const pages = JSON.parse(source('src/pages.json'));
    assert.ok(pages.subPackages.find(p => p.root === 'package-model').pages.some(p => p.path === 'viewer/index'));
    const calls = [];
    const { instance, options } = loadOptions(viewerPath, { uni: {
      redirectTo: args => calls.push(args), switchTab: args => calls.push(args),
    } });
    options.onLoad.call(instance, { id: '42', sku_id: 'red', src: 'evil', mode: 'ar' });
    assert.equal(calls[0].url, '/pages/product/detail?id=42&model=1&sku_id=red');
    calls[0].fail(); assert.equal(calls[1].url, routes.PAGE_ROUTES.home);
    options.onLoad.call(instance, {}); assert.equal(calls.at(-1).url, routes.PAGE_ROUTES.home);
  });

  it('keeps selected independent of foreground and consumes model/SKU entry on detail', async () => {
    const { instance: p, options } = loadOptions('src/pages/product/detail.vue', {
      getAuthState: () => ({}), buildProductDetailPayload: product => ({ galleryImages: product.images || [] }),
      recordProductView() {}, isProductFavorite: () => false,
      SjBottomActionBar: {}, SjProductGallery: {}, SjProductParamList: {}, SjProductModelPreview: {},
    });
    p.loadData = () => {}; options.onLoad.call(p, { id: '42', model: '1', sku_id: 'red' });
    p.product = { id: '42', modelData: model, images: ['a', 'b'] };
    assert.equal(p.galleryActiveIndex, 0);
    assert.equal(p.modelExpanded, true, 'share model=1 explicitly opens interaction');
    assert.equal(p.modelRequestedSku, 'red');
    p.modelPageActive = false; p.galleryModelActive = true;
    assert.equal(p.modelPreviewSelected, true);
    p.onGalleryChange({ type: 'image', index: 1, imageIndex: 0 }); assert.equal(p.modelPreviewSelected, false);
    assert.equal(p.modelExpanded, false);
    p.onGallerySettled({ index: 0, settled: true }); assert.equal(p.galleryModelSettled, false);
    p.onGalleryChange({ type: 'model', index: 0, imageIndex: -1 }); assert.equal(p.modelPreviewSelected, true);
    assert.equal(p.modelExpanded, false, 'swiping to the model must remain square');
    p.expandModel(); assert.equal(p.modelExpanded, true);
    p.collapseModel(); assert.equal(p.modelExpanded, false);
    p.onModelPosterChange({ path: 'wxfile://current.png' });
    p.onModelPosterReady({ path: 'wxfile://stale.png' }); assert.equal(p.modelPosterReady, false);
    p.onModelPosterReady({ path: 'wxfile://current.png' }); assert.equal(p.modelPosterReady, true);
    p.onGallerySettled({ index: 0, settled: true }); assert.equal(p.galleryModelSettled, false, 'hidden pages cannot settle a scene');
    p.modelPageActive = true;
    p.onGallerySettled({ index: 0, settled: true }); assert.equal(p.galleryModelSettled, true);
    p.onModelSkuChange('red');
    assert.equal(options.onShareAppMessage.call(p).path, '/pages/product/detail?id=42&model=1&sku_id=red');
    p.onGalleryChange({ type: 'image', index: 1, imageIndex: 0 }); assert.equal(p.galleryModelSettled, false);
    assert.equal(options.onShareTimeline.call(p).path, '/pages/product/detail?id=42');
  });
});
