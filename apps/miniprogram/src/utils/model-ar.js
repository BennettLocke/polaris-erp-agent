import { supportsForcedArProbe } from './model-ar-diagnostic.js';

let handoff = null;

export function productArMode(api) {
  if (typeof api?.isVKSupport !== 'function' || typeof api?.createVKSession !== 'function') return '';
  try {
    const supported = api.isVKSupport('v2');
    if (supported === true) return 'standard';
    if (supported === false && supportsForcedArProbe(api)) return 'compatible';
  } catch (_) { /* A failed capability query is not permission to force a session. */ }
  return '';
}

export function supportsMetricAr(api) {
  try {
    return typeof api?.isVKSupport === 'function' && typeof api?.createVKSession === 'function'
      && api.isVKSupport('v2') === true;
  } catch (_) { return false; }
}

export function normalizeArId(value) {
  if (!['string', 'number'].includes(typeof value) || !/^\d+$/.test(String(value).trim())) return '';
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? String(id) : '';
}

function stage(direction, value) {
  handoff = null;
  const productId = normalizeArId(value?.productId);
  const modelId = normalizeArId(value?.modelId);
  if (!productId || !modelId) return false;
  handoff = {
    direction, expiresAt: Date.now() + (direction === 'entry' ? 60000 : 300000),
    state: { productId, modelId, skuKey: normalizeArId(value.skuKey),
      openness: Number.isFinite(value.openness) ? Math.max(0, Math.min(1, value.openness)) : 0,
      ...(direction === 'entry' ? { enteredFromDetail: true } : {}) },
  };
  return true;
}

function consume(direction, productId, modelId) {
  const pending = handoff;
  handoff = null;
  if (!pending || pending.direction !== direction || Date.now() > pending.expiresAt
    || pending.state.productId !== normalizeArId(productId) || pending.state.modelId !== normalizeArId(modelId)) return null;
  return { ...pending.state };
}

export function stageDetailArState(state) { return stage('entry', state); }
export function consumeArEntry(productId, modelId) { return consume('entry', productId, modelId); }
export function saveArReturn(state) { return stage('return', state); }
export function consumeArReturn(productId, modelId) { return consume('return', productId, modelId); }
export function clearArHandoff() { handoff = null; }
