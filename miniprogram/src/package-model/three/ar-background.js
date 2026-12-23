import { assertArGl } from './ar-gl.js';

// The camera is drawn independently of Three's model tone mapping/output passes.
// Y/UV sampling and display transform follow WeChat's official plane-ar sample.
export function arBackgroundShaders() {
  return {
    vertex: `#version 300 es
in vec2 position;
in vec2 texCoord;
uniform mat3 displayTransform;
out vec2 vUv;
void main() {
  vec3 p = displayTransform * vec3(position, 0.0);
  gl_Position = vec4(p.xy, 0.0, 1.0);
  vUv = texCoord;
}`,
    fragment: `#version 300 es
precision highp float;
uniform sampler2D yTexture;
uniform sampler2D uvTexture;
in vec2 vUv;
out vec4 outputColor;
void main() {
  float y = texture(yTexture, vUv).r;
  vec4 uv = texture(uvTexture, vUv);
  float u = uv.r - 0.5;
  float v = uv.a - 0.5;
  outputColor = vec4(y + 1.402 * v, y - 0.344 * u - 0.714 * v, y + 1.772 * u, 1.0);
}`,
  };
}

export function createArBackground(gl) {
  const shaders = arBackgroundShaders(), allocated = [];
  let program = null, vao = null, buffer = null, disposed = false;
  const failure = (message, code = 'AR_CAMERA_COMPOSITE_FAILED') => Object.assign(new Error(message), { stage: 'capability', code });
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const shader of allocated) gl.deleteShader(shader);
    if (buffer) gl.deleteBuffer(buffer);
    if (vao) gl.deleteVertexArray(vao);
    if (program) gl.deleteProgram(program);
  }
  try {
    program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, shaders.vertex], [gl.FRAGMENT_SHADER, shaders.fragment]]) {
      const shader = gl.createShader(type); allocated.push(shader);
      gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw failure(`AR camera shader: ${gl.getShaderInfoLog(shader)}`);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw failure(`AR camera program: ${gl.getProgramInfoLog(program)}`);
    vao = gl.createVertexArray(); buffer = gl.createBuffer();
    if (!vao || !buffer) throw failure('Unable to allocate AR camera compositor');
    const previousVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING), previousBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    try {
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([1, 1, 1, 1, -1, 1, 0, 1, 1, -1, 1, 0, -1, -1, 0, 0]), gl.STATIC_DRAW);
      for (const [name, offset] of [['position', 0], ['texCoord', 8]]) {
        const location = gl.getAttribLocation(program, name);
        gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 16, offset);
      }
    } finally {
      gl.bindVertexArray(previousVao); gl.bindBuffer(gl.ARRAY_BUFFER, previousBuffer);
    }
    const transform = gl.getUniformLocation(program, 'displayTransform');
    const yUniform = gl.getUniformLocation(program, 'yTexture'), uvUniform = gl.getUniformLocation(program, 'uvTexture');
    return {
      dispose,
      render(frame, width, height) {
        if (disposed) return false;
        assertArGl(gl, 'before-camera-texture');
        const textures = frame.getCameraTexture(gl, 'yuv');
        assertArGl(gl, 'camera-texture-import');
        const matrix = frame.getDisplayTransform();
        if (!textures?.yTexture || !textures?.uvTexture || matrix?.length !== 9 || !Array.from(matrix).every(Number.isFinite)) return false;
        // VK and Three share this context. Follow the official sample's reserved
        // sampler units and restore actual bindings, not guessed null defaults.
        const previous = {
          program: gl.getParameter(gl.CURRENT_PROGRAM), vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING),
          active: gl.getParameter(gl.ACTIVE_TEXTURE), viewport: gl.getParameter(gl.VIEWPORT),
          draw: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), read: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
          mask: gl.getParameter(gl.COLOR_WRITEMASK), alignment: gl.getParameter(gl.UNPACK_ALIGNMENT),
        };
        const capabilities = [gl.SCISSOR_TEST, gl.DEPTH_TEST, gl.CULL_FACE, gl.BLEND].map(cap => [cap, gl.isEnabled(cap)]);
        const bindings = [];
        try {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, width, height);
          for (const [cap] of capabilities) gl.disable(cap);
          gl.colorMask(true, true, true, true); gl.useProgram(program); gl.bindVertexArray(vao);
          gl.uniformMatrix3fv(transform, false, matrix); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
          for (const [unit, texture, uniform] of [[5, textures.yTexture, yUniform], [6, textures.uvTexture, uvUniform]]) {
            gl.activeTexture(gl.TEXTURE0 + unit);
            bindings.push([unit, gl.getParameter(gl.TEXTURE_BINDING_2D), gl.getParameter(gl.SAMPLER_BINDING)]);
            gl.bindSampler(unit, null);
            gl.bindTexture(gl.TEXTURE_2D, texture); gl.uniform1i(uniform, unit);
          }
          assertArGl(gl, 'camera-texture-bind');
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          assertArGl(gl, 'camera-draw');
        } finally {
          for (const [unit, texture, sampler] of bindings) {
            gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, texture); gl.bindSampler(unit, sampler);
          }
          gl.activeTexture(previous.active); gl.useProgram(previous.program); gl.bindVertexArray(previous.vao);
          gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, previous.draw); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous.read);
          gl.viewport(...previous.viewport); gl.colorMask(...previous.mask); gl.pixelStorei(gl.UNPACK_ALIGNMENT, previous.alignment);
          for (const [cap, enabled] of capabilities) { if (enabled) gl.enable(cap); else gl.disable(cap); }
        }
        assertArGl(gl, 'camera-state-restore');
        return true;
      },
    };
  } catch (error) { dispose(); throw error; }
}
