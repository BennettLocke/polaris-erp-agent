import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { buildApiUrl, handleUnauthorized } from './request.js';
import { isDesignPng, SHARE_MESSAGES } from '../utils/design-public.js';

export { designThumbnail, isDesignPng, SHARE_MESSAGES } from '../utils/design-public.js';

// Kept free of design-staff.js, whose test-site base is read at module load.
export function validId(value) { return typeof value === 'string' && /^[\w-]{1,100}$/.test(value); }

export function verifyBytes(data, resource) {
  if (!data || data.byteLength !== resource.bytes || bytesToHex(sha256(new Uint8Array(data))) !== resource.sha256)
    throw designError('INTEGRITY');
}

const MESSAGES = {
  ...SHARE_MESSAGES,
  LOGIN_REQUIRED: '请先登录北极星账号', FORBIDDEN: '仅管理员可查看或分享设计稿',
  VERSION_UNAVAILABLE: '该设计版本已不可用', ORDER_DISABLED: '设计单已停用，不能创建分享',
  INVALID_INPUT: '请检查输入内容', RESOURCE_INVALID: '资源地址已失效，请重新加载',
  RESOURCE_EXPIRED: '资源地址已过期，请重新加载', ASSET_INCOMPLETE: '资源异常，请联系管理员',
  UNAVAILABLE: '服务暂不可用，请联系管理员', NETWORK: '网络连接失败，请重试',
  INTEGRITY: '资源校验失败，请重试', STORAGE: '无法保存临时资源，请检查可用空间',
  LEGACY_TOKEN_UNRECOVERABLE: '该历史分享仅存摘要，无法找回原口令，请另签新分享卡',
  FIRST_CLAIM_REQUIRED: '仅首位外部点开者可一键授权，如需授权请联系设计师重发分享',
  INTERNAL_ACCOUNT_FORBIDDEN: '内部员工账号不能绑定为客户',
  CUSTOMER_BINDING_CONFLICT: '当前微信已绑定其他客户，请联系管理员处理',
  DESIGN_NO_CUSTOMER: '当前设计稿未关联客户，暂不支持一键授权',
  WECHAT_AUTH_FAILED: '微信身份校验失败，请稍后重试',
};
const STATUS_CODES = { 400: 'INVALID_INPUT', 401: 'LOGIN_REQUIRED', 403: 'FORBIDDEN', 404: 'VERSION_UNAVAILABLE',
  409: 'ORDER_DISABLED', 410: 'RESOURCE_EXPIRED', 413: 'ASSET_INCOMPLETE', 422: 'ASSET_INCOMPLETE', 503: 'UNAVAILABLE' };

export function designError(code = 'ASSET_INCOMPLETE', status = 0, msg = '') {
  return Object.assign(new Error(msg || MESSAGES[code] || '设计单读取失败'), { code, status, msg });
}

export const isShareGone = error => Object.hasOwn(SHARE_MESSAGES, error?.code || '');
export const isResourceStale = error => ['RESOURCE_EXPIRED', 'RESOURCE_INVALID'].includes(error?.code);

export function designMessage(error) {
  if (isShareGone(error)) return SHARE_MESSAGES[error.code];
  if (error?.code === 'ASSET_INCOMPLETE' || error?.code === 'UNAVAILABLE') return MESSAGES[error.code];
  return error?.msg || MESSAGES[error?.code] || '设计单读取失败，请重试';
}

const isBuffer = value => Object.prototype.toString.call(value) === '[object ArrayBuffer]';

// Binary error bodies are small JSON objects; only the ASCII error code matters.
function errorBody(data) {
  if (data && typeof data === 'object' && !isBuffer(data)) return data;
  try {
    const bytes = new Uint8Array(data).subarray(0, 512);
    const text = String.fromCharCode(...bytes);
    return { error: /"error"\s*:\s*"([A-Z_]{1,40})"/.exec(text)?.[1] };
  } catch { return {}; }
}

export function failureFrom(statusCode, data) {
  const body = errorBody(data);
  const code = typeof body?.error === 'string' && /^[A-Z_]{1,40}$/.test(body.error) ? body.error
    : STATUS_CODES[statusCode] || 'NETWORK';
  return designError(code, statusCode, typeof body?.msg === 'string' ? body.msg.slice(0, 200) : '');
}

// One JSON or binary call. Credentials are passed per call and never stored in page data.
export function call(api, { path, method = 'GET', data, header = {}, binary = false, tasks }) {
  const direct = binary && isDesignPng(path);
  let task;
  return new Promise((resolve, reject) => {
    task = api.request({
      url: direct ? path : buildApiUrl(path), method, ...(data !== undefined ? { data } : {}), timeout: 30000, redirect: 'manual', enableCache: false,
      responseType: binary ? 'arraybuffer' : 'text', dataType: binary ? 'other' : 'json',
      header: direct ? {} : { 'X-SJ-Client': 'miniapp', ...(binary ? {} : { 'content-type': 'application/json' }), ...header },
      success({ statusCode, data: body }) {
        if (statusCode === 401 && !direct && header.Authorization?.startsWith('Bearer ')) {
          handleUnauthorized(header.Authorization.slice(7), body);
        }
        if (statusCode === 200 && (binary ? isBuffer(body) : body?.code === 0)) {
          resolve(binary ? body : body.data);
        } else reject(failureFrom(statusCode, body));
      },
      fail: () => reject(designError('NETWORK')),
    });
    tasks?.add(task);
  }).finally(() => tasks?.delete(task));
}

function expiring(time) {
  const n = Number(time);
  const ms = Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : NaN;
  return !Number.isFinite(ms) || ms <= Date.now() + 5000;
}

/**
 * Download a resource listed in a signed manifest. On an expired or rejected signature,
 * refresh() fetches the same version again (admin detail or share re-resolve) and retries once.
 */
export function signedDownloader({ get, refresh, pattern, manifest }) {
  let current = manifest;
  let refreshing = null;
  const renew = () => refreshing || (refreshing = Promise.resolve().then(refresh).then(next => {
    current = next;
    return next;
  }).finally(() => { refreshing = null; }));
  return async function download(versionId, id, resource) {
    if (!validId(versionId) || !validId(id) || !Number.isSafeInteger(resource?.bytes) || resource.bytes <= 0 ||
        resource.bytes > 64 * 1024 * 1024 || !/^[0-9a-f]{64}$/.test(resource.sha256)) throw designError('ASSET_INCOMPLETE');
    let entry = current?.resources?.[id] || resource;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) {
        current = await renew();
        entry = current?.resources?.[id];
        if (current?.versionId !== versionId || entry?.sha256 !== resource.sha256 || entry.bytes !== resource.bytes)
          throw designError('VERSION_UNAVAILABLE');
      }
      const direct = isDesignPng(entry.url) && entry.url.endsWith('/' + resource.sha256 + '.png');
      if (!direct && (typeof entry.url !== 'string' || !pattern.test(entry.url))) throw designError('ASSET_INCOMPLETE');
      if (!direct && !attempt && expiring(entry.expiresAt)) continue;
      try {
        const bytes = await get(entry.url);
        verifyBytes(bytes, resource);
        return bytes;
      } catch (error) {
        if (!isResourceStale(error)) throw error;
      }
    }
    throw designError('RESOURCE_EXPIRED');
  };
}
