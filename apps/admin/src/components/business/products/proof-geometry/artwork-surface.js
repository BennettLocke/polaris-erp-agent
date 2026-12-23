// Shared with design_orders/web: keep physical board and contour calculations identical.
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
