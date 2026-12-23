import { ACESFilmicToneMapping, Color, HalfFloatType, Matrix3, NoColorSpace, Vector2, Vector3, WebGLRenderTarget } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';

const attempt = callback => { try { callback(); } catch { /* Finish teardown after context loss. */ } };

// Invert the exact r186 ACES matrices and RRT/ODT rational fit for unlit clears.
const inverseInput = new Matrix3().set(.59719, .35458, .04823, .07600, .90834, .01566, .02840, .13383, .83777).invert();
const inverseOutput = new Matrix3().set(1.60475, -.53108, -.07367, -.10208, 1.10813, -.00605, -.00327, -.07276, 1.07602).invert();

export function compensateBackground(color, exposure, target = new Color()) {
  const value = new Vector3(color.r, color.g, color.b).applyMatrix3(inverseOutput);
  const inverseFit = channel => {
    const a = 1 - .983729 * channel, b = .0245786 - .432951 * channel, c = -.000090537 - .238081 * channel;
    return (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
  };
  value.set(inverseFit(value.x), inverseFit(value.y), inverseFit(value.z)).applyMatrix3(inverseInput).multiplyScalar(.6 / exposure);
  if (!(exposure > 0) || !value.toArray().every(channel => Number.isFinite(channel) && channel >= 0)) throw new Error('Constant background cannot be represented by the ACES pipeline');
  return target.setRGB(value.x, value.y, value.z);
}

export function probePostprocessing(context, { antialias = true } = {}) {
  let supported = false;
  try {
    supported = !!(context.getExtension?.('EXT_color_buffer_float') || context.getExtension?.('EXT_color_buffer_half_float'));
  } catch { /* Some native adapters do not expose optional extensions. */ }
  if (!supported) return { supported: false, samples: 0 };
  let samples = 0;
  if (antialias) try {
    const color = Array.from(context.getInternalformatParameter(context.RENDERBUFFER, context.RGBA16F, context.SAMPLES) || []);
    const depth = Array.from(context.getInternalformatParameter(context.RENDERBUFFER, context.DEPTH_COMPONENT24, context.SAMPLES) || []);
    samples = [4, 2].find(value => color.includes(value) && depth.includes(value)) || 0;
  } catch { /* Float rendering remains usable without offscreen multisampling. */ }
  return { supported: true, samples };
}

function postprocessFailure(error, phase) {
  const failure = error instanceof Error ? error : new Error(String(error?.message || error));
  failure.stage = 'postprocess';
  failure.phase = phase;
  failure.code ||= phase === 'init' ? 'POSTPROCESS_INIT_FAILED' : 'POSTPROCESS_RENDER_FAILED';
  return failure;
}

function checkAllocation(context) {
  const code = context.getError();
  if (!code) return;
  const error = new Error(code === context.OUT_OF_MEMORY ? 'OUT_OF_MEMORY allocating postprocess render target' : `Postprocess WebGL error: 0x${code.toString(16)}`);
  error.code = code === context.OUT_OF_MEMORY ? 'OUT_OF_MEMORY' : 'POSTPROCESS_GL_ERROR';
  throw error;
}

// Downsample the active portion of the scene before ACES. Keep the output
// and FXAA passes at canvas resolution, including during touch/animation.
function configureResampling(output) {
  const scale = new Vector2(1, 1), offset = new Vector2(), edge = new Vector2(1, 1);
  output.uniforms.sceneScale = { value: scale };
  output.uniforms.sampleOffset = { value: offset };
  output.uniforms.sceneEdge = { value: edge };
  output.material.fragmentShader = output.material.fragmentShader
    .replace('uniform sampler2D tDiffuse;', `
      uniform sampler2D tDiffuse;
      uniform vec2 sceneScale;
      uniform vec2 sceneEdge;
      uniform vec2 sampleOffset;`)
    .replace('gl_FragColor = texture2D( tDiffuse, vUv );', `
      vec2 uv = vUv * sceneScale;
      if (sampleOffset.x > 0.0) {
        vec2 d = sampleOffset;
        gl_FragColor = 0.25 * (texture2D(tDiffuse, uv + d) + texture2D(tDiffuse, uv - d)
          + texture2D(tDiffuse, uv + vec2(d.x, -d.y)) + texture2D(tDiffuse, uv + vec2(-d.x, d.y)));
      } else {
        gl_FragColor = texture2D(tDiffuse, min(uv, sceneEdge));
      }`);
  return (target, w, h, enhanced) => {
    target.viewport.set(0, 0, w, h);
    target.scissor.copy(target.viewport);
    target.scissorTest = w !== target.width || h !== target.height;
    scale.set(w / target.width, h / target.height);
    edge.set((w - .5) / target.width, (h - .5) / target.height);
    if (enhanced) offset.set(.25 / target.width, .25 / target.height);
    else offset.set(0, 0);
  };
}

export function createPostprocessing({ renderer, context, scene, camera, width, height, antialias = true }) {
  const capability = probePostprocessing(context, { antialias });
  if (!capability.supported) return null;
  let target, composer, fxaa, disposed = false, initialized = false;
  const passes = [];
  const sourceBackground = new Color(), clearBackground = new Color();
  let backgroundExposure = null;
  let setViewport, quality = 'native', upgradeBlocked = false;
  let fast = 0, slow = 0, cooldown = 0, overloads = 0;
  function dispose() {
    if (disposed) return;
    disposed = true;
    passes.forEach(pass => attempt(() => pass.dispose()));
    if (composer) {
      // Composer.dispose does not dispose user passes or its timer.
      attempt(() => composer.renderTarget1.dispose());
      attempt(() => composer.renderTarget2.dispose());
      attempt(() => composer.copyPass.dispose());
      attempt(() => composer.timer.dispose());
    } else attempt(() => target?.dispose());
  }
  function validateTargets(targets = [composer.renderTarget1, composer.renderTarget2]) {
    const previous = renderer.getRenderTarget();
    try {
      for (const buffer of targets) {
        renderer.setRenderTarget(buffer);
        checkAllocation(context);
        const status = context.checkFramebufferStatus(context.FRAMEBUFFER);
        if (status !== context.FRAMEBUFFER_COMPLETE) {
          const error = new Error(`Incomplete postprocess framebuffer: 0x${status.toString(16)}`);
          error.code = status === 0x8cd6 ? 'FRAMEBUFFER_INCOMPLETE_ATTACHMENT' : 'FRAMEBUFFER_INCOMPLETE';
          throw error;
        }
      }
    } finally { renderer.setRenderTarget(previous); }
  }
  function setQuality(next, force = false) {
    if (!force && quality === next) return;
    // Two swaps per frame: readBuffer always starts on the geometry target.
    const sceneTarget = composer.renderTarget2;
    // A single-sample device saves less memory on the output pass.
    const ratio = next === 'enhanced'
      ? Math.min(capability.samples ? 1.25 : 1.15, Math.sqrt(3000000 / (width * height)), 4096 / Math.max(width, height))
      : next === 'economy' ? .85 : 1;
    const w = Math.floor(width * ratio), h = Math.floor(height * ratio);
    if (next === 'enhanced' && (upgradeBlocked || ratio < 1.06 || w <= width || h <= height)) return;
    if (w > sceneTarget.width || h > sceneTarget.height) {
      // Expand at most once per size. Never reallocate on the first frame of a gesture.
      try {
        sceneTarget.setSize(w, h);
        validateTargets([sceneTarget]);
      } catch {
        upgradeBlocked = true;
        sceneTarget.setSize(width, height);
        validateTargets([sceneTarget]);
        return setQuality('native', true);
      }
    }
    setViewport(sceneTarget, w, h, next === 'enhanced');
    quality = next;
    fast = slow = 0;
  }
  function adapt(dt, moving, lastStillFrame) {
    if (!antialias) return;
    if (lastStillFrame) {
      if (quality === 'economy') setQuality('native');
      return;
    }
    if (moving) {
      fast = 0;
      if (quality === 'enhanced') setQuality('native');
    }
    if (!(dt > 0)) return;
    cooldown = Math.max(0, cooldown - dt);
    const budget = quality === 'enhanced' ? .028 : .037;
    slow = dt > budget ? slow + 1 : Math.max(0, slow - 1);
    if (slow >= 5 && quality !== 'economy') {
      cooldown = 2;
      slow = 0;
      // Avoid cycling up and down on phones that only sustain native resolution.
      if (quality === 'enhanced' && ++overloads >= 2) upgradeBlocked = true;
      setQuality(quality === 'enhanced' || Math.min(width, height) < 600 ? 'native' : 'economy');
      return;
    }
    if (cooldown || moving || quality === 'enhanced') return;
    const recover = quality === 'economy';
    fast = dt <= (recover ? .028 : .021) ? fast + dt : Math.max(0, fast - .08);
    if (fast >= .6) {
      fast = 0;
      setQuality(recover ? 'native' : 'enhanced');
    }
  }
  try {
    target = new WebGLRenderTarget(width, height, {
      type: HalfFloatType, internalFormat: 'RGBA16F', colorSpace: NoColorSpace,
      depthBuffer: true, stencilBuffer: false, samples: capability.samples,
      resolveDepthBuffer: false, storeMultisampledDepthBuffer: false,
    });
    composer = new EffectComposer(renderer, target);
    // OutputPass only draws a fullscreen triangle; it needs neither depth nor MSAA.
    composer.writeBuffer.samples = 0;
    composer.writeBuffer.depthBuffer = false;
    const render = new RenderPass(scene, camera);
    passes.push(render);
    const output = new OutputPass(); passes.push(output);
    setViewport = configureResampling(output);
    fxaa = new ShaderPass(FXAAShader); passes.push(fxaa);
    fxaa.material.toneMapped = false;
    // OutputPass owns ACES + sRGB once; FXAA consumes that display-space result.
    passes.forEach(pass => composer.addPass(pass));
    fxaa.uniforms.resolution.value.set(1 / width, 1 / height);
    validateTargets();
  } catch (error) {
    dispose();
    throw postprocessFailure(error, 'init');
  }
  return {
    get quality() { return quality; },
    get diagnostics() {
      const { z, w } = composer.renderTarget2.viewport;
      return { pipeline: 'postprocess', effectiveSamples: capability.samples, quality,
        sceneWidth: z, sceneHeight: w };
    },
    dispose,
    resize(nextWidth, nextHeight) {
      if (disposed) return;
      if (nextWidth === width && nextHeight === height) return;
      try {
        width = nextWidth; height = nextHeight;
        composer.setSize(width, height);
        setQuality('native', true);
        fxaa.uniforms.resolution.value.set(1 / width, 1 / height);
        validateTargets();
      } catch (error) {
        const phase = initialized ? 'render' : 'init';
        dispose();
        throw postprocessFailure(error, phase);
      }
    },
    render(delta, moving = false, lastStillFrame = false) {
      if (disposed) return;
      const previous = renderer.getRenderTarget(), autoClear = renderer.autoClear;
      const originalClear = renderer.clear;
      renderer.clear = function (...args) {
        if (scene.background?.isColor && renderer.toneMapping === ACESFilmicToneMapping && renderer.getRenderTarget() === composer.readBuffer) {
          if (!sourceBackground.equals(scene.background) || backgroundExposure !== renderer.toneMappingExposure) {
            compensateBackground(scene.background, renderer.toneMappingExposure, clearBackground);
            sourceBackground.copy(scene.background);
            backgroundExposure = renderer.toneMappingExposure;
          }
          const color = renderer.getClearColor(new Color()), alpha = renderer.getClearAlpha();
          try {
            renderer.setClearColor(clearBackground, 1);
            return originalClear.apply(this, args);
          } finally { renderer.setClearColor(color, alpha); }
        }
        return originalClear.apply(this, args);
      };
      // Keep model shader errors out of the quality fallback path.
      let modelFailure;
      const render = passes[0], original = render.render;
      render.render = function (...args) {
        try { return original.apply(this, args); }
        catch (error) { modelFailure = error; throw error; }
      };
      try {
        adapt(delta, moving, lastStillFrame);
        composer.render(delta);
        checkAllocation(context);
        initialized = true;
      } catch (error) {
        const phase = initialized ? 'render' : 'init';
        dispose();
        if (modelFailure === error && error.stage === 'shader') throw error;
        throw postprocessFailure(error, phase);
      } finally {
        render.render = original;
        renderer.clear = originalClear;
        renderer.autoClear = autoClear;
        attempt(() => renderer.setRenderTarget(previous));
      }
    },
  };
}
