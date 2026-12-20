import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

function softStudio() {
  const room = new THREE.Scene();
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

export function createEnvironments(renderer) {
  const targets = new Map();
  return {
    get(mode) {
      // Following the camera only changes the rotation of the original studio map.
      const soft = mode === 'soft';
      if (!targets.has(soft)) {
        const room = soft ? softStudio() : new RoomEnvironment();
        const pmrem = new THREE.PMREMGenerator(renderer);
        try {
          targets.set(soft, pmrem.fromScene(room, .04));
        } finally {
          pmrem.dispose();
          room.dispose();
        }
      }
      return targets.get(soft).texture;
    },
    dispose() {
      for (const target of targets.values()) target.dispose();
      targets.clear();
    }
  };
}
