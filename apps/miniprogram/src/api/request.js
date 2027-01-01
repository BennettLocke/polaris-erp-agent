import { API_BASE_URL, TOKEN_STORAGE_KEY } from '../config.js';

export function buildApiUrl(path) {
  if (/^https?:\/\//.test(path)) return path;
  const cleanPath = String(path || '').replace(/^\/?/, '/');
  return `${API_BASE_URL}${cleanPath}`;
}

export function getAuthToken() {
  try {
    return uni.getStorageSync(TOKEN_STORAGE_KEY) || '';
  } catch (error) {
    return '';
  }
}

let syncSession;
let checking;
let lastProbeAt = 0;
let lastProbeToken = '';

export function onTokenChange(sync) {
  syncSession = sync;
}

export function writeToken(token) {
  if (token) uni.setStorageSync(TOKEN_STORAGE_KEY, token);
  else uni.removeStorageSync(TOKEN_STORAGE_KEY);
  syncSession?.();
}

export function handleUnauthorized(token, body, isProbe = false) {
  if (!token || token !== getAuthToken()) return;
  if (body?.error === 'SESSION_INVALID') {
    writeToken('');
  } else if (!isProbe && body?.error !== 'INVALID_PASSWORD' && checking !== token) {
    const now = Date.now();
    if (lastProbeToken === token && now - lastProbeAt < 1000) return;
    lastProbeAt = now;
    lastProbeToken = token;
    checking = token;
    request('/api/auth/me', { token, isProbe: true }).catch(() => {}).finally(() => {
      if (checking === token) checking = '';
    });
  }
}

export function request(path, options = {}) {
  const url = buildApiUrl(path);
  const token = options.auth === false ? '' : options.token || getAuthToken();
  const header = {
    'X-SJ-Client': 'miniapp',
    ...(token ? { 'X-SJ-Token': token } : {}),
    ...(options.header || {}),
  };
  const credential = /^Bearer /i.test(header.Authorization)
    ? header.Authorization.slice(7).trim()
    : header['X-SJ-Token'];
  return new Promise((resolve, reject) => {
    uni.request({
      url,
      method: options.method || 'GET',
      data: options.data || {},
      header,
      success(res) {
        const body = res.data || {};
        if (res.statusCode >= 200 && res.statusCode < 300 && body.code === 0) {
          resolve(body.data);
          return;
        }
        if (res.statusCode === 401) handleUnauthorized(credential, body, options.isProbe);
        reject({
          statusCode: res.statusCode,
          code: body.code,
          msg: body.msg || '请求失败',
          data: body,
        });
      },
      fail(error) {
        reject({ msg: error.errMsg || '网络连接失败', error });
      },
    });
  });
}
