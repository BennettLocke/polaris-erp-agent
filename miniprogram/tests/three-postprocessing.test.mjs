import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';

const api = await import('../src/package-model/three/postprocessing.js').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {};
  throw error;
});
const helper = name => { assert.equal(typeof api[name], 'function', `${name} is required`); return api[name]; };

function fixture({ extension = 'EXT_color_buffer_float', color = [8, 4, 2], depth = [4, 2] } = {}) {
  const calls = [], targets = [], draws = [];
  let current = null, clearColor = new THREE.Color(0), clearAlpha = 0;
  const gl = { RENDERBUFFER: 0x8d41, RGBA16F: 0x881a, DEPTH_COMPONENT24: 0x81a6, SAMPLES: 0x80a9,
    FRAMEBUFFER: 0x8d40, FRAMEBUFFER_COMPLETE: 0x8cd5, OUT_OF_MEMORY: 0x505, NO_ERROR: 0,
    getExtension(name) { calls.push(name); return name === extension ? {} : null; },
    getInternalformatParameter(target, format, parameter) {
      calls.push([target, format, parameter]);
      return new Int32Array(format === this.RGBA16F ? color : depth);
    },
    getError: () => 0, checkFramebufferStatus: () => 0x8cd5,
  };
  const renderer = {
    outputColorSpace: THREE.SRGBColorSpace, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.2,
    autoClear: true, autoClearColor: true, autoClearDepth: true, autoClearStencil: true,
    getPixelRatio: () => 1, getRenderTarget: () => current,
    getClearColor: target => target.copy(clearColor), getClearAlpha: () => clearAlpha,
    setClearColor(color, alpha = clearAlpha) { clearColor = color.clone(); clearAlpha = alpha; },
    setRenderTarget(value) { current = value; if (value && !targets.includes(value)) targets.push(value); },
    clear() {}, render(object) { draws.push({ object, material: object.material, target: current }); },
  };
  return { gl, renderer, targets, calls, draws, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() };
}

test('capability probe enables float rendering before querying exact color/depth MSAA intersection', () => {
  const probe = helper('probePostprocessing');
  for (const [color, depth, expected] of [
    [[8, 4, 2], [4, 2], 4], [[8, 4, 2], [2], 2], [[4], [2], 0], [[8], [8], 0], [[], [], 0],
  ]) {
    const f = fixture({ color, depth });
    assert.deepEqual(probe(f.gl), { supported: true, samples: expected });
    assert.equal(f.calls[0], 'EXT_color_buffer_float');
    assert.deepEqual(f.calls.filter(Array.isArray), [
      [f.gl.RENDERBUFFER, f.gl.RGBA16F, f.gl.SAMPLES],
      [f.gl.RENDERBUFFER, f.gl.DEPTH_COMPONENT24, f.gl.SAMPLES],
    ]);
  }
  const half = fixture({ extension: 'EXT_color_buffer_half_float' });
  assert.equal(probe(half.gl).supported, true);
  assert.equal(probe(half.gl, { antialias: false }).samples, 0);
  const unsupported = fixture({ extension: null });
  assert.deepEqual(probe(unsupported.gl), { supported: false, samples: 0 });
  assert.equal(unsupported.calls.some(Array.isArray), false);
  const unqueryable = fixture(); unqueryable.gl.getInternalformatParameter = () => { throw new Error('unsupported query'); };
  assert.deepEqual(probe(unqueryable.gl), { supported: true, samples: 0 });
});

test('unsupported offscreen capability does not allocate or throw', () => {
  const create = helper('createPostprocessing'), f = fixture({ extension: null });
  assert.equal(create({ ...f, context: f.gl, width: 640, height: 480 }), null);
  assert.equal(f.targets.length, 0);
});

test('constant background preconditioning inverts pinned ACES matrices and exposure without changing its source', () => {
  const compensate = helper('compensateBackground');
  const input = new THREE.Matrix3().set(.59719, .35458, .04823, .07600, .90834, .01566, .02840, .13383, .83777);
  const output = new THREE.Matrix3().set(1.60475, -.53108, -.07367, -.10208, 1.10813, -.00605, -.00327, -.07276, 1.07602);
  for (const exposure of [.5, .85, 1.2]) for (const hex of ['#edf0f2', '#808080', '#101820']) {
    const source = new THREE.Color(hex), original = source.clone();
    const result = compensate(source, exposure);
    const transformed = new THREE.Vector3(result.r, result.g, result.b).multiplyScalar(exposure / .6).applyMatrix3(input);
    transformed.set(...transformed.toArray().map(v => (v * (v + .0245786) - .000090537) / (v * (.983729 * v + .4329510) + .238081))).applyMatrix3(output);
    for (const [actual, expected] of [[transformed.x, source.r], [transformed.y, source.g], [transformed.z, source.b]]) assert.ok(Math.abs(actual - expected) < 1e-7);
    assert.ok(source.equals(original));
  }
});

test('background compensation is confined to scene target clears and restores renderer state on failure', () => {
  const create = helper('createPostprocessing');
  for (const fail of [false, true]) {
    const f = fixture(), original = new THREE.Color('#edf0f2'), clears = [];
    f.scene.background = original;
    const originalClear = function () {
      clears.push({ target: f.renderer.getRenderTarget(), color: f.renderer.getClearColor(new THREE.Color()), alpha: f.renderer.getClearAlpha() });
    };
    f.renderer.clear = originalClear;
    const pipeline = create({ ...f, context: f.gl, width: 640, height: 480 });
    const draw = f.renderer.render;
    f.renderer.render = object => {
      assert.equal(f.scene.background, original, 'scene background must remain unchanged for model and transmission draws');
      assert.equal(f.renderer.toneMappingExposure, 1.2);
      if (object === f.scene) {
        f.renderer.setRenderTarget({ transmission: true }); f.renderer.clear();
        if (fail) throw new Error('model draw failed');
      }
      draw(object);
    };
    if (fail) assert.throws(() => pipeline.render(0), /model draw failed/);
    else pipeline.render(0);
    assert.ok(clears[0].color.r > original.r, 'main float buffer clear must compensate ACES');
    assert.equal(clears[0].alpha, 1, 'constant scene backgrounds clear opaquely regardless of renderer alpha');
    assert.equal(clears[1].color.getHex(), 0, 'nested transmission clears must not be compensated');
    assert.equal(f.renderer.clear, originalClear);
    assert.equal(f.renderer.getClearColor(new THREE.Color()).getHex(), 0);
    assert.equal(f.renderer.getClearAlpha(), 0);
    assert.equal(f.scene.background, original);
    pipeline.dispose();
  }
});

test('official half-float chain runs RenderPass -> OutputPass ACES/sRGB -> unmodified FXAA shader', t => {
  const create = helper('createPostprocessing'), f = fixture(), passes = [];
  const add = EffectComposer.prototype.addPass;
  t.mock.method(EffectComposer.prototype, 'addPass', function (pass) { passes.push(pass); return add.call(this, pass); });
  const pipeline = create({ ...f, context: f.gl, width: 640, height: 480 });
  assert.equal(passes.length, 3);
  assert.ok(passes[0] instanceof RenderPass); assert.ok(passes[1] instanceof OutputPass); assert.ok(passes[2] instanceof ShaderPass);
  assert.equal(passes[2].material.fragmentShader, FXAAShader.fragmentShader);
  assert.equal(passes[2].material.toneMapped, false);
  assert.doesNotMatch(passes[2].material.fragmentShader, /#include <(?:tonemapping|colorspace)_fragment>/);
  assert.equal(f.targets.length, 2);
  for (const target of f.targets) {
    assert.equal(target.texture.type, THREE.HalfFloatType); assert.equal(target.texture.internalFormat, 'RGBA16F');
    assert.equal(target.texture.colorSpace, THREE.NoColorSpace);
    assert.equal(target.stencilBuffer, false);
  }
  const [display, scene] = f.targets;
  assert.equal(display.samples, 0); assert.equal(display.depthBuffer, false);
  assert.equal(scene.samples, 4); assert.equal(scene.depthBuffer, true);
  assert.equal(scene.resolveDepthBuffer, false);
  pipeline.render(0);
  assert.equal(f.draws[0].target, scene);
  assert.equal(f.draws[1].target, display);
  assert.equal(f.draws.length, 3); assert.equal(f.draws[0].object, f.scene);
  assert.equal(f.draws[1].material, passes[1].material); assert.equal(f.draws[2].material, passes[2].material);
  assert.equal(f.draws[2].target, null);
  assert.ok(Object.hasOwn(passes[1].material.defines, 'ACES_FILMIC_TONE_MAPPING'));
  assert.ok(Object.hasOwn(passes[1].material.defines, 'SRGB_TRANSFER'));
  assert.equal(passes[1].uniforms.toneMappingExposure.value, 1.2);
  assert.equal(passes[0].renderToScreen, false); assert.equal(passes[1].renderToScreen, false);
  assert.deepEqual(passes[2].uniforms.resolution.value.toArray(), [1 / 640, 1 / 480]);
  pipeline.resize(900, 1200);
  for (const target of f.targets) { assert.equal(target.width, 900); assert.equal(target.height, 1200); }
  assert.deepEqual(passes[2].uniforms.resolution.value.toArray(), [1 / 900, 1 / 1200]);
  assert.deepEqual(pipeline.diagnostics, { pipeline: 'postprocess', effectiveSamples: 4,
    quality: 'native', sceneWidth: 900, sceneHeight: 1200 });
  const disposed = new Map();
  for (const resource of [...f.targets, passes[1].material, passes[2].material]) resource.addEventListener('dispose', () => disposed.set(resource, (disposed.get(resource) || 0) + 1));
  pipeline.dispose(); pipeline.dispose();
  assert.equal(disposed.size, 4); for (const count of disposed.values()) assert.equal(count, 1);
});

test('only the geometry pass supersamples; touch returns to native without reallocating either buffer', () => {
  const f = fixture(), p = api.createPostprocessing({ ...f, context:f.gl, width:720, height:1120 });
  const [display, scene] = f.targets;
  const tick = (count, dt, moving = false) => { for (let i=0; i<count; i++) p.render(dt, moving); };
  tick(80, .016, true);
  assert.equal(scene.width, 720);
  tick(80, .016);
  assert.equal(p.diagnostics.quality, 'enhanced');
  assert.equal(scene.width, 900);
  assert.equal(display.width, 720);
  assert.equal(display.height, 1120);
  let changes = 0;
  scene.addEventListener('dispose', () => changes++);
  tick(1, .016, true);
  assert.equal(p.diagnostics.sceneWidth, 720);
  assert.equal(scene.viewport.z, 720);
  assert.equal(scene.scissor.z, 720);
  assert.equal(scene.scissorTest, true);
  tick(80, .016);
  assert.equal(p.diagnostics.sceneWidth, 900);
  tick(1, .08);
  assert.equal(p.diagnostics.quality, 'enhanced');
  tick(40, .05);
  assert.equal(p.diagnostics.quality, 'economy');
  assert.ok(p.diagnostics.sceneWidth < 720);
  assert.equal(changes, 0);
  tick(20, .016);
  assert.equal(p.diagnostics.quality, 'economy');
  tick(240, .016);
  assert.equal(p.diagnostics.quality, 'enhanced');
  p.resize(1400, 2100);
  tick(90, .016);
  assert.equal(p.diagnostics.quality, 'native');
  assert.ok(scene.width * scene.height <= 3000000);
  p.dispose();
});

test('repeated slowdowns during supersampling keep this viewer at native resolution', () => {
  const f = fixture(), p = api.createPostprocessing({ ...f, context: f.gl, width: 720, height: 1120 });
  const steady = () => { for (let i = 0; i < 200; i++) p.render(.016); };
  for (let cycle = 0; cycle < 2; cycle++) {
    steady();
    assert.equal(p.quality, 'enhanced');
    for (let i = 0; i < 5; i++) p.render(.032);
    assert.equal(p.quality, 'native');
  }
  steady();
  assert.equal(p.quality, 'native');
  p.dispose();
});

test('optional supersampling allocation can fail once without losing the original scene or retrying every frame', () => {
  const f = fixture(), p = api.createPostprocessing({ ...f, context:f.gl, width:720, height:1120 });
  let failures = 0;
  f.gl.getError = () => { if (f.renderer.getRenderTarget()?.width > 720) { failures++; return f.gl.OUT_OF_MEMORY; } return 0; };
  for (let i=0; i<200; i++) p.render(.016);
  assert.equal(failures, 1);
  assert.equal(p.diagnostics.quality, 'native');
  assert.equal(f.targets[1].width, 720);
  assert.equal(f.renderer.getRenderTarget(), null);
  p.dispose();
});

test('initial allocation failures release both targets and every material, preserving explicit OOM', t => {
  const create = helper('createPostprocessing'), f = fixture(), resources = [], released = new Set();
  const add = EffectComposer.prototype.addPass;
  t.mock.method(EffectComposer.prototype, 'addPass', function (pass) {
    if (pass.material) resources.push(pass.material);
    return add.call(this, pass);
  });
  const set = f.renderer.setRenderTarget;
  f.renderer.setRenderTarget = value => {
    if (value && !resources.includes(value)) {
      resources.push(value); value.addEventListener('dispose', () => released.add(value));
      resources.filter(x => x.isMaterial).forEach(x => x.addEventListener('dispose', () => released.add(x)));
    }
    set(value);
  };
  let checks = 0;
  f.gl.getError = () => ++checks === 2 ? f.gl.OUT_OF_MEMORY : 0;
  assert.throws(() => create({ ...f, context: f.gl, width: 640, height: 480 }), error => {
    assert.equal(error.stage, 'postprocess'); assert.equal(error.phase, 'init'); assert.equal(error.code, 'OUT_OF_MEMORY'); return true;
  });
  assert.ok(resources.length >= 4); for (const resource of resources) assert.ok(released.has(resource));
  assert.equal(f.renderer.getRenderTarget(), null);
});

test('incomplete framebuffer is initialization failure, never mislabeled allocation', () => {
  const create = helper('createPostprocessing'), f = fixture();
  f.gl.checkFramebufferStatus = () => 0x8cd6;
  assert.throws(() => create({ ...f, context: f.gl, width: 640, height: 480 }), error => {
    assert.equal(error.stage, 'postprocess'); assert.equal(error.code, 'FRAMEBUFFER_INCOMPLETE_ATTACHMENT'); return true;
  });
});

test('first fullscreen shader failure is postprocess init but model shader failures never downgrade', () => {
  const create = helper('createPostprocessing');
  for (const fullscreen of [false, true]) {
    const f = fixture(), original = f.renderer.render;
    f.renderer.render = object => {
      if (!!object.isMesh === fullscreen) throw Object.assign(new Error('shader broken'), { stage: 'shader', code: 'SHADER_COMPILE_FAILED' });
      original(object);
    };
    const pipeline = create({ ...f, context: f.gl, width: 640, height: 480 });
    assert.throws(() => pipeline.render(0), error => {
      assert.equal(error.stage, fullscreen ? 'postprocess' : 'shader'); return true;
    });
    pipeline.dispose();
  }
});

test('resize and later render failures dispose targets and retain render phase', () => {
  const create = helper('createPostprocessing');
  for (const operation of ['resize', 'render']) {
    const f = fixture(), pipeline = create({ ...f, context: f.gl, width: 640, height: 480 });
    pipeline.render(0);
    let releases = 0; f.targets.forEach(target => target.addEventListener('dispose', () => releases++));
    if (operation === 'resize') f.gl.getError = () => f.gl.OUT_OF_MEMORY;
    else f.renderer.render = () => { throw new Error('draw failed'); };
    assert.throws(() => operation === 'resize' ? pipeline.resize(900, 1200) : pipeline.render(1), error => {
      assert.equal(error.phase, 'render'); return true;
    });
    assert.ok(releases >= 2); pipeline.dispose();
  }
});

test('partial pass initialization releases all passes including the composer copy material', t => {
  const create = helper('createPostprocessing'), f = fixture(), released = new Set(), resources = [];
  const add = EffectComposer.prototype.addPass;
  t.mock.method(EffectComposer.prototype, 'addPass', function (pass) {
    if (!resources.length) {
      resources.push(this.renderTarget1, this.renderTarget2, this.copyPass.material);
      resources.forEach(resource => resource.addEventListener('dispose', () => released.add(resource)));
    }
    if (pass.material) {
      resources.push(pass.material); pass.material.addEventListener('dispose', () => released.add(pass.material));
    }
    add.call(this, pass);
    if (pass instanceof ShaderPass) throw new Error('pass initialization failed');
  });
  assert.throws(() => create({ ...f, context: f.gl, width: 640, height: 480 }), { stage: 'postprocess', phase: 'init' });
  assert.equal(resources.length, 5); assert.equal(released.size, 5);
});

test('real browser compiles production shaders, renders nonblank framed models, resizes and releases targets', {
  skip: !process.env.MODEL_RENDER_BROWSER,
}, async t => {
  const { createServer } = await import('node:http');
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath, pathToFileURL } = await import('node:url');
  const { resolve } = await import('node:path');
  const { build } = await import('esbuild');
  const { chromium } = await import(pathToFileURL(process.env.MODEL_RENDER_PLAYWRIGHT).href);
  const root = fileURLToPath(new URL('../', import.meta.url));
  const model = await readFile(process.env.MODEL_RENDER_TEST_GLB);
  const environment = await readFile(new URL('../src/package-model/wxcomponents/three-scene/room-environment.bin', import.meta.url));
  const result = await build({ stdin: { resolveDir: root, contents: `
    import { createBoxScene } from './src/package-model/three/box-scene.js';
    import { decodeEnvironment } from './src/package-model/three/environment.js';
    import metadata from './src/package-model/three/room-environment.json';
    import profile from './src/config/model-render-profile.json';
    let environmentData;
    window.boot = async ({ width, height, displayWidth, displayHeight, postprocessing = true, antialias = true, unsupported = false }) => {
      window.runtime?.dispose();
      const canvas = document.createElement('canvas'); document.body.replaceChildren(canvas);
      const gl = canvas.getContext('webgl2', { antialias, preserveDrawingBuffer: true });
      if (unsupported) {
        const extension = gl.getExtension.bind(gl);
        gl.getExtension = name => /EXT_color_buffer_(?:half_)?float/.test(name) ? null : extension(name);
      }
      environmentData ||= decodeEnvironment(await (await fetch('/environment.bin')).arrayBuffer(), metadata);
      window.gl = gl;
      window.runtime = await createBoxScene({canvas, context: gl, buffer: await (await fetch('/model.glb')).arrayBuffer(),
        width, height, displayWidth, displayHeight, postprocessing, antialias, environmentData, profile,
        config: { default_pose: 'closed' } });
      return { ...runtime.renderingDiagnostics, lighting: runtime.lightingDiagnostics, hasAnimation: runtime.hasAnimation };
    };
    window.pixels = () => {
      const canvas = document.querySelector('canvas'), copy = document.createElement('canvas');
      copy.width = canvas.width; copy.height = canvas.height;
      const ctx = copy.getContext('2d'); ctx.drawImage(canvas, 0, 0);
      const bytes = ctx.getImageData(0, 0, copy.width, copy.height).data;
      const background = Array.from(bytes.slice(0, 3));
      let count = 0, minX = copy.width, minY = copy.height, maxX = 0, maxY = 0, hash = 0;
      for (let y = 0; y < copy.height; y += 3) for (let x = 0; x < copy.width; x += 3) {
        const i = (y * copy.width + x) * 4;
        hash = (Math.imul(hash, 31) + bytes[i] + bytes[i + 1] * 3 + bytes[i + 2] * 7) | 0;
        if (Math.abs(bytes[i] - background[0]) + Math.abs(bytes[i + 1] - background[1]) + Math.abs(bytes[i + 2] - background[2]) < 50) continue;
        count++; minX = Math.min(x, minX); minY = Math.min(y, minY); maxX = Math.max(x, maxX); maxY = Math.max(y, maxY);
      }
      return { count, minX, minY, maxX, maxY, hash, width: copy.width, height: copy.height, background };
    };
    window.ready = true;
  ` }, bundle: true, write: false, format: 'iife', platform: 'browser' });
  const server = createServer((request, response) => {
    if (request.url === '/engine.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(result.outputFiles[0].contents); }
    else if (request.url === '/model.glb') response.end(model);
    else if (request.url === '/environment.bin') response.end(environment);
    else { response.setHeader('Content-Type', 'text/html'); response.end('<style>body{margin:0;background:#ededee}canvas{display:block}</style><script src="/engine.js"></script>'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  const errors = [], reports = [];
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.MODEL_RENDER_CHROMIUM,
      args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    const page = await browser.newPage();
    page.setDefaultTimeout(120000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.addInitScript(() => {
      window.liveTargets = new Map();
      const prototype = WebGL2RenderingContext.prototype;
      for (const kind of ['Framebuffer', 'Renderbuffer']) {
        const create = prototype['create' + kind], remove = prototype['delete' + kind];
        prototype['create' + kind] = function (...args) { const value = create.apply(this, args); window.liveTargets.set(value, { kind, stack: new Error().stack }); return value; };
        prototype['delete' + kind] = function (value) { window.liveTargets.delete(value); return remove.call(this, value); };
      }
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.waitForFunction(() => window.ready);
    for (const [name, width, height, ratio] of [['desktop', 1024, 768, 1], ['mobile', 390, 500, 3]]) {
      await page.setViewportSize({ width, height });
      const info = await page.evaluate(options => window.boot(options), { width: width * ratio, height: height * ratio, displayWidth: width, displayHeight: height });
      assert.equal(info.pipeline, 'postprocess'); assert.equal(info.lighting.source, 'precomputed'); assert.equal(info.lighting.shadows, false);
      const before = await page.evaluate(() => window.pixels());
      const size = await page.evaluate(() => runtime.dimensionsMm);
      assert.ok(size?.length === 3 && size.every(n => n > 0 && Number.isFinite(n)));
      t.diagnostic(`${name} closed dimensions (mm): ${size.map(Math.round).join(' x ')}`);
      assert.deepEqual(before.background, [237, 240, 242], 'postprocessing must preserve the approved unlit clear background');
      assert.ok(before.count > 1000, `${name} model is blank`);
      assert.ok(before.minX > 5 && before.minY > 5 && before.maxX < before.width - 5 && before.maxY < before.height - 5, `${name} model is clipped`);
      const detail = await page.evaluate(() => {
        for (let i=1; i<=43; i++) runtime.render(16*i);
        return { ...runtime.renderingDiagnostics, pixels:window.pixels(), error:gl.getError() };
      });
      assert.equal(detail.quality, 'enhanced');
      assert.ok(detail.sceneWidth > detail.width && detail.sceneWidth * detail.sceneHeight <= 3000000);
      assert.equal(detail.error, 0);
      assert.deepEqual(detail.pixels.background, before.background);
      assert.ok(Math.abs(detail.pixels.count / before.count - 1) < .05);
      await page.evaluate(() => { runtime.command({type:'reset'}); runtime.render(0); });
      await page.evaluate(() => { for (let i = 1; i <= 20; i++) runtime.render(i * 100); });
      const resized = await page.evaluate(() => ({ ...runtime.renderingDiagnostics, pixels:window.pixels() }));
      assert.equal(resized.quality, 'economy');
      assert.deepEqual(resized.pixels.background, before.background);
      assert.ok(Math.abs(resized.pixels.count / before.count - 1) < .1);
      assert.notEqual((await page.evaluate(() => window.pixels())).hash, before.hash);
      const state = await page.evaluate(() => runtime.getState());
      await page.mouse.move(width * .35, height * .45); await page.mouse.down();
      await page.mouse.move(width * .7, height * .6, { steps: 6 }); await page.mouse.up();
      const moved = await page.evaluate(() => { runtime.render(2100); return runtime.getState(); });
      assert.ok(Math.abs(moved.yaw - state.yaw) > .01);
      await page.evaluate(() => {
        runtime.command({ type: 'reset' }); runtime.command({ type: 'seek', value: 1 }); runtime.render(2200);
      });
      const opened = await page.evaluate(() => window.pixels());
      assert.deepEqual(await page.evaluate(() => runtime.dimensionsMm), size);
      assert.ok(opened.count > 1000 && opened.minX > 5 && opened.minY > 5 && opened.maxX < opened.width - 5 && opened.maxY < opened.height - 5);
      if (process.env.MODEL_RENDER_SCREENSHOTS) await page.screenshot({ path: resolve(process.env.MODEL_RENDER_SCREENSHOTS, `${name}-postprocess.png`) });
      await page.evaluate(() => { runtime.resize({ width: 720, height: 960, displayWidth: 360, displayHeight: 480 }); runtime.render(2300); });
      assert.equal(await page.evaluate(() => runtime.renderingDiagnostics.width), 720);
      await page.evaluate(() => runtime.dispose());
      // r186 retains three empty copy/read helper framebuffers created in initGLContext.
      // They are context-owned, not composer targets; do not force context loss here.
      assert.equal(await page.evaluate(() => [...window.liveTargets.values()].filter(value => !value.stack.includes('at initGLContext')).length), 0, 'render targets leaked after disposal');
      reports.push({ name, info, before, opened });
    }
    for (const options of [{ postprocessing: false }, { unsupported: true }, { postprocessing: false, antialias: false }]) {
      const info = await page.evaluate(options => window.boot({ width: 720, height: 960, displayWidth: 360, displayHeight: 480, ...options }), options);
      assert.equal(info.pipeline, 'direct');
      const directPixels = await page.evaluate(() => window.pixels());
      assert.ok(directPixels.count > 1000); assert.deepEqual(directPixels.background, [237, 240, 242]);
      if (options.antialias === false) { assert.equal(info.antialias, false); assert.equal(info.effectiveSamples, 0); }
      await page.evaluate(() => runtime.dispose());
      assert.equal(await page.evaluate(() => [...window.liveTargets.values()].filter(value => !value.stack.includes('at initGLContext')).length), 0);
      reports.push({ options, info });
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ browserRendering: reports, consoleErrors: errors }));
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
