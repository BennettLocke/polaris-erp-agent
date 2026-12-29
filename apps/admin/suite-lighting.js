import * as T from 'three';
import defaults from '../../src/services/business/model_render_default.json' with { type: 'json' };
import { setupLights } from './src/components/business/products/global-lights.js';
import { createStudioEnvironment } from './src/components/business/products/studio-render.ts';

function alignedSettings(settings, modelYawRad = 0) {
  if (!modelYawRad) return settings;
  const offset = T.MathUtils.radToDeg(modelYawRad);
  const rotate = angle => T.MathUtils.euclideanModulo(angle + offset + 180, 360) - 180;
  const { view, lights, reflection } = settings;
  // OrbitControls measures yaw from +Z towards +X. Rotate the initial camera
  // and follow anchors too, so the relative yaw used by setupLights is unchanged.
  return {
    ...settings,
    view: { ...view, front: rotate(view.front) },
    lights: lights.map(light => ({
      ...light, azimuth: rotate(light.azimuth), anchorYaw: rotate(light.anchorYaw),
    })),
    reflection: { ...reflection, yaw: rotate(reflection.yaw), anchorYaw: rotate(reflection.anchorYaw) },
  };
}

export function suiteLighting(scene, renderer, pmrem = new T.PMREMGenerator(renderer)) {
  renderer.toneMapping = T.ACESFilmicToneMapping;
  const fill = new T.HemisphereLight();
  scene.add(fill);
  let lights, environment, key;
  return {
    apply(profile) {
      const s = alignedSettings(profile?.settings ?? defaults.settings, profile?.modelYawRad);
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
    },
    orient(controls) {
      lights?.orient(T.MathUtils.radToDeg(controls.getAzimuthalAngle()),
        90 - T.MathUtils.radToDeg(controls.getPolarAngle()));
    },
    dispose() {
      lights?.dispose();
      fill.removeFromParent().dispose();
      scene.environment = null;
      environment?.dispose();
      pmrem.dispose();
    },
  };
}
