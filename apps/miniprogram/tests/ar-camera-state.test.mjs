import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createArBackground } from '../src/package-model/three/ar-background.js';

function context() {
  const gl = {}, values = new Map(), textures = new Map(), samplers = new Map(), textureSamplers = new Map(), enabled = new Set();
  for (const name of ['VERTEX_SHADER', 'FRAGMENT_SHADER', 'COMPILE_STATUS', 'LINK_STATUS', 'ARRAY_BUFFER', 'ARRAY_BUFFER_BINDING',
    'STATIC_DRAW', 'FLOAT', 'CURRENT_PROGRAM', 'VERTEX_ARRAY_BINDING', 'ACTIVE_TEXTURE', 'TEXTURE_BINDING_2D', 'TEXTURE_2D',
    'DRAW_FRAMEBUFFER_BINDING', 'READ_FRAMEBUFFER_BINDING', 'DRAW_FRAMEBUFFER', 'READ_FRAMEBUFFER', 'FRAMEBUFFER',
    'VIEWPORT', 'COLOR_WRITEMASK', 'UNPACK_ALIGNMENT', 'SCISSOR_TEST', 'DEPTH_TEST', 'CULL_FACE', 'BLEND', 'TRIANGLE_STRIP', 'SAMPLER_BINDING']) gl[name] = name;
  gl.TEXTURE0 = 100; gl.TEXTURE1 = 101; gl.NO_ERROR = 0; gl.OUT_OF_MEMORY = 1285;
  values.set(gl.ACTIVE_TEXTURE, 103); values.set(gl.VIEWPORT, [2, 3, 20, 30]);
  values.set(gl.COLOR_WRITEMASK, [false, true, false, true]); values.set(gl.UNPACK_ALIGNMENT, 4);
  for (const name of ['CURRENT_PROGRAM', 'VERTEX_ARRAY_BINDING', 'ARRAY_BUFFER_BINDING', 'DRAW_FRAMEBUFFER_BINDING', 'READ_FRAMEBUFFER_BINDING']) values.set(gl[name], { name });
  for (const unit of [100, 101, 105, 106]) textures.set(unit, { unit });
  textureSamplers.set(105, { name: 'sdk-mipmap-sampler' }); textureSamplers.set(106, { name: 'sdk-uv-sampler' });
  enabled.add(gl.DEPTH_TEST); enabled.add(gl.BLEND);
  gl.getParameter = name => name === gl.TEXTURE_BINDING_2D ? textures.get(values.get(gl.ACTIVE_TEXTURE))
    : name === gl.SAMPLER_BINDING ? textureSamplers.get(values.get(gl.ACTIVE_TEXTURE)) : values.get(name);
  gl.getError = () => { const error = gl.error || 0; gl.error = 0; return error; };
  gl.isEnabled = name => enabled.has(name);
  gl.enable = name => enabled.add(name); gl.disable = name => enabled.delete(name);
  gl.activeTexture = unit => values.set(gl.ACTIVE_TEXTURE, unit);
  gl.bindTexture = (_, value) => textures.set(values.get(gl.ACTIVE_TEXTURE), value);
  gl.bindSampler = (unit, value) => textureSamplers.set(gl.TEXTURE0 + unit, value);
  gl.useProgram = value => values.set(gl.CURRENT_PROGRAM, value);
  gl.bindVertexArray = value => values.set(gl.VERTEX_ARRAY_BINDING, value);
  gl.bindBuffer = (_, value) => values.set(gl.ARRAY_BUFFER_BINDING, value);
  gl.bindFramebuffer = (target, value) => {
    if (target !== gl.READ_FRAMEBUFFER) values.set(gl.DRAW_FRAMEBUFFER_BINDING, value);
    if (target !== gl.DRAW_FRAMEBUFFER) values.set(gl.READ_FRAMEBUFFER_BINDING, value);
  };
  gl.viewport = (...value) => values.set(gl.VIEWPORT, value);
  gl.colorMask = (...value) => values.set(gl.COLOR_WRITEMASK, value);
  gl.pixelStorei = (name, value) => values.set(name, value);
  for (const name of ['createProgram', 'createShader', 'createVertexArray', 'createBuffer']) gl[name] = () => ({ name });
  for (const name of ['shaderSource', 'compileShader', 'attachShader', 'linkProgram', 'bufferData', 'enableVertexAttribArray',
    'vertexAttribPointer', 'deleteShader', 'deleteBuffer', 'deleteVertexArray', 'deleteProgram', 'uniformMatrix3fv']) gl[name] = () => {};
  gl.getShaderParameter = gl.getProgramParameter = () => true;
  gl.getAttribLocation = () => 0; gl.getUniformLocation = (_, name) => name;
  gl.uniform1i = (name, unit) => samplers.set(name, unit);
  gl.drawArrays = () => { gl.drawn = [...samplers.values()]; gl.drawSamplers = [textureSamplers.get(105), textureSamplers.get(106)]; if (gl.drawFault) gl.error = 1282; };
  const snapshot = () => ({ values: new Map(values), textures: new Map(textures), samplers: new Map(textureSamplers), enabled: new Set(enabled) });
  return { gl, snapshot };
}
const frame = gl => ({ getCameraTexture: () => ({ yTexture: { y: true }, uvTexture: { uv: true } }),
  getDisplayTransform: () => [1,0,0,0,1,0,0,0,1] });

test('camera compositor initialization and each draw preserve shared native GL bindings', () => {
  const { gl, snapshot } = context(), before = snapshot();
  const compositor = createArBackground(gl);
  assert.deepEqual(snapshot(), before, 'initialization must not unbind the SDK VAO or buffer');
  assert.equal(compositor.render(frame(gl), 390, 844), true);
  assert.deepEqual(gl.drawn, [5, 6], 'follow official reserved camera sampler units');
  assert.deepEqual(gl.drawSamplers, [null, null], 'external sampler objects must not override camera texture filtering');
  assert.deepEqual(snapshot(), before, 'camera draw must restore all state it changed');
  compositor.dispose();
});

test('camera import GL errors retain the first error and precise failing boundary', () => {
  const { gl } = context(), compositor = createArBackground(gl), source = frame(gl);
  source.getCameraTexture = () => { gl.error = 1282; return { yTexture: {}, uvTexture: {} }; };
  assert.throws(() => compositor.render(source, 390, 844), error => {
    assert.equal(error.code, 'AR_GL_ERROR'); assert.equal(error.glError, 1282);
    assert.equal(error.phase, 'camera-texture-import'); return true;
  });
  assert.equal(gl.drawn, undefined, 'do not continue drawing after an import failure');
  compositor.dispose();
});

test('failed camera draws restore shared state without swallowing INVALID_OPERATION', () => {
  const { gl, snapshot } = context(), compositor = createArBackground(gl), before = snapshot();
  gl.drawFault = true;
  assert.throws(() => compositor.render(frame(gl), 390, 844), error => {
    assert.equal(error.glError, 1282); assert.equal(error.phase, 'camera-draw'); return true;
  });
  assert.deepEqual(snapshot(), before);
  compositor.dispose();
});
