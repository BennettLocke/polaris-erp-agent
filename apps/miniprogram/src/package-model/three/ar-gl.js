export function assertArGl(gl, phase, vkVersion) {
  const error = gl.getError();
  if (error === gl.NO_ERROR) return;
  throw Object.assign(new Error(`AR WebGL2 ${phase}: ${error}`), {
    stage: 'renderer', code: error === gl.OUT_OF_MEMORY ? 'OUT_OF_MEMORY' : 'AR_GL_ERROR',
    glError: error, phase, ...(vkVersion ? { vkVersion } : {}),
  });
}

const describeArgument = value => {
  if (value === null) return 'null';
  if (typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean') return String(value);
  if (Array.isArray(value) && value.length <= 6 && value.every(Number.isFinite)) return `[${value.join(',')}]`;
  return typeof value;
};

// Only Three receives this facade; VK retains the original native GL object.
// Per-call error reads are enabled just for the first frame's handoff blocks.
export function createArGlTrace(gl) {
  let block = null;
  const methods = new Map();
  const context = new Proxy(Object.create(null), {
    get(_, key) {
      const value = Reflect.get(gl, key, gl);
      if (typeof value !== 'function') return value;
      if (methods.get(key)?.original === value) return methods.get(key).call;
      const call = (...args) => {
        if (!block || key === 'getError') return value.apply(gl, args);
        try {
          const result = value.apply(gl, args);
          assertArGl(gl, block.phase, block.version);
          return result;
        } catch (source) {
          const error = source instanceof Error ? source : new Error(String(source));
          error.stage ||= 'renderer'; error.code ||= 'AR_GL_CALL_FAILED';
          error.phase ||= block.phase; error.vkVersion ||= block.version;
          error.glCall ||= String(key); error.glArguments ||= args.map(describeArgument).join(',').slice(0, 120);
          throw error;
        }
      };
      methods.set(key, { original: value, call });
      return call;
    },
    set(_, key, value) { return Reflect.set(gl, key, value, gl); },
  });
  return { context, run(phase, version, callback) {
    assertArGl(gl, `${phase}-entry`, version);
    const previous = block; block = { phase, version };
    try { const result = callback(); assertArGl(gl, phase, version); return result; }
    finally { block = previous; }
  } };
}

export function clearArComposite(renderer, gl, version, trace = null) {
  const step = (phase, callback) => {
    if (trace) return trace.run(phase, version, callback);
    callback(); assertArGl(gl, phase, version);
  };
  step('camera-clear-reset', () => renderer.resetState());
  // resetState already binds the default framebuffer. Re-selecting null invokes
  // drawBuffers(BACK) unnecessarily on VK's shared native rendering surface.
  step('camera-clear-target', () => {
    const context = trace?.context || gl;
    if (context.getParameter(context.DRAW_BUFFER0) === context.NONE) context.drawBuffers([context.BACK]);
  });
  step('camera-clear-color', () => renderer.setClearColor('#ededee', 1));
  step('camera-clear-buffers', () => renderer.clear(true, true, true));
}
