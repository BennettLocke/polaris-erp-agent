import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as helpers from '../src/package-model/three/ar-gl.js';

function tracer(gl) {
  assert.equal(typeof helpers.createArGlTrace, 'function');
  return helpers.createArGlTrace(gl);
}

test('first clear identifies the exact invalid native GL call with the native receiver intact', () => {
  let pending = 0, calls = 0;
  const gl = { NO_ERROR: 0, OUT_OF_MEMORY: 1285, canvas: { width: 390 },
    getError() { assert.equal(this, gl); const result = pending; pending = 0; return result; },
    drawBuffers(buffers) { assert.equal(this, gl); assert.deepEqual(buffers, [1029]); calls++; pending = 1282; },
  };
  Object.freeze(gl);
  const trace = tracer(gl);
  assert.equal(trace.context.canvas, gl.canvas);
  assert.throws(() => trace.run('camera-clear-reset', 'v1', () => trace.context.drawBuffers([1029])), error => {
    assert.equal(error.code, 'AR_GL_ERROR'); assert.equal(error.glError, 1282);
    assert.equal(error.phase, 'camera-clear-reset'); assert.equal(error.vkVersion, 'v1');
    assert.equal(error.glCall, 'drawBuffers'); assert.equal(error.glArguments, '[1029]'); return true;
  });
  assert.equal(calls, 1, 'diagnostics must not retry a failing graphics operation');
});

test('trace is bounded to startup blocks and never consumes an error from normal rendering', () => {
  let checks = 0;
  const gl = { NO_ERROR: 0, getError() { checks++; return 0; }, clear() { return 42; } };
  const trace = tracer(gl);
  assert.equal(trace.context.clear(), 42); assert.equal(checks, 0);
  assert.equal(trace.run('camera-clear-buffers', 'v1', () => trace.context.clear()), 42);
  assert.ok(checks > 0);
  const before = checks; trace.context.clear(); assert.equal(checks, before);
});

test('renderer color-space writes reach native setters and read back without shadow properties', () => {
  let colorSpace = 'display-p3';
  const gl = {
    get drawingBufferColorSpace() { assert.equal(this, gl); return colorSpace; },
    set drawingBufferColorSpace(value) { assert.equal(this, gl); colorSpace = value; },
    unpackColorSpace: 'display-p3',
  };
  const trace = tracer(gl);
  trace.context.drawingBufferColorSpace = 'srgb';
  trace.context.unpackColorSpace = 'srgb';
  assert.equal(gl.drawingBufferColorSpace, 'srgb');
  assert.equal(gl.unpackColorSpace, 'srgb');
  assert.equal(trace.context.drawingBufferColorSpace, 'srgb');
  Object.defineProperty(gl, 'readonly', { value: 1, writable: false });
  assert.equal(Reflect.set(trace.context, 'readonly', 2), false);
});

test('clear uses the default framebuffer already selected by resetState without reselecting a target', () => {
  assert.equal(typeof helpers.clearArComposite, 'function');
  const calls = [], renderer = {
    resetState() { calls.push('reset'); }, setClearColor(value, alpha) { calls.push([value, alpha]); },
    clear(...mask) { calls.push(mask); }, setRenderTarget() { assert.fail('resetState already selected the default framebuffer'); },
  };
  helpers.clearArComposite(renderer, { NO_ERROR: 0, NONE: 0, BACK: 1029, getParameter: () => 1029, getError: () => 0 }, 'v1');
  assert.deepEqual(calls, ['reset', ['#ededee', 1], [true, true, true]]);
});

test('an external disabled default draw buffer is restored, but an already valid target is not rewritten', () => {
  for (const selected of [0, 1029]) {
    const writes = [], gl = { NO_ERROR: 0, NONE: 0, BACK: 1029, getError: () => 0, getParameter: () => selected,
      drawBuffers: value => writes.push(value) };
    helpers.clearArComposite({ resetState() {}, setClearColor() {}, clear() {} }, gl, 'v1');
    assert.deepEqual(writes, selected === 0 ? [[1029]] : []);
  }
});

test('failed reset prevents later clearing and diagnostic calls do not leak resource strings', () => {
  let pending = 0;
  const gl = { NO_ERROR: 0, getError() { const result = pending; pending = 0; return result; },
    bindFramebuffer() { pending = 1282; } };
  const trace = tracer(gl);
  assert.throws(() => helpers.clearArComposite({
    resetState() { trace.context.bindFramebuffer(36160, { url: 'https://private/camera', frame: [1,2] }); },
    setClearColor() { assert.fail('must stop at the first error'); }, clear() { assert.fail('must stop at the first error'); },
  }, gl, 'v1', trace), error => {
    assert.equal(error.glCall, 'bindFramebuffer'); assert.equal(error.phase, 'camera-clear-reset');
    assert.equal(error.glArguments, '36160,object'); assert.doesNotMatch(JSON.stringify(error), /private|camera"|frame/); return true;
  });
});
