import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { preparePackaging } from '../src/package-model/three/packaging-v4.js';
import { animationBounds } from '../src/package-model/three/scene-math.js';
import { createArPlacement } from '../src/package-model/three/ar-placement.js';
import { designSnapshot } from '../src/utils/design-snapshot.js';

test('guideOnly meshes are excluded from both AR dimensions and native animation bounds', () => {
  const scene = new T.Group();
  const obj = new T.Mesh(new T.BoxGeometry(.25,.125,.5));
  const guide = new T.Mesh(new T.PlaneGeometry(20,10));
  guide.userData.guideOnly=true;
  scene.add(obj);obj.add(guide);
  const a={id:'innerLid',regionKey:'innerLid',board:[100,100],widthMm:100,heightMm:100,pose:'open',
    surfaceMode:'planar',guideNodeName:'G',materialIndex:0};
  const parser={associations:new Map([[obj.material,{materials:0}],[guide,{nodes:0}]]),
    json:{nodes:[{name:'G'}],asset:{extras:{schemaVersion:4,designAreas:[a]}}}};
  const prepared=preparePackaging({scene,parser,animations:[]},[a]);
  assert.equal(prepared.faces.innerLid.meshes[0].geometry,guide.geometry);
  const ar=createArPlacement({root:scene});
  assert.deepEqual(ar.dimensionsMm,[250,500,125]);
  ar.dispose();
  assert.deepEqual(animationBounds(scene,null).getSize(new T.Vector3()).toArray(),[.25,.125,.5]);
  prepared.restore();
  assert.equal(guide.parent,obj);
  assert.equal(guide.visible,false);
});

test('Studio snapshot uses original V4 keys and effective display labels', () => {
  const surfaces=[{regionKey:'side_A',label:'A'}, {regionKey:'side-A',label:'B'}, {regionKey:'art',label:'印面'}];
  const image={mime:'image/png',width:16,height:32};
  const snap=designSnapshot({}, {schema:'studio-v1',title:'样品',versionNo:1,versionId:'v1',
    productPreview:{schemaVersion:4,modelLayout:{surfaces}},
    faces:{'side-A':'second', side_A:'first',art:'face_art'},resources:{first:image,second:image,face_art:image}});
  assert.deepEqual(snap.proof.boards.map(b=>[b.id,b.name]),[['side_A','A'],['side-A','B'],['art','印面']]);
  snap.dispose();
});
