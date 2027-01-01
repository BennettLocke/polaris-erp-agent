import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
    contents: `
      export * from './stores/auth.js';
      export { request } from './api/request.js';
      export { changePassword } from './api/auth.js';
      export { getHomeData } from './api/home.js';
    `,
  },
  define: { 'import.meta.env': '{}' },
  write: false, format: 'cjs', bundle: true,
});

function run(request) {
  const storage = new Map([['sj_token', 'original']]);
  const mod = { exports: {} };
  new Function('module', 'uni', bundle.outputFiles[0].text)(mod, {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    request,
  });
  return { ...mod.exports, storage };
}
const invalid = { statusCode: 401, data: { code: 401, error: 'SESSION_INVALID' } };
const ok = data => ({ statusCode: 200, data: { code: 0, data } });

test('parallel home loads and refresh keep credentials private and render public product cards', async () => {
  const urls = [];
  const app = run(req => {
    urls.push(req.url);
    assert.equal(req.header['X-SJ-Token'], undefined);
    if (req.url.endsWith('/config')) return req.success(invalid);
    if (req.url.endsWith('/category')) return req.success(ok({ category: [] }));
    req.success(ok({ data: [{ id: 42, name: '礼盒', images: ['cover.png'] }] }));
  });
  for (const page of await Promise.all([app.getHomeData(), app.getHomeData()])) {
    for (const key of ['hotProducts', 'giftRecommendedProducts', 'pvcRecommendedProducts', 'pouchRecommendedProducts']) {
      assert.equal(String(page[key][0].id), '42');
    }
  }
  assert.ok(urls.length >= 10 && urls.every(url => /\/(config|category|datalist)$/.test(url)));
  assert.equal(app.storage.get('sj_token'), 'original');
});

test('expired old responses, anonymous login, wrong password and service failures preserve the new login', async () => {
  const pending = [];
  const app = run(req => pending.push(req));
  const old = app.refreshCurrentUser();
  const staleSuccess = app.refreshCurrentUser();
  app.setAuthSession({ token: 'new', user: { id: 2 } });
  pending.shift().success(invalid);
  pending.shift().success(ok({ user: { id: 1 } }));
  await assert.rejects(old);
  await staleSuccess;
  for (const [call, res] of [
    [() => app.login(), invalid],
    [() => app.changePassword(), { statusCode: 401, data: { error: 'INVALID_PASSWORD' } }],
    [() => app.refreshCurrentUser(), { statusCode: 503, data: { code: 503 } }],
  ]) {
    const result = call();
    pending.shift().success(res);
    await assert.rejects(result);
  }
  assert.equal(pending.length, 0);
  assert.equal(app.storage.get('sj_token'), 'new');
  assert.equal(app.getAuthState().user.id, 2);
});

test('ambiguous 401s share one probe and only explicit expiry clears all live views', async () => {
  const pending = [];
  const app = run(req => pending.push(req));
  const live = app.setAuthSession({ token: 'new', user: { id: 2 } });
  const requests = Promise.allSettled([app.request('/a'), app.request('/b')]);
  for (const req of pending.splice(0)) req.success({ statusCode: 401, data: { code: 401 } });
  await requests;
  assert.equal(pending.length, 1);
  assert.ok(pending[0].url.endsWith('/api/auth/me'));
  assert.equal(pending[0].header['X-SJ-Token'], 'new');
  assert.equal(live.token, 'new');
  pending.shift().success(invalid);
  assert.equal(live.token, '');
  assert.equal(live.user, null);
  assert.equal(app.storage.has('sj_token'), false);
});

test('ambiguous probe never loops, storage changes sync, and logout cannot remove a later login', async () => {
  const pending = [];
  const app = run(req => pending.push(req));
  const response = app.request('/a');
  for (let i = 0; i < 2; i++) pending.shift().success({ statusCode: 401 });
  await assert.rejects(response);
  assert.equal(pending.length, 0);
  assert.equal(app.getAuthState().token, 'original');
  const logout = app.logout();
  assert.ok(pending[0].url.endsWith('/api/auth/logout'));
  assert.equal(pending[0].header['X-SJ-Token'], 'original');
  app.setAuthSession({ token: 'new', user: { id: 2 } });
  pending.shift().success(ok({}));
  await logout;
  assert.equal(app.getAuthState().token, 'new');
  app.storage.delete('sj_token');
  assert.equal(app.syncAuthState().user, null);
});
