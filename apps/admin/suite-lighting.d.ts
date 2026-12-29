import type { Scene, WebGLRenderer } from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
export function suiteLighting(scene:Scene,renderer:WebGLRenderer):{
  apply(profile:object):void; orient(controls:OrbitControls):void; dispose():void;
};
