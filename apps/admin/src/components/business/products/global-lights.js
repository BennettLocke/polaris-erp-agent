import * as THREE from 'three';
import { fitShadowCamera } from "../../../../../../design_orders/web/src/shadow-camera.js";

const wrap = a => ((a + 180) % 360 + 360) % 360 - 180;
const { degToRad, clamp } = THREE.MathUtils;
const up = new THREE.Vector3(0, 1, 0), right = new THREE.Vector3(1, 0, 0);
function kelvinColor(k) {
  const t = k / 100;
  const rgb = [t <= 66 ? 255 : 329.7 * (t - 60) ** -.1332,
    t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -.0755,
    t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04];
  return '#' + rgb.map(n => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('');
}

// The studio uses world angles. Always derive moving lights from the original anchor.
export function setupLights(scene, settings, primary = null) {
  const { lights, reflection } = settings;
  const lamps = lights.map((spec, i) => {
    let light;
    if (spec.type === 'point') light = new THREE.PointLight();
    else if (spec.type === 'spot') {
      light = new THREE.SpotLight();
      light.angle = degToRad(spec.cone);
      light.penumbra = .55;
    } else light = i === 0 && primary ? primary : new THREE.DirectionalLight();
    if (!light.parent) scene.add(light);
    light.color.set(spec.kelvin ? kelvinColor(spec.kelvin) : spec.color);
    light.intensity = spec.intensity * (light.isDirectionalLight ? 1 : 49);
    return light;
  });
  if (primary) primary.visible = lamps[0] === primary;
  const follows = reflection.mode === 'follow' || lights.some(l => l.follow && l.follow !== 'fixed');
  function orient(yaw, pitch, initial = false) {
    if (!initial && !follows) return;
    const rotation = reflection.mode === 'follow' ? reflection.yaw + wrap(yaw - reflection.anchorYaw) : reflection.yaw;
    scene.environmentRotation.set(0, degToRad(rotation), 0);
    for (let i = 0; i < lights.length; i++) {
      const spec = lights[i];
      if (!initial && (!spec.follow || spec.follow === 'fixed')) continue;
      const delta = spec.follow === 'horizontal' ? wrap(yaw - spec.anchorYaw) : 0;
      const p = lamps[i].position;
      p.setFromSphericalCoords(spec.distance, degToRad(90 - spec.elevation), degToRad(spec.azimuth + delta));
      if (spec.follow === 'full') p.applyAxisAngle(up, -degToRad(spec.anchorYaw))
        .applyAxisAngle(right, degToRad(spec.anchorPitch - pitch)).applyAxisAngle(up, degToRad(yaw));
    }
  }
  orient(settings.view.front + settings.view.yaw, settings.view.pitch, true);
  return {
    key: lamps[0], orient,
    dispose() {
      for (const lamp of lamps) if (lamp !== primary) lamp.removeFromParent().dispose();
    }
  };
}

export function createShadowFloor(scene, renderer) {
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
    new THREE.ShadowMaterial({ depthWrite: false }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  ground.visible = false;
  scene.add(ground);
  let key;
  return {
    apply(light, settings, model, contacts = []) {
      key = light;
      const enabled = !!(settings?.enabled && (key?.isSpotLight || key?.isDirectionalLight));
      renderer.shadowMap.enabled = ground.visible = enabled;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      if (key) key.castShadow = enabled;
      model.traverse(node => {
        if (node.isMesh && node !== ground) node.castShadow = node.receiveShadow = enabled && !contacts.includes(node);
      });
      for (const contact of contacts) contact.visible = !enabled;
      if (!enabled) return;
      const { mapSize, radius, bias, normalBias, opacity } = settings;
      ground.material.opacity = opacity;
      key.shadow.mapSize.set(mapSize, mapSize);
      Object.assign(key.shadow, { radius, bias, normalBias });
    },
    fit(bounds) {
      if (!ground.visible || bounds.isEmpty()) return;
      fitShadowCamera(key, bounds);
      const span = bounds.min.distanceTo(bounds.max);
      ground.position.y = bounds.min.y - span * .001;
      ground.scale.setScalar(span * 40);
    },
    dispose() {
      ground.removeFromParent();
      ground.geometry.dispose();
      ground.material.dispose();
    },
  };
}
