import * as T from "three";
import type {GeometryScan} from "./proof-geometry/inspect";
import {measureClosedBox,type BagSettings,type ClosedBox} from "./carry-bag/paper-bag.js";
import {proofFaces, type BoxFace} from "./proof-geometry/proof-material.js";
import {modelMeshes,pickedFace} from "./proof-geometry/mapped-faces.js";
import {faceLabel,pathData,type Layout,type Binding,type Face,type Mask,type Pattern} from "./workbench-layout";
import type {OrbitControls} from "three/addons/controls/OrbitControls.js";
import type {GLTF} from "three/addons/loaders/GLTFLoader.js";
import type {createBoxAnimation} from "./product-model-preview.helpers";

export type Viewport={w:number;h:number;zoom:number;dx:number;dy:number};
export type Scan={turn?:(face:Face)=>Face;faces:Face[];dimensions:number[];error?:string;box?:ClosedBox["size"];hasCover?:boolean};
export type SceneTools={
  calibrating?:boolean;followPose?:boolean;
  bag?:BagSettings; onCoverColor?:(hex:string)=>void;
  inspect:(scan:Scan)=>void; pick?:(index:number,count:number)=>void;
  occupied?:string[];layout?:Layout; choose?:(f?:Face,error?:string)=>void; open?:boolean|number;
  focus?:string; viewport?:Viewport; pattern:Pattern; mask?:Mask; key?:string;
};
type Motion=ReturnType<typeof createBoxAnimation>;

export function scanFile(file:File,signal:AbortSignal){
  return new Promise<GeometryScan|null>(resolve=>{
    const worker=new Worker(new URL("./proof-geometry/scan.worker.ts",import.meta.url),{type:"module"});
    const stop=()=>finish(null);
    const timeout=setTimeout(stop,10000);
    function finish(value:GeometryScan|null){
      clearTimeout(timeout);
      signal.removeEventListener("abort",stop);
      worker.terminate();resolve(value);
    }
    signal.addEventListener("abort",stop,{once:true});
    worker.onmessage=event=>finish(event.data);
    worker.onerror=stop;
    worker.postMessage(file);
  }).catch(()=>null);
}

function bindScan(scan:GeometryScan,meshes:T.Mesh[]){
  if(scan.count!==meshes.length)return;
  const parts:Record<string,BoxFace>={};
  const vector=(v:T.Vector3)=>new T.Vector3(v.x,v.y,v.z);
  for(const [key,{mesh,name,x,y,z,center,width,height,region}] of Object.entries(scan.faces)){
    const part=meshes[mesh];
    if(!part || part.name!==name || Array.isArray(part.material))return;
    parts[key]={part,region,width,height,center:vector(center),x:vector(x),y:vector(y),z:vector(z)};
  }
  return parts;
}

export function scanModel(root:T.Object3D,anim:Motion,layout?:Layout,geometry?:GeometryScan|null){
  const pose=anim?.getState();
  if(anim&&pose)anim.sample(pose.duration);
  root.updateMatrixWorld(true);
  const size=new T.Box3().setFromObject(root,true).getSize(new T.Vector3());
  const dimensions=[size.x,size.z,size.y].map(v=>Math.round(v*10000)/10);
  let parts:Record<string,BoxFace>={};
  const scan:Scan={dimensions,faces:[]};
  let closed:ClosedBox|null=null;
  const meshes=modelMeshes(root);
  function resolve(binding:Binding){
    if("auto" in binding)return binding.auto;
    const id=[binding.mesh,binding.triangle,binding.turn].join(":");
    if(!parts[id]){
      const part=meshes[binding.mesh];
      if(!part||!part.visible||part.getWorldScale(new T.Vector3()).toArray().some(n=>Math.abs(n/root.getWorldScale(new T.Vector3()).x-1)>.0001))
        throw Error("请选择已应用缩放的实体面");
      parts[id]=pickedFace(part,binding);
    }
    return id;
  }
  try{
    const mapped=layout?.version===3?layout.surfaces:undefined;
    if(!mapped || mapped.some(r=>r.target && "auto" in r.target.binding)){
      const ready=!mapped?.some(s=>s.regionKey)&&geometry&&bindScan(geometry,meshes);
      const issues=ready?geometry!.issues:[];
      parts=ready||proofFaces(root,true,issues);
      if(issues.length)scan.error=issues.join("；");
    }
    scan.faces=(mapped??Object.keys(parts).map(id=>({id,target:undefined}))).map(({id:key,target})=>{
      const binding=target?.binding??{auto:key};
      const sourceKey=resolve(binding);
      if(!parts[sourceKey])throw Error(scan.error||"设计面与已保存的绑定不匹配："+sourceKey);
      const {board,outline,size,source}=parts[sourceKey].region;
      const contract=mapped?.find(s=>s.id===key&&s.regionKey===key);
      return {key,sourceKey,binding,contract,label:target?.label??faceLabel(key),
        pose:target?.pose??(key.startsWith("inner")?"open":"closed"),board,outline,size,source};
    });
  }catch(e){scan.error=(e as Error).message;}
  finally{
    try{
      closed=measureClosedBox(root);
      scan.box=closed?.size;
      scan.hasCover=!!closed?.cover;
    }catch{ /* A non-standard mesh must not prevent normal product editing. */ }
    if(anim&&pose)anim.sample(pose.time);
  }
  scan.turn=face=>{
    if("auto" in face.binding)throw Error("自动识别面请保持原朝向");
    const state=anim?.getState();
    try{
      if(state)anim?.sample(state.duration);
      root.updateWorldMatrix(true,true);
      const binding={...face.binding,turn:(face.binding.turn+1)%4};
      const sourceKey=resolve(binding);
      const {board,outline,size}=parts[sourceKey].region;
      return {...face,binding,sourceKey,board,outline,size};
    }finally{if(state)anim?.sample(state.time);}
  };
  return {parts,scan,meshes,resolve,closed};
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
    c.fillText("↑ "+(f.part.userData.name??f.part.name),w/2,h/2);
    c.font=font/2+"px sans-serif"; c.fillText("左    01 02 03    右",w/2,h/2+font);
  }
  c.lineWidth=1.6;c.strokeStyle="#00f7cb";c.stroke(path);
  if(f.meshes){
    const map=new T.CanvasTexture(canvas);
    map.colorSpace=T.SRGBColorSpace;map.flipY=false;
    const material=new T.MeshBasicMaterial({map,transparent:true,depthWrite:false,polygonOffset:true,
      polygonOffsetFactor:-2,polygonOffsetUnits:-2,toneMapped:false});
    const layers=f.meshes.map(({geometry,matrix,parent})=>{
      const mesh=new T.Mesh(geometry,material);
      mesh.matrixAutoUpdate=false;mesh.matrix.copy(matrix);mesh.layers.enable(2);parent.add(mesh);
      return mesh;
    });
    return ()=>{layers.forEach(m=>m.removeFromParent());material.dispose();map.dispose();};
  }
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

export function sceneTools(gltf:GLTF,{parts,meshes,resolve}:ReturnType<typeof scanModel>,camera:T.PerspectiveCamera,controls:OrbitControls,
  animation:Motion,sync:()=>void,get:()=>SceneTools|undefined){
  const ortho=new T.OrthographicCamera(-1,1,1,-1,.01,200);
  ortho.layers.set(2);
  let preview:string|undefined,followed:string|undefined;
  let opened:boolean|number|undefined;
  function poseTime(open:boolean|number|undefined,duration:number){
    return duration*(typeof open==="number"?1-open/gltf.parser.json.asset.extras.animations.openClose.openAngleDeg:open?0:1);
  }
  let beforeCalibration:number|undefined;
  let saved:{position:T.Vector3;target:T.Vector3;time?:number}|undefined;
  let active:BoxFace|undefined, prior:number|undefined, cleanup:(()=>void)|undefined;
  let current:Mask|undefined, test:Pattern="off",testKey:string|undefined;
  const canvas=controls.domElement as HTMLCanvasElement;
  const ray=new T.Raycaster();
  let start:PointerEvent|undefined, timer:number|undefined;
  let clear=()=>{};
  function down(e:PointerEvent){start=e.button===0&&e.isPrimary?e:undefined;}
  function up(e:PointerEvent){
    const {pick:handler,choose}=get()??{};
    if(!(handler||choose)||!start||start.pointerId!==e.pointerId||Math.hypot(start.clientX-e.clientX,start.clientY-e.clientY)>4)return;
    start=undefined;
    const r=canvas.getBoundingClientRect();
    ray.setFromCamera(new T.Vector2(2*(e.clientX-r.left)/r.width-1,1-2*(e.clientY-r.top)/r.height),camera);
    const hit=ray.intersectObject(gltf.scene,true).find(v=>v.object.visible && (v.object as T.Mesh).isMesh);
    if(choose){
      if(!hit||hit.faceIndex==null)return choose(undefined,"请点选模型的平整表面");
      const mesh=meshes.indexOf(hit.object as T.Mesh);
      const binding={mesh,triangle:hit.faceIndex,turn:0};
      const pose=animation?.getState();
      try{
        if(pose)animation?.sample(pose.duration);
        gltf.scene.updateWorldMatrix(true,true);
        const used=get()?.occupied?.find(k=>parts[k]?.part===hit.object && parts[k].region.triangles.has(binding.triangle*3));
        if(used)throw Error("该面已添加，请在设计面列表中编辑");
        const sourceKey=resolve(binding);
        const {board,outline,size,source}=parts[sourceKey].region;
        choose({key:"",sourceKey,binding,label:"",pose:pose&&pose.openness>.5?"open":"closed",board,outline,size,source});
      }catch(e){choose(undefined,(e as Error).message);}
      finally{if(pose)animation?.sample(pose.time);}
      return;
    }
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
    timer=window.setTimeout(clear,480);handler?.(i,count);
  }
  canvas.addEventListener("pointerdown",down);canvas.addEventListener("pointerup",up);
  return {
    clearHighlight(){window.clearTimeout(timer);clear();timer=undefined;},
    view(){
      const tools=get();
      if(beforeCalibration!==undefined && !tools?.calibrating){
        animation?.seek(beforeCalibration);beforeCalibration=undefined;sync();
      }
      if(tools?.bag && timer!==undefined){window.clearTimeout(timer);clear();timer=undefined;}
      const face=tools?.focus?parts[tools.focus]:undefined;
      const next=tools?.pattern!=="off"?tools?.key:undefined;
      if((preview!==next||opened!==tools?.open) && saved){
        camera.position.copy(saved.position);controls.target.copy(saved.target);controls.update(0);
        if(saved.time!==undefined){animation?.seek(saved.time);sync();}
        saved=undefined;
      }
      if(active!==face||active&&opened!==tools?.open){
        if(active)active.part.layers.disable(2);
        if(!active)prior=animation?.getState().time;
        active=face;controls.enabled=!face;
        if(face)face.part.layers.enable(2);
        if(animation){
          const pose=animation.getState();
          animation.seek(face?(poseTime(tools!.open,pose.duration)):(prior??pose.time));
          sync();
        }
      }
      if((preview!==next||opened!==tools?.open)&&next&&parts[next]){
        saved={position:camera.position.clone(),target:controls.target.clone(),time:animation?.getState().time};
        if(animation){animation.seek(poseTime(tools?.open,animation.getState().duration));sync();}
        const {part,center,z,y,x,width,height}=parts[next];
        part.updateWorldMatrix(true,false);
        const m=part.matrixWorld;
        controls.target.copy(part.localToWorld(center.clone()));
        const dir=z.clone().transformDirection(m);
        if(parts[next].meshes){
          // Look along the V4 print normal. A downward tilt can put the front wall in front of an open lid.
          dir.addScaledVector(y.clone().transformDirection(m),.001).normalize();
        }else{
          dir.addScaledVector(y.clone().transformDirection(m),-.52)
            .addScaledVector(x.clone().transformDirection(m),.24).normalize();
        }
        const distance=part.getWorldScale(new T.Vector3()).x*Math.max(width/camera.aspect,height)*.75/Math.tan(T.MathUtils.degToRad(camera.fov/2));
        camera.position.copy(controls.target).addScaledVector(dir,distance);
        controls.update(0);
      }
      const follow=tools?.followPose?tools.key:undefined;
      if(animation&&follow&&(follow!==followed||opened!==tools?.open)){
        animation.seek(poseTime(tools?.open,animation.getState().duration));sync();
      }
      followed=follow;
      preview=next;opened=tools?.open;
      // Enter after restoring the previous face/preview pose; keep manual toggles usable.
      if(tools?.calibrating && animation && beforeCalibration===undefined){
        const pose=animation.getState();
        beforeCalibration=pose.time;
        animation.seek(pose.duration);sync();
      }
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
