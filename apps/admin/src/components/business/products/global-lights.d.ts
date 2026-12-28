import type { Scene, Box3, WebGLRenderer, Object3D, Light } from "three";
export function setupLights(scene: Scene, settings: object): {key?: Light; orient(yaw: number, pitch: number): void; dispose(): void};
export function createShadowFloor(scene: Scene, renderer: WebGLRenderer): {
  apply(key: Light | undefined, shadows: object | undefined, model: Object3D, contacts?: Object3D[]): void;
  fit(bounds: Box3): void;
  dispose(): void;
};
