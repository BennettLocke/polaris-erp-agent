import { isTrustedModelUrl } from './product-model.js';
import { getModelMaterialIndices } from './model-materials.js';

export const MODEL_CACHE_KEY = 'sj-miniapp-model-cache-v1';
const MAX_BYTES = 100 * 1024 * 1024;
const fail = message => { throw new Error(`Invalid GLB: ${message}`); };
const indexIn = (value, array) => Number.isInteger(value) && value >= 0 && value < array.length;
const arrayBufferByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get;

function bytesOf(data) {
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  try {
    // FS bridge buffers can come from another realm. The native getter validates
    // their internal brand; Uint8Array then views the same bytes without a copy.
    arrayBufferByteLength.call(data);
    return new Uint8Array(data);
  } catch (_) { /* Reject non-buffers, including forged toStringTag values. */ }
  return fail('expected binary file');
}

function decodeUtf8(bytes) {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  // No DOM, Buffer, or TextDecoder dependency in the WeChat runtime.
  const chunks = [];
  let units = [];
  for (let i = 0; i < bytes.length;) {
    const first = bytes[i++];
    let code = first;
    let continuation = 0;
    if (first >= 0xc2 && first <= 0xdf) { code &= 31; continuation = 1; }
    else if (first >= 0xe0 && first <= 0xef) { code &= 15; continuation = 2; }
    else if (first >= 0xf0 && first <= 0xf4) { code &= 7; continuation = 3; }
    else if (first >= 0x80) fail('UTF-8');
    const count = continuation;
    while (continuation--) {
      const next = bytes[i++];
      if (next === undefined || (next & 0xc0) !== 0x80) fail('UTF-8');
      code = (code << 6) | (next & 63);
    }
    if ((count && code < [0, 0x80, 0x800, 0x10000][count]) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) fail('UTF-8');
    if (code > 0xffff) { code -= 0x10000; units.push(0xd800 + (code >> 10), 0xdc00 + (code & 1023)); }
    else units.push(code);
    if (units.length >= 4096) { chunks.push(String.fromCharCode(...units)); units = []; }
  }
  chunks.push(String.fromCharCode(...units));
  return chunks.join('');
}

function parseBinary(data) {
  const bytes = bytesOf(data);
  if (bytes.byteLength < 20 || bytes.byteLength > MAX_BYTES) fail('file size');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.length) fail('header/version/length');
  let json;
  let binary = new Uint8Array();
  let hasBin = false;
  for (let offset = 12, chunk = 0; offset < bytes.length; chunk++) {
    if (offset + 8 > bytes.length) fail('chunk header');
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    offset += 8;
    if (length % 4 || offset + length > bytes.length) fail('chunk length');
    if (chunk === 0 && type !== 0x4e4f534a) fail('JSON must be first');
    if (type === 0x4e4f534a) {
      if (chunk !== 0 || length > 16 * 1024 * 1024) fail('JSON chunk');
      json = JSON.parse(decodeUtf8(bytes.subarray(offset, offset + length)));
    } else if (type === 0x004e4942) {
      if (hasBin || chunk !== 1) fail('BIN chunk');
      binary = bytes.subarray(offset, offset + length);
      hasBin = true;
    }
    offset += length;
  }
  if (!json || typeof json !== 'object' || Array.isArray(json) || json.asset?.version !== '2.0') fail('asset version');
  for (const key of ['buffers', 'bufferViews', 'images', 'materials', 'animations']) {
    if (json[key] !== undefined && !Array.isArray(json[key])) fail(`${key} array`);
  }
  const buffers = json.buffers || [];
  if (buffers.length > 1 || buffers.some(b => !b || b.uri !== undefined || !Number.isSafeInteger(b.byteLength) || b.byteLength < 0 || b.byteLength > binary.length || binary.length - b.byteLength > 3)) fail('non-embedded or incomplete buffer');
  if (binary.length && !buffers.length) fail('unreferenced binary');
  const bufferViews = json.bufferViews || [];
  for (const b of bufferViews) {
    if (!b || b.buffer !== 0 || !buffers.length || !Number.isSafeInteger(b.byteLength) || b.byteLength <= 0 || !Number.isSafeInteger(b.byteOffset ?? 0) || (b.byteOffset || 0) < 0 || (b.byteOffset || 0) + b.byteLength > buffers[0].byteLength) fail('bufferView range');
    if (b.byteStride !== undefined && (!Number.isInteger(b.byteStride) || b.byteStride < 4 || b.byteStride > 252 || b.byteStride % 4)) fail('byteStride');
  }
  const stack = [json];
  while (stack.length) {
    const value = stack.pop();
    if (!value || typeof value !== 'object') continue;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'uri' && (typeof child !== 'string' || !/^data:(?:image\/(?:png|jpeg|webp)|application\/octet-stream);base64,(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(child))) fail('external resource');
      if (child && typeof child === 'object') stack.push(child);
    }
  }
  for (const image of json.images || []) {
    if (!image || (image.uri === undefined && (!indexIn(image.bufferView, bufferViews) || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType)))) fail('image bufferView');
  }
  return json;
}

// Compatibility name: validate the container, leaving all scene parsing to GLTFLoader.
export function parseGlbMetadata(data) {
  const json = parseBinary(data);
  return { asset: { ...json.asset }, materialCount: (json.materials || []).length, clipCount: (json.animations || []).length };
}

let sceneLease = null;

export function acquireModelScene(owner, onRevoke) {
  const previous = sceneLease;
  const lease = { owner, onRevoke };
  sceneLease = lease;
  if (previous) {
    try { previous.onRevoke?.(); } catch (_) { /* A teardown failure must not retain the old lease. */ }
  }
  return () => { if (sceneLease === lease) sceneLease = null; };
}

export function createModelResourceManager(adapter, { maxFiles = 2, maxBytes = MAX_BYTES } = {}) {
  maxFiles = Math.max(1, Math.min(2, Math.floor(maxFiles) || 2));
  maxBytes = Math.max(1, Math.min(MAX_BYTES, Number(maxBytes) || MAX_BYTES));
  const inflight = new Map();
  const invalidations = new Map();
  let entries = [];
  let clock = 0;
  let initialization;
  let queue = Promise.resolve();
  const serialize = fn => { const result = queue.then(fn); queue = result.catch(() => {}); return result; };
  const remove = async path => { if (path) try { await adapter.removeFile(path); } catch (_) { /* Missing files are already evicted. */ } };
  const persist = async () => adapter.setStorage(MODEL_CACHE_KEY, { version: 1, entries: entries.map(e => ({ ...e })) });
  const touch = entry => { entry.lastUsed = ++clock; };
  async function evict(entry) { entries = entries.filter(e => e !== entry); await remove(entry.path); }
  async function trim(extraBytes = 0, extraFiles = 0) {
    while (entries.length && (entries.length + extraFiles > maxFiles || entries.reduce((sum, e) => sum + e.byteSize, 0) + extraBytes > maxBytes)) {
      await evict(entries.reduce((oldest, e) => e.lastUsed < oldest.lastUsed ? e : oldest));
    }
  }
  function initialize() {
    if (!initialization) initialization = serialize(async () => {
      let stored;
      try { stored = await adapter.getStorage(MODEL_CACHE_KEY); } catch (_) { /* Empty cache. */ }
      for (const entry of stored?.version === 1 && Array.isArray(stored.entries) ? stored.entries : []) {
        if (!entry || typeof entry.key !== 'string' || typeof entry.path !== 'string' || !entry.path || entries.some(e => e.key === entry.key || e.path === entry.path)) continue;
        try {
          const bytes = bytesOf(await adapter.readFile(entry.path));
          if (bytes.byteLength > maxBytes) { await remove(entry.path); continue; }
          const lastUsed = Number.isFinite(entry.lastUsed) ? entry.lastUsed : 0;
          entries.push({ key: entry.key, path: entry.path, byteSize: bytes.byteLength, lastUsed });
          clock = Math.max(clock, lastUsed);
        } catch (_) { await remove(entry.path); }
      }
      await trim();
      await persist();
    }).catch(error => { initialization = null; throw error; });
    return initialization;
  }
  function resourceKey(model) {
    if (!model || !['number', 'string'].includes(typeof model.id) || !/^\d+$/.test(String(model.id)) || !Number.isSafeInteger(Number(model.id)) || Number(model.id) <= 0 || !isTrustedModelUrl(model.url)) return null;
    return `${Number(model.id)}:${model.url}`;
  }
  function invalidateModelResource(model) {
    const key = resourceKey(model);
    if (!key) return Promise.reject(new Error('Invalid model resource'));
    if (invalidations.has(key)) return invalidations.get(key);
    const pending = inflight.get(key);
    const invalidation = (async () => {
      await initialize();
      // Drain a download or cache touch before eviction so it cannot restore the entry.
      if (pending) await pending.promise.catch(() => {});
      await serialize(async () => {
        const entry = entries.find(e => e.key === key);
        if (entry) await evict(entry);
        await persist();
      });
    })().finally(() => { if (invalidations.get(key) === invalidation) invalidations.delete(key); });
    invalidations.set(key, invalidation);
    return invalidation;
  }
  function getModelResource(model, { onProgress } = {}) {
    const key = resourceKey(model);
    if (!key) return Promise.reject(new Error('Invalid model resource'));
    const invalidation = invalidations.get(key);
    if (invalidation) return invalidation.then(() => getModelResource(model, { onProgress }));
    const withColors = value => {
      const config = model.config;
      const valid = [1, 2].includes(config?.version) && Number(config.asset_id) === Number(model.id) && getModelMaterialIndices(config).length > 0;
      const colors = valid && Array.isArray(model.colors) ? model.colors.filter(c => c && /^\d+$/.test(c.skuKey) && /^#[\da-f]{6}$/i.test(c.hex) && config.sku_colors?.[c.skuKey] === c.hex).map(c => ({ skuKey: String(c.skuKey), label: String(c.label || c.skuKey), hex: c.hex })) : [];
      return { ...value, metadata: { ...value.metadata, colors } };
    };
    let request = inflight.get(key);
    if (request) {
      if (typeof onProgress === 'function') request.listeners.add(onProgress);
      return request.promise.then(withColors);
    }
    request = { listeners: new Set(typeof onProgress === 'function' ? [onProgress] : []) };
    inflight.set(key, request);
    const progress = event => {
      const written = event?.totalBytesWritten;
      const total = event?.totalBytesExpectedToWrite;
      if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(written) || written < 0) return;
      const value = { totalBytesWritten: written, totalBytesExpectedToWrite: total, progress: Math.min(100, written / total * 100) };
      for (const listener of request.listeners) try { listener({ ...value }); } catch (_) { /* Observers cannot break the download. */ }
    };
    request.promise = (async () => {
      await initialize();
      const cached = await serialize(async () => {
        const entry = entries.find(e => e.key === key);
        if (!entry) return null;
        try {
          const data = await adapter.readFile(entry.path);
          const metadata = parseGlbMetadata(data);
          if (bytesOf(data).length > maxBytes) throw new Error('Cache size');
          entry.byteSize = bytesOf(data).length;
          touch(entry);
          await trim();
          await persist();
          return { path: entry.path, metadata };
        } catch (_) { await evict(entry); await persist(); return null; }
      });
      if (cached) return cached;
      let temporary;
      let saved;
      try {
        const downloaded = await adapter.download(model.url, { onProgress: progress });
        temporary = downloaded.path || downloaded.tempFilePath;
        if (!temporary || downloaded.statusCode !== 200) throw new Error('Model download failed');
        const data = await adapter.readFile(temporary);
        const byteSize = bytesOf(data).byteLength;
        if (byteSize > maxBytes) throw new Error('Model exceeds cache size budget');
        const metadata = parseGlbMetadata(data);
        await serialize(async () => {
          await trim(byteSize, 1);
          await persist();
          saved = await adapter.saveFile(temporary);
          if (!saved) throw new Error('Could not persist model file');
          const entry = { key, path: saved, byteSize, lastUsed: 0 };
          touch(entry); entries.push(entry);
          try { await persist(); } catch (error) { await evict(entry); throw error; }
        });
        return { path: saved, metadata };
      } catch (error) {
        if (!temporary) temporary = error?.tempFilePath || error?.path;
        if (saved) await remove(saved);
        throw error;
      } finally {
        if (temporary && temporary !== saved) await remove(temporary);
      }
    })().finally(() => { if (inflight.get(key) === request) inflight.delete(key); });
    return request.promise.then(withColors);
  }
  return { getModelResource, invalidateModelResource };
}

export function createWxModelResourceAdapter(api) {
  const fs = api.getFileSystemManager();
  const call = (target, method, options) => new Promise((resolve, reject) => target[method]({ ...options, success: resolve, fail: reject }));
  return {
    download: (url, { onProgress }) => new Promise((resolve, reject) => {
      const task = api.downloadFile({ url, timeout: 120000, success: result => resolve({ path: result.tempFilePath, statusCode: result.statusCode }), fail: reject });
      task?.onProgressUpdate?.(onProgress);
    }),
    readFile: path => call(fs, 'readFile', { filePath: path }).then(result => result.data),
    saveFile: path => call(fs, 'saveFile', { tempFilePath: path }).then(result => result.savedFilePath),
    removeFile: path => call(fs, 'unlink', { filePath: path }),
    getStorage: key => api.getStorageSync(key),
    setStorage: (key, value) => api.setStorageSync(key, value),
  };
}

let productionManager;
function getProductionManager() {
  if (!productionManager) {
    const api = typeof wx !== 'undefined' ? wx : typeof uni !== 'undefined' ? uni : null;
    if (!api?.downloadFile || !api?.getFileSystemManager) return null;
    productionManager = createModelResourceManager(createWxModelResourceAdapter(api));
  }
  return productionManager;
}

export function getModelResource(model, options) {
  const manager = getProductionManager();
  return manager ? manager.getModelResource(model, options) : Promise.reject(new Error('Model files are unavailable in this runtime'));
}

export function invalidateModelResource(model) {
  const manager = getProductionManager();
  return manager ? manager.invalidateModelResource(model) : Promise.reject(new Error('Model files are unavailable in this runtime'));
}
