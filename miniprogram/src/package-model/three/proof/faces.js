import * as T from 'three';
import { faceFrame } from './artwork-surface.js';
import { boxPanels, namedRegions, regionName, resolveRegions } from './design-region.js';

function boxFace(part,helper,key){
  const id=key==='front'?'lid':key==='back'?'bottom':key;
  const name=regionName(key);
  if(!part?.isMesh || part.isSkinnedMesh || Array.isArray(part.material) || !part.geometry.attributes.normal)
    throw Error(name+'需要对应的单材质刚性盒面网格和法线');
  part.updateWorldMatrix(true,true);
  const inverse=part.matrixWorld.clone().invert();
  const direction=id==='bottom'?-1:1;
  const axis=new T.Vector3(0,direction,0).transformDirection(inverse);
  const right=new T.Vector3(-1,0,0).transformDirection(inverse);
  if(helper && !/^(顶盖|底盖|小盒子\d*)$/.test(part.userData?.name??part.name)){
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
    if(Math.abs(axis.dot(local))<.999) right.copy(local.multiplyScalar(local.dot(right)<0?-1:1));
  }
  if(Math.abs(axis.dot(right))>.999) throw Error(name+'：请核对设计面的横向轴');
  const frame=faceFrame(part.geometry,axis,right);
  if(!frame) throw Error(name+'：未找到可靠的外平面，请核对闭盒时的朝向和法线');
  if(frame.z.clone().transformDirection(part.matrixWorld).y*direction<.9)
    throw Error(name+'在闭盒时朝向错误，请检查法线及动画末帧');
  if(part.getWorldScale(new T.Vector3()).toArray().some(v=>Math.abs(v-1)>.0001))
    throw Error(name+'：请先应用盒体及其父级的缩放，按米导出');
  return {id,part,...frame};
}

function boundFaces(root, parser, surfaces) {
  const faces = {};
  for (const { id, binding: b, board } of surfaces) {
    if (!['front', 'back'].includes(id) || faces[id] || b.space !== 'mesh-local' || b.units !== 'm' ||
        ![b.node, b.mesh, b.primitive].every(i => Number.isInteger(i) && i >= 0))
      throw Error('设计面绑定无效');
    const matches = [];
    root.traverse(part => {
      const a = parser.associations.get(part);
      if (part.isMesh && a?.nodes === b.node && a.meshes === b.mesh && a.primitives === b.primitive) matches.push(part);
    });
    if (matches.length !== 1) throw Error('设计面与模型不匹配');
    const face = boxFace(matches[0], null, id);
    // Verify the frozen frame against the closed mesh, then use the full
    // board for UVs. The exported alpha already includes the inset/outline.
    for (const [axis, v] of Object.entries({ center: b.center, x: b.right, y: b.up, z: b.normal })) {
      if (v.length !== 3 || !v.every(Number.isFinite) || face[axis].distanceTo(new T.Vector3(...v)) > .00001)
        throw Error('设计面方向或位置不匹配');
      face[axis].fromArray(v);
    }
    if (board.length !== 2 || !board.every((v, i) => Math.abs(v - [face.width, face.height][i] * 1000) < .01))
      throw Error('设计面尺寸不匹配');
    face.width = board[0] / 1000;
    face.height = board[1] / 1000;
    faces[id] = face;
  }
  return resolveRegions(root, faces, {});
}

export function proofFaces(root, parser, surfaces) {
  if (surfaces) return boundFaces(root, parser, surfaces);
  const helpers=namedRegions(root,true);
  const faces={};
  for(const [key,part] of Object.entries(boxPanels(root,helpers)))
    faces[key]=boxFace(part,helpers[key],key);
  return resolveRegions(root,faces,helpers);
}

// Project the artboard onto the actual outside skin. The lip, side walls
// and underside keep the original material in a separate draw group.
export function proofGeometry(face, raised, maxArea = .0000027) {
  const {index,attributes:{position,normal,uv}}=face.part.geometry;
  const vertices=[], normals=[], art=[], paper=[], triangles=[], remainder=[];
  const point=new T.Vector3();
  for(let i=0;i<position.count;i++){
    point.fromBufferAttribute(position,i);
    vertices.push(point.x,point.y,point.z);
    point.sub(face.center);
    art.push(.5+point.dot(face.x)/face.width,.5+point.dot(face.y)/face.height);
    normals.push(normal.getX(i),normal.getY(i),normal.getZ(i));
    paper.push(uv?.getX(i)??0,uv?.getY(i)??0);
  }
  // Large flat lid triangles need extra vertices for localized UV displacement.
  // The narrow embossed triangles already describe the three recessed rings.
  const midpoints=new Map();
  const edgeKey=(a,b)=>Math.min(a,b)+':'+Math.max(a,b);
  function midpoint(a,b){
    const key=edgeKey(a,b);
    if(midpoints.has(key)) return midpoints.get(key);
    const id=vertices.length/3;
    for(const data of [vertices,normals,art,paper]){
      const stride=data===art || data===paper ? 2 : 3;
      for(let i=0;i<stride;i++) data.push((data[a*stride+i]+data[b*stride+i])*.5);
    }
    midpoints.set(key,id);
    return id;
  }
  function split(a,b,c,area){
    if(!raised || area<=maxArea) {triangles.push(a,b,c);return;}
    const ab=midpoint(a,b),bc=midpoint(b,c),ca=midpoint(c,a);
    split(a,ab,ca,area/4);
    split(ab,b,bc,area/4);
    split(ca,bc,c,area/4);
    split(ab,bc,ca,area/4);
  }
  // Stitch T-junctions where a large triangle was subdivided more deeply
  // than its neighbour. Reuse edge vertices so UV lift cannot open seams.
  function stitch(a,b,c){
    const ab=midpoints.get(edgeKey(a,b));
    if(ab!==undefined){stitch(a,ab,c);stitch(ab,b,c);return;}
    const bc=midpoints.get(edgeKey(b,c));
    if(bc!==undefined){stitch(b,bc,a);stitch(bc,c,a);return;}
    const ca=midpoints.get(edgeKey(c,a));
    if(ca!==undefined){stitch(c,ca,b);stitch(ca,a,b);return;}
    stitched.push(a,b,c);
  }
  const id=i=>index?index.getX(i):i;
  for(let i=0;i<(index?.count??position.count);i+=3){
    const a=id(i),b=id(i+1),c=id(i+2);
    const det=(art[b*2]-art[a*2])*(art[c*2+1]-art[a*2+1])
             -(art[c*2]-art[a*2])*(art[b*2+1]-art[a*2+1]);
    if(det<=0 || (face.region.triangles && !face.region.triangles.has(i))) {
      remainder.push(a,b,c);
      continue;
    }
    if([a,b,c].every(j=>point.fromBufferAttribute(normal,j).dot(face.z)>.99999)){
      split(a,b,c,det*face.width*face.height*.5);
    } else triangles.push(a,b,c);
  }
  const stitched=[];
  for(let i=0;i<triangles.length;i+=3) stitch(triangles[i],triangles[i+1],triangles[i+2]);
  const geometry=new T.BufferGeometry().setIndex(stitched.concat(remainder))
    .setAttribute('position',new T.Float32BufferAttribute(vertices,3))
    .setAttribute('normal',new T.Float32BufferAttribute(normals,3))
    .setAttribute('uv',new T.Float32BufferAttribute(paper,2))
    .setAttribute('uv1',new T.Float32BufferAttribute(art,2));
  geometry.addGroup(0,stitched.length,0);
  geometry.addGroup(stitched.length,remainder.length,1);
  return geometry;
}
