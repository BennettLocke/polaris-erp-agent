import { getAuthToken } from './request.js';
import { call, designError, isDesignPng, signedDownloader, validId } from './design-api.js';

// Design access: main-site miniapp session + server-side role check (docs/mini-design-share.md).
const ADMIN_FILE = /^\/api\/mini\/designs\/file\/[\w-]{1,100}\/[\w-]{1,100}\?[\w=&-]{1,400}$/;
export const validPreviewToken = token => typeof token === 'string' && /^adm1\.[A-Za-z0-9_-]{8,256}\.[0-9a-f]{64}$/.test(token);
export const SHARE_TTL_DAYS = [1, 7, 30];
export const SHARE_STATUS = { active: '分享中', revoked: '已撤销', expired: '已过期', disabled: '已停用' };
export const DESIGN_STATUS_TABS = [{ id: 'all', name: '全部' }, { id: 'published', name: '已发布' }, { id: 'disabled', name: '已停用' }];

const truthy = value => value === true || value === 1 || value === '1' || value === 'true';

/** Show the entry to administrators and designers. The backend re-checks every request. */
export function canManageDesigns(token, user) {
  if (!token || !user || typeof user !== 'object') return false;
  if (user.role === 'customer') return false;
  if (truthy(user.is_admin) || truthy(user.isAdmin)) return true;
  return [user.role, user.role_key, user.roleCode, user.role_code]
    .some(role => ['admin', 'designer'].includes(String(role || '').trim().toLowerCase()));
}

export function listQuery({ keyword = '', status = 'all', page = 1, pageSize = 20 } = {}) {
  return { ...(status && status !== 'all' ? { status } : {}),
    ...(keyword.trim() ? { keyword: keyword.trim().slice(0, 100) } : {}), page, page_size: pageSize };
}

export function formatTime(value) {
  const n = typeof value === 'number' ? value * 1000 : Date.parse(String(value || '').replace(/\.\d+(?=Z|[+-])/, ''));
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
}

/** Display row for one share. Plain tokens are only kept in memory (tokens), never persisted locally. */
export function shareRow(item, { versions = {}, tokens, revealing = false, revealFailed = false, now = Date.now() } = {}) {
  const permanent = Boolean(item.isPermanent || (item.expiresAt === null && item.status !== 'expired'));
  const status = item.status === 'active' && !permanent && item.expiresAt != null && Number(item.expiresAt) * 1000 <= now ? 'expired' : item.status;
  const recoverable = item.recoverable !== undefined ? Boolean(item.recoverable) : Boolean(tokens?.has(item.shareId));
  const expires = permanent ? '' : formatTime(item.expiresAt);
  return {
    shareId: item.shareId,
    coverUrl: item.coverUrl,
    versionId: item.versionId,
    versionIds: Array.isArray(item.versionIds) && item.versionIds.length ? item.versionIds : [item.versionId],
    versionNo: versions[item.versionId] || '',
    ...(item.confirmedAt ? { confirmedAt: item.confirmedAt } : {}),
    status,
    statusText: SHARE_STATUS[status] || '未知',
    isPermanent: permanent,
    expires,
    expiresLabel: permanent ? '永久有效' : (expires ? expires + ' 到期' : ''),
    created: formatTime(item.createdAt),
    revoked: formatTime(item.revokedAt),
    expiresAt: permanent ? null : item.expiresAt,
    recoverable,
    revealing: status === 'active' && Boolean(revealing) && !tokens?.has(item.shareId),
    revealFailed: status === 'active' && Boolean(revealFailed) && !tokens?.has(item.shareId),
    firstClaim: item.firstClaim || { status: 'unclaimed', claimedAt: null, authorizedAt: null, authorizedPartyId: null },
    forwardable: status === 'active' && !!tokens?.has(item.shareId),
  };
}

const defaultApi = () => ({
  request: options => (typeof wx !== 'undefined' && typeof wx['request'] === 'function' ? wx['request'](options) : uni.request(options)),
});

export function createDesignAdmin({ api = defaultApi(), token = getAuthToken } = {}) {
  const tasks = new Set();
  let closed = false;
  function request(options) {
    const credential = typeof token === 'function' ? token() : token;
    if (closed || !credential) return Promise.reject(designError('LOGIN_REQUIRED', 401));
    return call(api, { ...options, tasks, header: { Authorization: 'Bearer ' + credential } });
  }
  const order = id => {
    if (!validId(id)) throw designError('INVALID_INPUT');
    return '/api/mini/designs/' + encodeURIComponent(id);
  };
  const client = {
    get active() { return !closed; },
    close() { closed = true; for (const t of tasks) t?.abort?.(); tasks.clear(); },
    list(params) { return request({ path: '/api/mini/designs', data: listQuery(params) }); },
    async detail({ orderId, versionId }) {
      if (versionId !== undefined && versionId !== '' && !validId(versionId)) throw designError('INVALID_INPUT');
      const data = await request({ path: order(orderId), data: versionId ? { version_id: versionId } : {} });
      if (data?.order?.orderId !== orderId || !validId(data.manifest?.versionId) ||
          (versionId && data.manifest.versionId !== versionId)) throw designError('VERSION_UNAVAILABLE');
      return data;
    },
    async batchDetail(members) {
      const details = await Promise.all(members.map(member => client.detail(member)));
      const grouped = new Map();
      for (const data of details) {
        if (data.styles?.length !== 1) throw designError('VERSION_UNAVAILABLE');
        const style = data.styles[0];
        const key = style.items[0]?.style_group_name || data.manifest.versionId;
        if (!grouped.has(key)) grouped.set(key, { ...style, items: [] });
        grouped.get(key).items.push(...style.items);
      }
      const styles = [...grouped.values()];
      const orders = new Map(details.map(data => [data.manifest.versionId, data.order]));
      const firstOrder = details[0].order;
      const customerName = details[0].customerName || firstOrder?.customer?.name || (typeof firstOrder?.customer === 'string' ? firstOrder.customer : '') || '';
      return {
        order: firstOrder,
        customerName,
        manifest: details[0].manifest, styles,
        viewerFor: item => client.viewer({ order: orders.get(item.versionId), manifest: item }),
      };
    },
    async previewToken(orderId, versionId, versionIds) {
      if (versionId !== undefined && versionId !== '' && !validId(versionId)) throw designError('INVALID_INPUT');
      const body = versionId ? { versionId } : {};
      if (versionIds) body.versionIds = versionIds;
      const data = await request({ path: order(orderId) + '/preview-token', method: 'POST', data: body });
      if (!validPreviewToken(data?.token)) throw designError('RESOURCE_INVALID');
      return data;
    },
    async createShare(orderId, { versionId, ttlSeconds, versionIds, wholeBatch } = {}) {
      const body = {};
      if (versionId) body.versionId = versionId;
      if (ttlSeconds !== undefined) {
        if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 30 * 86400) throw designError('INVALID_INPUT');
        body.ttlSeconds = ttlSeconds;
      }
      if (wholeBatch) body.wholeBatch = true;
      if (versionIds?.length) body.versionIds = versionIds;
      return request({ path: order(orderId) + '/shares', method: 'POST', data: body });
    },
    async listShares(orderId, { page = 1, pageSize = 20, activeOnly = false } = {}) {
      return request({
        path: order(orderId) + '/shares',
        data: { page, page_size: pageSize, ...(activeOnly ? { active_only: 1 } : {}) },
      });
    },
    async revokeShare(orderId, shareId) {
      if (!validId(shareId)) throw designError('INVALID_INPUT');
      return request({ path: order(orderId) + '/shares/' + encodeURIComponent(shareId) + '/revoke', method: 'POST', data: {} });
    },
    async revealShare(orderId, shareId) {
      if (!validId(shareId)) throw designError('INVALID_INPUT');
      return request({ path: order(orderId) + '/shares/' + encodeURIComponent(shareId) + '/reveal', method: 'POST', data: {} });
    },
    /** A snapshot source for one version: downloads renew signatures through the same version's detail. */
    viewer(data) {
      const { orderId } = data.order, versionId = data.manifest.versionId;
      return {
        get active() { return !closed; },
        download: signedDownloader({
          manifest: data.manifest, pattern: ADMIN_FILE,
          get: path => !closed && isDesignPng(path)
            ? call(api, { path, binary: true, tasks })
            : request({ path, binary: true }),
          refresh: async () => (await client.detail({ orderId, versionId })).manifest,
        }),
      };
    },
  };
  return client;
}
