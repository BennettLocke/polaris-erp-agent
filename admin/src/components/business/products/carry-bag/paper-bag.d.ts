import type { Box3, Color, Group, MeshStandardMaterial, Object3D, Texture } from "three";

export type ClosedBox = {
  size: { length: number; width: number; height: number };
  bounds: Box3;
  cover?: MeshStandardMaterial;
};
export type Dimensions = { width: number; height: number; depth: number };
export type Strap = { type: "inside" | "cord"; width: number; length: number; color: string; metal: string };
export type Finish = { mode: "cover" | "color" | "custom"; roughness: number; metalness: number };
export type BagSettings = {
  view: "bag" | "both";
  margins: number[];
  strap: Strap;
  extra: Dimensions;
  finish: Finish;
  body?: string;
};
export type BagTemplate = Omit<BagSettings, "view"> & {version:1;dimensions:Dimensions};
export function defaultStrap(dimensions: Dimensions): Strap;
export const STRAP: Strap;
export const BAG_ALLOWANCE: Dimensions;
export function measureClosedBox(root: Object3D): ClosedBox | null;
export function bagDimensions(box: ClosedBox["size"], extra?: Dimensions): Dimensions;
export function createPaperBag(dimensions: Dimensions, extra: Dimensions, options: {
  source: ClosedBox; strap: Strap; finish: Finish;
}): {
  group: Group;
  color(body: Color | string, handle: string, hardware: string): void;
  paper: MeshStandardMaterial;
  fold: MeshStandardMaterial;
  borrowed: Set<Texture>;
};
