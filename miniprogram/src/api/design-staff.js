import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';

const base = typeof __DESIGN_TEST_BASE__ === 'string' ? __DESIGN_TEST_BASE__ : '';
export function staffBuild() {
  if (!base) return false;
  try { return ['develop','trial'].includes(wx.getAccountInfoSync().miniProgram.envVersion); }
  catch { return false; }
}

const messages = {
  LOGIN_REQUIRED:'测试令牌无效或已过期', FORBIDDEN:'没有员工读取权限', VERSION_UNAVAILABLE:'该设计版本已不可用',
  RESOURCE_EXPIRED:'资源链接已过期，请重试', ASSET_INCOMPLETE:'设计资源不完整', INVALID_INPUT:'请检查查询条件',
  VERSION_CONFLICT:'资源版本不一致，请重新打开', NETWORK:'测试站连接失败，请重试', INTEGRITY:'资源校验失败，请重试',
  DEVICE:'请使用新版微信手机端或开发者工具', STORAGE:'无法保存临时资源，请检查可用空间',
};
export const staffMessage = error => messages[error?.code] || '设计单读取失败，请重试';
export function failure(code = 'ASSET_INCOMPLETE') {
  return Object.assign(new Error(messages[code] || '设计单读取失败'), { code });
}
const statuses = { 401:'LOGIN_REQUIRED', 403:'FORBIDDEN', 404:'VERSION_UNAVAILABLE', 410:'RESOURCE_EXPIRED',
  400:'INVALID_INPUT', 409:'VERSION_CONFLICT', 422:'ASSET_INCOMPLETE' };
export function validId(value) { return typeof value === 'string' && /^[\w-]{1,100}$/.test(value); }

// The test site returns UTC with microseconds. Normalize for older JSCore.
export function staffPublishedTime(value) {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value)) return '';
  const ms = Date.parse(value.replace(/\.\d+(?=Z|[+-])/, ''));
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
}

function fileUrl(url) {
  // Reject network paths, escaped separators and dot segments before attaching credentials.
  if (!base || typeof url !== 'string' || !/^\/design-test\/[\w./~-]+\?[^\s\\#]+$/.test(url) ||
      url.split('?')[0].split('/').slice(2).some(s => !s || s === '.' || s === '..')) throw failure();
  return base + url.slice('/design-test/'.length);
}

function expires(time) {
  const n = Number(time);
  const ms = Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : Date.parse(time);
  if (!Number.isFinite(ms)) throw failure();
  return ms <= Date.now() + 5000;
}

export function verifyBytes(data, resource) {
  if (!data || data.byteLength !== resource.bytes || bytesToHex(sha256(new Uint8Array(data))) !== resource.sha256)
    throw failure('INTEGRITY');
}

let current = null;
export const staffSession = () => current;
export function connectStaff(token, api = wx) {
  if (!staffBuild()) throw failure('FORBIDDEN');
  const { platform, SDKVersion } = api.getSystemInfoSync();
  const [major, minor, patch] = (SDKVersion || '').split('.').map(Number);
  if (!['ios','android','devtools'].includes(platform) ||
      !(major > 3 || major === 3 && (minor > 2 || minor === 2 && patch >= 2))) throw failure('DEVICE');
  token = token.trim();
  if (!/^[!-~]{1,2048}$/.test(token)) throw failure('LOGIN_REQUIRED');
  current?.close();
  const tasks = new Set();
  function close() {
    token = '';
    if (current === client) current = null;
    for (const t of tasks) t?.abort?.();
    tasks.clear();
  }
  async function request(method, url, data) {
    if (!token) throw failure('LOGIN_REQUIRED');
    const binary = method === 'GET';
    let task;
    const result = await new Promise((resolve, reject) => {
      task = api.request({ url, method, data, timeout: 30000, redirect: 'manual', enableCache:false,
        responseType: binary ? 'arraybuffer' : 'text', dataType: binary ? 'other' : 'json',
        header: { 'X-SJ-Client':'miniapp', 'X-SJ-Token':token, ...(binary ? {} : {'content-type':'application/json'}) },
        success:resolve, fail:() => reject(failure('NETWORK')) });
      tasks.add(task);
    }).finally(() => tasks.delete(task));
    if (!token) throw failure('LOGIN_REQUIRED');
    const { statusCode, data: body } = result;
    if (statusCode !== 200 || (!binary && body?.code !== 0)) {
      const code = statuses[statusCode] || (Object.hasOwn(messages, body?.code) ? body.code : 'NETWORK');
      if (code === 'LOGIN_REQUIRED' || code === 'FORBIDDEN') close();
      throw failure(code);
    }
    return binary ? body : body.data;
  }
  const post = (name, data) => request('POST', base + 'api/mini/design/' + name, data);
  const client = {
    close,
    get active() { return !!token; },
    list({ keyword = '', page = 1, pageSize = 12, status = 'all', designer } = {}) {
      return post('list', { keyword, status, page, pageSize, ...(designer ? { designer } : {}) });
    },
    async detail({ orderId, versionId }) {
      if (!validId(orderId) || (versionId !== undefined && !validId(versionId))) throw failure('INVALID_INPUT');
      const data = await post('detail', { orderId, ...(versionId ? { versionId } : {}) });
      if (data?.order?.orderId !== orderId || !validId(data.manifest?.versionId) ||
          data.manifest.versionId !== (versionId ?? data.order.versionId)) throw failure('VERSION_CONFLICT');
      return data;
    },
    async download(versionId, id, resource) {
      if (!validId(versionId) || !validId(id) || !Number.isSafeInteger(resource?.bytes) ||
          resource.bytes <= 0 || resource.bytes > 32 * 1024 * 1024 || !/^[0-9a-f]{64}$/.test(resource.sha256)) throw failure();
      let entry = resource;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt) {
          const data = await post('resources', { versionId, resourceIds:[id] });
          entry = data?.resources?.[id];
          if (data?.versionId !== versionId || entry?.sha256 !== resource.sha256 || entry.bytes !== resource.bytes)
            throw failure('VERSION_CONFLICT');
        }
        const url = fileUrl(entry.url);
        if (expires(entry.expiresAt)) continue;
        try {
          const bytes = await request('GET', url);
          verifyBytes(bytes, resource);
          return bytes;
        } catch (error) {
          if (error.code !== 'RESOURCE_EXPIRED') throw error;
        }
      }
      throw failure('RESOURCE_EXPIRED');
    },
  };
  current = client;
  return client;
}
