import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import * as T from 'three';
import defaults from '../../../src/services/business/model_render_default.json' with { type: 'json' };
import adminDefaults from '../src/components/business/products/model-render-default.json' with { type: 'json' };
import { suiteLighting } from '../suite-lighting.js';
import { createSuiteBoxAnimation, bagArtwork, DEFAULT_VIEW, suiteMaterial } from '../suite-art.js';
import { batchModels, suiteModels, setSuiteView, suiteViews, toggleSuiteBag, toggleSuiteBox, createSuiteBag, fitSuiteCamera, suiteArtworkMaterial } from '../suite-scene.js';

function boxModel() {
  return {
    base: new T.Box3(new T.Vector3(-.3, -.02, 0), new T.Vector3(0, .052, .195)),
    pivot: new T.Group(), bag: { visible: false }, liners: [new T.Mesh()],
  };
}

test('three cross-style previews reuse GLB geometry and keep separate scene state and associations', async () => {
  const item = { has_3d_model: true, glb_url: '/side.glb' };
  const models = suiteModels([{ items: [item] }, { items: [{}] }, { items: [{...item}, {...item}] }]);
  assert.deepEqual(models.map(m => m.index), [0, 2, 2]);
  const scene = new T.Group();
  const mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  scene.add(mesh);
  const associations = new Map([[mesh, {nodes: 3}], [mesh.material, {materials: 7}]]);
  let loads = 0, tracked = 0;
  const cache = batchModels(models, { track(root) { assert.equal(root, scene); tracked++; } });
  const load = async () => {
    loads++;
    return { scene, parser: { json: {}, associations } };
  };
  const [a, b] = await Promise.all(models.slice(0, 2).map(m => cache.get(m.item, load)));
  a.scene.children[0].visible = false;
  a.scene.children[0].material = new T.MeshStandardMaterial();
  const c = await cache.get(models[2].item, load);
  assert.equal(loads, 1);
  assert.equal(tracked, 1);
  for (const model of [b, c]) {
    const part = model.scene.children[0];
    assert.equal(model.cached, true);
    assert.equal(part.visible, true);
    assert.equal(part.geometry, mesh.geometry);
    assert.equal(model.parser.associations.get(part).nodes, 3);
    assert.equal(model.parser.associations.get(part.material).materials, 7);
  }
});

test('failed GLBs can retry and v4 pins are isolated even at the same URL', async () => {
  const item = { has_3d_model: true, glb_url: '/same.glb', schemaVersion: 4, modelSha256: 'pin' };
  const other = { ...item, modelSha256: 'changed' };
  const cache = batchModels(suiteModels([{items: [item, item, other]}]), { track() {} });
  const fail = async () => { throw Error('bad model'); };
  await assert.rejects(cache.get(item, fail), /bad model/);
  const load = async () => ({ scene: new T.Group(), parser: { associations: new Map() } });
  await cache.get(item, load);
  await assert.rejects(cache.get(other, fail), /bad model/);
});

test('three equal-width presets start with a left-front view of the lid and clasp', () => {
  assert.deepEqual(Object.values(suiteViews), ['立体正面', '正面平视', '背面设计']);
  const html = readFileSync(new URL('../suite.html', import.meta.url), 'utf8');
  assert.match(html, /\.controls\{display:grid;grid-template-columns:repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(html, /\.controls button\{[^}]*white-space:nowrap/);
  const first = setSuiteView(boxModel(), Object.keys(suiteViews)[0]);
  assert.deepEqual(first, DEFAULT_VIEW);
  const [x, y, z] = first;
  const pitch = T.MathUtils.radToDeg(Math.atan2(y, Math.hypot(x, z)));
  assert.ok(pitch >= 35 && pitch <= 38);
  assert.ok(z > 0 && x / z === -.58);
});

test('back artwork faces up with its positive-X right and positive-Z top preserved on screen', () => {
  const model = boxModel();
  const { pivot, base } = model;
  for (const next of ['front', 'perspective']) {
    const dir = setSuiteView(model, 'back');
    assert.ok(dir[1] === 1 && dir[2] > 0 && dir[2] < .001);
    assert.equal(model.liners[0].visible, false);
    pivot.updateMatrixWorld();
    const flipped = base.clone().applyMatrix4(pivot.matrixWorld);
    assert.ok(flipped.min.distanceTo(base.min) < 1e-8 && flipped.max.distanceTo(base.max) < 1e-8);
    const camera = new T.PerspectiveCamera(34, 370 / 580);
    fitSuiteCamera(camera, new T.Vector3(), dir, base);
    camera.updateMatrixWorld();
    const corner = new T.Vector3(base.min.x, base.min.y, base.max.z).applyMatrix4(pivot.matrixWorld);
    assert.ok(Math.abs(corner.y - base.max.y) < 1e-8);
    corner.project(camera);
    assert.ok(corner.x < 0 && corner.y > 0);
    const restored = setSuiteView(model, next);
    if (next === 'front') assert.deepEqual(restored, dir);
    assert.equal(pivot.rotation.x, 0);
    assert.equal(pivot.position.length(), 0);
    assert.ok(model.liners[0].visible);
  }
});

test('opening and entering combo restore the lid before the action, combo rear faces the bag', () => {
  const model = boxModel();
  const select = view => setSuiteView(model, view);
  select('back');
  let opened = false;
  toggleSuiteBox(model, { toggle() {
    assert.equal(model.pivot.rotation.x, 0);
    assert.ok(model.liners[0].visible);
    opened = true;
  } }, select);
  assert.ok(opened);
  select('back');
  let visible = false;
  model.bag = {
    get visible() { return visible; },
    set visible(value) { assert.equal(model.pivot.rotation.x, 0); visible = value; },
  };
  toggleSuiteBag(model);
  assert.ok(visible && select('front')[2] > 0 && select('back')[2] < 0);
  assert.equal(model.pivot.rotation.x, 0);
  toggleSuiteBag(model);
  model.upright = true;
  assert.deepEqual(select('front'), [0, 0, 1]);
  assert.deepEqual(select('back'), [0, 0, -1]);
  assert.equal(model.pivot.rotation.x, 0);
});

test('a mid-opening lid resets to closed and can open again after inspecting the bottom', () => {
  const root = new T.Group();
  const track = new T.NumberKeyframeTrack('.position[y]', [0, 1], [1, 0]);
  const anim = createSuiteBoxAnimation(root, [new T.AnimationClip('lid', 1, [track])], T);
  anim.toggle();
  anim.update(.4);
  anim.resetClosed();
  assert.equal(root.position.y, 0);
  assert.equal(anim.getState().moving, false);
  assert.ok(anim.toggle() && anim.update(.5));
  assert.equal(root.position.y, .5);
  anim.dispose();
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
  assert.equal(defaults.settings.shadows.enabled, false);
  const scene = new T.Scene(), renderer = {};
  const lighting = suiteLighting(scene, renderer, {fromScene(room, sigma) {
    assert.ok(room.children[0].material.isShaderMaterial);
    assert.equal(sigma, .04);
    return {texture:new T.Texture(), dispose() {}};
  }});
  lighting.apply();
  assert.equal(renderer.toneMapping, T.ACESFilmicToneMapping);
  assert.equal(renderer.toneMappingExposure, .75);
  assert.equal(scene.children.filter(x => x.isSpotLight || x.isPointLight).length, 3);
  assert.equal(scene.children.find(x => x.isHemisphereLight).intensity, .38);
  assert.equal(scene.environmentIntensity, .51);
  const settings = { ...defaults.settings, exposure: 1.2, fill: { enabled: false } };
  lighting.apply({ settings });
  assert.equal(renderer.toneMappingExposure, 1.2);
  assert.equal(scene.children.find(x => x.isHemisphereLight).intensity, 0);
  assert.equal(scene.children.filter(x => x.isLight).length, 4);
});

test('contact shading is a translucent floor with no cast or received shadow', async () => {
  const { contactShadow } = await import('../suite-scene.js');
  const plane = contactShadow(.3, .19);
  assert.ok(plane.material.transparent && !plane.material.depthWrite);
  assert.ok(!plane.castShadow && !plane.receiveShadow && plane.position.y < 0);
  assert.equal(plane.rotation.x, -Math.PI / 2);
});

test('A6 suite preserves overrides, lining and the distinction between absent and empty scope',()=>{
  const mats = [0,1,2].map(()=>new T.MeshStandardMaterial({color:'#9A9A9A'}));
  const parser = {associations:new Map(mats.map((m,materials)=>[m,{materials}]))};
  const paint = item=>mats.map(m=>suiteMaterial(m,'box',parser,item,true).color.getHexString());
  const base_color_hex='#AB1234';
  assert.deepEqual(paint({base_color_hex,material_indices:[0,1],material_colors:{1:'#00CC00'},
    lining:{indices:[2],color:'#111111'}}),['ab1234','00cc00','111111']);
  assert.deepEqual(paint({base_color_hex,material_indices:[]}),Array(3).fill('9a9a9a'));
  assert.deepEqual(paint({base_color_hex,material_indices:null}),Array(3).fill('ab1234'));
});

test('design ink replaces only paper colour and follows the lid grain at physical scale', () => {
  const cover = new T.MeshPhysicalMaterial({
    color: 0xb7090e, roughness: .762, metalness: .04, envMapIntensity: .72,
    clearcoat: .037, clearcoatRoughness: .47, normalMap: new T.Texture(), roughnessMap: new T.Texture(),
  });
  cover.normalScale.set(1.2, -1.2);
  const basis = { uv: { center: new T.Vector2(.5, .5), right: new T.Vector2(.01, 0), up: new T.Vector2(0, .01) } };
  const mesh = new T.Mesh(new T.PlaneGeometry(.2, .1).rotateX(-Math.PI / 2));
  const bounds = new T.Box3().setFromObject(mesh);
  const ink = new T.Texture();
  const paper = suiteArtworkMaterial(mesh, ink, { cover, basis, bounds });
  assert.notEqual(paper, cover);
  for (const key of ['roughness','roughnessMap','normalMap','metalness','envMapIntensity','clearcoat','clearcoatRoughness'])
    assert.equal(paper[key], cover[key]);
  assert.deepEqual(paper.normalScale, cover.normalScale);
  assert.equal(paper.color.getHex(), 0xb7090e);
  assert.equal(cover.color.getHex(), 0xb7090e);
  assert.equal(paper.transparent, false);
  assert.equal(paper.map.source, ink.source);
  assert.equal(paper.map.channel, 1);
  assert.equal(ink.channel, 0);
  assert.deepEqual([...mesh.geometry.attributes.uv1.array], [0,1,1,1,0,0,1,0]);
  assert.equal(mesh.geometry.attributes.uv.getX(0), -.5);
  assert.equal(mesh.geometry.attributes.uv.getY(0), 1);
});

test('V3 shared and separate gussets use original material indices and independent UV0 maps', async()=>{
  const { pouchMaps, printFilm } = await import('../suite-art.js');
  const regions=['front','backLeft','backRight','left','right'].map((regionKey,i)=>({regionKey,materialIndex:9-i}));
  const maps=Object.fromEntries(regions.map(r=>[r.regionKey.toLowerCase(),new T.Texture()]));
  assert.equal(pouchMaps(regions,maps,true).get(5),maps.left);
  assert.equal(pouchMaps(regions,maps,false).get(5),maps.right);
  assert.equal(pouchMaps(regions,{left:maps.left},false).has(5),false);
  const film=printFilm(new T.MeshStandardMaterial(),pouchMaps(regions,maps,false).get(8));
  assert.equal(film.map,maps.backleft);
  assert.equal(film.map.flipY,false);
  assert.equal(film.map.channel,0);
});

test('V3 numeric guide nodes bind shared paper to each distinct parent, including node zero', async () => {
  const {registerDesignManifest} = await import('../src/components/business/products/proof-geometry/guide-axes.js');
  const {proofFaces} = await import('../src/components/business/products/proof-geometry/proof-material.js');
  const scene = new T.Group();
  const paper = new T.MeshStandardMaterial();
  const associations = new Map([[paper, {materials: 4}]]);
  const designAreas = ['inner1', 'inner2'].map((id, node) => {
    const part = new T.Mesh(new T.BoxGeometry(.064, .085, .034), paper);
    const guide = new T.Mesh(new T.PlaneGeometry(.064, .085));
    part.name = id;
    guide.userData.guideOnly = true;
    part.position.x = node * .07;
    part.add(guide);
    scene.add(part);
    associations.set(guide, {nodes: node});
    return {id, node, materialIndex: 4, widthMm: 64, heightMm: 85, normalLocal: [0, 0, 1]};
  });
  const extras = {schemaVersion: 3, designRegionVersion: 3, packageType: 'box', designAreas};
  registerDesignManifest({scene, parser: {associations, json: {asset: {extras}}}});
  const faces = proofFaces(scene, true);
  assert.equal(faces.inner1.part, scene.children[0]);
  assert.equal(faces.inner2.part, scene.children[1]);
  designAreas[0].node = 99;
  assert.throws(() => proofFaces(scene, true), /定位面/);
});

for (const alpha of [0, 128, 255]) {
  test('lid ink coverage ' + alpha + ' preserves calibrated opaque paper and uses PNG alpha only for RGB', () => {
    const ink = new T.DataTexture(new Uint8Array([27, 35, 56, alpha]), 1, 1);
    const cover = new T.MeshStandardMaterial({ color: '#F98E00', roughness: .762, normalMap: new T.Texture() });
    const material = suiteArtworkMaterial(new T.Mesh(new T.PlaneGeometry()), ink, { cover });
    const shader = { fragmentShader: T.ShaderLib.standard.fragmentShader };
    material.onBeforeCompile(shader);
    assert.match(shader.fragmentShader, /diffuseColor.rgb = mix\(diffuseColor.rgb, ink.rgb, ink.a\)/);
    assert.doesNotMatch(shader.fragmentShader, /#include <map_fragment>/);
    assert.equal(material.map.image.data[3], alpha);
    assert.equal(material.color.getHex(), 0xf98e00);
    assert.equal(material.normalMap, cover.normalMap);
    assert.ok(material.depthWrite && !material.transparent && material.opacity === 1);
  });
}

test('suite yaw rotates the studio and follow anchors without accumulating across models', () => {
  const scene = new T.Scene();
  const lighting = suiteLighting(scene, {}, { fromScene: () => ({ texture: new T.Texture(), dispose() {} }) });
  const settings = structuredClone(defaults.settings);
  settings.lights.push({ ...settings.lights[2], follow: 'full' });
  const original = structuredClone(settings);
  const positions = () => scene.children.filter(l => l.isSpotLight || l.isPointLight).map(l => l.position.clone());
  const orient = yaw => lighting.orient({ getAzimuthalAngle: () => yaw, getPolarAngle: () => 1.2 });
  lighting.apply({ settings });
  const initial = positions();
  orient(-.5);
  const moved = positions();
  for (const modelYawRad of [Math.PI, .7, 0]) {
    lighting.apply({ settings, modelYawRad });
    const check = expected => positions().forEach((p, i) => {
      const rotated = expected[i].clone().applyAxisAngle(new T.Vector3(0, 1, 0), modelYawRad);
      assert.ok(p.distanceTo(rotated) < 1e-10);
    });
    check(initial);
    orient(-.5 + modelYawRad);
    check(moved);
    assert.equal(positions()[0].z > 0, modelYawRad === Math.PI);
    const expected = T.MathUtils.degToRad(174) + modelYawRad;
    assert.ok(Math.abs(Math.cos(scene.environmentRotation.y - expected) - 1) < 1e-10);
    assert.deepEqual(settings, original);
  }
  settings.reflection.mode = 'follow';
  lighting.apply({ settings, modelYawRad: Math.PI });
  orient(.2);
  assert.ok(Math.abs(scene.environmentRotation.y - (T.MathUtils.degToRad(-186) + .2)) < 1e-10);
});

test('standalone bags and pouches pass the root correction to lighting, independent of combo placement', () => {
  for (const [file, condition] of [
    ['suite.js', "parser.json.asset.extras?.frontAxis === '-Z'"],
    ['src/components/business/products/pouch-preview.ts', 'v3'],
  ]) {
    const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.ok(source.includes('const modelYawRad = ' + condition + ' ? Math.PI : 0'));
    assert.match(source, /root\.rotateY\(modelYawRad\)/);
    assert.match(source, /lighting\.apply\(\{ \.\.\.[\w.]+, modelYawRad \}\)/);
  }
  const bounds = new T.Box3(new T.Vector3(), new T.Vector3(.28, .046, .205));
  const bag = createSuiteBag({}, { bounds, size: { length: 280, width: 205, height: 46 } },
    bounds, [new T.Texture(), new T.Texture()]);
  const normal = bag.getObjectByName('正面设计区域').getWorldDirection(new T.Vector3());
  assert.ok(normal.z > .9 && normal.x > 0);
});

test('transparent UV artwork exposes the selected film and keeps opaque ink independent', async()=>{
  const {printFilm}=await import('../suite-art.js');
  const mat=printFilm(new T.MeshStandardMaterial(),new T.Texture(),'#ff0000');
  const shader={fragmentShader:'#include <map_fragment>'};
  mat.onBeforeCompile(shader);
  assert.equal(mat.color.getHex(),0xff0000);
  assert.match(shader.fragmentShader,/mix\(diffuseColor.rgb, ink.rgb, ink.a\)/);
});

test('proof3d preserves UV0 paper, samples linear dual/straight ink on UV1 and isolates optional finishes', () => {
  const texture = () => new T.Texture();
  const cover = new T.MeshPhysicalMaterial({ map: texture(), normalMap: texture(), bumpMap: texture(),
    roughnessMap: texture(), metalnessMap: texture(), clearcoat: .1 });
  const basis = { uv: { center: new T.Vector2(.5, .5), right: new T.Vector2(.01, 0), up: new T.Vector2(0, .01) } };
  const art = texture(), white = texture(), flat = texture();
  const compile = layers => {
    const mesh = new T.Mesh(new T.PlaneGeometry(.2, .1).rotateX(-Math.PI / 2));
    const paper = suiteArtworkMaterial(mesh, flat, { cover, basis, bounds: new T.Box3().setFromObject(mesh) }, layers);
    assert.equal(mesh.geometry.attributes.uv.getX(0), -.5);
    assert.equal(mesh.geometry.attributes.uv1.getX(0), 0);
    const shader = { ...T.ShaderLib.physical, uniforms: {} };
    paper.onBeforeCompile(shader);
    return { paper, shader };
  };
  const dual = compile({ mode: 'dual', art, white, grain: texture(), uv: texture() });
  for (const key of ['map','normalMap','bumpMap','roughnessMap','metalnessMap','clearcoat'])
    assert.equal(dual.paper[key], cover[key]);
  assert.equal(dual.shader.uniforms.proofArt.value, art);
  assert.equal(dual.shader.uniforms.proofWhite.value, white);
  assert.match(dual.shader.vertexShader, /vProofUv = uv1/);
  assert.match(dual.shader.fragmentShader, /B \+ \(W - B\) \* diffuseColor.rgb/);
  assert.match(dual.shader.fragmentShader, /texture2D\(proofGrain/);
  assert.match(dual.shader.fragmentShader, /texture2D\(proofUv/);
  const rgba = compile({ mode: 'rgba', art });
  assert.equal(rgba.paper.map, cover.map);
  assert.match(rgba.shader.fragmentShader, /mix\(diffuseColor.rgb, ink.rgb, ink.a\)/);
  assert.doesNotMatch(rgba.shader.fragmentShader, /proofWhite|proofGrain|proofUv/);
  assert.notEqual(rgba.paper.customProgramCacheKey(), dual.paper.customProgramCacheKey());
  for (const layers of [undefined, { mode: 'dual', art }, { mode: 'baked', art }]) {
    const { paper, shader } = compile(layers);
    assert.equal(paper.map.source, flat.source);
    assert.doesNotMatch(shader.fragmentShader, /proofArt/);
  }
});

test('proof sheet mapping shares downloads and an unavailable white plate only disables its own face', async () => {
  const { loadProofLayers } = await import('../suite-scene.js');
  const item = { faces: { front:'f', back:'b', inner1:'i' }, proof3d: { version:1,
    faceSheets:{ front:'sheet', back:'sheet' }, faces: { sheet:{mode:'dual',art:'a',white:'w',uv:'u'},
      inner1:{mode:'rgba',art:'i'} } }, resources: Object.fromEntries(['a','w','u','i'].map(id=>[id,{url:id}])) };
  const calls = [];
  const load = async url => { calls.push(url); return new T.Texture(); };
  const layers = await loadProofLayers(item, load);
  assert.deepEqual(calls.sort(), ['a','i','u','w']);
  assert.equal(layers.front, layers.back);
  assert.equal(layers.front.art.colorSpace, T.SRGBColorSpace);
  assert.equal(layers.front.white.premultiplyAlpha, false);
  assert.equal(layers.front.uv.colorSpace, T.NoColorSpace);
  const partial = await loadProofLayers(item, async url => {
    if (url === 'w') throw Error('expired');
    return load(url);
  });
  assert.ok(!partial.front && partial.inner1.art);
  assert.deepEqual(await loadProofLayers({}, load), {});
});

test('gold and holographic foil blend in order in linear space, retaining physical paper outside the masks', async t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const { loadProofLayers } = await import('../suite-scene.js');
  const gold = { baseHex:'#D4AF5A', metalness:.88, roughness:.34, clearcoat:.15, holoIntensity:0, mask:'gold' };
  const holo = { ...gold, baseHex:'#E2E8F0', holoIntensity:.85, mask:'holo' };
  const sheet = { mode:'rgba', art:'art', foilLayers:[gold,holo] };
  const item = { proof3d:{version:1,faces:{front:sheet}}, faces:{front:'flat'},
    resources:Object.fromEntries(['art','gold','holo'].map(url=>[url,{url}])) };
  const compile = async (fail = []) => {
    const {front} = await loadProofLayers(item, async url => {
      if (fail.includes(url)) throw Error('expired');
      return new T.Texture();
    });
    const cover = new T.MeshStandardMaterial({roughness:.8,normalMap:new T.Texture()});
    const material = suiteArtworkMaterial(new T.Mesh(new T.PlaneGeometry()), new T.Texture(), {cover}, front);
    const shader = {...T.ShaderLib.physical,uniforms:{}};
    material.onBeforeCompile(shader);
    assert.equal(material.normalMap,cover.normalMap);
    return {material,...shader};
  };
  const pair = await compile();
  assert.ok(pair.material.isMeshPhysicalMaterial && pair.material.clearcoat > 0);
  assert.deepEqual(pair.uniforms.foilBase0.value,new T.Color(gold.baseHex));
  assert.equal(pair.uniforms.foilMask1.value.colorSpace,T.NoColorSpace);
  assert.equal(pair.uniforms.foilParams1.value.w,.85);
  assert.match(pair.fragmentShader,/foilSample0\.r \* foilSample0\.a/);
  assert.match(pair.fragmentShader,/dot\(normal, normalize\(vViewPosition\)\)/);
  assert.match(pair.fragmentShader,/dot\(vProofUv.*foilAngle/);
  assert.match(pair.fragmentShader,/metalnessFactor = mix.*coverage0[\s\S]*roughnessFactor = mix.*coverage1/);
  assert.match(pair.fragmentShader,/material\.clearcoat = mix.*coverage1/);
  const single = await compile(['gold']);
  assert.deepEqual(warnings.mock.calls[0].arguments, ['[suite] 烫金遮罩加载失败', 'gold']);
  assert.equal(single.uniforms.foilParams0.value.w,.85);
  assert.notEqual(single.material.customProgramCacheKey(), pair.material.customProgramCacheKey());
  const plain = await compile(['gold','holo']);
  assert.ok(!plain.material.isMeshPhysicalMaterial);
  assert.doesNotMatch(plain.fragmentShader,/foilMask/);
  sheet.mode = 'baked';
  delete sheet.art;
  assert.match((await compile()).fragmentShader,/foilMask1/);
  assert.doesNotMatch((await compile(['gold','holo'])).fragmentShader,/proofArt|foilMask/);
});

test('disabled lamps remain in the shared profile but are absent from the suite scene', () => {
  const scene = new T.Scene();
  const lighting = suiteLighting(scene, {}, { fromScene: () => ({ texture: new T.Texture(), dispose() {} }), dispose() {} });
  const settings = structuredClone(defaults.settings);
  settings.lights[0].enabled = false;
  lighting.apply({ settings });
  assert.equal(scene.children.filter(l => l.isSpotLight).length, 0);
  assert.equal(scene.children.filter(l => l.isPointLight).length, 2);
  assert.equal(settings.lights.length, 3);
  lighting.dispose();
});
