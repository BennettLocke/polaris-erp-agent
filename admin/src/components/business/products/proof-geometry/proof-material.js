// Shared with glb-preview: keep physical board and contour calculations identical.
import * as T from 'three';
import { faceFrame, findSurfaces } from './artwork-surface.js';
import { boxPanels, namedRegions, regionName, resolveRegions } from './design-region.js';

function boxFace(part,helper,key,strict){
  const id=key==='front'?'lid':key==='back'?'bottom':key;
  const name=regionName(key);
  if(!part?.isMesh || part.isSkinnedMesh || Array.isArray(part.material) || !part.geometry.attributes.normal)
    throw Error(name+'需要对应的单材质刚性盒面网格和法线');
  part.updateWorldMatrix(true,true);
  const inverse=part.matrixWorld.clone().invert();
  const direction=id==='bottom'?-1:1;
  const axis=new T.Vector3(0,direction,0).transformDirection(inverse);
  const right=new T.Vector3(-1,0,0).transformDirection(inverse);
  if(helper && (!strict || !/^(顶盖|底盖|小盒子\d*)$/.test(part.userData?.name??part.name))){
    // Legacy templates define arbitrary panel axes through a child plane.
    const toPanel=inverse.clone().multiply(helper.matrixWorld);
    const {index,attributes:{position}}=helper.geometry;
    const tri=new T.Triangle();
    for(let i=0;i<(index?.count??position.count);i+=3){
      tri.setFromAttributeAndIndices(position,...[0,1,2].map(k=>index?index.getX(i+k):i+k));
      if(tri.getArea()>0) {tri.getNormal(axis);break;}
    }
    axis.applyNormalMatrix(new T.Matrix3().getNormalMatrix(toPanel));
    const local=new T.Vector3(1,0,0).transformDirection(toPanel);
    if(!strict){
      right.copy(local);
      if(part.name==='顶盖'||part.name==='底盖') right.set(-1,0,0);
    } else if(Math.abs(axis.dot(local))<.999) right.copy(local.multiplyScalar(local.dot(right)<0?-1:1));
  }
  if(Math.abs(axis.dot(right))>.999) throw Error(name+'：请核对设计面的横向轴');
  const frame=faceFrame(part.geometry,axis,right);
  if(!frame) throw Error(name+'：未找到可靠的外平面，请核对闭盒时的朝向和法线');
  if(strict){
    if(frame.z.clone().transformDirection(part.matrixWorld).y*direction<.9)
      throw Error(name+'在闭盒时朝向错误，请检查法线及动画末帧');
    if(part.getWorldScale(new T.Vector3()).toArray().some(v=>Math.abs(v-1)>.0001))
      throw Error(name+'：请先应用盒体及其父级的缩放，按米导出');
  }
  return {id,part,...frame};
}

export function proofFaces(root,strict=false) {
  const helpers=namedRegions(root,strict);
  if(strict){
    const faces={};
    for(const [key,part] of Object.entries(boxPanels(root,helpers)))
      faces[key]=boxFace(part,helpers[key],key,true);
    return resolveRegions(root,faces,helpers);
  }
  const namedFace=(helper,key)=>boxFace(helper.parent,helper,key,false);
  const front=(helpers.front && namedFace(helpers.front,'front')) || findSurfaces(root).get('lid');
  const part=root.getObjectByName('底盖');
  const back=(helpers.back && namedFace(helpers.back,'back')) ||
    (part?.isMesh && {part,id:'bottom',...faceFrame(part.geometry,new T.Vector3(0,-1,0),new T.Vector3(-1,0,0))});
  if(!front?.width || !back?.width) throw Error('未能匹配盒面，请检查设计区域的父级和朝向');
  const faces={front,back};
  for(let i=1;helpers['inner'+i];i++){
    const key='inner'+i;
    faces[key]=namedFace(helpers[key],key);
  }
  const parts=new Set();
  for(const [key,{part}] of Object.entries(faces)){
    if(parts.has(part)) throw Error(regionName(key)+'须绑定到独立的盒面对象');
    parts.add(part);
  }
  return resolveRegions(root,faces,helpers);
}



export function sameBoard(a,b){
  if(String(a.board)!==String(b.board) || a.outline.length!==b.outline.length) return false;
  const n=a.outline.length;
  const near=([x,y],[u,v])=>Math.hypot(x-u,y-v)<.01;
  return b.outline.some((p,j)=>near(a.outline[0],p) && [1,-1].some(dir=>
    a.outline.every((q,i)=>near(q,b.outline[(j+dir*i+n)%n]))));
}
