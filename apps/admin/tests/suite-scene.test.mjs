import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import defaults from '../../../src/services/business/model_render_default.json' with { type: 'json' };
import adminDefaults from '../src/components/business/products/model-render-default.json' with { type: 'json' };
import { suiteLighting } from '../suite-lighting.js';
import { bagArtwork, DEFAULT_VIEW, suiteMaterial } from '../suite-art.js';
import { createSuiteBag, fitSuiteCamera } from '../suite-scene.js';

test('the first view looks down at the closed lid, keeping the original azimuth', () => {
  const [x, y, z] = DEFAULT_VIEW;
  const pitch = T.MathUtils.radToDeg(Math.atan2(y, Math.hypot(x, z)));
  assert.ok(pitch >= 48 && pitch <= 55);
  assert.equal(x / z, .58);
});

test('combo requires nonempty bag artwork, reuses a single face and respects distinct backs', () => {
  assert.equal(bagArtwork({face_urls:{front:'logo',bagFront:'',bagBack:'  '}}), null);
  const face_urls = {bagFront:'a',bagBack:'b'};
  assert.deepEqual(bagArtwork({face_urls}), ['a', 'a']);
  assert.deepEqual(bagArtwork({face_urls,bag_diff_sides:true}), ['a','b']);
  assert.deepEqual(bagArtwork({face_urls:{bagBack:'b'}}), ['b','b']);
});

test('switching combo fits the handles on mobile, clears the lid sweep and restores box framing', () => {
  const closed = new T.Box3(new T.Vector3(-.14, -.023, -.1025), new T.Vector3(.14, .023, .1025));
  const sweep = closed.clone().expandByPoint(new T.Vector3(-.22, .29, -.23));
  const front = new T.Texture(), back = new T.Texture();
  const bag = createSuiteBag({}, {bounds: closed, size:{length:280,width:205,height:46}}, sweep, [front,back]);
  assert.equal(bag.visible, false);
  assert.equal(bag.getObjectByName('正面设计区域').material.map, front);
  assert.equal(bag.getObjectByName('背面设计区域').material.map, back);
  assert.equal(front.channel, 1);
  assert.equal(front.wrapS, T.ClampToEdgeWrapping);
  const bounds = new T.Box3().setFromObject(bag, true);
  assert.ok(!bounds.intersectsBox(sweep));
  assert.ok(Math.abs(bounds.min.y - closed.min.y) < .00001);
  assert.ok(bounds.max.y > .3);
  const camera = new T.PerspectiveCamera(34, 370 / 580);
  const target = new T.Vector3();
  const fit = (dir, box = closed) => {
    fitSuiteCamera(camera, target, dir, box, bag.visible ? bounds : null);
    camera.updateMatrixWorld();
    for (const b of bag.visible ? [box,bounds] : [box]) {
      for (const x of [b.min.x,b.max.x]) for (const y of [b.min.y,b.max.y]) for (const z of [b.min.z,b.max.z]) {
        const p = new T.Vector3(x,y,z).project(camera);
        assert.ok(Math.max(Math.abs(p.x),Math.abs(p.y),Math.abs(p.z)) < 1);
      }
    }
  };
  fit(DEFAULT_VIEW);
  const solo = camera.position.clone();
  bag.visible = true;
  for (const dir of [DEFAULT_VIEW,[1,0,0],[0,0,-1],[0,0,1]]) {
    fit(dir);
    assert.ok(target.y > 0);
    fit(dir,sweep);
  }
  bag.visible = false;
  fit(DEFAULT_VIEW);
  assert.ok(solo.distanceTo(camera.position) < 1e-6);
});

test('suite recolors only original glTF indices, even for shared or wireframe materials', () => {
  const liner = new T.MeshStandardMaterial({name:'plain'});
  const lid = new T.MeshStandardMaterial({name:'内托', wireframe:true});
  const parser = {associations:new Map([[liner,{materials:9}], [lid,{materials:0}]])};
  const paint = m => suiteMaterial(m, 'box', parser, {material_indices:[0,1,2,4],base_color_hex:'#714F41'}, false);
  assert.equal(paint(liner), liner);
  for (const m of [lid, lid]) {
    assert.equal(paint(m).color.getHexString(), '714f41');
    assert.equal(paint(m).wireframe, false);
  }
  assert.equal(lid.color.getHexString(), 'ffffff');
  assert.equal(paint(new T.MeshStandardMaterial()).color.getHexString(), 'ffffff');
  for (const name of '内衬 内里 内托 隔板 底衬 金卡 托盘 EVA 海绵 吸塑 植绒 五金 烫金 磁铁'.split(' ')) {
    assert.equal(suiteMaterial(liner, name, parser, {}, true), liner);
  }
  assert.equal(suiteMaterial(liner, '盖', parser, {base_color_hex:'#B7090E'}, true).color.getHexString(), 'b7090e');
});

test('suite shares studio exposure, soft environment, fill and three lamps', () => {
  assert.deepEqual(adminDefaults, defaults);
  const scene = new T.Scene(), renderer = {shadowMap:{}};
  const model = new T.Mesh(), box = new T.Box3().setFromObject(model);
  const lighting = suiteLighting(scene, renderer, {fromScene(room, sigma) {
    assert.ok(room.children[0].material.isShaderMaterial);
    assert.equal(sigma, .04);
    return {texture:new T.Texture(), dispose() {}};
  }});
  lighting.apply(undefined, model, box);
  assert.equal(renderer.toneMapping, T.ACESFilmicToneMapping);
  assert.equal(renderer.toneMappingExposure, .75);
  assert.equal(scene.children.filter(x => x.isSpotLight || x.isPointLight).length, 3);
  assert.equal(scene.children.find(x => x.isHemisphereLight).intensity, .38);
  assert.equal(scene.environmentIntensity, .51);
  const settings = { ...defaults.settings, exposure: 1.2, fill: { enabled: false } };
  lighting.apply({ settings }, model, box);
  assert.equal(renderer.toneMappingExposure, 1.2);
  assert.equal(scene.children.find(x => x.isHemisphereLight).intensity, 0);
  assert.equal(scene.children.filter(x => x.isLight).length, 4);
});

test('PCF uses only the key, fits the full envelope and excludes contact shading', async () => {
  const { setupLights, createShadowFloor } = await import('../src/components/business/products/global-lights.js');
  const scene = new T.Scene(), renderer = {shadowMap:{}}, s = defaults.settings;
  const contact = new T.Mesh(), mesh = new T.Mesh(), model = new T.Group();
  model.add(contact, mesh);
  const floor = createShadowFloor(scene, renderer);
  const bounds = new T.Box3(new T.Vector3(-4,-2,-2),new T.Vector3(4,2,2));
  for (const type of ['spot','directional']) {
    const lights = setupLights(scene, {...s, lights:[{...s.lights[0],type},...s.lights.slice(1)]});
    floor.apply(lights.key,s.shadows,model,[contact]);
    floor.fit(bounds);
    assert.ok(lights.key.castShadow && mesh.castShadow && mesh.receiveShadow && !contact.visible);
    assert.equal(scene.children.filter(x=>x.isLight && x.castShadow).length,1);
    assert.equal(renderer.shadowMap.type,T.PCFShadowMap);
    assert.equal(lights.key.shadow.mapSize.x,2048);
    assert.ok(scene.children.some(x=>x.visible && x.receiveShadow && x.material?.isShadowMaterial));
    lights.key.updateMatrixWorld();
    lights.key.shadow.updateMatrices(lights.key);
    for(const x of [-4,4]) for(const y of [-2,2]) for(const z of [-2,2]){
      const p = new T.Vector3(x,y,z).project(lights.key.shadow.camera);
      assert.ok(p.toArray().every(v=>Math.abs(v)<=1));
    }
    floor.apply(lights.key,undefined,model,[contact]);
    assert.ok(!renderer.shadowMap.enabled && !lights.key.castShadow && contact.visible);
    lights.dispose();
  }
  floor.dispose();
});
