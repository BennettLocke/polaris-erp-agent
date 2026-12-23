import { createBoxScene } from './box-scene.js';
import { createArScene as createArRuntime } from './ar-scene.js';
import { createNativeController } from './native-controller.js';
import { createArProbeScene } from './ar-probe.js';
import profile from '../../config/model-render-profile.json';
import { createLightingLoader } from './lighting-assets.js';

const withLighting = createLightingLoader();

export function createScene(options) {
  return createNativeController(options, { createScene: async params => {
    return createBoxScene({ ...params, ...await withLighting(params, options.api) });
  }, profile });
}
export const engineVersion = '0.186.1';

export function createARProbe(options) {
  return createNativeController({ ...options, mode: 'probe' }, { createScene: createArProbeScene, profile });
}

export function createARScene(options) {
  return createNativeController({ ...options, mode: 'ar' }, {
    createScene: async params => {
      let lighting;
      try { lighting = await withLighting(params, options.api); }
      catch (error) { throw Object.assign(new Error('AR environment resource could not be loaded'), { stage: 'renderer', code: 'AR_ENVIRONMENT_FAILED', cause: error }); }
      return createArRuntime({ ...params, ...lighting, onSessionError: params.onRuntimeError });
    }, profile,
  });
}
