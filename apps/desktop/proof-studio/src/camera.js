import { MathUtils, Box3, Vector3 } from 'three';
import { frameSphere } from './viewer-math.js';
import { clamp, wrap } from './studio-profile.js';

// Invalid optional bounds return null so callers can retain radius-only framing.
export function frameYawBounds(bounds, aspect, verticalDegrees = 40, pitch = 0) {
  if (!(bounds instanceof Box3) || !(bounds.min instanceof Vector3) || !(bounds.max instanceof Vector3) || bounds.isEmpty()
    || ![...bounds.min, ...bounds.max].every(Number.isFinite)) return null;
  const size = bounds.getSize(new Vector3());
  if (!Number.isFinite(size.length()) || size.length() <= 0) return null;
  if (![aspect, verticalDegrees, pitch].every(Number.isFinite)
    || aspect <= 0 || verticalDegrees <= 0 || verticalDegrees >= 180 || Math.abs(pitch) > Math.PI / 2) {
    throw new Error('Invalid camera bounds');
  }
  const radial = Math.hypot(Math.max(Math.abs(bounds.min.x), Math.abs(bounds.max.x)),
    Math.max(Math.abs(bounds.min.z), Math.abs(bounds.max.z)));
  const radius = Math.hypot(radial, Math.max(Math.abs(bounds.min.y), Math.abs(bounds.max.y)));
  const near = Math.max(radius / 1000, .00001);
  const vertical = Math.tan(verticalDegrees * Math.PI / 360) * .92;
  const forward = new Vector3(0, Math.sin(pitch), Math.cos(pitch));
  const right = new Vector3(1, 0, 0), up = new Vector3(0, Math.cos(pitch), -Math.sin(pitch));
  // The full yaw envelope is a cylinder. Its support is exact for every azimuth.
  const support = normal => radial * Math.hypot(normal.x, normal.z)
    + Math.max(bounds.min.y * normal.y, bounds.max.y * normal.y);
  let distance = support(forward) + near;
  // Perspective edge: distance >= max_p (forward +/- axis / safeTan).p.
  // safeTan reserves 4% of the viewport at each edge, not a distance multiplier.
  for (const [axis, tangent] of [[right, vertical * aspect], [up, vertical]]) {
    for (const sign of [-1, 1]) distance = Math.max(distance, support(forward.clone().addScaledVector(axis, sign / tangent)));
  }
  return { distance, near, far: distance + radius * 100 };
}

// A wide, asymmetric arrangement needs only the projected extent of the two objects,
// not the empty space inside their full turntable envelope.
export function compositionDistance(parts, view, aspect, fov) {
  const forward = new Vector3().setFromSphericalCoords(1,
    MathUtils.degToRad(90 - view.pitch), MathUtils.degToRad(view.front + view.yaw));
  const yaw = MathUtils.degToRad(view.front + view.yaw);
  const right = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  const up = new Vector3().crossVectors(forward, right);
  const tan = Math.tan(MathUtils.degToRad(fov / 2)) * .86;
  let distance = 0;
  for (const { min, max } of parts) {
    for (const x of [min.x,max.x]) for (const y of [min.y,max.y]) for (const z of [min.z,max.z]) {
      const p = new Vector3(x, y, z);
      const extent = Math.max(Math.abs(p.dot(right)) / aspect, Math.abs(p.dot(up)));
      distance = Math.max(distance, p.dot(forward) + extent / tan);
    }
  }
  return distance;
}

export function createCameraRig(camera, controls, renderer, container) {
  let radius = 2, bounds;
  let parts, reference;
  let printing = false;
  // Keep sub-millimetre lettering distinguishable from the lid at normal viewing distances.
  const nearPlane = near => printing ? Math.max(near,radius*.025) : near;
  const fit = () => {
    const frame = frameYawBounds(bounds,camera.aspect,camera.fov,MathUtils.degToRad(32))
      ?? frameSphere(radius * 1.02, camera.aspect, camera.fov);
    if (parts) frame.distance = compositionDistance(parts, reference, camera.aspect, camera.fov);
    return frame;
  };
  const round = v => Number(v.toFixed(4));
  function snapshot(front) {
    return {
      yaw: round(wrap(MathUtils.radToDeg(controls.getAzimuthalAngle()) - front)),
      pitch: round(clamp(90 - MathUtils.radToDeg(controls.getPolarAngle()), -75, 90)),
      zoom: round(clamp(fit().distance / controls.getDistance(), .125, 8)),
      offset: controls.target.toArray().map(n => round(clamp(n / radius, -20, 20))),
    };
  }
  function setView(view, newRadius = radius, newBounds = bounds, composition = newBounds === bounds ? parts : null) {
    bounds = newBounds;
    radius = newRadius;
    parts = composition;
    reference = view;
    const { distance, near, far } = fit();
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update(0);
    controls.minDistance = distance / 8;
    controls.maxDistance = distance * 8;
    controls.target.fromArray(view.offset).multiplyScalar(radius);
    camera.position.setFromSphericalCoords(distance / view.zoom,
      MathUtils.degToRad(90 - view.pitch), MathUtils.degToRad(view.front + view.yaw)).add(controls.target);
    camera.near = nearPlane(near);
    camera.far = far;
    camera.updateProjectionMatrix();
    controls.update(0);
    controls.enableDamping = damping;
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    const before = fit().distance;
    camera.aspect = w / h;
    const { distance, near, far } = fit();
    camera.position.sub(controls.target).multiplyScalar(distance / before).add(controls.target);
    camera.near = nearPlane(near);
    camera.far = far;
    controls.minDistance = distance / 8;
    controls.maxDistance = distance * 8;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }
  controls.minPolarAngle = .000001;
  controls.maxPolarAngle = MathUtils.degToRad(165);
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  return { snapshot, setView, resize, setPrinting(value) {
    printing = value;
    camera.near = nearPlane(fit().near);
    camera.updateProjectionMatrix();
  }, dispose: () => observer.disconnect() };
}
