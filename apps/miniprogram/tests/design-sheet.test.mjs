import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSuiteTab, sheetTabs, suiteStyle } from '../src/utils/design-suite.js';
import { sheetCards, sheetDetails, legacyItem } from '../src/utils/design-sheet.js';

function item(versionId, keys, more = {}) {
  return {
    versionId, displayTitle: versionId, title: versionId,
    faces: Object.fromEntries(keys.map(k => [k, k])),
    resources: Object.fromEntries(keys.map(k => [k, { width: 60, height: 120, sha256: k, url: '/' + k }])),
    ...more,
  };
}
const box = item('茶礼', ['back','bagFront','front']);
const pouch = item('中封', ['backRight','front','backLeft','left'], { product_kind:'pouch' });
const map = (...items) => sheetCards(suiteStyle({ items }));
const keys = card => [...card.main, ...card.pouches, ...card.extras, ...card.inner].flatMap(f => f.images.map(i => i.key));

test('a suite joins the split back and keeps separate product titles and originals', () => {
  const [card, separate] = map(pouch, box);
  assert.deepEqual(card.main.map(f => f.name), ['礼盒正面', '礼盒背面', '手提袋正面']);
  assert.deepEqual(separate.pouches.map(f => f.name), ['正面', '完整背面', '共用侧']);
  assert.deepEqual(separate.pouches[1].images.map(f => f.url), ['/backLeft', '/backRight']);
  assert.equal(separate.extras.length, 0);
  assert.equal(card.displayTitle, '茶礼');
  assert.equal(separate.displayTitle, '中封');
  const combined = map(item('套装',['front','back','bagFront','pouchFront','pouchBack']));
  assert.deepEqual(combined.map(keys), [['front','back','bagFront'], ['pouchFront','pouchBack']]);
});

test('missing parts, pure pouch and filters leave no empty panes', () => {
  assert.equal(map(box)[0].pouches.length, 0);
  assert.equal(map(pouch)[0].main.length, 0);
  assert.equal(map(pouch)[0].pouches.length, 3);
  const style = suiteStyle({items:[box, pouch]});
  assert.deepEqual(keys(sheetCards(style, 'box')[0]), ['front','back','bagFront']);
  assert.equal(sheetCards(style, 'pouch')[0].displayTitle, '中封');
});

test('ten independent boxes sort naturally and identical digests share one cell per version', () => {
  const names = Array.from({length:10}, (_,i) => 'inner'+(10-i));
  const many = item('茶礼', names);
  assert.deepEqual(map(many)[0].inner.map(f => f.name), names.map((_,i) => '小盒 '+(i+1)));
  const shared = {...many, face_shas: Object.fromEntries(names.map(k => [k, 'shared']))};
  const cards = map(shared, {...shared, versionId:'v2'});
  assert.equal(cards.length, 2);
  for (const c of cards) assert.deepEqual(c.inner.map(f => f.name), ['小盒（×10 共用）']);
});

test('several boxes and a pouch in one style stay independent and do not mutate suiteStyle', () => {
  const style = suiteStyle({items:[box, pouch, {...box, displayTitle:'春茶', versionId:'v2'}]});
  const before = structuredClone(style);
  assert.deepEqual(sheetCards(style).map(c => c.displayTitle), ['茶礼','春茶','中封']);
  assert.deepEqual(style, before);
});

test('early V2 unclassified faces, board keys and render-only files are retained', () => {
  const old = item('历史', ['front','inner','smallBox4','bagSide','flap','pouchSideExtra','pouchSeal']);
  assert.deepEqual(map(old).flatMap(keys).sort(), Object.keys(old.faces).sort());
  const historic = legacyItem({ faceToBoard:{front:'cover'}, boards:{cover:{flat:'a'}, flap:{flat:'b'}},
    carryBag:{boards:{front:{flat:'c'}}}, resources:{a:{url:'/a'},b:{url:'/b'},c:{url:'/c'}} });
  assert.deepEqual(keys(map(historic)[0]).sort(), ['bagFront','flap','front']);
  const render = item('效果', [], {render3d:'r', resources:{r:{url:'/render'}}});
  assert.equal(map(render)[0].extras[0].images[0].url, '/render');
  assert.equal(sheetCards({tiles: [{key:'old',type:'box',name:'历史面'}]})[0].extras[0].name, '历史面');
});

test('details use China time and only include customer name, product, quantity and public remarks', () => {
  const style = suiteStyle({items:[{...box, customerId:123, dimensions:[23,30], planned_quantity:60,
    planned_unit:'套', publishedAt:'2026-12-31T10:04:00Z',note:'private'}]});
  assert.deepEqual(sheetDetails(style, '茶舍'), [
    ['客户名称','茶舍'], ['礼盒 / 产品','茶礼 · 60 套'], ['生成时间','2026-12-31 18:04'],
  ]);
});

test('thin back strips fill the entire frame and keep their physical ratio', () => {
  const [card] = map({...pouch, resources:{...pouch.resources,
    backLeft:{width:20,height:150}, backRight:{width:52,height:150}}});
  assert.equal(card.pouches[1].ratio, 72/150);
  const widths = card.pouches[1].fractions;
  assert.ok(Math.abs(widths[0] - 20/72) < 1e-8);
  assert.equal(widths[0] + widths[1], 1);
  assert.deepEqual(card.pouches[0].fractions, [1]);
});

test('V2 unknown side flags do not discard a distinct back or right-only artwork', () => {
  const old = item('历史', ['bagBack','bagFront','pouchRight'], {schemaVersion:2});
  assert.deepEqual(map(old).flatMap(keys).sort(), Object.keys(old.faces).sort());
  const alias = legacyItem({faceToBoard:{front:'shared',back:'shared'},boards:{shared:{flat:'a'}}});
  assert.deepEqual(alias.faces, {front:'a',back:'a'});
});

test('cards and details stably rank boxes, standalone bags and pouches', () => {
  const style = suiteStyle({items:[pouch, item('手袋', ['bagFront']), box,
    item('泡袋二', ['front'], {productPreview:{packageType:'pouch'}}),
    item('盒二', ['front']), item('手袋二', ['front'], {product_kind:'bag'})]});
  const order = ['茶礼','盒二','手袋','手袋二','中封','泡袋二'];
  assert.deepEqual(sheetCards(style).map(c => c.displayTitle), order);
  assert.deepEqual(sheetDetails(style).map(r => r[1]), order);
  assert.equal(sheetCards(style).at(-1).pouches.length, 1);
});

test('main row only includes a lone portrait inner with companions, other panels never duplicate or disappear', () => {
  for (const [extra, second, rest] of [
    [[], ['back'], []],
    [['bagFront'], ['back','bagFront'], []],
    [['smallBox'], ['back','smallBox'], []],
    [['bagFront','inner3','inner1','inner2'], ['back','bagFront'], ['inner1','inner2','inner3']],
  ]) {
    const [card] = map(item('盒', ['back','front', ...extra]));
    assert.deepEqual(card.main.map(f => f.images[0].key), ['front', ...second]);
    assert.deepEqual(card.inner.map(f => f.images[0].key), rest);
  }
});

test('heading omits missing parts, detail rows skip empty products without losing the label', async () => {
  const { sheetHeading } = await import('../src/utils/design-sheet.js');
  assert.equal(sheetHeading('初见', '满庭芳'), '初见 · 满庭芳');
  assert.equal(sheetHeading('初见', '', '单品'), '初见');
  assert.equal(sheetHeading('', '满庭芳'), '满庭芳');
  assert.deepEqual(sheetDetails({products:[{}, {title:'茶礼'}]}), [['礼盒 / 产品','茶礼']]);
});

test('shared inner is beside the bag, while a single pouch face stands alone', () => {
  const keys = ['inner1','inner2','inner3'];
  const shared = item('盒', ['front','back','bagFront',...keys], {face_shas:Object.fromEntries(keys.map(k => [k, 'same']))});
  const [gift, single] = map(item('袋', ['pouchFront']), shared);
  assert.equal(gift.stacked, true);
  assert.match(gift.layout, /59fr.*41fr/);
  assert.equal(gift.main.at(-1).name, '小盒（×3 共用）');
  assert.equal(gift.inner.length, 0);
  assert.deepEqual(single.pouches.map(f => f.name), ['正面']);
});

test('landscape and square inners stay separate, missing companions never reserve an empty cell', () => {
  for (const width of [120, 200]) {
    const gift = item('礼盒', ['front','back','bagFront','inner1']);
    gift.resources.inner1.width = width;
    const [card] = map(gift);
    assert.equal(card.stacked, false);
    assert.equal(card.inner.length, 1);
    assert.match(card.layout, /repeat\(2/);
  }
  for (const side of ['back', 'bagFront']) {
    const [single] = map(item('礼盒', ['front', side]));
    assert.equal(single.layout, 'minmax(0,1fr)');
    const [pair] = map(item('礼盒', ['front', side, 'inner1']));
    assert.equal(pair.stacked, false);
    assert.ok(pair.main.at(-1).maxWidth);
  }
  assert.deepEqual(keys(map(item('礼盒', ['front']))[0]), ['front']);
});

test('dock merges standalone bags into gift boxes and disables missing categories', () => {
  assert.equal(normalizeSuiteTab('bag'), 'box');
  const style = suiteStyle({items:[item('手提袋', ['bagFront'])]});
  assert.deepEqual(sheetTabs(style).map(t => [t.id, t.disabled]), [['all',false],['box',false],['pouch',true]]);
  assert.deepEqual(keys(sheetCards(style,'box')[0]), ['bagFront']);
  assert.deepEqual(suiteStyle({items:[pouch]}).models, []);
});

test('pouchFlat stays archived while the original cut faces remain clickable', () => {
  const flat = { url:'/whole.png', thumbnailUrl:'/thumb.webp', width:1900, height:1000 };
  const merged = { ...pouch, pouchFlat:'pouch_flat', resources:{ ...pouch.resources, pouch_flat:flat },
    face_urls:{ front:'/front', backLeft:'/backLeft', backRight:'/backRight' }, glb_url:'/model', has_3d_model:true };
  const before = structuredClone(merged);
  const style = suiteStyle({ items:[merged, box] });
  const [gift, card] = sheetCards(style);
  assert.deepEqual(keys(gift), keys(map(box)[0]));
  assert.deepEqual(keys(card), ['front','backLeft','backRight','left']);
  assert.deepEqual(style.models, [pouch.versionId]);
  assert.deepEqual(merged, before);
});

test('two and four pouch columns share a single row with physical widths', () => {
  for (const sides of [[], ['right','left']]) {
    const data = item('泡袋', [...sides,'back','front'], { product_kind:'pouch', pouch_shared_side:false });
    for (const side of sides) data.resources[side].width = 24;
    const [card] = map(data);
    assert.deepEqual(keys(card), sides.length ? ['front','back','left','right'] : ['front','back']);
    assert.equal(card.pouchLayout, ['minmax(0,500fr)', 'minmax(0,500fr)', ...sides.map(() => 'minmax(0,200fr)')].join(' '));
    assert.equal(card.extras.length, 0);
  }
});
