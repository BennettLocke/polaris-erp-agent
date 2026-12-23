import { Box2, Triangle, Vector2, Vector3 } from 'three';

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
  let largest = 0, depth;
  const z = new Vector3();
  for (let i=0;i<count;i+=3) {
    read(i);
    if (normal.dot(axis)<.995 || tri.getArea()<=largest) continue;
    largest = tri.getArea();
    z.copy(normal);
    depth = z.dot(tri.a);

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
  return {center,x,y,z,width:size.x,height:size.y};
}
