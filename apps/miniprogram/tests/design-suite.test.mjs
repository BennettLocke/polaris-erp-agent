import { readFileSync } from 'node:fs';
import { createSuiteBoxAnimation, hideGuide, navigateBackToFlatTab, solid, suiteTabs } from '../../admin/suite-art.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { consumePendingSuiteTab, extractSuiteTabMessage, setPendingSuiteTab, suiteStyle } from '../src/utils/design-suite.js';

function style(changes = {}) {
  const keys = ['front','bagFront','bagBack','pouchFront','pouchBackLeft','pouchBackRight','pouchLeft','pouchRight'];
  const faces = Object.fromEntries(keys.map(k => [k,k]));
  const resources = Object.fromEntries(keys.map(k => [k,{ sha256:k, width:50, height:150 }]));
  return suiteStyle({ name:'茶礼', items:[{ faces, resources, title:'茶礼', ...changes }] });
}

test('one bag and a joined back, with no model by default', () => {
  const s = style();
  assert.deepEqual(s.tabs.map(t => t.name), ['全部','礼盒','泡袋']);
  assert.equal(s.tiles.length, 2);
  assert.equal(s.tiles[1].name, '提袋');
  assert.deepEqual(s.pouches[0].columns.map(c => c.images.length), [1,2,1]);
});

test('legacy unordered faces show the box front and back before other panels and bags', () => {
  const s = style({ faces: { back:'bagBack', bagFront:'bagFront', front:'front' } });
  assert.deepEqual(s.tiles.map(t => t.name), ['主盒正面','主盒背面','提袋']);
  const more = style({ faces: { left:'front', back:'bagBack', top:'front', bagFront:'bagFront', front:'front' } });
  assert.deepEqual(more.tiles.map(t => t.key), ['front','back','left','top','bagFront']);
});

test('distinct designs require explicit flags and a separate back image', () => {
  const s = style({ bag_diff_sides:true, pouch_shared_side:false, has_3d_model:true, glb_url:'/m.glb' });
  assert.deepEqual(s.tiles.map(t => t.name), ['主盒正面','提袋正面','提袋背面']);
  assert.equal(s.pouches[0].columns.length, 4);
  assert.equal(s.tabs.at(-1).name, '3D立体');
  const same = style({ bag_diff_sides:true, faces:{ bagFront:'bagFront', bagBack:'bagFront' } });
  assert.deepEqual(same.tiles.map(t => t.name), ['提袋']);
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

  // DesignSuite hides customer confirm/contact row when internal preview is active and strips manual prose.
  assert.match(suite, /v-if="!internal"\s+class="row"/);
  assert.match(suite, /v-if="internal && versions\.length > 1"/);
  assert.doesNotMatch(suite, /内部预览|平面稿|点击图片放大核对|客户确认定稿仅通过分享链接生效/);

  // model.vue & suite.js support both share token and short-lived admin preview token.
  assert.match(model, /validPreviewToken\(p\)/);
  assert.match(model, /'p:' \+ p/);
  assert.match(preview, /previewToken\(this.params.orderId, this.versionId, this.members.map/);
  assert.doesNotMatch(preview, /models\[0\]/);
  assert.match(model, /@message="onMessage"/);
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

test('3D suite page removes redundant copy, adds open/close toggle and two-tier fixed dock', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const html = read('../../admin/suite.html');
  const js = read('../../admin/suite.js');
  assert.doesNotMatch(html + js, /360° 拖动旋转|双指缩放|效果仅供参考|（内部预览）/);
  assert.match(html, /jweixin-1\.6\.0\.js/);
  assert.match(html, /\.dock\{[^}]*position:fixed;left:0;right:0;bottom:0;/);
  assert.match(html, /\.actions\{position:absolute;bottom:16px;left:50%;transform:translateX\(-50%\);[^}]*display:flex/);
  assert.match(html, /class="toggle-bag" hidden disabled/);
  assert.match(html, /\.toggle-box,\.toggle-bag\{flex-shrink:0;[^}]*height:44px;padding:0 24px;[^}]*border:1\.5px solid #18181b;background:transparent;color:#18181b;box-shadow:none;/);
  assert.match(html, /class="icon-open"/);
  assert.match(html, /class="icon-close"/);
  assert.match(html, /\.tabs\{[^}]*margin-top:8px;padding-top:8px;border-top:1px solid #ececef/);
  assert.match(html, /constant\(safe-area-inset-bottom\)/);
  assert.match(html, /env\(safe-area-inset-bottom\)/);
  assert.match(js, /createSuiteBoxAnimation/);
  assert.match(js, /'合盒'\s*:\s*'开盒'/);
  assert.match(js, /navigateBackToFlatTab/);
});

test('3D box animation starts closed, toggles smoothly to open and back, and handles missing clips', () => {
  const fakeThree = {
    LoopOnce: 2200,
    AnimationMixer: class {
      constructor(root) { this.root = root; this.stopped = false; }
      clipAction(clip) {
        return {
          enabled: false, paused: false, time: 0, clampWhenFinished: false,
          setLoop() {}, play() {}, getClip() { return clip; },
        };
      }
      update() {}
      stopAllAction() { this.stopped = true; }
      uncacheRoot() {}
    },
  };
  assert.equal(createSuiteBoxAnimation({}, [], fakeThree), null);
  assert.equal(createSuiteBoxAnimation({}, [{ duration: 0, tracks: [{}] }], fakeThree), null);

  const anim = createSuiteBoxAnimation({}, [{ duration: 2, tracks: [{ times: [0, 2] }] }], fakeThree);
  assert.equal(anim.getState().isOpen, false);
  assert.equal(anim.getState().openness, 0);
  anim.toggle();
  assert.equal(anim.getState().isOpen, true);
  assert.equal(anim.getState().moving, true);
  anim.update(1);
  assert.equal(anim.getState().openness, 0.5);
  anim.update(1.5);
  assert.equal(anim.getState().openness, 1);
  assert.equal(anim.getState().moving, false);
  anim.toggle();
  assert.equal(anim.getState().isOpen, false);
  anim.update(2);
  assert.equal(anim.getState().openness, 0);
  anim.dispose();
});

test('3D-to-flat tab switch keeps page stack bounded across 15 round trips and falls back cleanly', () => {
  const stack = ['pages/design/index', 'pages/design/preview'];
  let activeTab = 'all';
  const posted = [];
  const wx = {
    miniProgram: {
      postMessage({ data }) { posted.push(data); },
      navigateBack({ delta = 1, fail }) {
        if (stack.length <= delta) return fail?.();
        const messages = posted.splice(0, posted.length);
        stack.pop();
        const extracted = extractSuiteTabMessage(messages);
        if (extracted) {
          setPendingSuiteTab(extracted);
          const pending = consumePendingSuiteTab();
          activeTab = pending.tab;
        }
      },
      redirectTo({ url }) { stack[stack.length - 1] = url; },
    },
  };

  for (let i = 0; i < 15; i++) {
    stack.push('pages/design/model');
    assert.equal(stack.length, 3);
    const target = ['all', 'box', 'bag'][i % 3];
    const mode = navigateBackToFlatTab({ tab: target, styleIndex: 0, wx, shareToken: 'A'.repeat(43) });
    assert.equal(mode, 'navigateBack');
    assert.equal(stack.length, 2);
    assert.equal(activeTab, target);
  }

  // Fallback when model page is the only page on stack (no previous page)
  stack.splice(0, stack.length, 'pages/design/model');
  navigateBackToFlatTab({ tab: 'bag', styleIndex: 1, wx, shareToken: 'A'.repeat(43), internalPreview: false });
  assert.equal(stack.length, 1);
  assert.match(stack[0], /^\/pages\/design\/preview\?s=A+&tab=bag&style=1$/);

  // suiteTabs matches design-suite tab set
  const tabs = suiteTabs({
    name: '茶礼',
    items: [{
      title: '茶礼',
      faces: { front: 'f', bagFront: 'b' },
      has_3d_model: true,
      glb_url: '/m.glb',
    }],
  });
  assert.deepEqual(tabs.map(t => t.id), ['all', 'box', 'model']);
});

test('V3 pouches use physical ratios and original UV slots in the approval spread',()=>{
  const designRegions=['front','backLeft','backRight','left','right'].map((regionKey,i)=>({
    regionKey,materialIndex:8-i,uvChannel:0,width_mm:23+i,heightMm:168,sealMargins_mm:{top:9}
  }));
  const data={packageType:'pouch',schemaVersion:3,designRegions,
    faces:{front:'front',backLeft:'pouchBackLeft',backRight:'pouchBackRight',left:'pouchLeft',right:'pouchRight'}};
  const shared=style(data).pouches[0].columns;
  assert.equal(shared.length,3);
  assert.equal(shared[1].ratio,24/168+25/168);
  const separate=style({...data,pouch_shared_side:false}).pouches[0].columns;
  const images=separate.flatMap(c=>c.images);
  assert.deepEqual(images.map(f=>f.materialIndex),[8,7,6,5,4]);
  assert.ok(images.every(f=>f.uvChannel===0 && f.sealMarginsMm.top===9));
});

test('inner panels share only a nonempty digest within one version, independent of signed URLs', () => {
  const faces = { inner3:'c', back:'b', inner2:'d', inner1:'a', front:'f', bagFront:'g', bagBack:'h' };
  const resources = Object.fromEntries(Object.values(faces).map(id => [id, { width:10, height:5, url:'signed/'+id }]));
  const item = { faces, resources, versionId:'v1', face_shas:{ inner1:'x', inner2:'x', inner3:'x' } };
  const original = structuredClone(item);
  assert.deepEqual(style(item).tiles.map(t => t.name), ['主盒正面','主盒背面','小盒（×3 共用）','提袋']);
  assert.deepEqual(item, original);
  item.face_shas.inner2 = 'y';
  assert.deepEqual(style(item).tiles.slice(2,4).map(t => t.name), ['小盒（×2 共用）','小盒2']);
  item.face_shas.inner1 = 'z';
  assert.equal(style(item).tiles.length, 6);
  item.face_shas = {};
  assert.equal(style(item).tiles.length, 6);
  resources.c.sha256 = resources.a.sha256 = 'x';
  const both = suiteStyle({ items:[item, { ...item, versionId:'v2' }] });
  assert.deepEqual(both.tiles.filter(t => t.count === 2).map(t => t.version), ['v1','v2']);
});

test('six service pouches keep five UV0 panels and tint only the approved slots', async () => {
  const { pouchMaps, suiteMaterial } = await import('../../admin/suite-art.js');
  const ids = ['front', 'backLeft', 'backRight', 'left', 'right'];
  const faces = Object.fromEntries(ids.map(id => [id, 'pouch'+id[0].toUpperCase()+id.slice(1)]));
  for (const [w,d,h,l,r] of [[55,25,150,22.5,27.5],[55,25,150,39,11],[52,20,110,21,26],
    [52,20,110,36,11],[65,25,130,27.5,32.5],[65,25,130,49,11]]) {
    const designRegions = ids.map((id,i) => ({id,widthMm:[w,l,r,d,d][i],heightMm:h,materialIndex:[0,1,2,3,7][i],uvChannel:0}));
    const item = {schemaVersion:3,packageType:'pouch',faces,designRegions,pouch_shared_side:false,
      has_3d_model:true,glb_url:'https://img.513sjbz.com/pouch.glb',material_indices:[0,1,2,3,4,5,7],base_color_hex:'#ff0000'};
    const images = style(item).pouches[0].columns.flatMap(c=>c.images);
    assert.deepEqual(images.map(f=>f.ratio), [w,l,r,d,d].map(x=>x/h));
    assert.deepEqual(images.map(f=>f.materialIndex), [0,1,2,3,7]);
    assert.deepEqual(suiteTabs({items:[item]}).map(t=>t.id), ['all','pouch','model']);
    assert.equal(pouchMaps(designRegions, {left:'L',right:'R'},false).get(7),'R');
    assert.equal(pouchMaps(designRegions, {left:'L'},true).get(7),'L');
    for (const maps of [{}, {left:'L'}]) {
      assert.equal(pouchMaps(designRegions,maps,false).has(7),false);
      const mat = {clone:()=>({color:{set(value){this.value=value;}}})};
      for(const index of [0,1,2,3,4,5,6,7,8]){
        const result=suiteMaterial(mat,'film',{associations:new Map([[mat,{materials:index}]])},item,true);
        if(index===6 || index===8) assert.equal(result,mat);
        else assert.equal(result.color.value,'#ff0000');
      }
    }
  }
});

test('preview separates customer banner from per-product displayTitle cards for single and combined box+pouch', () => {
  assert.equal(style().displayTitle, '茶礼');
  const displayTitle = '【发财】半斤 · 黄色 · 款式 1 · 6 套';
  const pouchTitle = '15CM中封泡袋 · 红色 · 款式 1 · 500 个';
  const active = style({ displayTitle, dimensions:[370,250,75], planned_quantity:6, planned_unit:'套' });
  assert.equal(active.displayTitle, displayTitle);
  assert.equal(active.name, '茶礼');
  assert.match(active.specs[0], /370 × 250 × 75 mm.*6 套/);

  const res = { sha256: 'abc', width: 500, height: 400 };
  const combined = suiteStyle({
    name: '款式 1',
    displayTitle,
    items: [
      {
        versionId: 'v-box', title: '发财礼盒', displayTitle, product_kind: 'gift_box',
        faces: { front: 'face_front', back: 'face_back', bagFront: 'face_bagFront' },
        resources: { face_front: res, face_back: res, face_bagFront: res },
      },
      {
        versionId: 'v-pouch', title: '泡袋', displayTitle: pouchTitle, product_kind: 'pouch',
        faces: { front: 'face_front', backLeft: 'face_bl', backRight: 'face_br', left: 'face_left' },
        resources: { face_front: res, face_bl: res, face_br: res, face_left: res },
      },
    ],
  });
  assert.equal(combined.cards.length, 2);
  assert.equal(combined.cards[0].kind, 'box');
  assert.equal(combined.cards[0].displayTitle, displayTitle);
  assert.deepEqual(combined.cards[0].tiles.map(t => t.name), ['主盒正面', '主盒背面', '提袋']);
  assert.equal(combined.cards[1].kind, 'pouch');
  assert.equal(combined.cards[1].displayTitle, pouchTitle);
  assert.equal(combined.pouches[0].displayTitle, pouchTitle);

  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const suite = read('../src/components/DesignSuite.vue');
  const preview = read('../src/pages/design/preview.vue');
  const h5 = read('../../admin/design-sheet.jsx');
  const viewer = read('../../admin/suite.js');
  assert.match(suite, /bannerTitle/);
  assert.match(suite, /card\.displayTitle/);
  assert.doesNotMatch(suite, /礼盒与配套设计|active\.specs|class="specs"/);
  assert.doesNotMatch(preview, /legacy-spec|class="dimensions|proof\.product\.dimensions|生成分享 · 7 天/);
  assert.match(preview, /s\.name, \.\.\.s\.specs/);
  assert.match(preview, /shareCard\(\{ title: this\.proof\?\.title/);
  assert.match(h5, /data\.customerName/);
  assert.match(h5, /card\.displayTitle/);
  assert.match(viewer, /if\s*\(!data\.expiresAt\)\s*return;/);
  assert.match(viewer, /m\.displayTitle/);
});

test('confirmation header has one model entry below the guarded share slot', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const suite = read('../src/components/DesignSuite.vue');
  const preview = read('../src/pages/design/preview.vue');
  const sheet = read('../../admin/design-sheet.jsx');
  assert.doesNotMatch(suite + preview + sheet, /定制设计稿确认单/);
  assert.match(suite, /bannerTitle[\s\S]*<slot name="binding"[\s\S]*3D 立体实物预览/);
  assert.match(preview, /#binding[\s\S]*mode === 'share' && showAuthButton[\s\S]*已绑定客户账号[\s\S]*一键授权绑定/);
  assert.match(sheet, /3D 立体实物预览/);
});
