import type { Mesh, Scene } from "three";
export function setupLights(scene: Scene, settings: object): {orient(yaw: number, pitch: number): void; dispose(): void};
export function contactShadow(width: number, depth: number): Mesh;
