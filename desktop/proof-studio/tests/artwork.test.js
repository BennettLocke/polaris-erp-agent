import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {BufferGeometry, BufferAttribute, Group, Mesh, Vector3, PlaneGeometry} from 'three';
import {createMaterialColors} from '../src/material-colors.js';
import {findSurfaces, applyPlacement, placement} from '../src/artwork-surface.js';
import {createPrint, removePrint} from '../src/artwork-paint.js';
import {proofFaces,proofGeometry,isolateInsert} from '../src/proof-material.js';
import {frontWindow} from '../src/design-region.js';
import {bagPaper} from '../src/bag-paper.js';

test('Side-insert inspection presents print upright and restores the assembly',()=>{
  const wrapper=new Group(),root=new Group(),part=new Mesh(),other=new Mesh(),guide=new Mesh(),liner=new Mesh();
  wrapper.add(root);root.add(part,other,guide);part.add(liner);
  part.rotation.z=-Math.PI/2;
  guide.visible=false;
  const face={part,x:new Vector3(-1,0,0),z:new Vector3(0,1,0)};
  const restore=isolateInsert(wrapper,face);
  wrapper.updateMatrixWorld(true);
  assert.ok(face.z.clone().transformDirection(part.matrixWorld).y>.999);
  assert.ok(face.x.clone().transformDirection(part.matrixWorld).x<-.999);
  assert.ok(!other.visible&&part.visible&&liner.visible);
  restore();
  assert.ok(other.visible&&!guide.visible&&wrapper.quaternion.w===1);
  assert.equal(part.rotation.z,-Math.PI/2);
});

test('Print subdivision keeps normalized GLB vertex tint; generated bag does not borrow vertex data',()=>{
  const part=new Mesh(new PlaneGeometry(.02,.02));
  const rgba=new Uint8Array([0,0,0,255,255,0,0,255,0,0,0,255,255,0,0,255]);
  part.geometry.setAttribute('color',new BufferAttribute(rgba,4,true));
  part.material.vertexColors=true;
  const {attributes:{color,position}}=proofGeometry({part,region:{},center:new Vector3(),
    x:new Vector3(1,0,0),y:new Vector3(0,1,0),z:new Vector3(0,0,1),width:.02,height:.02});
  assert.ok(position.count>4);
  assert.equal(color.count,position.count);
  assert.equal(color.itemSize,4);
  for(let i=0;i<color.count;i++){
    assert.ok(Math.abs(color.getX(i)-(.5+position.getX(i)/.02))<.00001);
    assert.equal(color.getW(i),1);
  }
  const {paper,fold}=bagPaper({cover:part.material},{mode:'cover'});
  assert.ok(part.material.vertexColors);
  assert.equal(paper.vertexColors,false);
  assert.equal(fold.vertexColors,false);
});

function guidedBox(){
  const root=new Group();
  for(const [i,name] of ['正面设计区域','背面设计区域','小盒子设计区域1','小盒子设计区域2','小盒子设计区域3'].entries()){
    const part=new Mesh(new PlaneGeometry(i<2 ? .28 : .064,i<2 ? .205 : .15));
    part.name=i<2?'外板'+i:'小盒子'+(i-1);
    part.rotation.x=(i===1?1:-1)*Math.PI/2;
    const helper=new Mesh(part.geometry.clone());
    helper.name=name;
    part.add(helper);
    root.add(part);
  }
  return root;
}
test('Side-mounted inserts keep local UV axes, bad UV does not hide other previews',()=>{
  const root=guidedBox(), side=root.children[2];
  side.rotation.set(0,Math.PI/2,0);
  const face=proofFaces(root,true).inner1;
  assert.deepEqual(face.region.size,[64,150]);
  assert.ok(face.x.x>.999);
  const uv=side.children[0].geometry.attributes.uv;
  for(let i=0;i<uv.count;i++)uv.setX(i,1-uv.getX(i));
  assert.ok(proofFaces(root,true).inner1.x.x<-.999);
  uv.array.fill(0);
  assert.throws(()=>proofFaces(root,true),/UV/);
  const issues=[];
  assert.equal(Object.keys(proofFaces(root,true,issues)).length,4);
  assert.match(issues[0],/UV/);
});

test('Legacy guides, wrong numbering, position and automatic fallback',()=>{
  const root=guidedBox(), faces=proofFaces(root,true);
  assert.deepEqual(Object.keys(faces),['front','back','inner1','inner2','inner3']);
  assert.deepEqual(faces.inner1.region.size,[64,150]);
  for(const face of Object.values(faces)){
    assert.equal(face.part.children[0].visible,false);
    assert.ok(face.x.clone().transformDirection(face.part.matrixWorld).x<-.999);
  }
  const third=root.children[4].children[0];
  third.name='小盒子设计区域.001';
  assert.throws(()=>proofFaces(root,true),/不规范/);
  third.name='小盒子设计区域4';
  assert.throws(()=>proofFaces(root,true),/小盒子设计区域4没有对应盒体/);
  third.name='小盒子设计区域3';
  root.children[2].add(third);
  assert.equal(proofFaces(root,true).inner3.part,root.children[4]);
  third.position.x=.01;
  assert.throws(()=>proofFaces(root,true),/小盒子设计区域3.*超出/);
  third.position.x=0;
  third.removeFromParent();
  assert.equal(proofFaces(root,true).inner3.region.source,'auto');
  root.children[4].add(third);
  third.scale.x=1.1;
  assert.throws(()=>proofFaces(root,true),/小盒子设计区域3.*超出/);
  third.scale.x=1;
  root.children[1].rotation.x=-Math.PI/2;
  assert.throws(()=>proofFaces(root,true),/背面设计区域.*朝向/);
});

test('Named bodies alone define printable surfaces in numeric order, independent of helper hierarchy',()=>{
  const root=guidedBox();
  root.children[0].name='顶盖';
  root.children[1].name='底盖';
  const guide=root.children[0].children[0];
  for(const part of root.children) part.clear();
  root.children.reverse();
  const auto=proofFaces(root,true);
  assert.deepEqual(Object.keys(auto),['front','back','inner1','inner2','inner3']);
  assert.ok(Object.values(auto).every(f=>f.region.source==='auto'));
  assert.deepEqual(auto.front.region.size,[280,205]);
  assert.deepEqual(auto.inner3.region.size,[64,150]);
  guide.rotation.x=-Math.PI/2;
  guide.scale.set(.9,.8,1);
  root.add(guide);
  const mixed=proofFaces(root,true);
  assert.equal(mixed.front.part.name,'顶盖');
  assert.deepEqual(mixed.front.region.size,[252,164]);
  assert.equal(mixed.front.region.source,'named');
  assert.equal(mixed.back.region.source,'auto');
  guide.position.y=.01;
  assert.throws(()=>proofFaces(root,true),/正面设计区域.*位置/);
  guide.removeFromParent();
  root.getObjectByName('小盒子2').removeFromParent();
  assert.throws(()=>proofFaces(root,true),/缺少小盒子2/);
  root.children[0].name='小盒子1';
  assert.throws(()=>proofFaces(root,true),/重复/);
});

test('Front margins clip the existing safe contour; neither the board nor the initial outline changes',()=>{
  const region={board:[280,205],outline:[[0,10],[10,0],[280,0],[280,205],[0,205]]};
  const next=frontWindow(region,[3,15,7,4]);
  assert.deepEqual(next.board,[280,205]);
  assert.deepEqual(next.size,[261,195]);
  assert.ok(next.outline.every(([x,y])=>x>=4 && y>=3 && x<=265 && y<=198 && x+y>=10));
  assert.equal(next.outline.length,5);
  assert.deepEqual(region.outline[0],[0,10]);
  assert.deepEqual(frontWindow(region,[12,12,12,12]).size,[256,181]);
  for(const bad of [null,[],[0,0,0,NaN],[0,-1,0,0],[100,0,105,0],[.011,0,0,0]])
    assert.throws(()=>frontWindow(region,bad));
});

test('Chinese guides on other rigid boxes use the full parent size and local transforms',()=>{
  const root=new Group();
  for(const name of ['正面设计区域','背面设计区域']){
    const part=new Mesh(new PlaneGeometry(.26,.18));
    part.name=name==='正面设计区域'?'新盒外板':'新盒底板';
    part.rotation.x=name==='正面设计区域'?1.2:-1.5;
    const guide=new Mesh(new PlaneGeometry(.23,.14));
    guide.name=name;
    guide.position.set(.004,-.003,0);
    part.add(guide);
    root.add(part);
  }
  for(const {region} of Object.values(proofFaces(root))){
    assert.equal(region.source,'named');
    assert.deepEqual(region.board,[260,180]);
    assert.deepEqual(region.size,[230,140]);
    assert.equal(Math.min(...region.outline.map(([x])=>x)),19);
    assert.equal(Math.min(...region.outline.map(([,y])=>y)),23);
  }
  root.children[0].add(root.children[0].children[0].clone());
  assert.throws(()=>proofFaces(root),/唯一/);
});

test('rotation, scaling and extreme offsets keep all four corners inside the printed face',()=>{
  for(const aspect of [0.05,.5,1,2,20]) for(let rotation=-180;rotation<=180;rotation+=5) {
    const face = {width:.35,height:.068};
    const p = placement(face,aspect,{rotation,x:100,y:-100,size:100});
    for(const x of [-.5,.5]) for(const y of [-.5,.5]) {
      const u = p.u + x*p.width*Math.cos(p.angle)-y*p.height*Math.sin(p.angle);
      const v = p.v + x*p.width*Math.sin(p.angle)+y*p.height*Math.cos(p.angle);
      assert.ok(Math.abs(u)<face.width/2 && Math.abs(v)<face.height/2);
    }
  }
});

test('edge mode touches borders, while cover crops rather than stretching the image',()=>{
  const face = {width:.35,height:.223};
  for(const rotation of [0,15,90,125]) {
    const p = placement(face,1.25,{fit:'edge',rotation,x:100,y:-100,size:65});
    const c = Math.abs(Math.cos(p.angle)), s = Math.abs(Math.sin(p.angle));
    assert.ok(Math.abs(p.u+(p.width*c+p.height*s)/2-face.width/2)<1e-9);
    assert.ok(Math.abs(-p.v+(p.height*c+p.width*s)/2-face.height/2)<1e-9);
  }
  const p = placement(face,.4,{fit:'cover',rotation:12,x:100,y:50,size:35});
  assert.deepEqual([p.width,p.height,p.angle,p.u,p.v],[.35,.223,0,0,0]);
  const edge = placement(face,face.width/face.height,{fit:'edge',rotation:0,x:-100,y:100,size:100});
  assert.ok(Math.abs(edge.u)+Math.abs(edge.v)<1e-10);
});

test('Xiyue plate follows lid and does not participate in the original color changes',async()=>{
  const bytes = await readFile(new URL('../public/models/xiyue-half.glb',import.meta.url));
  const length = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20,20+length).toString());
  const attr = i=>{
    const a = json.accessors[i], v = json.bufferViews[a.bufferView];
    const type = {5123:Uint16Array,5125:Uint32Array,5126:Float32Array}[a.componentType];
    const size = {SCALAR:1,VEC2:2,VEC3:3}[a.type];
    const offset = bytes.byteOffset+28+length+(v.byteOffset||0)+(a.byteOffset||0);
    return new BufferAttribute(new type(bytes.buffer,offset,a.count*size),size);
  };
  const root = new Group();
  assert.equal(findSurfaces(root).size,0);
  for (const node of json.nodes.filter(n=>['内盒','内盖1','顶盖','底盖'].includes(n.name))) {
    const p = json.meshes[node.mesh].primitives[0];
    const g = new BufferGeometry().setIndex(attr(p.indices))
      .setAttribute('normal',attr(p.attributes.NORMAL))
      .setAttribute('position',attr(p.attributes.POSITION)).setAttribute('uv',attr(p.attributes.TEXCOORD_0));
    const mesh = new Mesh(g);
    mesh.name=node.name;
    root.add(mesh);
  }
  const faces = findSurfaces(root);
  assert.equal(faces.size,5);
  const proof=proofFaces(root);
  for(const face of [proof.front,proof.back]) {
    assert.ok(Math.abs(face.width-.35)<.00001 && Math.abs(face.height-.223)<.00001);
    assert.ok(face.x.x<-.99);
  }
  assert.ok(proof.back.z.y<-.99 && proof.back.y.z<-.99);
  assert.equal(proof.back.part.name,'底盖');
  assert.equal(proof.front.region.source,'auto');
  assert.equal(proof.front.region.outline.length,96);
  assert.deepEqual(proof.front.region.size,[326,199]);
  assert.deepEqual(proof.back.region.size,[350,223]);
  const geometry=proofGeometry(proof.front);
  const {uv1}=geometry.attributes;
  for(let i=0;i<geometry.groups[0].count;i++){
    const id=geometry.index.getX(i);
    const x=uv1.getX(id)*350,y=uv1.getY(id)*223;
    assert.ok(Math.min(x,350-x,y,223-y)>11.999);
    assert.ok(Math.hypot(Math.max(0,Math.abs(x-175)-153.5),Math.max(0,Math.abs(y-111.5)-90))<9.502);
  }
  assert.equal(geometry.groups[1].count,proof.front.part.geometry.index.count-94*3);
  geometry.dispose();
  const guide=new Mesh(new PlaneGeometry(.29,.17));
  guide.name='正面设计区域';
  guide.position.copy(proof.front.center);
  guide.position.x+=.01;
  proof.front.part.add(guide);
  const guideBack=new Mesh(new PlaneGeometry(.30,.16));
  guideBack.name='背面设计区域';
  guideBack.position.copy(proof.back.center);
  guideBack.rotation.x=Math.PI/2;
  proof.back.part.add(guideBack);
  const marked=proofFaces(root);
  assert.equal(marked.front.region.source,'named');
  assert.deepEqual(marked.front.region.size,[290,170]);
  assert.equal(Math.min(...marked.front.region.outline.map(p=>p[0])),20);
  assert.deepEqual(marked.back.region.size,[300,160]);
  assert.equal(guide.visible || guideBack.visible,false);
  guide.position.z+=.03;
  assert.throws(()=>proofFaces(root),/辅助面/);
  guide.removeFromParent();
  guideBack.removeFromParent();
  const lid = faces.get('lid');
  assert.ok(Math.abs(lid.width-.35)<.00001 && Math.abs(lid.height-.223)<.00001);
  assert.ok(faces.get('inside').z.z<-.94);
  for(const id of ['front','left','right']) assert.ok(faces.get(id).y.y>.99);
  const colors = createMaterialColors(root);
  const mesh = createPrint();
  mesh.userData.aspect = 1.25;
  applyPlacement(mesh,lid,{size:78,rotation:0,x:0,y:0,visible:true});
  colors.set('all','#002233');
  assert.equal(mesh.material.color.getHexString(),'ffffff');
  const point = mesh.getWorldPosition(new Vector3());
  lid.part.rotation.x=-Math.PI/2;
  assert.ok(mesh.getWorldPosition(new Vector3()).distanceTo(point)>.1);
  assert.ok(mesh.getWorldDirection(new Vector3()).y>.999);
  assert.ok(mesh.localToWorld(new Vector3(0,1,0)).z > mesh.localToWorld(new Vector3(0,0,0)).z);
  removePrint(mesh);
  assert.equal(lid.part.children.length,0);
});
