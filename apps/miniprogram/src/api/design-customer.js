import { getAuthToken } from './request.js';
import { call, designError, isDesignPng, signedDownloader, validId } from './design-api.js';
import { validPreviewToken } from './design-admin.js';

const CUSTOMER_FILE = /^\/api\/mini\/customer\/designs\/file\/[\w-]{1,100}\/[\w-]{1,100}\/[\w-]{1,100}\?[\w=&-]{1,400}$/;

function linkedPartyId(user) {
  if (!user || typeof user !== 'object') return 0;
  const value = Number(user.linked_party_id ?? user.linkedPartyId);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** Show customer read-only design history only for logged-in bound customers. Server re-checks every request. */
export function canViewCustomerDesigns(token, user) {
  if (!token || !user || typeof user !== 'object') return false;
  const role = String(user.role || user.role_code || '').trim().toLowerCase();
  if (role !== 'customer') return false;
  return linkedPartyId(user) > 0;
}

const defaultApi = () => ({
  request: options => (typeof wx !== 'undefined' && typeof wx['request'] === 'function' ? wx['request'](options) : uni.request(options)),
});

export function createCustomerDesigns({ api = defaultApi(), token = getAuthToken } = {}) {
  const tasks = new Set();
  let closed = false;
  function request(options) {
    const credential = typeof token === 'function' ? token() : token;
    if (closed || !credential) return Promise.reject(designError('LOGIN_REQUIRED', 401));
    return call(api, { ...options, tasks, header: { Authorization: 'Bearer ' + credential } });
  }
  const order = id => {
    if (!validId(id)) throw designError('INVALID_INPUT');
    return '/api/mini/customer/designs/' + encodeURIComponent(id);
  };
  const client = {
    get active() { return !closed; },
    close() { closed = true; for (const t of tasks) t?.abort?.(); tasks.clear(); },
    list({ keyword = '', page = 1, pageSize = 20 } = {}) {
      const data = { page, page_size: pageSize };
      if (String(keyword || '').trim()) data.keyword = String(keyword).trim().slice(0, 100);
      return request({ path: '/api/mini/customer/designs', data });
    },
    async detail({ orderId, versionId } = {}) {
      if (versionId !== undefined && versionId !== '' && !validId(versionId)) throw designError('INVALID_INPUT');
      const data = await request({ path: order(orderId), data: versionId ? { version_id: versionId } : {} });
      if (data?.order?.orderId !== orderId || !validId(data.manifest?.versionId) ||
          (versionId && data.manifest.versionId !== versionId)) throw designError('VERSION_UNAVAILABLE');
      return data;
    },
    async previewToken(orderId, versionId) {
      if (versionId !== undefined && versionId !== '' && !validId(versionId)) throw designError('INVALID_INPUT');
      const data = await request({ path: order(orderId) + '/preview-token', method: 'POST', data: versionId ? { versionId } : {} });
      if (!validPreviewToken(data?.token)) throw designError('RESOURCE_INVALID');
      return data;
    },
    async forwardShare(orderId, versionId) {
      if (versionId !== undefined && versionId !== '' && !validId(versionId)) throw designError('INVALID_INPUT');
      return request({
        path: order(orderId) + '/forward-share',
        method: 'POST',
        data: versionId ? { versionId } : {},
      });
    },
    viewer(data) {
      const { orderId } = data.order;
      const versionId = data.manifest.versionId;
      return {
        get active() { return !closed; },
        download: signedDownloader({
          manifest: data.manifest,
          pattern: CUSTOMER_FILE,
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
