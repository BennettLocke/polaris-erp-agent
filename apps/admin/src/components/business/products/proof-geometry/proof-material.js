// Shared with design_orders/web: keep physical board and contour calculations identical.
import * as T from 'three';
import { faceFrame, findSurfaces } from './artwork-surface.js';
import { boxPanels, namedRegions, regionName, resolveRegions } from './design-region.js';
import { manifestFor, checkGuide, checkBoard, guideAxes } from './guide-axes.js';

function boxFace(part,helper,key,strict,managed=false){
  const id=key==='front'?'lid':key==='back'?'bottom':key;
  const name=regionName(key);
  if(!part?.isMesh || part.isSkinnedMesh || part.isInstancedMesh || Array.isArray(part.material) || !part.geometry.attributes.normal)
    throw Error(name+'需要对应的单材质刚性盒面网格和法线');
  part.updateWorldMatrix(true,true);
  const inverse=part.matrixWorld.clone().invert();
  const direction=id==='bottom'?-1:1;
  const axis=new T.Vector3(0,direction,0).transformDirection(inverse);
  const right=new T.Vector3(-1,0,0).transformDirection(inverse);
  // Untagged horizontal legacy sheets used the world-space reading direction.
  const local=strict && helper?.parent===part && key.startsWith('inner') &&
    (managed || helper.userData.guideOnly || Math.abs(new T.Vector3(0,0,1).transformDirection(helper.matrixWorld).y)<.9);
  if(local){
    const guide=guideAxes(part,helper);
    axis.copy(guide.normal);
    right.copy(guide.right);
  } else if(helper && (!strict || !/^(顶盖|底盖|小盒子\d*)$/.test(part.userData?.name??part.name))){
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
    if(local ? frame.z.dot(axis)<=.995 : frame.z.clone().transformDirection(part.matrixWorld).y*direction<.9)
      throw Error(name+'在闭盒时朝向错误，请检查法线及动画末帧');
    if(part.getWorldScale(new T.Vector3()).toArray().some(v=>Math.abs(v-1)>.0001))
      throw Error(name+'：请先应用盒体及其父级的缩放，按米导出');
  }
  return {id,part,...frame};
}

export function proofFaces(root,strict=false,issues) {
  const helpers=namedRegions(root,strict,issues);
  if(strict){
    const faces={};
    const panels=boxPanels(root,helpers);
    const manifest=manifestFor(root,Object.keys(panels).length,issues);
    for(const [key,part] of Object.entries(panels)){
      const guide=helpers[key];
      try{
        const entry=checkGuide(manifest,key,part,guide);
        const outer=entry && !key.startsWith('inner')?guideAxes(part,guide):null;
        const face=boxFace(part,guide,key,true,!!manifest);
        if(outer && outer.normal.dot(face.z)<.995)throw Error('定位面法线与实体外侧不一致');
        resolveRegions(root,{[key]:face},helpers);
        checkBoard(manifest,entry,key,guide,face);
        faces[key]=face;
      }catch(e){
        const name=regionName(key);
        const message=e.message.startsWith(name)?e.message:name+'：'+e.message;
        if(!issues)throw Error(message);
        issues.push(message);
      }
    }
    return faces;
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
