import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import * as ar from '../src/utils/model-ar.js';
import * as routes from '../src/utils/route.js';

afterEach(() => ar.clearArHandoff?.());
const state = { productId: '42', modelId: '7', skuKey: '11', openness: .6 };

test('automatic physical AR requires strict v2 support and never guesses based on phone brand', () => {
  assert.equal(typeof ar.supportsMetricAr, 'function');
  for (const host of [null, {}, { isVKSupport: () => true },
    { createVKSession() {}, isVKSupport: version => version === 'v1' },
    { createVKSession() {}, isVKSupport: () => 'true' },
    { createVKSession() {}, isVKSupport() { throw new Error('unsupported'); } }]) {
    assert.equal(ar.supportsMetricAr(host), false);
  }
  const checks = [];
  assert.equal(ar.supportsMetricAr({ createVKSession() {}, isVKSupport(version) { checks.push(version); return version === 'v2'; } }), true);
  assert.deepEqual(checks, ['v2']);
});

test('AR handoff exports the agreed memory-only API', () => {
  for (const name of ['stageDetailArState', 'consumeArEntry', 'saveArReturn', 'consumeArReturn', 'clearArHandoff']) {
    assert.equal(typeof ar[name], 'function', name);
  }
});

test('entry is exact-product/model, one-shot, direction-isolated, and strips all other data', () => {
  ar.stageDetailArState({ ...state, url: 'https://evil.test', camera: {}, placed: true });
  assert.equal(ar.consumeArReturn('42', '7'), null);
  ar.stageDetailArState(state);
  assert.equal(ar.consumeArEntry('43', '7'), null);
  assert.equal(ar.consumeArEntry('42', '7'), null, 'a mismatched read clears stale intent');
  ar.stageDetailArState(state);
  assert.equal(ar.consumeArEntry('42', '8'), null);
  ar.stageDetailArState(state);
  assert.deepEqual(ar.consumeArEntry(42, 7), { ...state, enteredFromDetail: true });
  assert.equal(ar.consumeArEntry('42', '7'), null);
});

test('a single slot replaces older intent and return carries only SKU and openness', () => {
  ar.stageDetailArState(state);
  ar.saveArReturn({ ...state, skuKey: '12', openness: 2, scale: 4, anchors: [1] });
  assert.deepEqual(ar.consumeArReturn(42, 7), { ...state, skuKey: '12', openness: 1 });
  assert.equal(ar.consumeArEntry(42, 7), null);
  ar.stageDetailArState(state); ar.clearArHandoff();
  assert.equal(ar.consumeArEntry(42, 7), null);
});

test('handoff rejects nonpositive, malformed and unsafe IDs and normalizes optional values', () => {
  for (const id of ['', 0, -1, '1.2', '1e2', {}, true, '9007199254740992', 'https://evil.test']) {
    assert.equal(ar.stageDetailArState({ ...state, productId: id }), false);
    assert.equal(ar.consumeArEntry(42, 7), null);
    assert.equal(ar.saveArReturn({ ...state, modelId: id }), false);
  }
  ar.stageDetailArState({ ...state, productId: '0042', skuKey: 'invalid', openness: NaN });
  assert.deepEqual(ar.consumeArEntry(42, 7), { ...state, skuKey: '', openness: 0, enteredFromDetail: true });
});

test('handoff expires without durable storage or camera state', () => {
  const original = Date.now; let now = 100;
  Date.now = () => now;
  try {
    ar.stageDetailArState(state); now += 60001;
    assert.equal(ar.consumeArEntry(42, 7), null);
    ar.saveArReturn(state); now += 300001;
    assert.equal(ar.consumeArReturn(42, 7), null);
  } finally { Date.now = original; }
});

test('AR URLs accept only positive product and optional SKU IDs; old viewer stays unchanged', () => {
  assert.equal(routes.PAGE_ROUTES.modelAr, '/package-model/ar/index');
  assert.equal(typeof routes.buildModelArUrl, 'function');
  assert.equal(routes.buildModelArUrl('0042', '11'), '/package-model/ar/index?id=42&sku_id=11');
  assert.equal(routes.buildModelArUrl(42, 'https://evil.test'), '/package-model/ar/index?id=42');
  for (const id of [0, -1, 'x', '1e2', '9007199254740992', {}, true]) assert.equal(routes.buildModelArUrl(id), '');
  assert.equal(routes.buildModelViewerUrl(42, 11), '/pages/product/detail?id=42&model=1&sku_id=11');
});
