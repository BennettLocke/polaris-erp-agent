import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { registerDesignManifest } from '../src/components/business/products/proof-geometry/guide-axes.js';
import { proofFaces } from '../src/components/business/products/proof-geometry/proof-material.js';
import { bindFaces } from '../src/components/business/products/proof-geometry/mapped-faces.js';
import { applyV4, loadV4Maps } from '../suite-v4.js';
import { loadProofLayers } from '../suite-scene.js';
import { motionClips, poseFraction } from '../../shared/packaging-v4.js';

function fixture() {
  const scene = new T.Group(), associations = new Map();
  const shell = new T.Mesh(new T.PlaneGeometry(1,1), new T.MeshStandardMaterial());
  scene.add(shell);
  associations.set(shell.material, {materials:0});
  const nodes = [], designAreas = ['side_A', 'side-A'].map((regionKey,i) => {
    const guide = new T.Mesh(new T.PlaneGeometry(.1,.05));
    guide.userData.guideOnly = true;
    guide.name = 'renamed_' + i;
    guide.position.x = .15*i;
    shell.add(guide);
    associations.set(guide, {nodes:i});
    const guideNodeName = 'guide / ' + i;
    nodes.push({name:guideNodeName});
    return { regionKey, id: regionKey, guideNodeName, widthMm:100, heightMm:50, surfaceMode:'planar',
      rightLocal:[1,0,0], normalLocal:[0,0,1], materialIndex:0, clipToGuide:true };
  });
  const meta = {schemaVersion:4, packageType:'box', designAreas};
  const parser = {json:{nodes, asset:{extras:meta}}, associations};
  return { scene, shell, parser, meta, item:{...meta,modelLayout:{surfaces:designAreas},
    material_indices:[0],base_color_hex:'#f0f0f0'} };
}

test('planar identities come from glTF names, never common normals or the Three display name', () => {
  const {scene,shell,parser} = fixture();
  registerDesignManifest({scene,parser,animations:[]});
  const faces = proofFaces(scene);
  assert.equal(faces.side_A.part,shell);
  assert.equal(faces['side-A'].center.x,.15);
  assert.equal(faces.side_A.center.x,0);
  assert.equal(shell.children.every(g=>!g.visible),true);
  assert.throws(()=>bindFaces(scene,['a','b'].map(key=>({key,binding:{auto:'side_A'},board:[100,50]}))));
});

test('exact V4 keys receive separate UV0 overlays that follow a moving parent', () => {
  const {scene,shell,parser,item} = fixture();
  const maps = {side_A:new T.Texture(), 'side-A':new T.Texture()};
  applyV4(scene,parser,item,maps,{});
  shell.rotation.x=1;
  scene.updateMatrixWorld(true);
  for (const [i,key] of Object.keys(maps).entries()) {
    const layer = shell.children[i+2], guide = shell.children[i];
    assert.equal(layer.material.map,maps[key]);
    assert.equal(layer.material.map.flipY,false);
    assert.equal(layer.geometry,guide.geometry);
    assert.ok(layer.matrixWorld.equals(guide.matrixWorld));
  }
});

test('original UV material name binds every primitive and checks redundant material index', () => {
  const {scene,shell,parser,item} = fixture();
  parser.json.materials = [{name:'film_A'}];
  const second = shell.clone(false);
  scene.add(second);
  const area = {regionKey:'print',surfaceMode:'uv-map',materialName:'film_A',uvChannel:0};
  item.modelLayout.surfaces = item.designAreas = [area];
  area.materialIndex=1;
  assert.throws(()=>applyV4(scene,parser,item,{},{}));
  delete area.materialIndex;
  const result=applyV4(scene,parser,item,{print:new T.Texture()},{});
  assert.equal(result.get('print').meshes.length,2);
  assert.equal(second.children[0].material.map.flipY,false);
});

test('V4 shared sheets load once, preserve case, skip blank faces, and retain proof keys', async () => {
  const {item} = fixture();
  item.face_urls = {side_A:'a','side-A':'b'};
  item.faceSheets = {side_A:'sheet','side-A':'sheet'};
  let count=0;
  const load=async()=>{count++;return new T.Texture()};
  const maps = await loadV4Maps(item,load);
  assert.equal(count,1);
  assert.equal(maps.side_A,maps['side-A']);
  delete item.face_urls.side_A;
  assert.equal((await loadV4Maps(item,load)).side_A,undefined);
  const layers=await loadProofLayers({...item,faces:item.face_urls,resources:{art:{url:'image'}},
    proof3d:{version:1,faceSheets:item.faceSheets,faces:{sheet:{mode:'rgba',art:'art'}}}},load);
  assert.deepEqual(Object.keys(layers),['side-A']);
});

test('pose angles and clip selection use only the declared open-close timeline', () => {
  const meta={schemaVersion:4,animations:{openClose:{clips:['Lid'],openAngleDeg:95}}};
  assert.deepEqual(motionClips([{name:'Lid'},{name:'Decoration'}],meta),[{name:'Lid'}]);
  assert.equal(poseFraction('closed',meta),1);
  assert.equal(poseFraction('open',meta),0);
  assert.equal(poseFraction(47.5,meta),.5);
  assert.throws(()=>poseFraction(96,meta));
});

test('V4 tab selection trusts the package type even for physical keys resembling pouch or bag faces', async () => {
  const {suiteTabs, bagArtwork} = await import('../suite-art.js');
  const keys = ['bagFront', 'gusset_L', 'pouch-A'];
  const item = {schemaVersion:4, packageType:'box', designAreas:keys.map(regionKey=>({regionKey})),
    faces:Object.fromEntries(keys.map(k=>[k,k])),face_urls:{bagFront:'printed'}};
  assert.deepEqual(suiteTabs({items:[item]}).map(t=>t.id),['all','box']);
  assert.equal(bagArtwork(item),null);
});

test('default-off inner lid keeps paper until explicitly printed, including baked foil', async () => {
  for (const choice of ['off', 'blank', 'printed']) {
    const {scene,shell,parser,item} = fixture();
    const area = item.designAreas[1];
    Object.assign(area, {id:'innerLid',regionKey:'innerLid',pose:'open',defaultEnabled:false,enabled:choice==='blank'});
    const paper = shell.material.map = new T.Texture();
    item.face_urls = choice==='blank' ? {} : {innerLid:'art'};
    item.faces = {...item.face_urls};
    if (choice==='printed') item.printedFaces = ['innerLid'];
    item.proof3d = {version:1,faces:{innerLid:{mode:'baked',foilLayers:[{mask:'mask'}]}}};
    item.resources = {mask:{url:'mask'}};
    const requests = [];
    const load = async url => { requests.push(url); return new T.Texture(); };
    const maps = await loadV4Maps(item,load);
    const layers = await loadProofLayers(item,load);
    applyV4(scene,parser,item,maps,layers);
    assert.equal(shell.material.map,paper);
    assert.equal(shell.children[1].visible,false);
    if (choice==='printed') {
      assert.deepEqual(requests,['art','mask']);
      assert.equal(shell.children[2].material.isMeshPhysicalMaterial,true);
      assert.match(shell.children[2].material.customProgramCacheKey(),/proof3d-v1\/rgba/);
    } else {
      assert.deepEqual(requests,[]);
      assert.equal(shell.children.length,2);
    }
  }
});

test('composite front uses two cropped textures on independent rigid guides at 95 degrees', async () => {
  const {scene,shell,parser,item} = fixture();
  const base = new T.Mesh(shell.geometry, shell.material);
  base.add(shell.children[1]);
  scene.add(base);
  const keys = ['front','frontLip'];
  keys.forEach((regionKey,i) => Object.assign(item.designAreas[i], {regionKey,id:regionKey}));
  Object.assign(item, {faces:{front:'flat'}, face_urls:{front:'whole'}, printedFaces:keys,
    compositePreviews:['front'], resources:{a:{url:'upper'},b:{url:'lower'}},
    proof3d:{version:1,faces:{front:{mode:'rgba',art:'a'},frontLip:{mode:'rgba',art:'b'}}}});
  const load = async url => Object.assign(new T.Texture(), {name:url});
  const maps = await loadV4Maps(item,load);
  assert.deepEqual(Object.keys(maps),[]);
  const layers = await loadProofLayers(item,load);
  applyV4(scene,parser,item,maps,layers);
  assert.deepEqual(keys.map(key => maps[key].name), ['upper','lower']);
  shell.rotation.x = 95*Math.PI/180;
  scene.updateMatrixWorld(true);
  for (const part of [shell,base]) {
    const [guide,overlay] = part.children;
    assert.equal(overlay.geometry,guide.geometry);
    assert.ok(overlay.matrixWorld.equals(guide.matrixWorld));
  }
  assert.ok(!shell.matrixWorld.equals(base.matrixWorld));
});
