import { call, designError, isDesignPng, signedDownloader } from './design-api.js';
import { buildShareOptions } from '../utils/share.js';

// Anonymous preview and explicit confirmation access to one pinned version. Never sends the viewer's own session.
const SHARE_FILE = /^\/api\/mini\/design-share\/file\/[\w-]{1,100}\/[\w-]{1,100}\/[\w-]{1,100}\?[\w=&-]{1,400}$/;
export const validShareToken = token => typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);

export function previewPath(token) {
  return '/pages/design/preview?s=' + encodeURIComponent(token);
}

export const SHARE_CARD_IMAGE = '/static/images/product-placeholder.png';

/** onShareAppMessage payload: only an active, unexpired share with its one-time token opens the read-only page. */
export function shareCard({ title, token, share, now = Date.now() }) {
  const live = validShareToken(token) && share?.status === 'active' && Number(share.expiresAt) * 1000 > now;
  if (!live) return { title: '设计分享已失效', path: previewPath('invalid'), imageUrl: SHARE_CARD_IMAGE };
  return buildShareOptions({ title: String(title || '礼盒设计').slice(0, 40) + ' · 礼盒设计预览',
    path: previewPath(token), imageUrl: SHARE_CARD_IMAGE });
}

const defaultApi = () => ({
  request: options => (typeof wx !== 'undefined' && typeof wx['request'] === 'function' ? wx['request'](options) : uni.request(options)),
});

export function createShareViewer(token, { api = defaultApi() } = {}) {
  const tasks = new Set();
  let closed = false;
  const request = options => closed ? Promise.reject(designError('SHARE_NOT_FOUND', 404))
    : call(api, { ...options, tasks });
  async function resolve() {
    if (!validShareToken(token)) throw designError('SHARE_NOT_FOUND', 404);
    const data = await request({ path: '/api/mini/design-share/resolve', method: 'POST', data: { token } });
    if (!data?.manifest?.versionId || !data.manifest.resources) throw designError('ASSET_INCOMPLETE');
    return data;
  }
  return {
    get active() { return !closed; },
    close() { closed = true; for (const t of tasks) t?.abort?.(); tasks.clear(); },
    resolve,
    confirm(versionId, termsVersion) {
      if (!validShareToken(token)) throw designError('SHARE_NOT_FOUND', 404);
      return request({ path: '/api/mini/design-share/confirm', method: 'POST', data: { token, versionId, termsVersion } });
    },
    viewer(data) {
      return {
        get active() { return !closed; },
        download: signedDownloader({
          manifest: data.manifest, pattern: SHARE_FILE,
          get: path => !closed && isDesignPng(path)
            ? call(api, { path, binary: true, tasks })
            : request({ path, binary: true }),
          // A revoked or expired share surfaces here as SHARE_* and ends the preview.
          refresh: async () => {
            const next = await resolve();
            return next.styles?.flatMap(s => s.items).find(m => m.versionId === data.manifest.versionId) || next.manifest;
          },
        }),
      };
    },
  };
}
