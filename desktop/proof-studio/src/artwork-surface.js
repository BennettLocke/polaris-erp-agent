import { Box2, Float32BufferAttribute, Matrix4, Triangle, Vector2, Vector3, MathUtils } from 'three';

// Named rigid parts in the Xiyue export. Directions are local to each moving mesh.
const faces = [
  ['lid', '盒盖外面', '顶盖', [0,0,1], [-1,0,0], 0, -16, 53],
  ['inside', '内盖', '内盖1', [0,.31,-.95], [-1,0,0], 1, 0, 24],
  ['front', '盒身正面', '内盒', [0,0,-1], [-1,0,0], 0, 0, 10],
  ['left', '左侧面', '内盒', [1,0,0], [0,0,-1], 0, -80, 15],
  ['right', '右侧面', '内盒', [-1,0,0], [0,0,1], 0, 80, 15],
];

export function findSurfaces(root) {
  const surfaces = new Map();
  for (const [id,label,name,axis,across,open,yaw,pitch] of faces) {
    const part = root.getObjectByName(name);
    if (!part?.isMesh || part.isSkinnedMesh) continue;
    const frame = faceFrame(part.geometry, new Vector3(...axis), new Vector3(...across));
    if (frame) surfaces.set(id,{id,label,part,open,yaw,pitch,...frame});
  }
  return surfaces;
}

// Use only the coplanar outer triangles, not the bounds of the hinge or bevels.
export function faceFrame(geometry, axis, across) {
  const {index, attributes:{position}} = geometry;
  const tri = new Triangle(), normal = new Vector3();
  const count = index?.count ?? position.count;
  function read(i) {
    tri.a.fromBufferAttribute(position,index ? index.getX(i) : i);
    tri.b.fromBufferAttribute(position,index ? index.getX(i+1) : i+1);
    tri.c.fromBufferAttribute(position,index ? index.getX(i+2) : i+2);
    tri.getNormal(normal);
  }
  axis.normalize();
  let largest = 0, depth, paperUV;
  const z = new Vector3();
  for (let i=0;i<count;i+=3) {
    read(i);
    if (normal.dot(axis)<.995 || tri.getArea()<=largest) continue;
    largest = tri.getArea();
    z.copy(normal);
    depth = z.dot(tri.a);
    if (geometry.attributes.uv) {
      const coords = [i,i+1,i+2].map(k=>new Vector2().fromBufferAttribute(geometry.attributes.uv,index?index.getX(k):k));
      const plane = tri.clone();
      paperUV = point=>plane.getInterpolation(point,...coords,new Vector2());
    }
  }
  if (!largest) return null;
  const x = across.clone().projectOnPlane(z).normalize();
  const y = new Vector3().crossVectors(z,x);
  const bounds = new Box2();
  const tolerance = Math.sqrt(largest)*.0001;
  let area = 0;
  for (let i=0;i<count;i+=3) {
    read(i);
    if (normal.dot(z)<.99999 || Math.abs(z.dot(tri.a)-depth)>tolerance) continue;
    area += tri.getArea();
    for (const p of [tri.a,tri.b,tri.c]) bounds.expandByPoint(new Vector2(p.dot(x),p.dot(y)));
  }
  const size = bounds.getSize(new Vector2());
  if (!size.x || !size.y || area < .8*size.x*size.y) return null;
  const mid = bounds.getCenter(new Vector2());
  const center = z.clone().multiplyScalar(depth).addScaledVector(x,mid.x).addScaledVector(y,mid.y);
  return {center,x,y,z,basis:new Matrix4().makeBasis(x,y,z),width:size.x,height:size.y,paperUV};
}

export function placement(face, aspect, layer) {
  if (layer.fit==='cover') {
    return {angle:0,width:face.width,height:face.height,dx:0,dy:0,u:0,v:0};
  }
  const edge = layer.fit==='edge';
  const angle = -MathUtils.degToRad(layer.rotation);
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  const maxHeight = Math.min(face.width/(aspect*c+s),face.height/(c+aspect*s))*(edge ? 1 : .9);
  const height = maxHeight*layer.size/100, width = aspect*height;
  const span = edge ? 1 : .94;
  const dx = Math.max(0,(face.width*span-width*c-height*s)/2);
  const dy = Math.max(0,(face.height*span-height*c-width*s)/2);
  return {angle,width,height,dx,dy, u:layer.x*dx/100,v:layer.y*dy/100};
}

export function applyPlacement(mesh, face, layer) {
  const p = placement(face,mesh.userData.aspect,layer);
  const map = mesh.material.map;
  if (map) {
    // Crop excess image, never stretch the logo or extend a plane beyond the face.
    const ratio = layer.fit==='cover' ? mesh.userData.aspect*face.height/face.width : 1;
    map.repeat.set(Math.min(1,1/ratio),Math.min(1,ratio));
    map.offset.set((1-map.repeat.x)/2,(1-map.repeat.y)/2);
  }
  if (mesh.parent !== face.part) face.part.add(mesh);
  mesh.setRotationFromMatrix(face.basis);
  mesh.rotateZ(p.angle);
  mesh.scale.set(p.width,p.height,1);
  // Leave the original OPEN label intact; the front already has a transparent label plane.
  const gap = Math.min(face.width,face.height)*(face.id==='front' ? .004 : .00012);
  mesh.position.copy(face.center).addScaledVector(face.z,gap).addScaledVector(face.x,p.u).addScaledVector(face.y,p.v);
  mesh.visible = layer.visible;
  mesh.updateWorldMatrix(true,false);
  // Map paper grain in part coordinates so it stays fixed as lettering slides across it.
  const texture = face.paperUV && face.part.material.normalMap;
  const mat = mesh.material;
  // The embossed lid has very thin triangles along its rim. Bias only its
  // outer plate toward the camera without lifting it off the silhouette.
  mat.polygonOffsetUnits = face.id==='lid' && layer.fit && layer.fit!=='safe' ? -640 : -4;
  if (mat.normalMap?.source !== texture?.source) {
    mat.normalMap?.dispose();
    mat.normalMap = texture?.clone() ?? null;
    mat.needsUpdate = true;
    if (mat.normalMap) mat.normalMap.channel = 1;
  }
  if (mat.normalMap) {
    const g = mesh.geometry;
    if (!g.attributes.uv1) g.setAttribute('uv1',new Float32BufferAttribute(new Float32Array(g.attributes.position.count*2),2));
    const {uv1,position} = g.attributes;
    for (let i=0;i<position.count;i++) {
      const uv = face.paperUV(new Vector3().fromBufferAttribute(position,i).applyMatrix4(mesh.matrix));
      uv1.setXY(i,uv.x,uv.y);
    }
    uv1.needsUpdate = true;
    mat.normalScale.copy(face.part.material.normalScale).multiplyScalar(layer.finish==='ink' ? .86 : .58);
  }
  return p;
}
