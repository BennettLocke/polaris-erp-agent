import {Vector3,Triangle} from 'three';
import {designRegion,guideKey} from './design-region.js';
import {boxManifest} from './guide-axes.js';
import {proofFaces} from './proof-material.js';

// A binding belongs to one immutable GLB. Traverse only its original meshes,
// never preview overlays. Face indices refer to the primitive, not a material.
export function modelMeshes(root){
  const parts=[], v4=boxManifest(root)?.meta.schemaVersion===4;
  root.updateWorldMatrix(true,true);
  root.traverse(node=>{
    if(!node.isMesh)return;
    if(v4 ? node.userData.guideOnly : guideKey(node.userData?.name??node.name))node.visible=false;
    parts.push(node);
  });
  return parts;
}

export function pickedFace(part,binding){
  if(part?.visible===false)throw Error('请点选实体面，不要选择设计辅助面');
  if(!part?.isMesh || part.isSkinnedMesh || part.isInstancedMesh || Array.isArray(part.material) ||
     !part.geometry.attributes.normal || part.morphTargetInfluences?.length)
    throw Error('请选择带法线的刚性单材质平面');
  const {triangle,turn}=binding;
  const {index,attributes:{position}}=part.geometry;
  if(!Number.isSafeInteger(triangle)||triangle<0||triangle*3+2>=(index?.count??position.count)||
     ![0,1,2,3].includes(turn)) throw Error('设计面定位无效');
  const tri=new Triangle();
  tri.setFromAttributeAndIndices(position,...[0,1,2].map(j=>index?index.getX(3*triangle+j):3*triangle+j));
  const z=tri.getNormal(new Vector3());
  if(!z.lengthSq()) throw Error('请避开折边，选择平整外表面');
  const inverse=part.matrixWorld.clone().invert();
  const right=new Vector3(-1,0,0).transformDirection(inverse);
  if(Math.abs(z.dot(right))>.9) right.set(0,1,0).transformDirection(inverse).cross(z);
  const x=right.projectOnPlane(z).normalize().applyAxisAngle(z,-turn*Math.PI/2);
  const y=new Vector3().crossVectors(z,x);
  const face={part,x,y,z,center:tri.a.clone()};
  // Trace the connected patch containing the hit, not the largest coplanar
  // patch: two lids may share both a mesh and a material.
  const region=designRegion(face,null,triangle*3);
  face.width=region.board[0]/1000;
  face.height=region.board[1]/1000;
  face.region=region;
  return face;
}

export function bindFaces(root,regions){
  const meshes=modelMeshes(root), faces=Object.create(null), seen=new Map(), anchors=new Set();
  const auto=regions.some(r=>r.binding.auto)?proofFaces(root,true):{};
  for(const {key,binding,board} of regions){
    const face=binding.auto?auto[binding.auto]:pickedFace(meshes[binding.mesh],binding);
    if(!face || String(face.region.board)!==String(board)) throw Error('画板与模型不匹配，请重新选择设计面');
    if (face.meshes) {
      for (const source of face.meshes) {
        if (anchors.has(source)) throw Error('同一定位面不能重复绑定');
        anchors.add(source);
      }
    }
    const used=seen.get(face.part)??new Set();
    for(const i of face.region.triangles){
      if(used.has(i)) throw Error('同一物理面不能重复绑定');
      used.add(i);
    }
    seen.set(face.part,used);
    faces[key]=face;
  }
  return faces;
}
