// Shared with design_orders/web: keep physical board and contour calculations identical.
import * as T from 'three';
import { faceFrame, findSurfaces } from './artwork-surface.js';
import { boxPanels, namedRegions, regionName, resolveRegions } from './design-region.js';
import { boxManifest, manifestFor, checkGuide, checkBoard, guideAxes } from './guide-axes.js';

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

function planarFaces(root, {meta, associations}) {
  const faces = {}, meshes = [], guides = new Map(), numbered = new Map();
  const names = new Set(meta.designAreas.map(a=>a.guideNode).filter(Boolean));
  root.updateWorldMatrix(true,true);
  root.traverse(node=>{
    const name=node.userData.name || node.name;
    const index=associations.get(node)?.nodes;
    if(index!=null)numbered.set(index,node);
    if(names.has(name) || node.userData.guideOnly) {
      node.visible=false;
      guides.set(name,node);
    } else if(node.isMesh) meshes.push(node);
  });
  for(const area of meta.designAreas) {
    const id=area.id??area.regionKey;
    // Repeated boxes share materials and geometry. The guide's parent identifies the instance.
    const guide=area.node!=null ? numbered.get(area.node) : guides.get(area.guideNode);
    if(area.node!=null && !guide?.isMesh)throw Error(id+' 未找到清单指定的定位面');
    const axis=new T.Vector3(...(area.normalLocal??[0,0,id==='back'?1:-1]));
    const right=new T.Vector3(...(area.rightLocal??[1,0,0]));
    const candidates=meshes.filter(m=>(area.node==null || m===guide.parent) &&
      associations.get(m.material)?.materials===area.materialIndex);
    const matches=candidates.flatMap(part=>{
      const frame=faceFrame(part.geometry,axis,right);
      if(!frame)return [];
      const width=(area.widthMm??area.width_mm)/1000, height=(area.heightMm??area.height_mm)/1000;
      if(frame.width+.0001<width || frame.height+.0001<height)return [];
      const score=Math.abs(frame.width-width)+Math.abs(frame.height-height);
      return [{id,part,...frame,score,width,height}];
    }).sort((a,b)=>a.score-b.score);
    const face=matches.find(m=>m.part===guide?.parent)??matches[0];
    if(!face || !face.x.lengthSq())throw Error(id+' 未找到对应的 V3 外纸平面，请核对局部轴和材质槽');
    if(guide?.isMesh) {
      const bounds=new T.Box3().setFromBufferAttribute(guide.geometry.attributes.position);
      const center=bounds.getCenter(new T.Vector3()).applyMatrix4(guide.matrixWorld);
      face.part.worldToLocal(center);
      center.addScaledVector(face.z,face.center.clone().sub(center).dot(face.z));
      face.center.copy(center);
    }
    const triangles=new Set(), point=new T.Vector3();
    const {index,attributes:{position}}=face.part.geometry;
    for(let i=0;i<(index?.count??position.count);i+=3){
      if([0,1,2].every(j=>Math.abs(point.fromBufferAttribute(position,index?index.getX(i+j):i+j)
        .sub(face.center).dot(face.z))<.00001))triangles.add(i);
    }
    const w=area.widthMm??area.width_mm,h=area.heightMm??area.height_mm;
    face.region={board:[w,h],size:[w,h],outline:[[0,0],[w,0],[w,h],[0,h]],triangles,source:'named'};
    faces[id]=face;
  }
  return faces;
}

function contractFaces(entries) {
  const faces = Object.create(null);
  for (const [id, {part, area, meshes}] of entries) {
    const w = area.widthMm ?? area.width_mm, h = area.heightMm ?? area.height_mm;
    const width = w/1000, height = h/1000;
    const x = new T.Vector3(...(area.rightLocal ?? [1,0,0]));
    const z = new T.Vector3(...(area.normalLocal ?? [0,0,1]));
    const y = new T.Vector3().crossVectors(z,x);
    const center = new T.Vector3();
    if (area.surfaceMode === 'planar') {
      let count = 0;
      for (const {geometry, matrix} of meshes) {
        const {position,uv} = geometry.attributes;
        const p = new T.Vector3();
        for (let i=0; i<position.count; ++i) {
          p.fromBufferAttribute(position,i).applyMatrix4(matrix);
          center.add(p.addScaledVector(x,(.5-uv.getX(i))*width).addScaledVector(y,(uv.getY(i)-.5)*height));
          ++count;
        }
      }
      center.divideScalar(count);
    } else new T.Box3().setFromBufferAttribute(part.geometry.attributes.position).getCenter(center);
    const outline = area.outline ?? [[0,0],[w,0],[w,h],[0,h]];
    // Each source is already triangulated to its own physical boundary, including holes.
    const region = {board:[w,h],size:[w,h],outline,triangles:new Set(),source:'v4'};
    faces[id] = {id,part,x,y,z,center,width,height,region,meshes};
  }
  return faces;
}

export function proofFaces(root,strict=false,issues) {
  const contract=boxManifest(root);
  if(contract?.anchors)return contractFaces(contract.anchors);
  if(contract)return planarFaces(root,contract);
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
