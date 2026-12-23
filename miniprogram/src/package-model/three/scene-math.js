import { Box3, Sphere, Vector3 } from 'three';

export function frameSphere(radius, aspect, verticalDegrees = 40) {
  if (![radius, aspect, verticalDegrees].every(Number.isFinite)
    || radius <= 0 || aspect <= 0 || verticalDegrees <= 0 || verticalDegrees >= 180) {
    throw new Error('Invalid camera bounds');
  }
  const vertical = verticalDegrees * Math.PI / 180;
  const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * aspect);
  const distance = radius * 1.14 / Math.sin(Math.min(vertical, horizontal) / 2);
  return { distance, near: Math.max(radius / 1000, .00001), far: distance + radius * 100 };
}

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

export function animationBounds(root, animation) {
  if (!animation) {
    root.updateMatrixWorld(true);
    return new Box3().setFromObject(root, true);
  }
  const { time, duration } = animation.getState();
  const count = Math.min(120, Math.max(24, Math.ceil(duration * 24)));
  const times = new Set(animation.getSampleTimes());
  for (let frame = 0; frame <= count; frame++) times.add(duration * frame / count);
  const bounds = new Box3();
  try {
    for (const value of times) {
      animation.sample(value);
      // SkinnedMesh caches its box; invalidate it for each sampled skeleton pose.
      root.traverse(node => { if (node.isSkinnedMesh) node.boundingBox = null; });
      bounds.union(new Box3().setFromObject(root, true));
    }
  } finally {
    animation.sample(time);
    root.traverse(node => { if (node.isSkinnedMesh) node.boundingBox = null; });
  }
  return bounds;
}

export function normalizeBounds(original) {
  const size = original.getSize(new Vector3());
  const largest = Math.max(size.x, size.y, size.z);
  if (original.isEmpty() || !Number.isFinite(largest) || largest <= 0
    || ![...original.min, ...original.max].every(Number.isFinite)) throw new Error('Model has no visible geometry');
  const center = original.getCenter(new Vector3());
  const scale = 4 / largest;
  const bounds = original.clone();
  bounds.min.sub(center).multiplyScalar(scale);
  bounds.max.sub(center).multiplyScalar(scale);
  return { center, scale, bounds, radius: bounds.getBoundingSphere(new Sphere()).radius, groundY: bounds.min.y - .025 };
}
