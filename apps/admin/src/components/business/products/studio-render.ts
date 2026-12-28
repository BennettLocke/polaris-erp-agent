import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export { createShadowFloor } from "./global-lights.js";

export function createStudioEnvironment(type: string) {
  if (type === 'RoomEnvironment') return new RoomEnvironment();
  if (type !== 'SoftStudio') throw new Error('Unknown studio environment');
  const room = new THREE.Scene() as THREE.Scene & { dispose(): void };
  // Four identical, broad panels in linear HDR. Keep some overhead contrast for foil.
  const shell = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: `
      varying vec3 direction;
      void main() {
        direction = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 direction;
      void main() {
        vec3 d = normalize(direction);
        float panel = max(abs(d.x), abs(d.z)) * 0.96 + d.y * 0.28;
        float sky = pow(max(d.y, 0.0), 4.0);
        float light = 0.52 + 0.18 * d.y + 0.8 * sky + 2.6 * pow(max(panel, 0.0), 10.0);
        gl_FragColor = vec4(vec3(light), 1.0);
      }`
  }));
  room.add(shell);
  room.dispose = () => {
    shell.geometry.dispose();
    shell.material.dispose();
  };
  return room;
}

// Use the final world-space envelope, independently of the distance used to frame it.
export function createDepthUpdater() {
  const eye = new THREE.Vector3();
  const axis = new THREE.Vector3();
  const size = new THREE.Vector3();
  return (camera: THREE.PerspectiveCamera, bounds: THREE.Box3) => {
    if (bounds.isEmpty()) return;
    const radius = bounds.getSize(size).length() * .5;
    if (!Number.isFinite(radius) || radius <= 0) return;

    // Panning moves the orbit target. Limit near by the closest corner along the view axis.
    camera.getWorldPosition(eye);
    camera.getWorldDirection(axis).negate();
    const { min, max } = bounds;
    const closest = axis.x * (axis.x > 0 ? max.x : min.x)
                  + axis.y * (axis.y > 0 ? max.y : min.y)
                  + axis.z * (axis.z > 0 ? max.z : min.z);
    const gap = axis.dot(eye) - closest;
    const limit = gap > 0 ? gap * .5 : radius / 1000;
    const near = Math.min(camera.far * .5, Math.max(.00001, Math.min(radius * .025, limit)));
    if (camera.near === near) return;
    camera.near = near;
    camera.updateProjectionMatrix();
  };
}

// The same yaw envelope and four-percent margin as the mini-program viewer.
export function frameBounds(bounds: THREE.Box3, aspect: number, pitch: number) {
  const half = bounds.getSize(new THREE.Vector3()).multiplyScalar(.5);
  const radial = Math.hypot(half.x, half.z), radius = half.length();
  const vertical = Math.tan(THREE.MathUtils.degToRad(20)) * .92;
  const forward = new THREE.Vector3(0, Math.sin(pitch), Math.cos(pitch));
  const right = new THREE.Vector3(1, 0, 0), up = new THREE.Vector3(0, Math.cos(pitch), -Math.sin(pitch));
  const support = (n: THREE.Vector3) => radial * Math.hypot(n.x, n.z) + half.y * Math.abs(n.y);
  const near = Math.max(radius / 1000, .00001);
  let distance = support(forward) + near;
  for (const [axis, tangent] of [[right, vertical * aspect], [up, vertical]] as const) {
    for (const sign of [-1, 1]) distance = Math.max(distance, support(forward.clone().addScaledVector(axis, sign / tangent)));
  }
  return { distance, near, far: distance + radius * 100 };
}
