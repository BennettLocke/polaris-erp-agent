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
