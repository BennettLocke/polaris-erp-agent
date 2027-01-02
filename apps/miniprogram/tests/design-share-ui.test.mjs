import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import {
  canManageDesigns,
  createDesignAdmin,
  formatTime,
  listQuery,
  shareRow,
  validPreviewToken,
} from '../src/api/design-admin.js';
import {
  designMessage,
  failureFrom,
  isResourceStale,
  isShareGone,
  SHARE_MESSAGES,
} from '../src/api/design-api.js';
import {
  createShareViewer,
  previewPath,
  SHARE_CARD_IMAGE,
  shareCard,
  validShareToken,
} from '../src/api/design-share.js';
import { openManagedPreview, previewEntry, previewMode } from '../src/utils/design-preview-entry.js';
import { designSnapshot, faceName } from '../src/utils/design-snapshot.js';

const TOKEN = 'A'.repeat(43);
const enc = value => new TextEncoder().encode(JSON.stringify(value)).buffer;
const ok = data => ({ statusCode: 200, data: { code: 0, msg: '', data } });
const sha256 = buf => createHash('sha256').update(new Uint8Array(buf)).digest('hex');

function makePng(width = 4, height = 3) {
  const png = new PNG({ width, height });
  png.data.fill(255);
  const buf = PNG.sync.write(png);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function mockApi(handler) {
  const calls = [];
  return {
    calls,
    api: {
      request(options) {
        calls.push(options);
        const result = handler(options, calls.length);
        queueMicrotask(() => {
          if (result?.networkError) options.fail({ errMsg: 'request:fail' });
          else options.success(result);
        });
        return { abort() {} };
      },
    },
  };
}

function mockFs() {
  const files = new Map();
  let removed = false;
  return {
    files,
    get removed() { return removed; },
    api: {
      env: { USER_DATA_PATH: '/sandbox' },
      getFileSystemManager: () => ({
        mkdirSync() {},
        writeFileSync(path, data) { files.set(path, data); },
        rmdirSync() { removed = true; },
      }),
    },
  };
}

test('formal admin access works independent of demo/staff build and rejects non-admins', () => {
  assert.equal(canManageDesigns('', { role: 'admin', is_admin: 1 }), false);
  assert.equal(canManageDesigns('tok', null), false);
  assert.equal(canManageDesigns('tok', { role: 'customer', is_admin: 0 }), false);
  assert.equal(canManageDesigns('tok', { role: 'staff', is_admin: 0 }), false);
  assert.equal(canManageDesigns('tok', { role: 'admin' }), true);
  assert.equal(canManageDesigns('tok', { role_code: 'ADMIN' }), true);
  assert.equal(canManageDesigns('tok', { role: 'staff', is_admin: 1 }), true);
  assert.equal(canManageDesigns('tok', { isAdmin: true }), true);

  const myPage = readFileSync(new URL('../src/components/SjMyPage.vue', import.meta.url), 'utf8');
  assert.match(myPage, /canManageDesigns/);
  assert.doesNotMatch(myPage, /canManageDesignDemo/);
  assert.match(myPage, /设计单管理/);
});

test('design list uses a single keyword input and retains clear and status controls', () => {
  const page = readFileSync(new URL('../src/pages/design/index.vue', import.meta.url), 'utf8');
  const filters = page.split('<view class="filters">')[1].split('</template>')[0];
  assert.equal(filters.match(/<input\b/g)?.length, 1);
  assert.match(filters, /<input v-model="query"[^>]*placeholder="搜索客户名、款式、礼盒或单号"/);
  assert.match(filters, /aria-label="清空搜索" @tap="query = ''"/);
  assert.match(filters, /@tap="status = tab.id"/);
});

test('admin search keeps numeric and text keywords alongside status and pagination', () => {
  assert.deepEqual(
    listQuery({ keyword: '  岩茶 ', status: 'published', page: 2, pageSize: 50 }),
    { status: 'published', keyword: '岩茶', page: 2, page_size: 50 },
  );
  assert.deepEqual(listQuery({ keyword: ' 0012 ' }), { keyword: '0012', page: 1, page_size: 20 });
  assert.deepEqual(listQuery({ keyword: '  ' }), { page: 1, page_size: 20 });
  assert.equal(formatTime(1797710400), '2026-12-20 04:00');
  assert.equal(formatTime('2026-12-21T07:31:14.440638+00:00'), '2026-12-21 15:31');
});

test('admin client sends Bearer session, manages versions and shares, and refreshes expired signed files', async () => {
  const png = makePng(6, 4);
  const digest = sha256(png);
  const future = Math.floor(Date.now() / 1000) + 600;
  const expired = Math.floor(Date.now() / 1000) - 10;
  const manifest = (url, expiresAt) => ({
    schema: 'studio-v1',
    title: '山岚礼盒',
    versionId: 'v1',
    versionNo: 1,
    publishedAt: '2026-12-21T07:31:14Z',
    templateId: 'box-1',
    designRevision: 'r1',
    render3d: 'render3d',
    faces: { front: 'face_front' },
    resources: {
      render3d: { mime: 'image/png', bytes: png.byteLength, sha256: digest, width: 6, height: 4, url, expiresAt },
      face_front: { mime: 'image/png', bytes: png.byteLength, sha256: digest, width: 6, height: 4, url, expiresAt },
    },
  });

  let detailHits = 0;
  const { calls, api } = mockApi((req) => {
    if (req.url.endsWith('/api/mini/designs') && req.method === 'GET') {
      return ok({ items: [{ orderId: 'o1', versionId: 'v2' }], total: 1, page: 1, pageSize: 20 });
    }
    if (req.url.endsWith('/api/mini/designs/o1') && req.method === 'GET') {
      detailHits++;
      const url = detailHits === 1
        ? '/api/mini/designs/file/v1/render3d?until=1&sig=old'
        : '/api/mini/designs/file/v1/render3d?until=9&sig=fresh';
      return ok({
        order: { orderId: 'o1', status: 'published' },
        history: [{ versionId: 'v2', versionNo: 2 }, { versionId: 'v1', versionNo: 1 }],
        manifest: manifest(url, detailHits === 1 ? expired : future),
      });
    }
    if (req.url.includes('/api/mini/designs/file/v1/render3d?until=9&sig=fresh')) {
      return { statusCode: 200, data: png };
    }
    if (req.url.endsWith('/api/mini/designs/o1/shares') && req.method === 'POST') {
      return ok({ shareId: 's1', versionId: 'v1', token: TOKEN, createdAt: future - 600, expiresAt: future + 3600, status: 'active' });
    }
    if (req.url.endsWith('/api/mini/designs/o1/shares') && req.method === 'GET') {
      return ok({ items: [{ shareId: 's1', versionId: 'v1', createdAt: future - 600, expiresAt: future + 3600, revokedAt: null, status: 'active' }], total: 1, page: 1, pageSize: 20 });
    }
    if (req.url.endsWith('/api/mini/designs/o1/shares/s1/revoke') && req.method === 'POST') {
      return ok({ shareId: 's1', status: 'revoked', revokedAt: future });
    }
    return { statusCode: 404, data: { code: 404, error: 'VERSION_UNAVAILABLE', msg: 'not found' } };
  });

  const admin = createDesignAdmin({ api, token: () => 'mini-session-token' });
  const list = await admin.list({ status: 'published', keyword: '山岚' });
  assert.equal(list.total, 1);
  assert.equal(calls[0].header.Authorization, 'Bearer mini-session-token');
  assert.equal(calls[0].header['X-SJ-Client'], 'miniapp');

  const detail = await admin.detail({ orderId: 'o1', versionId: 'v1' });
  assert.equal(detail.manifest.versionId, 'v1');
  const downloaded = await admin.viewer(detail).download('v1', 'render3d', detail.manifest.resources.render3d);
  assert.equal(downloaded.byteLength, png.byteLength);
  assert.equal(detailHits, 2);

  await assert.rejects(() => admin.createShare('o1', { ttlSeconds: 0 }), { code: 'INVALID_INPUT' });
  await assert.rejects(() => admin.createShare('o1', { ttlSeconds: 31 * 86400 }), { code: 'INVALID_INPUT' });
  const created = await admin.createShare('o1', { versionId: 'v1', ttlSeconds: 7 * 86400 });
  assert.equal(created.token, TOKEN);
  const tokens = new Map([[created.shareId, created.token]]);
  const shareList = await admin.listShares('o1');
  const row = shareRow(shareList.items[0], { versions: { v1: 1 }, tokens });
  assert.equal(row.forwardable, true);
  assert.equal(row.versionNo, 1);
  assert.equal(shareRow(shareList.items[0], { versions: { v1: 1 }, tokens: new Map() }).forwardable, false);
  assert.equal(shareRow({ ...shareList.items[0], expiresAt: 100 }, { now: 200000, tokens }).status, 'expired');

  const revoked = await admin.revokeShare('o1', 's1');
  assert.equal(revoked.status, 'revoked');
  admin.close();
  await assert.rejects(() => admin.list(), { code: 'LOGIN_REQUIRED' });
});

test('admin previewToken validates format and sends Bearer auth without reusing share tokens', async () => {
  const validTok = 'adm1.WyJvMSIsInYxIiwxOTAwMDAwMDAwXQ.' + 'a'.repeat(64);
  assert.equal(validPreviewToken(validTok), true);
  assert.equal(validPreviewToken(TOKEN), false);
  assert.equal(validPreviewToken('adm1.bad'), false);
  assert.equal(validPreviewToken('adm1.short.' + 'z'.repeat(64)), false);

  const { calls, api } = mockApi((req) => {
    if (req.url.endsWith('/api/mini/designs/o1/preview-token') && req.method === 'POST') {
      return ok({ token: validTok, versionId: 'v1', expiresAt: Math.floor(Date.now() / 1000) + 600 });
    }
    return { statusCode: 404, data: { code: 404, error: 'VERSION_UNAVAILABLE', msg: 'not found' } };
  });
  const admin = createDesignAdmin({ api, token: () => 'mini-session-token' });
  const issued = await admin.previewToken('o1', 'v1');
  assert.equal(issued.token, validTok);
  assert.equal(calls[0].header.Authorization, 'Bearer mini-session-token');
  assert.deepEqual(calls[0].data, { versionId: 'v1' });
  await admin.previewToken('o1', 'v1', ['v1','v2','v3']);
  assert.deepEqual(calls[1].data, { versionId: 'v1', versionIds: ['v1','v2','v3'] });
  await assert.rejects(() => admin.previewToken('o1', '../bad'), { code: 'INVALID_INPUT' });
  admin.close();
});

test('shareCard emits read-only preview path only for live tokens and never targets storefront', () => {
  const future = Math.floor(Date.now() / 1000) + 3600;
  assert.equal(validShareToken(TOKEN), true);
  assert.equal(validShareToken('short'), false);
  assert.equal(previewPath(TOKEN), '/pages/design/preview?s=' + TOKEN);

  const live = shareCard({ title: '云涧三茗', token: TOKEN, share: { status: 'active', expiresAt: future } });
  assert.equal(live.path, '/pages/design/preview?s=' + TOKEN);
  assert.equal(live.imageUrl, SHARE_CARD_IMAGE);
  assert.match(live.title, /云涧三茗/);

  const permanent = shareCard({ title: '云涧三茗', token: TOKEN, share: { status: 'active', isPermanent: true, expiresAt: null } });
  assert.equal(permanent.path, '/pages/design/preview?s=' + TOKEN);
  assert.equal(shareRow({ shareId: 'sp1', versionId: 'v1', status: 'active', isPermanent: true, expiresAt: null }).expiresLabel, '永久有效');
  assert.equal(shareRow({ shareId: 'sp1', versionId: 'v1', status: 'active', isPermanent: true, expiresAt: null }).status, 'active');

  for (const bad of [
    { title: '云涧三茗', token: '', share: { status: 'active', expiresAt: future } },
    { title: '云涧三茗', token: TOKEN, share: { status: 'revoked', expiresAt: future } },
    { title: '云涧三茗', token: TOKEN, share: { status: 'revoked', isPermanent: true, expiresAt: null } },
    { title: '云涧三茗', token: TOKEN, share: { status: 'active', expiresAt: 1 } },
    { title: '云涧三茗', token: 'bad-token', share: { status: 'active', expiresAt: future } },
  ]) {
    const fallback = shareCard(bad);
    assert.equal(fallback.path, '/pages/design/preview?s=invalid');
    assert.equal(fallback.title, '设计分享已失效');
  }
});

test('anonymous share viewer never sends auth, maps gone errors verbatim, and re-resolves on RESOURCE_EXPIRED', async () => {
  for (const [status, code] of [
    [404, 'SHARE_NOT_FOUND'],
    [410, 'SHARE_REVOKED'],
    [410, 'SHARE_EXPIRED'],
    [410, 'SHARE_DISABLED'],
  ]) {
    const err = failureFrom(status, { code: status, error: code, msg: 'ignored server detail' });
    assert.equal(err.code, code);
    assert.equal(isShareGone(err), true);
    assert.equal(designMessage(err), SHARE_MESSAGES[code]);
  }
  const binaryExpired = failureFrom(410, enc({ code: 410, error: 'RESOURCE_EXPIRED', msg: '资源已过期' }));
  assert.equal(binaryExpired.code, 'RESOURCE_EXPIRED');
  assert.equal(isResourceStale(binaryExpired), true);

  const png = makePng(8, 6);
  const digest = sha256(png);
  const future = Math.floor(Date.now() / 1000) + 600;
  let resolveCount = 0;
  let fileCount = 0;
  const { calls, api } = mockApi((req) => {
    assert.equal(req.header.Authorization, undefined);
    assert.equal(req.header['X-SJ-Token'], undefined);
    assert.equal(req.header['X-SJ-Client'], 'miniapp');
    if (req.url.endsWith('/api/mini/design-share/resolve')) {
      resolveCount++;
      const url = `/api/mini/design-share/file/sid1/v1/face_front?until=${future}&sig=sig${resolveCount}`;
      return ok({
        expiresAt: future + 3600,
        manifest: {
          schema: 'studio-v1',
          title: '客户只读稿',
          versionId: 'v1',
          versionNo: 1,
          publishedAt: '2026-12-21T07:31:14Z',
          templateId: 'box-1',
          designRevision: 'rev-1',
          render3d: 'render3d',
          faces: { front: 'face_front' },
          resources: {
            render3d: { mime: 'image/png', bytes: png.byteLength, sha256: digest, width: 8, height: 6, url: `/api/mini/design-share/file/sid1/v1/render3d?until=${future}&sig=sig${resolveCount}`, expiresAt: future },
            face_front: { mime: 'image/png', bytes: png.byteLength, sha256: digest, width: 8, height: 6, url, expiresAt: future },
          },
        },
      });
    }
    fileCount++;
    if (fileCount === 1) {
      return { statusCode: 410, data: enc({ code: 410, error: 'RESOURCE_EXPIRED', msg: '资源已过期，请重新打开设计稿' }) };
    }
    return { statusCode: 200, data: png };
  });

  await assert.rejects(() => createShareViewer('invalid-short', { api }).resolve(), { code: 'SHARE_NOT_FOUND' });
  assert.equal(calls.length, 0);

  const share = createShareViewer(TOKEN, { api });
  const resolved = await share.resolve();
  const fs = mockFs();
  const snap = designSnapshot(share.viewer(resolved), resolved.manifest, fs.api);
  assert.equal(snap.proof.studio, true);
  assert.equal(snap.proof.boards[0].name, '正面');
  const flatPath = await snap.flat(0);
  const renderPath = await snap.render();
  assert.ok(fs.files.has(flatPath));
  assert.ok(fs.files.has(renderPath));
  assert.equal(resolveCount, 2);
  assert.equal(fileCount, 3);
  snap.dispose();
  assert.equal(fs.removed, true);
});

test('studio-v1 face names and legacy schemaVersion 1 3D scene snapshot both work', async () => {
  assert.equal(faceName('front'), '正面');
  assert.equal(faceName('inner2'), '内衬 2');
  assert.equal(faceName('custom_face'), '');

  const png = makePng(4, 4);
  const pngSha = sha256(png);
  const glb = new Uint8Array([103, 108, 84, 70]).buffer;
  const profile = enc({ exposure: 1 });
  const env = new Uint8Array([1, 2, 3, 4]).buffer;
  const payloads = {
    model: glb,
    profile,
    environment: env,
    frontFlat: png,
    backFlat: png,
    frontArt: png,
    frontMask: png,
    backArt: png,
    backMask: png,
  };
  const spec = (id, mime, extra = {}) => ({
    mime,
    bytes: payloads[id].byteLength,
    sha256: sha256(payloads[id]),
    ...extra,
  });
  const legacyManifest = {
    schemaVersion: 1,
    versionId: 'v-legacy',
    versionNo: 2,
    title: '旧单礼盒',
    boxLabel: '喜悦 · 半斤',
    color: { label: '红色', skuKey: '10', hex: '#C11515', indices: [1, 2], overrides: { 1: "#00CC00" } },
    model: { assetId: 15, glb: 'model', closedAt: 'end', defaultPose: 'closed' },
    render: { engine: 'three@0.186.1', renderRevision: 1, profile: 'profile', environment: 'environment', environmentMeta: {} },
    finish: { uvHeightMm: 0.2, uvGlossPct: 50, grainContrast: 0.3, manualStrengthBaked: true, multiplyOpacityBaked: true },
    faceToBoard: { front: 'front', back: 'back' },
    boards: {
      front: { sizeMm: [350, 223], flat: 'frontFlat', art: 'frontArt', mask: 'frontMask', multiply: null },
      back: { sizeMm: [350, 223], flat: 'backFlat', art: 'backArt', mask: 'backMask', multiply: null },
    },
    layout: {
      version: 2,
      surfaces: [
        { id: 'front', board: [350, 223], holes: [], binding: { node: 1, mesh: 1, primitive: 0 } },
        { id: 'back', board: [350, 223], holes: [], binding: { node: 2, mesh: 2, primitive: 0 } },
      ],
      placements: [
        { face: 'front', sheet: 'front', matrix: [1, 0, 0, 1, 0, 0] },
        { face: 'back', sheet: 'back', matrix: [1, 0, 0, 1, 0, 0] },
      ],
    },
    resources: {
      model: spec('model', 'model/gltf-binary'),
      profile: spec('profile', 'application/json'),
      environment: spec('environment', 'application/octet-stream'),
      frontFlat: spec('frontFlat', 'image/png', { width: 4, height: 4 }),
      backFlat: spec('backFlat', 'image/png', { width: 4, height: 4 }),
      frontArt: spec('frontArt', 'image/png', { width: 4, height: 4 }),
      frontMask: spec('frontMask', 'image/png', { width: 4, height: 4 }),
      backArt: spec('backArt', 'image/png', { width: 4, height: 4 }),
      backMask: spec('backMask', 'image/png', { width: 4, height: 4 }),
    },
  };

  const fs = mockFs();
  const viewer = { active: true, download: async (_vid, id) => payloads[id] };
  const snap = designSnapshot(viewer, legacyManifest, fs.api);
  assert.equal(snap.proof.studio, false);
  const flat0 = await snap.flat(0);
  const scene = await snap.scene();
  assert.ok(fs.files.has(flat0));
  assert.ok(fs.files.has(scene.path));
  assert.equal(scene.config.asset_id, 15);
  assert.equal(scene.config.sku_colors['10'], '#C11515');
  assert.equal(scene.config.material_colors['10'][1], '#00CC00');
  assert.ok(scene.config.proof.plates.front.files.frontArt);
  snap.dispose();
});

test('previewMode restricts admin/staff views to one-shot manager navigation and isolates forged links', () => {
  const stack = [{ route: 'pages/design/index' }, { route: 'pages/design/preview' }];
  let navigated = '';
  openManagedPreview({ navigateTo({ url }) { navigated = url; } }, { admin: '1', orderId: 'o1', versionId: 'v1' });
  assert.equal(navigated, '/pages/design/preview?admin=1&orderId=o1&versionId=v1');
  const params = Object.fromEntries(new URL(navigated, 'https://local').searchParams);
  assert.deepEqual(previewEntry(params, stack), { managed: true });
  assert.equal(previewMode(params, true, false), 'admin');
  assert.equal(previewMode(params, false, false), 'share');
  assert.equal(previewMode({ ...params, s: TOKEN }, true, false), 'share');
  assert.equal(previewMode({ staff: '1', orderId: 'o1' }, true, false), 'share');
  assert.equal(previewMode({ staff: '1', orderId: 'o1' }, true, true), 'staff');
});


test('Studio keeps only finished faces, or falls back to the render or missing preview notice', async () => {
  const keys = ['back', 'bagFront', 'front'].flatMap(id => ['art', 'grain', 'uv'].map(pass => id + '-' + pass));
  const calls = [];
  const client = { active:true, download:async (_, id) => { calls.push(id); return makePng(4, 4); } };
  function snapshot(ids, render = true) {
    const faces = Object.fromEntries(ids.map(id => [id, 'face_' + id]));
    const resources = Object.fromEntries([...Object.values(faces), ...(render ? ['render3d'] : [])]
      .map(id => [id, { mime:'image/png', width:4, height:4 }]));
    return designSnapshot(client, { schema:'studio-v1', versionId:'v1', versionNo:1, title:'设计',
      faces, resources, render3d:render ? 'render3d' : null }, mockFs().api);
  }
  for (const ids of [keys, []]) {
    const old = snapshot(ids);
    assert.equal(old.proof.missingFlat, true);
    assert.deepEqual(old.proof.boards, []);
    await old.render();
    old.dispose();
    const empty = snapshot(ids, false);
    assert.equal(empty.proof.missingFlat, true);
    assert.equal(empty.proof.render, null);
    empty.dispose();
  }
  const mixed = snapshot([...keys, 'front-gold', 'back-artwork', 'back', 'bagFront', 'front', 'custom']);
  assert.deepEqual(mixed.proof.boards.map(b => b.name), ['正面', '背面', '提袋', '设计面 4']);
  await mixed.flat(0);
  assert.deepEqual(calls, ['render3d', 'render3d', 'face_front']);
  mixed.dispose();
});

test('flat studio share only downloads full-resolution faces and displays product information', async () => {
  const png = makePng(1200, 800);
  const fs = mockFs();
  const manifest = { schema:'studio-v1', versionId:'v1', versionNo:1, title:'设计',
    productPreview:{ title:'商品', dimensions:[280,205,46], image:'https://img.513sjbz.com/a.jpg', names:{ bagFront:'提袋正面' } },
    faces:{ bagFront:'face_bagFront' }, resources:{ face_bagFront:{ mime:'image/png', width:1200, height:800 } } };
  const snap = designSnapshot({ active:true, download:async (vid,key)=>{
    assert.equal(key,'face_bagFront'); return png;
  } }, manifest, fs.api);
  assert.equal(snap.proof.render,null);
  assert.equal(snap.proof.displayTitle, '设计');
  const named = designSnapshot({ active:true }, { ...manifest, displayTitle:'商品 · 红色 · 6 套' }, fs.api);
  assert.equal(named.proof.displayTitle, '商品 · 红色 · 6 套');
  assert.equal(named.proof.title, '设计');
  named.dispose();
  assert.equal(snap.proof.product.dimensions,'280 × 205 × 46 mm');
  assert.equal(snap.proof.boards[0].name,'提袋正面');
  assert.equal(fs.files.get(await snap.flat(0)),png);
  snap.dispose();
});

test('confirmation is scoped to the pinned share and reflected in the admin list', async () => {
  const { api } = mockApi(req => {
    assert.ok(req.url.endsWith('/api/mini/design-share/confirm'));
    assert.equal(req.method, 'POST');
    assert.equal(req.header.Authorization, undefined);
    assert.deepEqual(req.data, { token:TOKEN, versionId:'v1', termsVersion:'v1' });
    return ok({ versionId:'v1', confirmedAt:123, termsVersion:'v1' });
  });
  const viewer = createShareViewer(TOKEN, { api });
  const result = await viewer.confirm('v1', 'v1');
  assert.equal(shareRow(result).confirmedAt,123);
  viewer.close();
});

test('OSS originals are anonymous, hash-bound and distinct from grid thumbnails', async () => {
  const { designThumbnail } = await import('../src/api/design-api.js');
  const bytes = PNG.sync.write(new PNG({ width: 2, height: 2 }));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const url = 'https://img.513sjbz.com/design_archive/' + 'a'.repeat(32) + '/' + sha256 + '.png';
  const image = { url, sha256, bytes: bytes.length, mime: 'image/png', width: 2, height: 2 };
  const manifest = { versionId: 'v1', schema: 'studio-v1', versionNo: 1, title: '样稿',
    resources: { front: image }, faces: { front: 'front' } };
  const requests = [];
  const api = { request(req) {
    requests.push(req);
    req.success({ statusCode: 200, data: Uint8Array.from(bytes).buffer });
  } };
  for (const client of [createDesignAdmin({ api, token: 'private' }), createShareViewer(TOKEN, { api })]) {
    const viewer = client.viewer({ order: { orderId: 'o1' }, manifest });
    const snapshot = designSnapshot(viewer, manifest);
    assert.equal(await snapshot.flat(0), url);
    snapshot.dispose();
    await viewer.download('v1', 'front', image);
    assert.deepEqual(requests.at(-1).header, {});
    assert.equal(requests.at(-1).url, url);
    image.url = url.replace('.com/', '.com.evil/');
    await assert.rejects(viewer.download('v1', 'front', image));
    image.url = url;
  }
  assert.equal(requests.length, 2);
  assert.equal(designThumbnail(url), url + '?x-oss-process=image/resize,w_800/format,webp');
  assert.equal(designThumbnail('/api/file'), '/api/file');
});

test('batch navigation pins all orders in memory and retrieves each version in card order', async () => {
  const members = [{ orderId:'o1',versionId:'v1' }, { orderId:'o2',versionId:'v2' }];
  const params = { admin:'1', orderId:'o1' };
  let url;
  openManagedPreview({ navigateTo: opts => { url = opts.url; } }, { ...params, members });
  assert.ok(!url.includes('o2'));
  const pages = [{ route:'pages/design/index' }, {}];
  assert.deepEqual(previewEntry(params, pages).members, members);
  assert.equal(previewEntry(params, pages).members, undefined);
  const { api } = mockApi(({ url, data }, n) => {
    const { orderId, versionId } = members[n-1];
    assert.ok(url.endsWith('/'+orderId));
    assert.equal(data.version_id, versionId);
    return ok({ order:{ orderId }, manifest:{ versionId }, styles:[{ name:versionId, items:[{ versionId }] }] });
  });
  const batch = await createDesignAdmin({ api, token:'token' }).batchDetail(members);
  assert.deepEqual(batch.styles.map(s => s.name), ['v1','v2']);
});

test('batch preview places same-style products together without changing the share anchor', async () => {
  const members = [{orderId:'o1', versionId:'v1'}, {orderId:'o2', versionId:'v2'}];
  const { api } = mockApi((_, n) => {
    const { orderId, versionId } = members[n-1];
    return ok({order:{orderId}, manifest:{versionId}, styles:[{
      name:'春茶', items:[{versionId, style_group_name:'春茶'}],
    }]});
  });
  const batch = await createDesignAdmin({ api, token:'token' }).batchDetail(members);
  assert.equal(batch.manifest.versionId, 'v1');
  assert.deepEqual(batch.styles.map(s => s.items.map(i => i.versionId)), [['v1','v2']]);
});

test('signed pouch flat downloads one original without becoming a model face', async () => {
  const fs = mockFs(), calls = [];
  const png = makePng(12, 8);
  const resource = { mime:'image/png', width:12, height:8 };
  const snap = designSnapshot({ active:true, download:async (_, key) => {
    calls.push(key);
    return png;
  } }, { schema:'studio-v1', versionId:'v1', versionNo:1, title:'泡袋',
    pouchFlat:'pouch_flat', faces:{ front:'face_front' },
    resources:{ face_front:resource, pouch_flat:resource } }, fs.api);
  assert.deepEqual(snap.proof.boards.map(b => b.id), ['front']);
  assert.equal(fs.files.get(await snap.pouchFlat()), png);
  assert.deepEqual(calls, ['pouch_flat']);
  await snap.flat(0);
  assert.deepEqual(calls, ['pouch_flat', 'face_front']);
  snap.dispose();
});
