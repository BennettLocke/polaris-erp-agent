// API contract: wechat-miniprogram/api-typings types/wx/lib.wx.api.d.ts,
// and miniprogram-demo packageAPI/pages/ar/plane-ar-v2/{behavior,plane-ar-v2}.js.
import { supportsMetricAr } from '../../utils/model-ar.js';
import { supportsForcedArProbe } from '../../utils/model-ar-diagnostic.js';
function horizontalTransform(value) {
  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== 16
    || !Array.from(value).every(Number.isFinite)) return false;
  if (Math.abs(value[3]) > 1e-6 || Math.abs(value[7]) > 1e-6 || Math.abs(value[11]) > 1e-6 || Math.abs(value[15] - 1) > 1e-6) return false;
  const normalLength = Math.hypot(value[4], value[5], value[6]);
  const determinant = value[0] * (value[5] * value[10] - value[6] * value[9])
    - value[4] * (value[1] * value[10] - value[2] * value[9]) + value[8] * (value[1] * value[6] - value[2] * value[5]);
  // HitTestRes exposes only transform, not an alignment or confidence field.
  return Math.abs(determinant) > 1e-12 && normalLength > 0 && Math.abs(value[5]) / normalLength >= .98;
}
const notify = (callback, value) => { try { callback?.(value); } catch {} };
const asError = value => value instanceof Error ? value : new Error(String(value?.errMsg || value?.message || value));

// The returned Promise also exposes dispose() to cancel a pending native start.
export function createVkSession({ api, gl, signal, onTracking, onError, onResize, forceV2 = false }) {
  let session, version, disposed = false, settled = false, tracking = null;
  let resolveReady, rejectReady, startTimer = null, failureCode = 'AR_UNSUPPORTED';
  const listeners = new Map(), planes = new Map();
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const setTracking = value => {
    if (tracking === value) return;
    tracking = value; notify(onTracking, value);
  };
  const clearStartTimer = () => {
    if (startTimer !== null) clearTimeout(startTimer);
    startTimer = null;
  };
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearStartTimer();
    signal?.removeEventListener?.('abort', dispose);
    for (const [name, callback] of listeners) { try { session?.off(name, callback); } catch {} }
    listeners.clear(); planes.clear();
    try { session?.stop(); } catch {}
    try { session?.destroy(); } catch {}
    if (session) setTracking(false);
    if (!settled) {
      settled = true;
      rejectReady(Object.assign(new Error('VK session creation cancelled'), { name: 'AbortError' }));
    }
  }
  function fail(value, code) {
    if (disposed) return;
    const source = asError(value);
    const error = code ? Object.assign(new Error(source.message), { stage: 'capability', code, cause: source }) : source;
    const nativeCode = value?.nativeCode ?? value?.errCode ?? value?.errorCode ?? value?.code;
    if (typeof nativeCode === 'number' || typeof nativeCode === 'string') error.nativeCode = nativeCode;
    error.vkVersion = version;
    error.phase ||= code ? 'camera-start' : 'camera-frame';
    if (!settled) { settled = true; rejectReady(error); }
    dispose(); notify(onError, error);
  }
  function listen(name, handler) {
    if (disposed) return;
    const callback = value => { if (!disposed) handler(value); };
    listeners.set(name, callback); session.on(name, callback);
  }
  const service = {
    get version() { return version; },
    get actualVersion() { return ['v1', 'v2'].includes(session?.version) ? session.version : 'unknown'; },
    // A request/config echo is not evidence of metric tracking on an unlisted phone.
    get metric() { return !disposed && version === 'v2' && service.actualVersion !== 'v1' && (!forceV2 || planes.size > 0); },
    matchesPlane(hit) {
      if (!service.metric || !horizontalTransform(hit)) return false;
      for (const y of planes.values()) if (Math.abs(y - hit[13]) <= .02) return true;
      return false;
    },
    getFrame(width, height) {
      if (disposed || ![width, height].every(value => Number.isFinite(value) && value > 0)) return null;
      try {
        const frame = session.getVKFrame(width, height);
        return disposed ? null : frame || null;
      } catch (error) { fail(error); return null; }
    },
    hitTest(x, y) {
      if (disposed || ![x, y].every(Number.isFinite)) return null;
      x = Math.max(0, Math.min(1, x)); y = Math.max(0, Math.min(1, y));
      try {
        // Official docs describe reset as boolean despite the IAnyObject typing.
        const results = session.hitTest(x, y, false);
        if (disposed) return null;
        const transform = Array.isArray(results) ? results.find(hit => horizontalTransform(hit?.transform))?.transform : null;
        if (transform) setTracking(true);
        return disposed ? null : transform || null;
      } catch (error) { fail(error); return null; }
    },
    resetPlane() {},
    dispose,
  };
  ready.dispose = dispose;
  if (signal?.aborted) { dispose(); return ready; }
  try {
    if (forceV2 ? !supportsForcedArProbe(api) : !supportsMetricAr(api)) throw new Error('Metric VK v2 is not supported');
    version = 'v2';
    if (signal?.aborted) { dispose(); return ready; }
    failureCode = 'AR_SESSION_START_FAILED';
    session = api.createVKSession({ version, track: { plane: { mode: 1, ...(forceV2 ? { force: true } : {}) } }, gl });
    signal?.addEventListener?.('abort', dispose);
    if (signal?.aborted || disposed) { dispose(); return ready; }
    startTimer = setTimeout(() => fail(new Error('VK session start timed out after 10 seconds'), 'AR_SESSION_START_TIMEOUT'), 10000);
    session.start(error => {
      if (disposed || settled) return;
      clearStartTimer();
      if (error) { fail(error, 'AR_SESSION_START_FAILED'); return; }
      try {
        listen('resize', size => notify(onResize, size));
        if (version === 'v2') {
          const updatePlanes = anchors => {
            for (const anchor of anchors || []) {
              if (anchor?.type !== 0 || anchor.id == null) continue;
              if (horizontalTransform(anchor.transform)) planes.set(anchor.id, anchor.transform[13]);
              else if (planes.delete(anchor.id)) setTracking(false);
            }
            if (planes.size) setTracking(true);
          };
          listen('addAnchors', updatePlanes); listen('updateAnchors', updatePlanes);
          listen('removeAnchors', anchors => {
            let removed = false;
            for (const anchor of anchors || []) removed = planes.delete(anchor.id) || removed;
            // Hits have no anchor ID: the removed plane may support the model,
            // even if other planes survive. Require an explicit new placement.
            if (removed) setTracking(false);
          });
        }
        if (!disposed) { settled = true; resolveReady(service); }
      } catch (error) { fail(error, 'AR_SESSION_START_FAILED'); }
    });
  } catch (error) { fail(error, failureCode); }
  return ready;
}
