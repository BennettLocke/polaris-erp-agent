import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

import { canManageDesigns, createDesignAdmin, shareRow } from '../src/api/design-admin.js';
import { createShareViewer } from '../src/api/design-share.js';

const TOKEN = 'A'.repeat(43);
const ok = data => ({ statusCode: 200, data: { code: 0, msg: '', data } });

async function loadPages(api) {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const result = await build({
    stdin: {
      resolveDir: root,
      contents: `
        export { default as preview } from './pages/design/preview.vue';
        export { default as list } from './pages/design/index.vue';
        export { default as orderflow } from './pages/orderflow/index.vue';
      `,
    },
    bundle: true,
    write: false,
    format: 'cjs',
    define: { 'import.meta.env': '{}' },
    plugins: [{
      name: 'page-scripts',
      setup(builder) {
        builder.onLoad({ filter: /\.vue$/ }, ({ path }) => ({
          contents: path.includes('/components/')
            ? 'export default {}'
            : readFileSync(path, 'utf8').match(/<script>([^]*?)<\/script>/)[1],
        }));
      },
    }],
  });
  const mod = { exports: {} };
  const stack = [{ route: 'pages/design/preview' }];
  new Function('module', 'exports', 'wx', 'uni', 'getCurrentPages', result.outputFiles[0].text)(mod, mod.exports, api, api, () => stack);
  const instantiate = options => {
    const page = { ...options.data(), ...options.methods };
    for (const [key, get] of Object.entries(options.computed || {})) {
      Object.defineProperty(page, key, { get });
    }
    options.created?.call(page);
    return Object.assign(page, options);
  };
  return {
    preview: instantiate(mod.exports.preview),
    list: instantiate(mod.exports.list),
    orderflow: instantiate(mod.exports.orderflow),
  };
}

test('orderflow top bar adds 设计稿 only for admin/designer and navigates without mutating state', async () => {
  const navigated = [];
  const toasts = [];
  const { orderflow } = await loadPages({
    getStorageSync: () => '',
    navigateTo: opts => navigated.push(opts.url),
    showToast: opts => toasts.push(opts),
  });

  // Designer sees all 3 tabs
  orderflow.workCenter = { role: 'designer', scopes: ['uv', 'tea', 'bag'] };
  orderflow.customerMode = false;
  assert.deepEqual(
    orderflow.orderModeOptions.map(o => o.value),
    ['orders', 'inventory', 'designs'],
  );

  // Admin sees all 3 tabs
  orderflow.workCenter = { role: 'admin', scopes: ['uv', 'tea', 'bag'] };
  assert.deepEqual(
    orderflow.orderModeOptions.map(o => o.value),
    ['orders', 'inventory', 'designs'],
  );

  // Selecting 设计稿 navigates immediately and preserves activeMode & keyword
  orderflow.activeMode = 'orders';
  orderflow.keyword = '云涧';
  orderflow.activeStatus = 'pending_make';
  await orderflow.handleModeChange('designs');
  assert.deepEqual(navigated, ['/pages/design/index']);
  assert.equal(orderflow.activeMode, 'orders');
  assert.equal(orderflow.keyword, '云涧');
  assert.equal(orderflow.activeStatus, 'pending_make');

  // Regular staff with inventory view does NOT see 设计稿
  orderflow.workCenter = null;
  orderflow.permissions = { canQuery: true, canEdit: true };
  assert.deepEqual(
    orderflow.orderModeOptions.map(o => o.value),
    ['orders', 'inventory'],
  );

  // My page still retains 设计单管理
  const myPage = readFileSync(new URL('../src/components/SjMyPage.vue', import.meta.url), 'utf8');
  assert.match(myPage, /设计单管理/);
});

test('DesignSuite removes 提出修改意见 contact button and keeps pure confirm button', () => {
  const suite = readFileSync(new URL('../src/components/DesignSuite.vue', import.meta.url), 'utf8');
  assert.doesNotMatch(suite, /提出修改意见/);
  assert.doesNotMatch(suite, /open-type="contact"/);
  assert.match(suite, /@tap="\$emit\('confirm'\)"/);
  assert.match(suite, /已确认定稿/);
});

test('design list prefetches recoverable active shares into memory only, handles race/legacy/revoked', async () => {
  const future = Math.floor(Date.now() / 1000) + 7 * 86400;
  const { list } = await loadPages({
    getStorageSync: () => '',
    setStorageSync: () => { throw new Error('must never persist share tokens'); },
    showToast() {},
  });

  let resolveReveal;
  const revealPromise = new Promise(resolve => { resolveReveal = resolve; });
  const admin = {
    active: true,
    async detail({ orderId }) {
      return {
        manifest: { versionId: 'v1' },
        history: [{ versionId: 'v1', versionNo: 1, designer: '林设计师', publishedAt: '2026-12-20T00:00:00Z', title: '茶盒' }],
      };
    },
    async listShares(orderId) {
      if (orderId === 'o1') {
        return {
          items: [
            { shareId: 's_rec', versionId: 'v1', versionIds: ['v1'], status: 'active', recoverable: true, expiresAt: future, createdAt: future - 100 },
            { shareId: 's_old', versionId: 'v1', versionIds: ['v1'], status: 'active', recoverable: false, expiresAt: future, createdAt: future - 200 },
            { shareId: 's_rev', versionId: 'v1', versionIds: ['v1'], status: 'revoked', recoverable: true, expiresAt: future, revokedAt: future - 50, createdAt: future - 300 },
          ],
          total: 3,
        };
      }
      return { items: [], total: 0 };
    },
    revealShare(orderId, shareId) {
      assert.equal(orderId, 'o1');
      assert.equal(shareId, 's_rec');
      return revealPromise;
    },
  };
  Object.assign(list, {
    allowed: true,
    admin,
    orders: [
      { key: 'o1', title: '云涧礼盒', status: 'published' },
      { key: 'o2', title: '另一款礼盒', status: 'published' },
    ],
  });

  const manageDone = list.manage(list.orders[0]);
  await new Promise(r => setImmediate(r));
  // Non-blocking preparing state while reveal is in flight
  assert.equal(list.shares[0].revealing, true);
  assert.equal(list.shares[0].forwardable, false);
  // Legacy unrecoverable card is marked non-recoverable
  assert.equal(list.shares[1].recoverable, false);
  // Revoked card is NOT auto-reopened
  assert.equal(list.shares[2].status, 'revoked');

  resolveReveal({
    shareId: 's_rec',
    versionId: 'v1',
    versionIds: ['v1'],
    token: TOKEN,
    expiresAt: future,
    status: 'active',
    coverUrl: '',
  });
  await manageDone;
  await new Promise(r => setImmediate(r));
  assert.equal(list.shares[0].forwardable, true);
  assert.equal(list.shares[0].revealing, false);
  assert.equal(list.onShareAppMessage({ from: 'button', target: { dataset: { shareId: 's_rec' } } }).path, '/pages/design/preview?s=' + TOKEN);

  // Race guard: switching to o2 before a late reveal resolves discards stale updates
  list.tokens.clear();
  let staleResolve;
  admin.revealShare = () => new Promise(r => { staleResolve = r; });
  const p1 = list.manage(list.orders[0]);
  await new Promise(r => setImmediate(r));
  await list.manage(list.orders[1]);
  staleResolve({ shareId: 's_rec', versionId: 'v1', token: TOKEN, expiresAt: future, status: 'active' });
  await p1;
  await new Promise(r => setImmediate(r));
  assert.equal(list.current, 'o2');
  assert.equal(list.tokens.has('s_rec'), false);
});

test('preview public share runs silent claim and Scheme Y authorize without phone prompt', async () => {
  const calls = [];
  const saved = {};
  const toasts = [];
  const future = Math.floor(Date.now() / 1000) + 86400;
  const digest = 'c'.repeat(64);
  const image = 'https://img.513sjbz.com/design_archive/' + 'a'.repeat(32) + '/' + digest + '.png';
  const manifest = {
    schema: 'studio-v1',
    title: '云涧礼盒',
    versionId: 'v1',
    versionNo: 1,
    faces: { front: 'face_front' },
    resources: { face_front: { url: image, sha256: digest, width: 500, height: 400, mime: 'image/png' } },
  };
  let loginSeq = 0;
  const { preview } = await loadPages({
    getStorageSync: k => saved[k] || '',
    setStorageSync: (k, v) => { saved[k] = v; },
    removeStorageSync: k => { delete saved[k]; },
    getWindowInfo: () => ({}),
    showToast: opts => toasts.push(opts.title),
    login({ success }) {
      loginSeq += 1;
      success({ code: 'wx_code_' + loginSeq });
    },
    request(req) {
      calls.push(req);
      if (req.url.endsWith('/resolve')) {
        return req.success(ok({ manifest, expiresAt: future, styles: [{ name: '云涧礼盒', items: [manifest] }] }));
      }
      if (req.url.endsWith('/claim')) {
        return req.success(ok({ isFirstExternal: true, showAuthButton: true, authStatus: 'pending', hasCustomer: true }));
      }
      if (req.url.endsWith('/authorize')) {
        assert.equal(req.data.phone_code, undefined);
        return req.success(ok({
          token: 'sj_customer_token_1',
          user: { id: 88, role: 'customer', linked_party_id: 10, linked_party_name: '云涧茶业' },
          authStatus: 'authorized',
        }));
      }
      return req.success({ statusCode: 404, data: { code: 404, error: 'SHARE_NOT_FOUND' } });
    },
  });

  preview.onLoad({ s: TOKEN });
  preview.onShow();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));

  assert.equal(preview.mode, 'share');
  assert.equal(preview.showAuthButton, true);
  assert.equal(preview.claimAuthStatus, 'pending');
  assert.equal(calls.some(r => r.url.endsWith('/claim') && !r.header.Authorization), true);

  await preview.authorizeFirstExternal();
  assert.equal(preview.claimAuthStatus, 'authorized');
  assert.equal(calls.some(r => r.url.endsWith('/authorize') && !r.header.Authorization), true);
  assert.match(toasts.at(-1), /授权成功/);
  preview.onUnload();
});

test('H5 design-share remains pure read-only without wx.login, claim or authorize', () => {
  const h5 = readFileSync(new URL('../../admin/design-share.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(h5, /\/claim|\/authorize|wx\.login|uni\.login|一键授权/);
  assert.match(h5, /\/api\/mini\/design-share\/resolve/);
  assert.equal(canManageDesigns('tok', { role: 'designer' }), true);
  assert.equal(typeof createDesignAdmin({ token: 'tok' }).revealShare, 'function');
  assert.equal(typeof createDesignAdmin({ token: 'tok' }).resetShareClaim, 'function');
  assert.equal(typeof createShareViewer(TOKEN).claim, 'function');
  assert.equal(typeof createShareViewer(TOKEN).authorize, 'function');
  assert.equal(shareRow({ shareId: 's1', versionId: 'v1', status: 'active', recoverable: true, expiresAt: 9999999999 }).recoverable, true);
});
