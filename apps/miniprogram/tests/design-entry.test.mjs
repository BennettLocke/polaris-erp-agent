import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { previewPath } from '../src/api/design-demo.js';
import { openManagedPreview, previewEntry, followsDesignManager } from '../src/utils/design-preview-entry.js';

const manager = { route: 'pages/design/index' };
const shop = { route: 'pages/home/index' };
const preview = { route: 'pages/design/preview' };
const card = { s: 'demo-cloud-1-1999999999999' };

test('opening a forwarded card isolates the stack and retains only its own credential', () => {
  const params = { ...card, sample: 'mist', v: '2', admin: 1, returnUrl: '/pages/home/index' };
  assert.deepEqual(previewEntry(params, [preview]), {});
  for (const stack of [[shop, preview], [manager, preview], [shop, manager, preview, preview]]) {
    assert.deepEqual(previewEntry(params, stack), { restart: previewPath(card.s) });
    assert.deepEqual(previewEntry({ sample: 'cloud', v:'1' }, stack), { restart: previewPath('invalid') });
  }
  assert.equal(followsDesignManager([shop, preview]), false);
});

test('only the exact internal preview may return to management and only once', () => {
  for (const params of [card, { sample: 'mist', v: 1 }, {s: 'expired'}]) {
    let url;
    openManagedPreview({ navigateTo(o) { url = o.url; } }, params);
    const query = Object.fromEntries(new URL(url, 'https://local').searchParams);
    const stack = [shop, manager, preview];
    assert.deepEqual(previewEntry(query, stack), { managed: true });
    assert.ok(previewEntry(query, stack).restart);
  }
});

test('stale, failed, mismatched and non-manager entries never unlock a return route', t => {
  const stack = [manager, preview];
  const api = { navigateTo() {} };
  openManagedPreview({ navigateTo({ fail }) { fail(); } }, card);
  assert.ok(previewEntry(card,stack).restart);
  openManagedPreview(api, card);
  assert.ok(previewEntry({s:'other'},stack).restart);
  openManagedPreview(api, card);
  assert.ok(previewEntry(card,[shop,preview]).restart);
  openManagedPreview(api, card);
  const time = Date.now();
  t.mock.method(Date, 'now', () => time + 20000);
  assert.ok(previewEntry(card,stack).restart);
});

test('preview navigation and fallback shares never target the storefront', () => {
  const read = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
  const config = JSON.parse(read('pages.json'));
  const route = 'pages/design/preview';
  const page = config.pages.find(item => item.path === route);
  assert.equal(page.style.navigationStyle, 'custom');
  assert.equal(page.style.disableSwipeBack, true);
  assert.ok(!config.tabBar.list.some(item => item.pagePath === route));
  const src = read(route + '.vue');
  assert.match(src, /onShow\(\)[^]*?hideHomeButton/);
  assert.match(src, /exitMiniProgram/);
  assert.doesNotMatch(src + read('pages/design/index.vue'), /pages\/home|switchTab|enablePageShare/);
});
