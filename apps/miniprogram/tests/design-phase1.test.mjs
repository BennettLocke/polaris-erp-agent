import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

import { canManageDesigns, createDesignAdmin, shareRow } from '../src/api/design-admin.js';
import { canViewCustomerDesigns, createCustomerDesigns } from '../src/api/design-customer.js';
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
        export { default as customerList } from './pages/design/customer-list.vue';
        export { default as orderflow } from './pages/orderflow/index.vue';
        export { setAuthSession, clearAuthSession } from './stores/auth.js';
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
    stack,
    preview: instantiate(mod.exports.preview),
    list: instantiate(mod.exports.list),
    customerList: instantiate(mod.exports.customerList),
    orderflow: instantiate(mod.exports.orderflow),
    setAuthSession: mod.exports.setAuthSession,
    clearAuthSession: mod.exports.clearAuthSession,
  };
}

test('orderflow top bar shows 3 tabs for admin/designer, 2 tabs (订单与工单/设计稿) for bound customer, and no 设计稿 for staff', async () => {
  const navigated = [];
  const toasts = [];
  let stored = '';
  const { orderflow, setAuthSession, clearAuthSession } = await loadPages({
    getStorageSync: () => stored,
    setStorageSync: (_, value) => { stored = value; },
    removeStorageSync: () => { stored = ''; },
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

  // Bound customer sees 订单与工单 + 设计稿 (NO 查库存) and navigates to read-only customer-list
  navigated.length = 0;
  setAuthSession({ token: 'sj_cust_1', user: { id: 88, role: 'customer', linked_party_id: 10 } });
  orderflow.workCenter = null;
  orderflow.customerMode = true;
  orderflow.permissions = { canQuery: true, canEdit: false };
  assert.deepEqual(
    orderflow.orderModeOptions.map(o => o.value),
    ['orders', 'designs'],
  );
  await orderflow.handleModeChange('designs');
  assert.deepEqual(navigated, ['/pages/design/customer-list']);
  setAuthSession({ token: 'sj_unbound', user: { role: 'customer', linked_party_id: null, customer_id: 10 } });
  assert.deepEqual(orderflow.orderModeOptions, []);
  orderflow.workCenter = { role: 'uv_staff', scopes: ['uv'] };
  assert.deepEqual(orderflow.orderModeOptions, []);

  // Regular staff with inventory view does NOT see 设计稿
  clearAuthSession();
  orderflow.workCenter = null;
  orderflow.customerMode = false;
  orderflow.permissions = { canQuery: true, canEdit: true };
  assert.deepEqual(
    orderflow.orderModeOptions.map(o => o.value),
    ['orders', 'inventory'],
  );

  // My page still retains 设计单管理
  const myPage = readFileSync(new URL('../src/components/SjMyPage.vue', import.meta.url), 'utf8');
  assert.match(myPage, /设计单管理/);
});

test('DesignSuite removes 提出修改意见, keeps 3D立体 + DesignTerms + pure confirm button, and design list removes 重置首位', () => {
  const suite = readFileSync(new URL('../src/components/DesignSuite.vue', import.meta.url), 'utf8');
  assert.doesNotMatch(suite, /提出修改意见/);
  assert.doesNotMatch(suite, /open-type="contact"/);
  assert.match(suite, /@tap="\$emit\('confirm'\)"/);
  assert.match(suite, /已确认定稿/);
  assert.match(suite, /DesignTerms/);

  const suiteUtil = readFileSync(new URL('../src/utils/design-suite.js', import.meta.url), 'utf8');
  assert.match(suiteUtil, /model:\s*'3D立体'/);

  const indexVue = readFileSync(new URL('../src/pages/design/index.vue', import.meta.url), 'utf8');
  assert.doesNotMatch(indexVue, /重置首位|resetClaim|resetShareClaim|SHARE_TTL_DAYS|1 天|7 天|30 天/);
  assert.match(indexVue, /生成新分享/);
  assert.match(indexVue, /永久有效/);
  assert.match(indexVue, /activeOnly:\s*true/);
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
  // Revoked shares are hidden from the share modal list
  assert.equal(list.shares.length, 2);
  assert.equal(list.shares.some(s => s.shareId === 's_rev'), false);
  // Non-blocking preparing state while reveal is in flight
  assert.equal(list.shares[0].revealing, true);
  assert.equal(list.shares[0].forwardable, false);
  // Legacy unrecoverable card is marked non-recoverable
  assert.equal(list.shares[1].recoverable, false);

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

test('bound customer list opens a managed read-only suite, 3D, and safe read-only forwarding', async () => {
  const storage = {};
  const paths = [];
  const calls = [];
  const menuOps = [];
  const digest = 'c'.repeat(64);
  const coverUrl = 'https://img.513sjbz.com/design_archive/' + 'a'.repeat(32) + '/' + digest + '.png?x-oss-process=image/resize,m_pad,w_500,h_400,color_F5F5F5/quality,q_92/format,jpg';
  const manifest = {
    schema: 'studio-v1', title: '云涧历史礼盒', displayTitle: '【发财】半斤 · 黄色 · 款式 1 · 6 套', versionId: 'v1', versionNo: 1,
    faces: { front: 'face_front' }, resources: { face_front: {
      sha256: digest, width: 500, height: 400, mime: 'image/png',
      url: 'https://img.513sjbz.com/design_archive/' + 'a'.repeat(32) + '/' + digest + '.png',
    } }, has_3d_model: true, glb_url: 'https://example.org/model.glb',
  };
  const token = 'adm1.' + 'b'.repeat(32) + '.' + 'a'.repeat(64);
  const order = { orderId: 'o1', versionId: 'v1', title: manifest.title, customerName: '云涧茶业', versionNo: 1 };
  const { customerList, preview, stack, setAuthSession } = await loadPages({
    getStorageSync: key => storage[key] || '',
    setStorageSync: (key, value) => { storage[key] = value; },
    getWindowInfo: () => ({}),
    navigateTo: opts => paths.push(opts.url),
    showShareMenu: opts => menuOps.push(['show', opts.menus]),
    hideShareMenu: opts => menuOps.push(['hide', opts.menus]),
    request(req) {
      calls.push(req);
      if (req.url.endsWith('/designs')) return req.success(ok({ items: [order], total: 1 }));
      if (req.url.endsWith('/o1')) return req.success(ok({
        order, customerName: '云涧茶业', manifest, styles: [{ name: order.title, items: [manifest] }], readOnly: true,
      }));
      if (req.url.endsWith('/forward-share')) return req.success(ok({
        shareId: 's_cust_1', versionId: 'v1', token: TOKEN, coverUrl, isPermanent: true, expiresAt: null, status: 'active',
      }));
      if (req.url.endsWith('/preview-token')) return req.success(ok({ token }));
      throw new Error(req.url);
    },
  });
  setAuthSession({ token: 'customer-session', user: { role: 'customer', linked_party_id: 10 } });
  customerList.onShow();
  await new Promise(r => setImmediate(r));
  assert.equal(customerList.orders.length, 1);
  customerList.open(customerList.orders[0]);
  assert.equal(paths[0], '/pages/design/preview?customer=1&orderId=o1&versionId=v1');
  stack.unshift({ route: 'pages/design/customer-list' });
  preview.onLoad({ customer: '1', orderId: 'o1', versionId: 'v1' });
  preview.onShow();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.equal(preview.mode, 'customer');
  assert.equal(preview.customerName, '云涧茶业');
  assert.equal(preview.canForward, true);
  assert.equal(preview.showAuthButton, false);
  const card = preview.onShareAppMessage();
  assert.equal(card.path, '/pages/design/preview?s=' + TOKEN);
  assert.equal(card.imageUrl, coverUrl);
  assert.doesNotMatch(card.path, /customer=1/);
  assert.deepEqual(menuOps.at(-1), ['show', ['shareAppMessage']]);
  assert.ok(preview.styles[0].tabs.some(tab => tab.name === '3D立体'));
  preview.confirmVersion();
  assert.equal(preview.dialog, false);
  await preview.openModel(0);
  assert.equal(paths[1], '/pages/design/model?p=' + token + '&style=0');
  assert.deepEqual(calls.map(req => new URL(req.url).pathname), [
    '/api/mini/customer/designs',
    '/api/mini/customer/designs/o1',
    '/api/mini/customer/designs/o1/forward-share',
    '/api/mini/customer/designs/o1/preview-token',
  ]);
  assert.ok(calls.every(req => req.header.Authorization === 'Bearer customer-session'));
  preview.onUnload();
  customerList.onUnload();
});

test('public share permanent link enables friend forwarding and never shows nav button or standalone claim bar', async () => {
  const menuOps = [];
  const digest = 'd'.repeat(64);
  const coverUrl = 'https://img.513sjbz.com/design_archive/' + 'a'.repeat(32) + '/' + digest + '.png?x-oss-process=image/resize,m_pad,w_500,h_400,color_F5F5F5/quality,q_92/format,jpg';
  const manifest = {
    schema: 'studio-v1', title: '永久稿', displayTitle: '【发财】半斤 · 黄色 · 款式 1 · 6 套',
    versionId: 'v1', versionNo: 1, faces: { front: 'face_front' },
    resources: { face_front: { url: 'https://img.513sjbz.com/design_archive/' + 'a'.repeat(32) + '/' + digest + '.png', sha256: digest, width: 500, height: 400, mime: 'image/png' } },
  };
  const { preview } = await loadPages({
    getStorageSync: () => '',
    setStorageSync: () => {},
    getWindowInfo: () => ({}),
    showShareMenu: opts => menuOps.push(['show', opts.menus]),
    hideShareMenu: opts => menuOps.push(['hide', opts.menus]),
    login: ({ success }) => success({ code: 'wx_guest_1' }),
    request(req) {
      if (req.url.endsWith('/resolve')) {
        return req.success(ok({
          manifest, customerName: '武夷山茗茶', isPermanent: true, expiresAt: null, coverUrl,
          styles: [{ name: '款式 1', displayTitle: manifest.displayTitle, items: [manifest] }],
        }));
      }
      if (req.url.endsWith('/claim')) {
        return req.success(ok({ isFirstExternal: false, showAuthButton: false, authStatus: 'locked_other', hasCustomer: true }));
      }
      throw new Error(req.url);
    },
  });
  preview.onLoad({ s: TOKEN });
  preview.onShow();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.equal(preview.customerName, '武夷山茗茶');
  assert.equal(preview.canForward, true);
  assert.equal(preview.showAuthButton, false);
  const card = preview.onShareAppMessage();
  assert.equal(card.path, '/pages/design/preview?s=' + TOKEN);
  assert.equal(card.imageUrl, coverUrl);
  assert.deepEqual(menuOps.at(-1), ['show', ['shareAppMessage']]);
  preview.onUnload();

  const previewSrc = readFileSync(new URL('../src/pages/design/preview.vue', import.meta.url), 'utf8');
  assert.doesNotMatch(previewSrc, /class="first-claim-bar"|生成分享 · 7 天|class="forward"/);
  assert.match(previewSrc, /<text class="proof-nav-title">设计稿预览<\/text>/);
  assert.match(previewSrc, /生成分享/);
});

test('H5 design-share remains pure read-only and customer design client works without resetShareClaim', () => {
  const h5 = readFileSync(new URL('../../admin/design-share.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(h5, /\/claim|\/authorize|wx\.login|uni\.login|一键授权/);
  assert.match(h5, /\/api\/mini\/design-share\/resolve/);
  assert.equal(canManageDesigns('tok', { role: 'designer' }), true);
  assert.equal(canViewCustomerDesigns('tok', { role: 'customer', linked_party_id: 10 }), true);
  assert.equal(canViewCustomerDesigns('tok', { role: 'customer', linked_party_id: 0 }), false);
  assert.equal(canViewCustomerDesigns('tok', { role: 'designer', linked_party_id: 10 }), false);
  assert.equal(typeof createDesignAdmin({ token: 'tok' }).revealShare, 'function');
  assert.equal(createDesignAdmin({ token: 'tok' }).resetShareClaim, undefined);
  assert.equal(typeof createCustomerDesigns({ token: 'tok' }).list, 'function');
  assert.equal(typeof createCustomerDesigns({ token: 'tok' }).previewToken, 'function');
  assert.equal(typeof createShareViewer(TOKEN).claim, 'function');
  assert.equal(typeof createShareViewer(TOKEN).authorize, 'function');
  assert.equal(shareRow({ shareId: 's1', versionId: 'v1', status: 'active', recoverable: true, expiresAt: 9999999999 }).recoverable, true);
});

test('share authorization cannot replace staff sessions, including a login during authorization', async () => {
  let stored = '';
  const { preview, setAuthSession, clearAuthSession } = await loadPages({
    getStorageSync: () => stored,
    setStorageSync: (_, value) => { stored = value; },
    removeStorageSync: () => { stored = ''; },
    showToast() {},
  });
  let calls = 0;
  const login = () => setAuthSession({ token: 'staff-session', user: { role: 'admin' } });
  Object.assign(preview, {
    mode: 'share', showAuthButton: true, wechatLoginCode: async () => 'code',
    client: { active: true, async authorize() {
      calls++;
      login();
      return { token: 'customer-session', user: { role: 'customer' } };
    } },
  });
  login();
  await preview.authorizeFirstExternal();
  assert.equal(calls, 0);
  assert.equal(stored, 'staff-session');
  clearAuthSession();
  await preview.authorizeFirstExternal();
  assert.equal(calls, 1);
  assert.equal(stored, 'staff-session');
});
