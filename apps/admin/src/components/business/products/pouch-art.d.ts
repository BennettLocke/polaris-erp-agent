import type { MeshStandardMaterial, Texture } from "three";
import type { PouchRegion } from "./pouch-model";
export function pouchMaps(regions:PouchRegion[],textures:Record<string,Texture>,shared:boolean):Map<number,Texture>;
export function printFilm(material:MeshStandardMaterial,map:Texture,base?:string):MeshStandardMaterial;
