import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { designTerms, specTags, TERMS_VERSION } from '../src/utils/design-terms.js';
import { suiteStyle, isPouch } from '../src/utils/design-suite.js';

const source = file => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');

test('box and bag use only three common terms, mixed styles add three pouch terms', () => {
  const style = (...items) => suiteStyle({ name: '茶礼', items: items.map(item => ({ faces: {}, ...item })) });
  const box = { product_kind: 'box', title: '泡袋同款礼盒' };
  const bag = { product_kind: 'bag' };
  const pouch = { product_kind: 'pouch' };
  for (const s of [style(box), style(bag), style(box, bag)]) {
    const terms = designTerms(s.hasPouch);
    assert.deepEqual(terms.map(t => t.lines.length), [3]);
    assert.doesNotMatch(JSON.stringify(terms), /泡袋/);
  }
  const terms = designTerms(style(box, pouch).hasPouch);
  assert.deepEqual(terms.map(t => t.lines.length), [3, 3]);
  assert.match(terms[1].lines[0], /±3mm/);
  assert.match(terms[1].lines[1], /100%/);
  assert.doesNotMatch(JSON.stringify(terms) + source('components/DesignTerms.vue') + source('components/DesignConfirm.vue'), /10%|数量浮动/);
  assert.ok(isPouch({ templateId: 'pouch-1' }));
  assert.ok(isPouch({ faces: { backLeft: 'a' } }));
  assert.ok(isPouch({ title: '中封泡袋' }));
  assert.ok(isPouch({ ...box, faces: { pouchFront: 'b' } }));
});

test('spec tags tolerate old snapshots without dimensions, quantity or unit', () => {
  assert.deepEqual(specTags([{ planned_unit: '个' }]), []);
  assert.deepEqual(specTags([{ planned_quantity: 200 }]), ['200']);
  assert.deepEqual(specTags([{ productPreview: { dimensions: [280,205,46] }, planned_quantity: 200, planned_unit: '套' }]),
    ['280 × 205 × 46 mm  ·  200 套']);
});

test('dialog starts unchecked and only emits a version after consent, never while busy', () => {
  const dialog = source('components/DesignConfirm.vue');
  assert.match(dialog, /:disabled="!checked \|\| busy"/);
  const script = dialog.split('<script>')[1].split('</script>')[0].replace(/^import .*$/gm, '');
  const component = new Function('DesignTerms', 'TERMS_VERSION', script.replace('export default', 'return'))({}, TERMS_VERSION);
  const events = [];
  const vm = { ...component.data(), ...component.methods, $emit: (...args) => events.push(args) };
  vm.submit();
  assert.deepEqual(events, []);
  vm.toggle();
  vm.submit();
  vm.busy = true;
  vm.submit();
  assert.deepEqual(events, [['submit', 'v1']]);
  assert.equal(component.data().checked, false);
});

test('only a reviewed share can confirm, and old receipts never claim terms acceptance', async () => {
  const page = source('pages/design/preview.vue');
  const methods = page.slice(page.indexOf('    setReceipt(data)'), page.indexOf('    switchView(flat)'));
  const { formatTime } = await import('../src/api/design-admin.js');
  const actions = new Function('formatTime', 'TERMS_VERSION', 'return ({' + methods + '})')(formatTime, TERMS_VERSION);
  const receipt = { confirmedAt: 1798420320, termsVersion: 'v1' };
  const vm = { ...actions, versionId: 'design', styles: [{}], mode: 'admin', suiteReady: true,
    client: { confirm: async (...args) => { assert.deepEqual(args, ['design', 'v1']); return receipt; } } };
  vm.confirmVersion();
  assert.ok(!vm.dialog);
  vm.mode = 'share';
  vm.suiteReady = false;
  vm.confirmVersion();
  assert.ok(!vm.dialog);
  vm.suiteReady = true;
  vm.confirmVersion();
  assert.ok(vm.dialog);
  await vm.submitConfirmation('v1');
  assert.equal(vm.confirmedTime, formatTime(receipt.confirmedAt));
  assert.equal(vm.termsLabel, ' · 条款 V1 已留痕');
  assert.equal(vm.dialog, false);
  vm.setReceipt({ confirmedAt: receipt.confirmedAt });
  assert.equal(vm.termsLabel, '');
  assert.ok(vm.confirmedTime);
});

test('temporary 2D gift box shows both bags, dimensions and gift terms without a 3D entry', () => {
  const item = { templateId: 'custom:gift-box', product_kind:'gift_box', title:'茶礼', versionId:'v',
    productPreview:{ isCustom2d:true, hasModel:false, dimensions:[280,205.5] },
    faces:{ front:'a',back:'b',bagFront:'c',bagBack:'d' }, resources:{}, bag_diff_sides:true };
  for (const id of Object.values(item.faces)) item.resources[id] = { sha256:id, width:10, height:8 };
  const style = suiteStyle({items:[item]});
  assert.equal(style.hasCustomBox, true);
  assert.deepEqual(style.tiles.map(f=>f.key), Object.keys(item.faces));
  assert.deepEqual(style.specs, ['280 × 205.5 mm']);
  assert.deepEqual(style.tabs.map(t=>t.id), ['all','box','bag']);
  assert.match(designTerms(false, style.hasCustomBox)[1].title, /礼盒/);
  assert.equal(designTerms(true, style.hasCustomBox).length, 3);
  const stale = suiteStyle({items:[{ ...item, has_3d_model:true, glb_url:'/stale.glb' }]});
  assert.equal(stale.models.length, 0);
  const single = suiteStyle({items:[{ ...item, faces:{ front:'a', bagBack:'d' } }]});
  assert.equal(single.tiles[1].name, '提袋背面');
});
