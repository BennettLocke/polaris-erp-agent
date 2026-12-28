import * as T from 'three';
import defaults from '../../src/services/business/model_render_default.json' with { type: 'json' };
import { setupLights, createShadowFloor } from './src/components/business/products/global-lights.js';
import { createStudioEnvironment } from './src/components/business/products/studio-render.ts';

export function suiteLighting(scene, renderer, pmrem = new T.PMREMGenerator(renderer)) {
  renderer.toneMapping = T.ACESFilmicToneMapping;
  const fill = new T.HemisphereLight();
  scene.add(fill);
  const floor = createShadowFloor(scene, renderer);
  let lights, environment, key;
  return {
    apply(profile, model, bounds, contacts) {
      const s = profile?.settings ?? defaults.settings;
      const { type, sigma } = s.environment;
      if (key !== type + sigma) {
        const room = createStudioEnvironment(type);
        try {
          const next = pmrem.fromScene(room, sigma);
          scene.environment = next.texture;
          environment?.dispose();
          environment = next;
          key = type + sigma;
        } finally { room.dispose(); }
      }
      renderer.toneMappingExposure = s.exposure;
      scene.environmentIntensity = s.reflection.enabled ? s.reflection.intensity : 0;
      fill.color.set(s.fillSky);
      fill.groundColor.set(s.fillGround);
      fill.intensity = s.fill.enabled ? s.fill.intensity : 0;
      lights?.dispose();
      lights = setupLights(scene, s);
      floor.apply(lights.key, s.shadows, model, contacts);
      floor.fit(bounds);
    },
    orient(controls) {
      lights?.orient(T.MathUtils.radToDeg(controls.getAzimuthalAngle()),
        90 - T.MathUtils.radToDeg(controls.getPolarAngle()));
    },
    dispose() {
      lights?.dispose();
      floor.dispose();
      fill.removeFromParent().dispose();
      scene.environment = null;
      environment?.dispose();
      pmrem.dispose();
    },
  };
}
