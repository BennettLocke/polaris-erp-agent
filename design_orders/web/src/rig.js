import { fitShadowCamera } from './shadow-camera.js';
import * as THREE from 'three';
import { kelvinColor, reflectionYaw, wrap } from './studio-profile.js';

export function createRig(scene, renderer, ground, environments) {
  const fill = new THREE.HemisphereLight();
  scene.add(fill);
  const lamps = [];
  const angles = [];
  const { degToRad, radToDeg } = THREE.MathUtils;
  const up = new THREE.Vector3(0,1,0), right = new THREE.Vector3(1,0,0);
  let specs = [], activeReflection;

  function orient(yaw, pitch, force = false) {
    if (activeReflection && (force || activeReflection.mode === 'follow')) {
      scene.environmentRotation.set(0, degToRad(reflectionYaw(activeReflection, yaw)), 0);
    }
    for (let i = 0; i < lamps.length; i++) {
      const spec = specs[i];
      if (!force && spec.follow === 'fixed') continue;
      const live = angles[i], position = lamps[i].position;
      live.azimuth = spec.azimuth;
      live.elevation = spec.elevation;
      if (spec.follow === 'horizontal') {
        const delta = wrap(yaw - spec.anchorYaw);
        live.azimuth = Math.abs(delta) < 1e-8 ? spec.azimuth : wrap(spec.azimuth + delta);
      }
      position.setFromSphericalCoords(spec.distance, degToRad(90 - live.elevation), degToRad(live.azimuth));
      if (spec.follow === 'full') {
        // Transform from the original camera basis into the current one, without accumulating deltas.
        position.applyAxisAngle(up, -degToRad(spec.anchorYaw))
          .applyAxisAngle(right, degToRad(spec.anchorPitch - pitch))
          .applyAxisAngle(up, degToRad(yaw));
        live.azimuth = radToDeg(Math.atan2(position.x,position.z));
        live.elevation = radToDeg(Math.atan2(position.y,Math.hypot(position.x,position.z)));
      }
    }
  }
  const types = { directional: THREE.DirectionalLight, point: THREE.PointLight, spot: THREE.SpotLight };
  function remove(light) {
    scene.remove(light);
    light.dispose();
  }
  function apply(profile, solo = -1) {
    const { lights, reflection, shadows = { enabled: false } } = profile;
    specs = lights;
    activeReflection = reflection;
    if (environments) scene.environment = environments.get(reflection.mode);
    while (lamps.length > lights.length) {
      remove(lamps.pop());
      angles.pop();
    }
    let shadow = false;
    lights.forEach((spec, i) => {
      const Type = types[spec.type ?? "directional"];
      if (lamps[i]?.constructor !== Type) {
        if (lamps[i]) remove(lamps[i]);
        lamps[i] = new Type();
        scene.add(lamps[i]);
      }
      const light = lamps[i];
      light.visible = solo < 0 ? spec.enabled !== false : solo === i;
      angles[i] ??= { azimuth: 0, elevation: 0 };
      light.color.set(spec.kelvin ? kelvinColor(spec.kelvin) : spec.color);
      // Normalize local light intensity to the seven-unit studio reference distance.
      light.intensity = spec.intensity * (light.isDirectionalLight ? 1 : 49);
      if (light.isSpotLight) {
        light.angle = THREE.MathUtils.degToRad(spec.cone);
        light.penumbra = .55;
      }
      light.castShadow = shadows.enabled && i === 0 && light.visible && !light.isPointLight;
      if (light.castShadow) {
        shadow = true;
        const {mapSize, bias, normalBias, radius} = shadows;
        light.shadow.mapSize.set(mapSize, mapSize);
        Object.assign(light.shadow, {bias, normalBias, radius});
      }
    });
    orient(profile.view.front + profile.view.yaw, profile.view.pitch, true);
    fill.intensity = profile.fill.enabled && solo < 0 ? profile.fill.intensity : 0;
    fill.color.set(profile.fillSky);
    fill.groundColor.set(profile.fillGround);
    scene.environmentIntensity = reflection.enabled && solo < 0 ? reflection.intensity : 0;
    scene.background.set(profile.background);
    renderer.toneMappingExposure = profile.exposure;
    renderer.shadowMap.enabled = ground.visible = shadow;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    if (shadow) ground.material.opacity = shadows.opacity;
  }
  function fit(bounds) {
    if (!ground.visible || bounds.isEmpty()) return;
    fitShadowCamera(lamps[0], bounds);
    const span = bounds.min.distanceTo(bounds.max);
    ground.position.y = bounds.min.y - span * .001;
    ground.scale.setScalar(span * 40);
  }
  return { apply, fit, orient, angles, dispose() { lamps.splice(0).forEach(remove); remove(fill); } };
}
