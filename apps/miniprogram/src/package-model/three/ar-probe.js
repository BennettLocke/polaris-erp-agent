import { Matrix4 } from 'three';
import { createArBackground } from './ar-background.js';
import { createVkSession } from './vk-session.js';
import { assertArGl } from './ar-gl.js';

const failure = (message, code, phase) => Object.assign(new Error(message), { stage: 'capability', code, phase, vkVersion: 'v2' });
const matrix = value => value?.length === 16 && Array.from(value).every(Number.isFinite)
  && Math.abs(new Matrix4().fromArray(value).determinant()) > 1e-10;

// Intentionally raw WebGL: no model, environment map or Three renderer participates in this test.
export function createProbeReticle(gl) {
  let program, buffer, vao, disposed = false;
  const shaders = [];
  const dispose = () => {
    if (disposed) return; disposed = true;
    for (const shader of shaders) gl.deleteShader(shader);
    if (buffer) gl.deleteBuffer(buffer); if (vao) gl.deleteVertexArray(vao); if (program) gl.deleteProgram(program);
  };
  try {
    program = gl.createProgram();
    const sources = [
      [gl.VERTEX_SHADER, '#version 300 es\nin vec3 position;uniform mat4 mvp;void main(){gl_Position=mvp*vec4(position,1.0);}'],
      [gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;out vec4 color;void main(){color=vec4(0.2,1.0,0.65,1.0);}'],
    ];
    for (const [type, source] of sources) {
      const shader = gl.createShader(type); shaders.push(shader); gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw failure('Probe reticle shader failed', 'AR_PROBE_SHADER_FAILED', 'probe-reticle-init');
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw failure('Probe reticle link failed', 'AR_PROBE_SHADER_FAILED', 'probe-reticle-init');
    buffer = gl.createBuffer(); vao = gl.createVertexArray();
    if (!program || !buffer || !vao) throw failure('Probe reticle allocation failed', 'AR_PROBE_SHADER_FAILED', 'probe-reticle-init');
    const vertices = [];
    for (let i = 0; i <= 48; i++) for (const radius of [.045, .052]) {
      const angle = i / 48 * Math.PI * 2; vertices.push(Math.cos(angle) * radius, .001, Math.sin(angle) * radius);
    }
    const previousVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING), previousBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    try {
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
      const position = gl.getAttribLocation(program, 'position'); gl.enableVertexAttribArray(position); gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 0, 0);
    } finally { gl.bindVertexArray(previousVao); gl.bindBuffer(gl.ARRAY_BUFFER, previousBuffer); }
    const uniform = gl.getUniformLocation(program, 'mvp');
    return { dispose, render(transform, view, projection, width, height) {
      if (disposed) return;
      const previous = { program: gl.getParameter(gl.CURRENT_PROGRAM), vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING),
        draw: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), read: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
        viewport: gl.getParameter(gl.VIEWPORT), mask: gl.getParameter(gl.COLOR_WRITEMASK),
        depth: gl.isEnabled(gl.DEPTH_TEST), cull: gl.isEnabled(gl.CULL_FACE), blend: gl.isEnabled(gl.BLEND), scissor: gl.isEnabled(gl.SCISSOR_TEST) };
      try {
        const mvp = new Matrix4().fromArray(projection).multiply(new Matrix4().fromArray(view)).multiply(new Matrix4().fromArray(transform));
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, width, height); gl.colorMask(true, true, true, true);
        if (gl.getParameter(gl.DRAW_BUFFER0) === gl.NONE) gl.drawBuffers([gl.BACK]);
        gl.useProgram(program); gl.bindVertexArray(vao); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST);
        gl.uniformMatrix4fv(uniform, false, new Float32Array(mvp.elements)); gl.drawArrays(gl.TRIANGLE_STRIP, 0, vertices.length / 3);
      } finally {
        gl.useProgram(previous.program); gl.bindVertexArray(previous.vao);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, previous.draw); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous.read);
        gl.viewport(...previous.viewport); gl.colorMask(...previous.mask);
        for (const [key, constant] of [['depth', gl.DEPTH_TEST], ['cull', gl.CULL_FACE], ['blend', gl.BLEND], ['scissor', gl.SCISSOR_TEST]]) gl[previous[key] ? 'enable' : 'disable'](constant);
      }
    } };
  } catch (error) { dispose(); throw error; }
}

export async function createArProbeScene({ canvas, context: gl, api, width, height, signal = { aborted: false },
  probeForce = false, onState = () => {}, onRuntimeError = () => {},
} = {}, { createSession = createVkSession, createBackground = createArBackground, createReticle = createProbeReticle, now = () => Date.now() } = {}) {
  let background, reticle, session, pending, disposed = false, ready = false, lastRender = null, lastTimestamp = null;
  let firstCamera = null, lastFrameAt = now(), deadline;
  const state = { phase: 'camera-start', requestedVersion: 'v2', actualVersion: 'unknown', forced: probeForce === true,
    cameraDisplayed: false, currentCamera: false, matricesValid: false, planeSeen: false, frames: 0 };
  const emit = () => { if (!disposed) onState({ ...state }); };
  const aborted = () => { if (disposed || signal.aborted) throw Object.assign(new Error('Probe cancelled'), { name: 'AbortError' }); };
  const dispose = () => {
    if (disposed) return; disposed = true;
    signal.removeEventListener?.('abort', dispose); pending?.dispose?.(); session?.dispose(); reticle?.dispose(); background?.dispose();
  };
  const clear = () => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, width, height);
    if (gl.getParameter(gl.DRAW_BUFFER0) === gl.NONE) gl.drawBuffers([gl.BACK]);
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    try {
      gl.disable(gl.SCISSOR_TEST); gl.colorMask(true, true, true, true);
      gl.clearColor(.93, .94, .95, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    } finally { if (scissor) gl.enable(gl.SCISSOR_TEST); }
    assertArGl(gl, 'probe-camera-clear', 'v2');
  };
  signal.addEventListener?.('abort', dispose);
  try {
    aborted();
    canvas.width = width; canvas.height = height;
    background = createBackground(gl); reticle = createReticle(gl); assertArGl(gl, 'probe-renderer-init', 'v2');
    pending = createSession({ api, gl, signal, forceV2: probeForce === true,
      onTracking: value => { if (value === false && !disposed) { state.phase = 'stale'; emit(); } },
      onError: error => { if (!disposed) { try { onRuntimeError(error); } finally { dispose(); } } },
    });
    session = await pending; aborted(); state.actualVersion = session.actualVersion;
    if (state.actualVersion === 'v1') throw failure('Native session returned V1 for a V2 request', 'AR_VERSION_MISMATCH', 'probe-session-version');
    deadline = now() + 10000; state.phase = 'camera-frame'; emit();
    const runtime = {
      hasAnimation: false, get ready() { return ready; }, getState: () => ({ ...state }), dispose,
      get renderingDiagnostics() { return { width, height, pipeline: 'ar-probe-raw-webgl2', requestedVersion: 'v2', actualVersion: state.actualVersion, forced: state.forced }; },
      setActive(value) { if (!value) dispose(); }, setSku() {}, setOpenness() {}, command() {}, touch() {},
      resize(size) {
        if (disposed) return;
        width = size.width; height = size.height; canvas.width = width; canvas.height = height;
      },
      render(time) {
        if (disposed || signal.aborted) return false;
        if (lastRender !== null && time - lastRender < 1000 / 30) return false;
        lastRender = time; const clock = now();
        const frame = session.getFrame(width, height); if (disposed) return false;
        assertArGl(gl, 'probe-camera-acquire', 'v2'); clear();
        const view = frame?.camera?.viewMatrix;
        const projection = typeof frame?.camera?.getProjectionMatrix === 'function' ? frame.camera.getProjectionMatrix(.01, 100) : null;
        state.matricesValid = matrix(view) && matrix(projection);
        const painted = !!frame && background.render(frame, width, height);
        assertArGl(gl, 'probe-camera-draw', 'v2');
        const fresh = frame && Number.isFinite(frame.timestamp) && (lastTimestamp === null || frame.timestamp > lastTimestamp);
        if (painted && state.matricesValid && fresh) { lastTimestamp = frame.timestamp; lastFrameAt = clock; state.frames++; }
        const usable = painted && state.matricesValid && clock - lastFrameAt <= 750 && state.frames > 0;
        state.currentCamera = !!usable; state.cameraDisplayed ||= !!painted;
        if (usable) {
          ready = true; firstCamera ??= clock;
          const hit = session.hitTest(.5, .5); if (disposed) return false;
          assertArGl(gl, 'probe-plane-hit', 'v2');
          if (hit) { reticle.render(hit, view, projection, width, height); state.planeSeen = true; state.phase = 'plane-found'; }
          else state.phase = clock - firstCamera > 20000 ? 'scan-timeout' : 'camera-ready';
          assertArGl(gl, 'probe-reticle-draw', 'v2');
        } else {
          state.phase = ready ? 'stale' : 'camera-frame';
          if (ready) clear();
          if (!ready && clock > deadline) throw failure('Probe did not receive a compatible live camera frame', 'AR_CAMERA_FRAME_TIMEOUT', 'probe-camera-frame');
        }
        emit(); return usable;
      },
    };
    return runtime;
  } catch (error) { dispose(); throw error; }
}
