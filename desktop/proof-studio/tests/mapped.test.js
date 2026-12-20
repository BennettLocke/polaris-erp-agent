import test from 'node:test';
import assert from 'node:assert/strict';
import {BoxGeometry,Mesh,Group} from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {bindFaces,pickedFace,modelMeshes} from '../src/mapped-faces.js';
import {proofGeometry} from '../src/proof-material.js';

test('Manual-only mapping hides guide meshes but preserves GLB mesh indices',()=>{
  const root=new Group(),guide=new Mesh(new BoxGeometry(.22,.01,.1)),lid=guide.clone();
  guide.userData.name='正面设计区域';
  root.add(guide,lid);
  const r={key:'panel1',board:[220,100],binding:{mesh:1,triangle:4,turn:0}};
  assert.equal(bindFaces(root,[r]).panel1.part,lid);
  assert.equal(guide.visible,false);
  assert.deepEqual(modelMeshes(root),[guide,lid]);
  assert.throws(()=>bindFaces(root,[{...r,binding:{...r.binding,mesh:0}}]),/实体/);
});

test('Two lids in one primitive: independent contours, unique triangles, orientation, original remainder',()=>{
  const geo=mergeGeometries([-.06,.06].map(z=>new BoxGeometry(.22,.01,.1).translate(0,0,z)));
  const root=new Group(),mesh=new Mesh(geo);
  root.add(mesh);
  assert.equal(modelMeshes(root)[0],mesh);
  const regions=[4,16].map((triangle,i)=>({key:'panel'+(i+1),board:[220,100],binding:{mesh:0,triangle,turn:0}}));
  const faces=Object.values(bindFaces(root,regions));
  assert.equal(faces[0].center.z<0,true);
  assert.equal(faces[1].center.z>0,true);
  assert.deepEqual(faces.map(f=>f.region.triangles.size),[2,2]);
  const assigned=new Set(faces.flatMap(f=>[...f.region.triangles]));
  assert.equal(proofGeometry(faces[0],assigned).groups[1].count,60);
  assert.deepEqual(pickedFace(mesh,{triangle:4,turn:1}).region.board,[100,220]);
  assert.throws(()=>bindFaces(root,[regions[0],{...regions[1],binding:{mesh:0,triangle:5,turn:0}}]),/重复/);
  assert.throws(()=>bindFaces(root,[{...regions[0],board:[225,100]}]),/不匹配/);
  assert.throws(()=>pickedFace(mesh,{triangle:30,turn:0}),/无效/);
});
