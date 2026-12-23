// Keep temporary files only for this page session; never write to the album.
export function previewQueue(api, update, limit = 30 * 1024 * 1024) {
  const cache = new Map();
  const pending = new Map();
  const failures = new Set();
  let wanted = [];
  let bytes = 0;
  let concurrency = 3;
  const fs = api.getFileSystemManager?.();
  function discard(path) {
    if (path) fs?.unlink({ filePath:path, fail() {} });
  }
  function remove(url) {
    const entry = cache.get(url);
    if (!entry) return;
    cache.delete(url);
    bytes -= entry.size;
    discard(entry.path);
    update(url, '');
  }
  function trim() {
    for (const url of cache.keys()) {
      if (bytes <= limit) break;
      if (!wanted.includes(url)) remove(url);
    }
  }
  function pump() {
    for (const url of wanted) {
      if (pending.size >= concurrency) break;
      if (pending.has(url) || cache.has(url) || failures.has(url)) continue;
      start(url, 0);
    }
  }
  function start(url, attempt) {
    const job = {};
    pending.set(url, job);
    const fail = () => {
      if (pending.get(url) !== job) return;
      pending.delete(url);
      if (!attempt) return start(url, 1);
      // Image domains can work even when downloadFile is not allowlisted.
      failures.add(url);
      update(url, url);
      pump();
    };
    const save = (path, size) => {
      if (pending.get(url) !== job) return discard(path);
      pending.delete(url);
      cache.set(url, { path, size });
      bytes += size;
      update(url, path);
      trim();
      pump();
    };
    try {
      job.task = api.downloadFile({
        url, timeout: 9000, fail,
        success(res) {
          const path = res.tempFilePath;
          if (!path || res.statusCode !== 200) {
            discard(path);
            return fail();
          }
          if (pending.get(url) !== job) return discard(path);
          fs.stat({ path, success: result => save(path, result.stats.size),
            fail() { discard(path); fail(); } });
        },
      });
    } catch { fail(); }
  }
  return {
    focus(items, index, direction = 1) {
      this.prioritize(index < 0 ? [] : [0,1,-1,2,-2,3]
        .map(offset => items[index + direction * offset]?.url).filter(Boolean));
    },
    prioritize(urls, parallel = 3) {
      wanted = urls;
      concurrency = parallel;
      for (const [url, job] of pending) {
        if (!wanted.includes(url)) {
          pending.delete(url);
          job.task?.abort?.();
        }
      }
      for (const url of wanted) {
        const entry = cache.get(url);
        if (!entry) {
          if (failures.has(url)) update(url, url);
          continue;
        }
        cache.delete(url);
        cache.set(url, entry);
        update(url, entry.path);
      }
      trim();
      pump();
    },
    retry(url) {
      remove(url);
      failures.delete(url);
      pump();
    },
    dispose() {
      this.focus([], -1);
      for (const url of cache.keys()) remove(url);
      failures.clear();
    },
  };
}

export function guardCases(api, mask) {
  let enabled = true;
  let changed = false;
  let warned = false;
  const call = (method, arg) => {
    try { api[method]?.(arg); } catch { /* Optional device feature. */ }
  };
  const capture = () => {
    if (!enabled || warned) return;
    warned = true;
    api.showToast({ title:'设计作品受版权保护，未经授权请勿商用', icon:'none' });
  };
  const recording = ({ state }) => {
    if (!enabled) return;
    changed = true;
    mask(state === 'start' || state === 'on');
  };
  call('setVisualEffectOnCapture', { visualEffect:'hidden', fail() {} });
  if (api.offUserCaptureScreen) call('onUserCaptureScreen', capture);
  if (api.offScreenRecordingStateChanged && api.onScreenRecordingStateChanged) {
    call('onScreenRecordingStateChanged', recording);
    call('getScreenRecordingState', { success(res) { if (!changed) recording(res); }, fail() {} });
  }
  return () => {
    enabled = false;
    call('offUserCaptureScreen', capture);
    call('offScreenRecordingStateChanged', recording);
    call('setVisualEffectOnCapture', { visualEffect:'none', fail() {} });
    mask(false);
  };
}
