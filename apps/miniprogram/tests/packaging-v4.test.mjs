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

test('four-face Studio cards honor frozen choices, even with a stale inner-lid resource', () => {
  const keys=['front','frontLip','back','innerLid'];
  const surfaces=keys.map(regionKey=>({regionKey,label:regionKey,defaultEnabled:regionKey!=='innerLid'}));
  const image={mime:'image/png',width:16,height:32};
  const productPreview={schemaVersion:4,modelLayout:{surfaces}};
  const manifest={schema:'studio-v1',title:'欢喜半斤',versionNo:1,versionId:'v1',productPreview,
    faces:Object.fromEntries(keys.map(k=>[k,k])),resources:Object.fromEntries(keys.map(k=>[k,image]))};
  for (const printedFaces of [undefined, keys.slice(0,3), keys]) {
    productPreview.printedFaces=printedFaces;
    const snap=designSnapshot({},manifest);
    assert.deepEqual(snap.proof.boards.map(b=>b.id),printedFaces??keys.slice(0,3));
    snap.dispose();
  }
});

test('native V4 scene skips disabled, missing and blank inner lid plates before loading', async () => {
  const keys=['front','frontLip','back','innerLid'];
  const surfaces=keys.map(id=>({id,regionKey:id,label:id,board:[20,10],pose:id==='innerLid'?'open':'closed',
    defaultEnabled:id!=='innerLid',required:id==='front'}));
  const faceToBoard=Object.fromEntries(keys.map(k=>[k,k]));
  const boards={}, resources={model:{sha256:'sha'}};
  for (const k of keys) {
    boards[k]={sizeMm:[20,10],flat:k+'Flat',art:k+'Art',mask:k+'Mask',multiply:null};
    for (const suffix of ['Flat','Art','Mask']) resources[k+suffix]={mime:'image/png',width:2,height:1};
  }
  const manifest={versionId:'v1',versionNo:1,schemaVersion:1,title:'欢喜',boxLabel:'半斤',boards,resources,faceToBoard,
    layout:{version:3,surfaces,placements:keys.map(face=>({face,sheet:face,matrix:[1,0,0,1,0,0]}))},
    model:{assetId:2,schemaVersion:4,modelSha256:'sha',glb:'model',closedAt:'end',defaultPose:'closed'},
    color:{hex:'#B11415',skuKey:'20',indices:[0]},render:{engine:'three@0.186.1',renderRevision:1,profile:'profile',environment:'env'},
    finish:{manualStrengthBaked:true,multiplyOpacityBaked:true,uvHeightMm:0,uvGlossPct:0,grainContrast:0}};
  const downloads=[];
  const client={active:true,async download(_,id){
    downloads.push(id);
    const view=new DataView(new ArrayBuffer(33));
    view.setUint32(0,0x89504e47);view.setUint32(4,0x0d0a1a0a);view.setUint32(16,2);view.setUint32(20,1);
    return view.buffer;
  }};
  const lid=boards.innerLid;
  for (const mode of ['off','missing','blank','printed']) {
    downloads.length=0;
    surfaces[3].enabled=mode!=='off';
    if (mode==='missing') delete boards.innerLid;
    else boards.innerLid=mode==='blank'?{sizeMm:[20,10],blank:true}:lid;
    const snapshot=designSnapshot(client,manifest);
    const {config:{proof}}=await snapshot.scene();
    const expected=mode==='printed'?keys:keys.slice(0,3);
    assert.deepEqual(proof.surfaces.map(s=>s.id),expected);
    assert.deepEqual(Object.keys(proof.faces),expected);
    assert.deepEqual(Object.keys(proof.plates),expected);
    assert.equal(downloads.some(id=>id.startsWith('innerLid')),mode==='printed');
    snapshot.dispose();
  }
});

test('native overlay follows its parent without replacing the original paper material', async () => {
  const {applyProof}=await import('../src/package-model/three/proof/plate.js');
  const part=new T.Mesh(new T.PlaneGeometry(),new T.MeshStandardMaterial({map:new T.Texture()}));
  const paper=part.material;
  const source={parent:part,geometry:part.geometry,matrix:new T.Matrix4()};
  const proof={surfaces:[{id:'innerLid',board:[360,214.85]}],faces:{innerLid:'lid'},
    plates:{lid:{art:'art',mask:'mask',multiply:null,width:1,height:1}}};
  const api={getFileSystemManager:()=>({readFile({success}){
    success({data:new Uint8Array([255,255,255,255]).buffer});
  }})};
  await applyProof({innerLid:{region:{board:[360,214.85]},meshes:[source]}},proof,[],{},api);
  assert.equal(part.material,paper);
  assert.equal(part.children.length,1);
  assert.equal(part.children[0].material.transparent,true);
  assert.equal(part.children[0].material.map.channel,0);
});

test('Studio composite card shows the whole front even when only left and right guides exist', () => {
  for (const printedFaces of [['front','frontLip'],['lidLeft','lidRight']]) {
    const surfaces = printedFaces.map(regionKey => ({regionKey,label:regionKey}));
    const compositeCanvases = [{flatPreviewKey:'front',label:'正面'}];
    const productPreview = {schemaVersion:4,printedFaces,compositePreviews:['front'],modelLayout:{surfaces,compositeCanvases}};
    const snap = designSnapshot({}, {schema:'studio-v1',title:'样品',versionNo:1,versionId:'v1',
      productPreview,faces:{front:'whole'},resources:{whole:{mime:'image/png',width:360,height:245}}});
    assert.deepEqual(snap.proof.boards.map(b => [b.resource,b.name]), [['whole','正面']]);
    snap.dispose();
  }
});
