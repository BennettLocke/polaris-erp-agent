import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Run the actual lifecycle methods and API modules together. Only the native host and
// visual children are replaced. No user session is installed in the runtime.
async function pages(api) {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const result = await build({
    stdin: { resolveDir: root, contents: `
      export {default as app} from './App.vue';
      export {default as preview} from './pages/design/preview.vue';
      export {default as list} from './pages/design/index.vue';
      export {default as model} from './pages/design/model.vue';` },
    bundle: true, write: false, format: 'cjs', define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'page-scripts', setup(builder) {
      builder.onLoad({ filter: /\.vue$/ }, ({ path }) => ({
        contents: path.includes('/components/') ? 'export default {}'
          : readFileSync(path, 'utf8').match(/<script>([^]*?)<\/script>/)[1],
      }));
    } }],
  });
  const module = {};
  let stack = [{ route: 'pages/design/preview' }];
  new Function('module', 'wx', 'uni', 'getCurrentPages', result.outputFiles[0].text)(module, api, api, () => stack);
  const instance = options => {
    const page = { ...options.data(), ...options.methods };
    for (const [key, get] of Object.entries(options.computed || {})) Object.defineProperty(page, key, { get });
    options.created?.call(page);
    return Object.assign(page, options);
  };
  module.exports.app.onLaunch();
  return {
    preview: instance(module.exports.preview), list: instance(module.exports.list),
    model: instance(module.exports.model), managed() { stack.unshift({ route: 'pages/design/index' }); },
  };
}

const token = 'b'.repeat(43);
const digest = 'c'.repeat(64);
const image = 'https://img.513sjbz.com/design_archive/' + 'a'.repeat(32) + '/' + digest + '.png';
const coverUrl = image + '?x-oss-process=image/resize,m_pad,w_500,h_400/format,jpg';
const expiresAt = Math.floor(Date.now() / 1000) + 86400;
const grant = { token, coverUrl, expiresAt, status: 'active', shareId: 'issued', versionId: 'v1' };

test('empty storage card opens anonymous 2D, 3D and explicit confirmation only', async () => {
  const requests = [], routes = [], menus = [];
  const manifest = {
    schema: 'studio-v1', title: '礼盒', versionId: 'v1', versionNo: 1, faces: { front: 'face_front' },
    resources: { face_front: { url: image, sha256: digest, width: 500, height: 400, mime: 'image/png' } },
    has_3d_model: true, glb_url: 'https://img.513sjbz.com/model.glb',
  };
  const { preview, model } = await pages({
    getStorageSync: () => '', getWindowInfo: () => ({}),
    showShareMenu: ({ menus: m }) => menus.push(m),
    navigateTo: ({ url }) => routes.push(url),
    request(req) {
      requests.push(req);
      const data = req.url.endsWith('/confirm') ? { confirmedAt: 1700000000 }
        : { manifest, coverUrl, expiresAt, styles: [{ name: '礼盒', items: [manifest] }] };
      req.success({ statusCode: 200, data: { code: 0, data } });
    },
  });
  preview.onLoad({ s: token, admin: '1', orderId: 'forged' });
  assert.equal(preview.onShareAppMessage().path, '/pages/design/preview?s=invalid');
  preview.onShow();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(preview.mode, 'share');
  assert.equal(preview.suiteReady, true);
  assert.equal(preview.styles[0].tiles[0].original, image);
  assert.deepEqual(menus.at(-1), ['shareAppMessage']);
  assert.equal(preview.onShareAppMessage().path, '/pages/design/preview?s=' + token);
  assert.equal(preview.onShareAppMessage().imageUrl, coverUrl);
  await preview.openModel(0);
  model.onLoad(Object.fromEntries(new URL(routes[0], 'https://local').searchParams));
  assert.equal(model.url, 'https://ai.513sjbz.com/api/mini/design-share/3d#' + token + '/0');
  assert.deepEqual(requests.map(r => r.data), [{ token }]);
  preview.confirmVersion();
  await preview.submitConfirmation('v1');
  assert.deepEqual(requests.map(r => r.url), ['resolve', 'confirm'].map(s => 'https://ai.513sjbz.com/api/mini/design-share/' + s));
  for (const r of requests) {
    assert.equal(r.method, 'POST');
    assert.deepEqual(r.header, { 'X-SJ-Client': 'miniapp', 'content-type': 'application/json' });
  }
  preview.onUnload();
});

test('button, scoped menu, clipboard and admin preview use the issued grant only', async () => {
  let copied, route;
  const { list, preview, managed } = await pages({
    getWindowInfo: () => ({}), setClipboardData: ({ data }) => { copied = data; },
    showToast() {}, navigateTo({ url }) { route = url; },
  });
  const order = { key: 'one', title: '整组', batch: true, shareable: true, versionIds: ['v1', 'v2'],
    members: [{ orderId: 'one', versionId: 'v1' }, { orderId: 'two', versionId: 'v2' }] };
  const admin = {
    active: true, async createShare(id, body) {
      assert.equal(id, 'one');
      assert.equal(body.wholeBatch, true);
      assert.deepEqual(body.versionIds, ['v2']);
      return grant;
    },
    async listShares() { return { items: [grant], total: 1 }; },
  };
  Object.assign(list, { allowed: true, orders: [order], admin });
  const menu = () => list.onShareAppMessage({ from: 'menu' });
  assert.equal(menu().path, '/pages/design/preview?s=invalid');
  await list.shareBatch(order);
  assert.equal(menu().imageUrl, coverUrl);
  assert.equal(menu().path, '/pages/design/preview?s=' + token);
  assert.deepEqual(menu(), list.onShareAppMessage({ from: 'button', target: { dataset: { shareId: 'issued' } } }));
  list.copy(list.shares[0]);
  assert.equal(copied, 'https://ai.513sjbz.com/design-share#' + token);
  list.bundleIds = [];
  assert.equal(menu().path, '/pages/design/preview?s=invalid');
  list.open(order);
  managed();
  preview.onLoad(Object.fromEntries(new URL(route, 'https://local').searchParams));
  Object.assign(preview, { client: admin, versionId: 'v1', proof: { title: '整组' } });
  assert.equal(preview.onShareAppMessage().path, '/pages/design/preview?s=invalid');
  await preview.issueShare();
  assert.equal(preview.onShareAppMessage().path, '/pages/design/preview?s=' + token);
  assert.equal(preview.onShareAppMessage().imageUrl, coverUrl);
  preview.updateShare(null);
  assert.equal(preview.onShareAppMessage().path, '/pages/design/preview?s=invalid');
});

test('standalone Studio archive opens the sheet with original zoom and no unreviewed confirmation', async () => {
  const manifest = {
    schema: 'studio-v1', title: '历史礼盒', versionId: 'v1', versionNo: 2,
    faces: { front: 'face_front', inner10: 'face_inner10' },
    resources: Object.fromEntries(['face_front', 'face_inner10'].map(key => [key,
      { url: image, sha256: digest, width: 500, height: 400, mime: 'image/png' }])),
  };
  const { preview } = await pages({
    getStorageSync: () => '', getWindowInfo: () => ({}),
    request(req) { req.success({ statusCode: 200, data: { code: 0, data: { manifest, coverUrl, expiresAt } } }); },
  });
  preview.onLoad({ s: token });
  preview.onShow();
  preview.confirmVersion();
  assert.equal(preview.dialog, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(preview.suiteReady, true);
  assert.equal(preview.styles[0].tiles.length, 2);
  assert.equal(preview.styles[0].tiles[1].original, image);
  assert.equal(preview.styles[0].tiles[1].src, image + '?x-oss-process=image/resize,w_800/format,webp');
  preview.onUnload();
});
