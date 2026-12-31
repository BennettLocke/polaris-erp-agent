import type {Object3D} from "three";
export type Region = {board: number[]; size: number[]; outline: number[][]; source: string};
export type BoxFace = {meshes?:Array<{parent:import("three").Mesh;geometry:import("three").BufferGeometry;matrix:import("three").Matrix4}>;part:import("three").Mesh;region:Region & {triangles:Set<number>};
  center:import("three").Vector3;x:import("three").Vector3;y:import("three").Vector3;z:import("three").Vector3;
  width:number;height:number};
export function proofFaces(root: Object3D, strict: boolean, issues?: string[]): Record<string, BoxFace>;
export function sameBoard(a: Region, b: Region): boolean;
