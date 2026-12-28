// Both viewers aim their lights at the origin. Fit a rotation-independent sphere
// including off-centre bags, without changing the visible spot cone.
export function fitShadowCamera(light, bounds) {
  const { shadow, position } = light;
  const { min, max } = bounds;
  const radius = Math.hypot(...['x', 'y', 'z'].map(k => Math.max(Math.abs(min[k]), Math.abs(max[k])))) * 1.05;
  const distance = position.length();
  const camera = shadow.camera;
  camera.near = Math.max(.01, distance - radius);
  // Receivers lie beyond the caster sphere at grazing angles. Reserve the
  // studio's 30-unit depth range and expand it for oversized combinations.
  camera.far = Math.max(30, distance + radius * 4);
  if (light.isSpotLight) {
    const angle = Math.asin(Math.min(.9999, radius / distance));
    shadow.focus = Math.min(1.56, Math.max(angle, light.angle)) / light.angle;
  } else {
    Object.assign(camera, { left: -radius, right: radius, top: radius, bottom: -radius });
  }
  camera.updateProjectionMatrix();
}
