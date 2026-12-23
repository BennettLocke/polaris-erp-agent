import { createWechatPlatform, bindPlatform, AbortController } from './wx-platform.js';

let activeController = null;

export function createNativeController(options, dependencies) {
  activeController?.dispose();
  const { createScene, profile, createPlatform = createWechatPlatform, bindPlatform: bind = bindPlatform } = dependencies;
  const { canvas: native, api } = options;
  const cameraMode = options.mode === 'ar' || options.mode === 'probe';
  const cancellation = new AbortController(), signal = cancellation.signal;
  let platform, runtime, frame = null, disposed = false, stage = 'capability';
  let active = options.active !== false, lastState, lastStateAt = 0, statePending = false;
  let skuKey = options.skuKey || '', pendingOpen = null, pendingCommand = null;
  let readyNotified = false;
  let size = { width: options.width, height: options.height, displayWidth: options.displayWidth, displayHeight: options.displayHeight };
  const notifyState = (state, force = false) => {
    lastState = state;
    statePending = true;
    if (disposed || signal.aborted) return;
    const now = Date.now();
    if (force || now - lastStateAt >= 100) { lastStateAt = now; statePending = false; options.onState?.(state); }
  };
  const schedule = () => {
    if (disposed || !active || !runtime || frame !== null) return;
    frame = native.requestAnimationFrame(time => {
      frame = null;
      if (disposed || !active || !runtime) return;
      try {
        runtime.render(time);
        emitReady();
        if (statePending && Date.now() - lastStateAt >= 100) notifyState(lastState, true);
        if (!runtime?.idle || statePending) schedule();
      }
      catch (error) { fail(error, 'renderer'); }
    });
  };
  const cancel = () => {
    if (frame !== null) native.cancelAnimationFrame(frame);
    frame = null;
  };
  function emitReady() {
    if (disposed || readyNotified || !runtime || runtime.ready === false) return;
    readyNotified = true;
    const info = runtime.diagnostics;
    options.onReady?.({ hasAnimation: runtime.hasAnimation, engine: `three@${profile.engine.version}`, width: size.width, height: size.height,
      antialias: !!platform.context.getContextAttributes().antialias,
      memory: info?.memory ? { textures: info.memory.textures, geometries: info.memory.geometries } : null,
      render: info?.render ? { calls: info.render.calls, triangles: info.render.triangles } : null,
      lighting: runtime.lightingDiagnostics || null,
      ...(runtime.dimensionsMm ? { dimensionsMm: runtime.dimensionsMm } : {}),
      ...runtime.renderingDiagnostics,
    });
  }
  function fail(error, fallbackStage) {
    if (disposed || signal.aborted || error?.name === 'AbortError') return;
    const sourceStage = error?.stage || fallbackStage;
    const errorStage = sourceStage === 'model' ? 'asset' : sourceStage;
    const diagnostic = {};
    for (const key of ['vkVersion', 'nativeCode', 'glError', 'glCall', 'glArguments']) if (typeof error?.[key] === 'string' || typeof error?.[key] === 'number') diagnostic[key] = error[key];
    options.onLoadError?.({ stage: errorStage, ...diagnostic, ...(error?.phase ? { phase: error.phase } : {}), code: error?.code || (errorStage === 'asset' ? 'MODEL_PARSE_FAILED' : 'THREE_SCENE_FAILED'), message: String(error?.message || error).slice(0, 1000) });
    controller.dispose();
  }
  const controller = {
    ready: null,
    get state() { return runtime?.getState() || lastState || null; },
    setActive(value) {
      if (disposed) return;
      // An AR pause revokes the camera, including a still-pending native start.
      // The AR page remounts after rechecking permission; ordinary 3D stays resumable.
      if (cameraMode && !value) {
        if (runtime) notifyState(runtime.getState(), true);
        controller.dispose(); return;
      }
      const nextActive = !!value;
      if (active && !nextActive) {
        const event = { type: 'touchcancel', changedTouches: [], touches: [] };
        if (runtime?.touch) runtime.touch(event);
        else platform?.dispatchTouchEvent(event);
      }
      active = nextActive;
      runtime?.setActive(active);
      if (!active) { cancel(); if (runtime) notifyState(runtime.getState(), true); }
      else schedule();
    },
    setSku(key) { if (!disposed) { skuKey = key; runtime?.setSku(key); schedule(); } },
    setOpenness(value) { if (!disposed && Number.isFinite(value) && value >= 0) { pendingOpen = value; runtime?.setOpenness(value); schedule(); } },
    command(value) {
      if (disposed) return;
      pendingCommand = value;
      runtime?.command(value);
      schedule();
      if (runtime && (value?.type === 'reset' || value?.type === 'seek')) notifyState(runtime.getState(), true);
    },
    resize(nextSize) {
      if (disposed) return;
      size = nextSize;
      platform?.updateSize({ width: size.displayWidth, height: size.displayHeight });
      try { runtime?.resize(size); schedule(); } catch (error) { fail(error, 'renderer'); }
    },
    touch(event) {
      if (disposed || !active) return;
      if (runtime?.touch) runtime.touch(event);
      else platform?.dispatchTouchEvent(event);
      schedule();
      if (runtime && /end|cancel/.test(event.type)) notifyState(runtime.getState(), true);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancellation.abort();
      cancel();
      try { runtime?.dispose(); } finally { runtime = null; platform?.dispose(); }
      if (activeController === controller) activeController = null;
    },
  };
  activeController = controller;
  controller.ready = (async () => {
    if (cameraMode && !active) { controller.dispose(); return null; }
    platform = createPlatform(native, { api, width: options.displayWidth, height: options.displayHeight, antialias: options.antialias !== false });
    bind(platform);
    stage = 'resource';
    const buffer = options.mode === 'probe' ? undefined
      : await new Promise((resolve, reject) => api.getFileSystemManager().readFile({ filePath: options.src, success: result => resolve(result.data), fail: reject }));
    if (disposed) return null;
    stage = options.mode === 'probe' ? 'renderer' : 'model';
    const created = await createScene({ ...options, mode: cameraMode ? options.mode : 'viewer', postprocessing: options.postprocessing !== false, canvas: platform.canvas, context: platform.context, buffer, profile, signal,
      config: options.config || {}, viewState: options.viewState || {},
      openness: Number.isFinite(options.openness) && options.openness >= 0 ? options.openness : null,
      isResourceUrl: url => platform.ownsObjectURL(url), onState: state => notifyState(state),
      onColorError: detail => { if (!disposed) options.onColorError?.({ ...detail, stage: 'color' }); },
      onRuntimeError: error => fail(error, 'tracking'),
    });
    if (disposed || signal.aborted) { created.dispose(); return null; }
    runtime = created;
    runtime.resize(size);
    runtime.setSku(skuKey);
    if (pendingOpen !== null) runtime.setOpenness(pendingOpen);
    if (pendingCommand) runtime.command(pendingCommand);
    runtime.render(0);
    // Resize clears the canvas: create a valid first frame before pausing a static capture.
    runtime.setActive(active);
    notifyState(runtime.getState(), true);
    emitReady();
    schedule();
    return runtime;
  })().catch(error => { fail(error, stage); return null; });
  return controller;
}
