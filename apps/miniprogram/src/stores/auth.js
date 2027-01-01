import { reactive } from 'vue';
import {
  clearAuthToken,
  bindPhone as apiBindPhone,
  extractAuthToken,
  extractAuthUser,
  getCurrentUser,
  login as apiLogin,
  logout as apiLogout,
  register as apiRegister,
  saveAuthToken,
  updateProfile,
  wechatQuickLogin,
} from '../api/auth';
import { getAuthToken, onTokenChange } from '../api/request';

const state = reactive({
  token: getAuthToken(),
  user: null,
  loading: false,
  ready: false,
});

export function syncAuthState() {
  const token = getAuthToken();
  if (state.token !== token) {
    state.token = token;
    state.user = null;
    state.ready = !token;
  }
  return state;
}

onTokenChange(syncAuthState);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function looksLikeAuthUser(value) {
  if (!isPlainObject(value)) return false;
  return [
    'id',
    'user_id',
    'username',
    'display_name',
    'nickname',
    'mobile',
    'phone',
    'role',
    'role_key',
  ].some((key) => Object.prototype.hasOwnProperty.call(value, key));
}

export function getAuthState() {
  return syncAuthState();
}

export function isLoggedIn() {
  return Boolean(syncAuthState().token);
}

export function setAuthSession(data = {}) {
  const token = extractAuthToken(data);
  const user = extractAuthUser(data);
  if (token) {
    saveAuthToken(token);
    state.token = token;
  }
  if (user) state.user = user;
  state.ready = true;
  return state;
}

export function clearAuthSession() {
  clearAuthToken();
  state.token = '';
  state.user = null;
  state.ready = true;
}

export async function login(payload = {}) {
  state.loading = true;
  try {
    const result = await apiLogin(payload);
    return setAuthSession(result);
  } finally {
    state.loading = false;
  }
}

export async function register(payload = {}) {
  state.loading = true;
  try {
    const result = await apiRegister(payload);
    return setAuthSession(result);
  } finally {
    state.loading = false;
  }
}

export async function loginWithWechat(payload = {}) {
  state.loading = true;
  try {
    const result = await wechatQuickLogin(payload);
    return setAuthSession(result);
  } finally {
    state.loading = false;
  }
}

export async function refreshCurrentUser(params = {}) {
  state.loading = true;
  try {
    const token = getAuthToken();
    const result = await getCurrentUser(params);
    if (!token || token !== syncAuthState().token) return state;
    const user = extractAuthUser(result) || result.user || result;
    state.user = user || null;
    state.token = getAuthToken();
    state.ready = true;
    return state;
  } finally {
    state.loading = false;
  }
}

export async function updateCurrentUserProfile(payload = {}) {
  state.loading = true;
  try {
    const token = getAuthToken();
    const result = await updateProfile(payload);
    if (!token || token !== syncAuthState().token) return state;
    const user = extractAuthUser(result) || (looksLikeAuthUser(result) ? result : null);
    state.user = {
      ...(state.user || {}),
      ...(user || {}),
      ...payload,
    };
    state.token = getAuthToken();
    state.ready = true;
    return state;
  } finally {
    state.loading = false;
  }
}

export async function bindCurrentUserPhone(payload = {}) {
  state.loading = true;
  try {
    const token = getAuthToken();
    const result = await apiBindPhone(payload);
    if (!token || token !== syncAuthState().token) return state;
    const user = extractAuthUser(result) || (looksLikeAuthUser(result) ? result : null);
    state.user = {
      ...(state.user || {}),
      ...(user || {}),
    };
    state.token = getAuthToken();
    state.ready = true;
    return state;
  } finally {
    state.loading = false;
  }
}

export async function logout() {
  await apiLogout();
}
