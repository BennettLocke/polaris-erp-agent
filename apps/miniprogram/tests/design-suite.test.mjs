import { readFileSync } from 'node:fs';
import { hideGuide, solid } from '../../admin/suite-art.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suiteStyle } from '../src/utils/design-suite.js';

function style(changes = {}) {
  const keys = ['front','bagFront','bagBack','pouchFront','pouchBackLeft','pouchBackRight','pouchLeft','pouchRight'];
  const faces = Object.fromEntries(keys.map(k => [k,k]));
  const resources = Object.fromEntries(keys.map(k => [k,{ sha256:k, width:50, height:150 }]));
  return suiteStyle({ name:'茶礼', items:[{ faces, resources, title:'茶礼', ...changes }] });
}

test('one bag and a joined back, with no model by default', () => {
  const s = style();
  assert.deepEqual(s.tabs.map(t => t.name), ['全部','礼盒','提袋','泡袋']);
  assert.equal(s.tiles.length, 2);
  assert.match(s.tiles[1].name, /双面相同/);
  assert.deepEqual(s.pouches[0].columns.map(c => c.images.length), [1,2,1]);
});

test('distinct designs require explicit flags and a separate back image', () => {
  const s = style({ bag_diff_sides:true, pouch_shared_side:false, has_3d_model:true, glb_url:'/m.glb' });
  assert.equal(s.tiles.length, 3);
  assert.equal(s.pouches[0].columns.length, 4);
  assert.equal(s.tabs.at(-1).name, '3D立体');
  const same = style({ bag_diff_sides:true, faces:{ bagFront:'bagFront', bagBack:'bagFront' } });
  assert.equal(same.tiles.length, 1);
});

test('customer artwork has no frame, safety marks or centre rule', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const suite = read('../src/components/DesignSuite.vue');
  const viewer = read('../../admin/suite.js') + read('../../admin/suite.html');
  for (const source of [suite, viewer]) {
    assert.doesNotMatch(source, /strokeRect|EdgesGeometry|BoxHelper|WireframeGeometry|dashed|dotted/);
    for (const rule of source.matchAll(/\.(?:art|seam|strip|tile|column|spread|card)\s*\{([^}]*)\}/g))
      assert.doesNotMatch(rule[1], /border(?!-radius)|outline|box-shadow/);
  }
  assert.match(viewer, /hideGuide\(mesh\)/);
  assert.match(viewer, /solid\(original\)/);
});

test('3D removes guide lines and wireframes but keeps textured planes', () => {
  for (const node of [{ isLine:true }, { isPoints:true }, { isMesh:true, name:'设计区域线框' }]) {
    assert.equal(hideGuide(node), true);
    assert.equal(node.visible, false);
  }
  assert.equal(hideGuide({ isMesh:true, name:'正面设计区域' }), false);
  const material = { wireframe:true, map:{}, clone() { return { ...this }; } };
  assert.equal(solid(material).wireframe, false);
  assert.equal(solid(material).map, material.map);
  assert.equal(material.wireframe, true);
});

test('admin preview enters V3 DesignSuite, hides customer confirm, and uses short-lived 3D token', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const preview = read('../src/pages/design/preview.vue');
  const suite = read('../src/components/DesignSuite.vue');
  const model = read('../src/pages/design/model.vue');
  const viewer = read('../../admin/suite.js');

  // preview.vue enters DesignSuite whenever styles.length > 0, not gated on share mode.
  assert.doesNotMatch(preview, /styles\?\.length\s*&&\s*this\.mode\s*===\s*['"]share['"]/);
  assert.match(preview, /if\s*\(styles\?\.length\)/);
  assert.match(preview, /:internal="mode !== 'share'"/);
  assert.match(preview, /@pick-version="pickVersion"/);
  assert.match(preview, /this\.client\.previewToken\(this\.params\.orderId,\s*this\.versionId\)/);

  // DesignSuite hides customer confirm/contact row when internal preview is active.
  assert.match(suite, /v-if="!internal"\s+class="row"/);
  assert.match(suite, /v-if="internal"\s+class="internal-tag"/);
  assert.match(suite, /v-if="internal && versions\.length > 1"/);

  // model.vue & suite.js support both share token and short-lived admin preview token.
  assert.match(model, /validPreviewToken\(p\)/);
  assert.match(model, /#p:/);
  assert.match(viewer, /rawToken\.startsWith\('p:'\)/);
  assert.match(viewer, /previewToken:\s*token/);
});

test('DesignSuite pins bottom dock with safe-area padding and reserves scroll clearance', () => {
  const suite = readFileSync(new URL('../src/components/DesignSuite.vue', import.meta.url), 'utf8');
  assert.match(suite, /options:\s*\{\s*virtualHost:\s*true\s*\}/);
  assert.match(suite, /\.dock\{[^}]*position:fixed;left:0;right:0;bottom:0;/);
  assert.match(suite, /\.dock\{[^}]*constant\(safe-area-inset-bottom\)/);
  assert.match(suite, /\.dock\{[^}]*env\(safe-area-inset-bottom\)/);
  assert.match(suite, /\.body-inner\{[^}]*constant\(safe-area-inset-bottom\)/);
  assert.match(suite, /\.body-inner\{[^}]*env\(safe-area-inset-bottom\)/);
  assert.match(suite, /\.body-inner\.is-internal\{[^}]*env\(safe-area-inset-bottom\)/);
});
