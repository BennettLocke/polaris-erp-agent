import type {Object3D,Mesh} from "three";
import type {BoxFace} from "./proof-material.js";
import type {Binding} from "../workbench-layout";
export function modelMeshes(root:Object3D):Mesh[];
export function pickedFace(part:Mesh,binding:Binding):BoxFace;
