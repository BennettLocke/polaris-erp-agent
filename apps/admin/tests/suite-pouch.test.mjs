import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { prepareSuitePouch, applyLegacyPouch, setSuiteView } from '../suite-scene.js';
import { suiteLighting } from '../suite-lighting.js';

function fixture(widths = [22.5, 27.5]) {
  const root = new T.Group();
  const meta = { designRegionVersion: 2, mapping: 'developed-film-uv', frontAxis: '-Z' };
  const parser = { associations: new Map() };
  const panels = {}, maps = {};
  const shared = new T.MeshStandardMaterial({ color: '#832032', normalMap: new T.Texture() });
  shared.normalMap.wrapS = shared.normalMap.wrapT = T.RepeatWrapping;
  ['front', 'backLeft', 'backRight', 'left', 'right'].forEach((regionKey, i) => {
    const material = i >= 3 ? shared : shared.clone();
    parser.associations.set(material, { materials: Math.min(i, 3) });
    const panel = new T.Mesh(new T.PlaneGeometry(), material);
    panel.geometry.computeTangents();
    const guide = new T.Mesh();
    guide.userData = { guideOnly: true, regionKey, width_mm: [55, ...widths, 25, 25][i], height_mm: 150 };
    panel.add(guide);
    root.add(panel);
    panels[regionKey] = panel;
    maps[regionKey.toLowerCase()] = new T.Texture();
  });
  return { root, meta, parser, panels, shared, maps };
}

for (const [seal, widths] of [['center', [22.5, 27.5]], ['side', [39, 11]]]) {
  for (const sharedSide of [true, false]) {
    test(`V2 ${seal} seal uses the five parent meshes, shared side = ${sharedSide}`, () => {
      const { root, meta, parser, panels, shared, maps } = fixture(widths);
      const item = { material_indices: [0, 1, 2, 3], base_color_hex: '#971729', pouch_shared_side: sharedSide };
      const original = panels.front.geometry;
      const { uv, tangent } = original.attributes;
      const pouch = prepareSuitePouch(root, meta, item);
      assert.equal(pouch.panels.size, 5);
      root.traverse(mesh => { if (mesh.isMesh) applyLegacyPouch(mesh, pouch.panels, maps, parser, item); });
      for (const [key, panel] of Object.entries(panels)) {
        const m = panel.material;
        const expected = sharedSide && key === 'right' ? maps.left : maps[key.toLowerCase()];
        assert.equal(panel.children[0].visible, false);
        assert.equal(m.map, expected);
        assert.equal(m.map.channel, 0);
        assert.equal(m.map.flipY, false);
        assert.equal(m.normalMap, shared.normalMap);
        assert.equal(m.normalMap.wrapS, T.ClampToEdgeWrapping);
        assert.equal(m.normalMap.wrapT, T.ClampToEdgeWrapping);
        assert.equal(m.color.getHex(), 0x971729);
        const shader = { fragmentShader: T.ShaderLib.standard.fragmentShader };
        m.onBeforeCompile(shader);
        assert.match(shader.fragmentShader, /mix\(diffuseColor.rgb, ink.rgb, ink.a\)/);
      }
      assert.equal(panels.front.geometry, original);
      assert.equal(original.attributes.uv, uv);
      assert.equal(original.attributes.tangent, tangent);
      assert.notEqual(panels.left.material, panels.right.material);
      assert.notEqual(panels.left.material, shared);
      assert.notEqual(panels.right.material, shared);
      assert.equal(shared.map, null);
      assert.equal(shared.color.getHex(), 0x832032);
    });
  }
}

test('V3 takes precedence over film mapping, including dynamic templates', () => {
  const { root, meta, shared } = fixture();
  const pouch = prepareSuitePouch(root, { ...meta, schemaVersion: 3, packageType: 'pouch' }, {});
  assert.ok(pouch.v3);
  assert.equal(pouch.panels, undefined);
  assert.equal(shared.normalMap.wrapT, T.ClampToEdgeWrapping);
});

test('old boxes, V3 boxes and bags retain box measurement and original samplers', () => {
  const { root, shared } = fixture();
  for (const meta of [undefined, { designRegionVersion: 2 }, { schemaVersion: 3, packageType: 'box' }]) {
    for (const product_kind of ['box', 'bag', undefined]) {
      assert.equal(prepareSuitePouch(root, meta, { product_kind, title: '泡袋礼盒' }), null);
    }
  }
  assert.equal(shared.normalMap.wrapS, T.RepeatWrapping);
});

test('explicit unknown pouches bypass box projection without guessing incomplete or duplicate panels', () => {
  const { root, meta, panels } = fixture();
  for (const marker of [{ product_kind: 'pouch' }, { packageType: 'pouch' }, { mapping: meta.mapping }]) {
    assert.equal(prepareSuitePouch(root, undefined, marker).panels.size, 0);
  }
  assert.equal(prepareSuitePouch(root, { packageType: 'pouch' }, {}).panels.size, 0);
  assert.equal(prepareSuitePouch(root, { ...meta, designRegionVersion: 4 }, {}).panels.size, 0);
  assert.ok(Object.values(panels).every(panel => !panel.children[0].visible));
  panels.right.children[0].userData.regionKey = 'left';
  assert.equal(prepareSuitePouch(root, meta, {}).panels.size, 0);
  root.remove(panels.right);
  assert.equal(prepareSuitePouch(root, meta, {}).panels.size, 0);
});

test('unshared V2 right panel does not borrow a missing print or change the shared material', () => {
  const { root, meta, parser, panels, shared, maps } = fixture();
  const item = { pouch_shared_side: false };
  const pouch = prepareSuitePouch(root, meta, item);
  delete maps.right;
  for (const panel of [panels.left, panels.right]) applyLegacyPouch(panel, pouch.panels, maps, parser, item);
  assert.equal(panels.left.material.map, maps.left);
  assert.equal(panels.left.material.color.getHex(), shared.color.getHex());
  assert.equal(panels.right.material.map, null);
  assert.equal(shared.map, null);
});

test('V2 -Z front and print right align with the key light and all upright views', () => {
  const { root, meta } = fixture();
  const modelYawRad = meta.frontAxis === '-Z' ? Math.PI : 0;
  root.rotateY(modelYawRad);
  const scene = new T.Scene();
  const lighting = suiteLighting(scene, {}, { fromScene: () => ({ texture: new T.Texture(), dispose() {} }), dispose() {} });
  lighting.apply({ modelYawRad });
  const key = scene.children.find(l => l.isSpotLight || l.isPointLight);
  assert.ok(key.position.z > 0);
  assert.ok(new T.Vector3(-1, 0, 0).applyQuaternion(root.quaternion).x > .99);
  const model = { upright: !!prepareSuitePouch(root, meta, {}), pivot: new T.Group(), liners: [] };
  assert.deepEqual(setSuiteView(model, 'perspective'), [-.58, .28, 1]);
  assert.deepEqual(setSuiteView(model, 'front'), [0, 0, 1]);
  assert.deepEqual(setSuiteView(model, 'back'), [0, 0, -1]);
  assert.equal(model.pivot.rotation.x, 0);
  lighting.dispose();
});
