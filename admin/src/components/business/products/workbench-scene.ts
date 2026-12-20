import * as T from "three";
import {proofFaces, type BoxFace} from "./proof-geometry/proof-material.js";
import {pathData,type Face,type Mask,type Pattern} from "./workbench-layout";
import type {OrbitControls} from "three/addons/controls/OrbitControls.js";
import type {GLTF} from "three/addons/loaders/GLTFLoader.js";
import type {createBoxAnimation} from "./product-model-preview.helpers";

export type Viewport={w:number;h:number;zoom:number;dx:number;dy:number};
export type Scan={faces:Face[];dimensions:number[];error?:string};
export type SceneTools={
  inspect:(scan:Scan)=>void; pick?:(index:number,count:number)=>void;
  focus?:string; viewport?:Viewport; pattern:Pattern; mask?:Mask; key?:string;
};
type Motion=ReturnType<typeof createBoxAnimation>;

export function scanModel(root:T.Object3D,anim:Motion){
  const pose=anim?.getState();
  if(anim&&pose)anim.sample(pose.duration);
  root.updateMatrixWorld(true);
  const size=new T.Box3().setFromObject(root,true).getSize(new T.Vector3());
  const dimensions=[size.x,size.z,size.y].map(v=>Math.round(v*10000)/10);
  let parts:Record<string,BoxFace>={};
  const scan:Scan={dimensions,faces:[]};
  try{
    parts=proofFaces(root,true);
    scan.faces=Object.entries(parts).map(([key,{region:{board,outline,size,source}}])=>({key,board,outline,size,source}));
  }catch(e){scan.error=(e as Error).message;}
  finally{if(anim&&pose)anim.sample(pose.time);}
  return {parts,scan};
}

function testMesh(f:BoxFace,area:Mask,pattern:Pattern){
  const [w,h]=f.region.board;
  const canvas=document.createElement("canvas"),scale=1536/Math.max(w,h);
  canvas.width=Math.ceil(w*scale);canvas.height=Math.ceil(h*scale);
  const c=canvas.getContext("2d")!;
  c.scale(canvas.width/w,canvas.height/h);
  const path=new Path2D(pathData(area));
  c.clip(path,"evenodd");
  c.fillStyle=pattern==="solid"?"#04b69d":"#fff9de";
  if(pattern!=="edge") c.fillRect(0,0,w,h);
  c.fillStyle="#155d62";
  if(pattern==="checker")for(let y=0;y<h;y+=10)for(let x=0;x<w;x+=10)if((x+y)%20===0)c.fillRect(x,y,10,10);
  if(pattern==="grid")for(let i=0;i<Math.max(w,h);i++){
    const line=i%10===0?.42:.095;
    c.fillRect(i,0,line,h);c.fillRect(0,i,w,line);
  }
  if(pattern==="text"){
    const font=Math.max(5,Math.min(w/9,h/5));
    c.font="bold "+font+"px sans-serif"; c.textAlign="center";
    c.fillText("↑ 正向 ABC",w/2,h/2);
    c.font=font/2+"px sans-serif"; c.fillText("左    01 02 03    右",w/2,h/2+font);
  }
  c.lineWidth=1.6;c.strokeStyle="#00f7cb";c.stroke(path);
  const uv=[],pos=[],point=new T.Vector3();
  const {attributes,index}=f.part.geometry;
  for(const start of f.region.triangles)for(let j=0;j<3;j++){
    point.fromBufferAttribute(attributes.position,index?index.getX(start+j):start+j);
    pos.push(point.x,point.y,point.z);point.sub(f.center);
    uv.push(.5+point.dot(f.x)/f.width,.5+point.dot(f.y)/f.height);
  }
  const geometry=new T.BufferGeometry()
    .setAttribute("position",new T.Float32BufferAttribute(pos,3)).setAttribute("uv",new T.Float32BufferAttribute(uv,2));
  const map=new T.CanvasTexture(canvas);map.colorSpace=T.SRGBColorSpace;
  const material=new T.MeshBasicMaterial({map,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1,
    polygonOffsetUnits:-1,toneMapped:false});
  const mesh=new T.Mesh(geometry,material);mesh.layers.enable(2);f.part.add(mesh);
  return ()=>{mesh.removeFromParent();geometry.dispose();material.dispose();map.dispose();};
}

export function sceneTools(gltf:GLTF,parts:Record<string,BoxFace>,camera:T.PerspectiveCamera,controls:OrbitControls,
  animation:Motion,sync:()=>void,get:()=>SceneTools|undefined){
  const ortho=new T.OrthographicCamera(-1,1,1,-1,.01,200);
  ortho.layers.set(2);
  let preview:string|undefined;
  let saved:{position:T.Vector3;target:T.Vector3;time?:number}|undefined;
  let active:BoxFace|undefined, prior:number|undefined, cleanup:(()=>void)|undefined;
  let current:Mask|undefined, test:Pattern="off",testKey:string|undefined;
  const canvas=controls.domElement as HTMLCanvasElement;
  const ray=new T.Raycaster();
  let start:PointerEvent|undefined, timer:number|undefined;
  let clear=()=>{};
  function down(e:PointerEvent){start=e.button===0&&e.isPrimary?e:undefined;}
  function up(e:PointerEvent){
    const handler=get()?.pick;
    if(!handler||!start||start.pointerId!==e.pointerId||Math.hypot(start.clientX-e.clientX,start.clientY-e.clientY)>4)return;
    start=undefined;
    const r=canvas.getBoundingClientRect();
    ray.setFromCamera(new T.Vector2(2*(e.clientX-r.left)/r.width-1,1-2*(e.clientY-r.top)/r.height),camera);
    const hit=ray.intersectObject(gltf.scene,true).find(v=>v.object.visible && (v.object as T.Mesh).isMesh);
    if(!hit)return;
    const material=(hit.object as T.Mesh).material;
    const id=(m:T.Material)=>gltf.parser.associations.get(m)?.materials;
    const i=id(Array.isArray(material)?material[hit.face?.materialIndex??0]:material);
    if(i===undefined)return;
    clear();window.clearTimeout(timer);
    const originals=new Map<T.MeshStandardMaterial,T.Color>();
    let count=0;
    gltf.scene.traverse(n=>{
      if(!(n instanceof T.Mesh))return;
      for(const mat of [n.material].flat())if(id(mat)===i){
        count++;
        if(mat.emissive && !originals.has(mat)){ originals.set(mat,mat.emissive.clone());mat.emissive.set("#009f86");}
      }
    });
    clear=()=>originals.forEach((color,mat)=>mat.emissive.copy(color));
    timer=window.setTimeout(clear,480);handler(i,count);
  }
  canvas.addEventListener("pointerdown",down);canvas.addEventListener("pointerup",up);
  return {
    view(){
      const tools=get();
      const face=tools?.focus?parts[tools.focus]:undefined;
      const next=tools?.pattern!=="off"?tools?.key:undefined;
      if(preview!==next && saved){
        camera.position.copy(saved.position);controls.target.copy(saved.target);controls.update(0);
        if(saved.time!==undefined){animation?.seek(saved.time);sync();}
        saved=undefined;
      }
      if(active!==face){
        if(active)active.part.layers.disable(2);
        if(!active)prior=animation?.getState().time;
        active=face;controls.enabled=!face;
        if(face)face.part.layers.enable(2);
        if(animation){
          const pose=animation.getState();
          animation.seek(face?(tools!.focus!.startsWith("inner")?0:pose.duration):(prior??pose.time));
          sync();
        }
      }
      if(preview!==next&&next&&parts[next]){
        saved={position:camera.position.clone(),target:controls.target.clone(),time:animation?.getState().time};
        if(animation){animation.seek(next.startsWith("inner")?0:animation.getState().duration);sync();}
        const {part,center,z,y,x,width,height}=parts[next];
        part.updateWorldMatrix(true,false);
        const m=part.matrixWorld;
        controls.target.copy(part.localToWorld(center.clone()));
        const dir=z.clone().transformDirection(m).addScaledVector(y.clone().transformDirection(m),-.52)
          .addScaledVector(x.clone().transformDirection(m),.24).normalize();
        const distance=part.getWorldScale(new T.Vector3()).x*Math.max(width/camera.aspect,height)*.75/Math.tan(T.MathUtils.degToRad(camera.fov/2));
        camera.position.copy(controls.target).addScaledVector(dir,distance);
        controls.update(0);
      }
      preview=next;
      const pattern=tools?.pattern??"off";
      if(pattern!==test||testKey!==tools?.key||current!==tools?.mask){
        cleanup?.();cleanup=undefined;test=pattern;testKey=tools?.key;current=tools?.mask;
        if(test!=="off"&&testKey&&parts[testKey]&&current)cleanup=testMesh(parts[testKey],current,test);
      }
      const v=tools?.viewport;
      if(!face||!v||!v.w||!v.h)return camera;
      const {part,center,x,y,z}=face;
      part.updateWorldMatrix(true,false);
      const origin=part.localToWorld(center.clone()),unit=part.getWorldScale(new T.Vector3()).x/1000;
      const right=x.clone().transformDirection(part.matrixWorld),up=y.clone().transformDirection(part.matrixWorld);
      const aim=z.clone().transformDirection(part.matrixWorld);
      const [w,h]=face.region.board;
      const mm=unit/fitScale(v,w,h);
      origin.addScaledVector(right,-v.dx*mm).addScaledVector(up,v.dy*mm);
      ortho.left=-v.w*mm/2;ortho.right=-ortho.left;ortho.top=v.h*mm/2;ortho.bottom=-ortho.top;
      ortho.up.copy(up);ortho.position.copy(origin).addScaledVector(aim,25);ortho.lookAt(origin);ortho.updateProjectionMatrix();
      return ortho;
    },
    dispose(){
      clear();window.clearTimeout(timer);cleanup?.();
      canvas.removeEventListener("pointerdown",down);canvas.removeEventListener("pointerup",up);
    }
  };
}

export function fitScale(v:Viewport,w:number,h:number){
  return Math.max(.001,Math.min((v.w-70)/w,(v.h-126)/h))*v.zoom;
}
