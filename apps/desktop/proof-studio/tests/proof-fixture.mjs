import {Vector3,Matrix4,PlaneGeometry} from 'three';
import {parseGeometry} from '../scripts/proof-models.mjs';
import {faceFrame} from '../src/artwork-surface.js';

// Remove the exported guides from the scene, including their animation
// channels. Keep all actual box parts, transforms, clips and images intact.
export function withoutGuides(bytes,keepFront=false){
  const length=bytes.readUInt32LE(12);
  const json=JSON.parse(bytes.toString('utf8',20,20+length));
  const keep=i=>!json.nodes[i].name?.includes('设计区域') || (keepFront && json.nodes[i].name==='正面设计区域');
  for(const node of json.nodes) if(node.children) node.children=node.children.filter(keep);
  for(const scene of json.scenes) scene.nodes=scene.nodes.filter(keep);
  for(const clip of json.animations) clip.channels=clip.channels.filter(c=>keep(c.target.node));
  json.animations=json.animations.filter(c=>c.channels.length);
  const text=Buffer.from(JSON.stringify(json));
  const padding=Buffer.alloc((4-text.length%4)%4,32);
  const header=Buffer.from(bytes.subarray(0,20));
  header.writeUInt32LE(bytes.length-length+text.length+padding.length,8);
  header.writeUInt32LE(text.length+padding.length,12);
  return Buffer.concat([header,text,padding,bytes.subarray(20+length)]);
}

// Append guides to an in-memory copy only. Never rewrite the designer's GLB.
export async function fixtureGLB(bytes,change=()=>{}){
  const {scene}=await parseGeometry(bytes);
  const length=bytes.readUInt32LE(12);
  const json=JSON.parse(bytes.toString('utf8',20,20+length));
  const bin=[bytes.subarray(28+length)];
  const keys=['顶盖','底盖','小盒子1','小盒子2','小盒子3'];
  const names=['正面设计区域','背面设计区域','小盒子设计区域1','小盒子设计区域2','小盒子设计区域3'];
  let offset=bin[0].length;
  for(const [i,key] of keys.entries()){
    const node=json.nodes.find(n=>n.name===key);
    const f=faceFrame(scene.getObjectByName(key).geometry,new Vector3(0,i<2?-1:1,0),new Vector3(-1,0,0));
    const geo=new PlaneGeometry(f.width-(i===0 ? .024 : 0),f.height-(i===0 ? .024 : 0)).toNonIndexed();
    const points=geo.applyMatrix4(new Matrix4().makeBasis(f.x,f.y,f.z).setPosition(f.center)).attributes.position;
    geo.computeBoundingBox();
    const buf=Buffer.from(points.array.buffer);
    const bufferView=json.bufferViews.push({buffer:0,byteOffset:offset,byteLength:buf.length})-1;
    const pos=json.accessors.push({bufferView,componentType:5126,count:points.count,type:'VEC3',
      min:geo.boundingBox.min.toArray(),max:geo.boundingBox.max.toArray()})-1;
    const mesh=json.meshes.push({primitives:[{attributes:{POSITION:pos}}]})-1;
    const guide={mesh,name:names[i],rotation:[0,0,0,1]};
    change(guide,i);
    (node.children??=[]).push(json.nodes.push(guide)-1);
    bin.push(buf);
    offset+=buf.length;
  }
  json.buffers[0].byteLength=offset;
  const text=Buffer.from(JSON.stringify(json));
  const padding=Buffer.alloc((4-text.length%4)%4,32);
  const header=Buffer.from(bytes.subarray(0,20));
  const sub=Buffer.from(bytes.subarray(20+length,28+length));
  header.writeUInt32LE(28+text.length+padding.length+offset,8);
  header.writeUInt32LE(text.length+padding.length,12);
  sub.writeUInt32LE(offset,0);
  return Buffer.concat([header,text,padding,sub,...bin]);
}
