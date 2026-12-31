import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import { PNG } from 'pngjs';
import { readFileSync } from 'node:fs';
import { canManageDesignDemo, createDesignDemo, demoBuild, filterDesigns, previewPath, sampleProof } from '../src/api/design-demo.js';
import { isTrustedModelUrl } from '../src/utils/product-model.js';

function fixture() {
  const map = new Map();
  let time = 1797710400000;
  const demo = createDesignDemo({
    getStorageSync: key => structuredClone(map.get(key)),
    setStorageSync: (key, data) => map.set(key, structuredClone(data)),
  }, () => time);
  return { ...demo, advance: days => { time += days * 86400000; } };
}

test('production and customer sessions have no management entry', t => {
  t.after(() => { delete global.wx; });
  assert.equal(demoBuild(), false);
  for (const envVersion of ['develop','trial','release']) {
    global.wx = { getAccountInfoSync: () => ({ miniProgram: { envVersion } }) };
    assert.equal(canManageDesignDemo(true,'admin'),envVersion !== 'release');
    assert.equal(canManageDesignDemo(false,'admin'),false);
    assert.equal(canManageDesignDemo(true,'staff'),false);
    assert.equal(canManageDesignDemo(true,'customer'),false);
  }
});

test('search filters cover customer, title, order and product code without changing the list', () => {
  const orders = fixture().list();
  for (const [query,status,count] of [['','live',1],['','expired',1],['','draft',1],[' sj1336 ','all',2],
    ['SJ-D1001','all',1],['丹霞茶业','draft',1],['云涧三茗','expired',0]]) {
    assert.equal(filterDesigns(orders,query,status).length,count);
  }
  assert.equal(orders.length,3);
});

test('same-device publish/rollback, snapshot on another device, revoke and reissue', () => {
  const demo = fixture(), remote = fixture();
  const {token} = demo.list()[0];
  const next = demo.update('cloud','publish');
  assert.equal(demo.resolve(token).version,2);
  assert.equal(remote.resolve(token).version,1);
  assert.equal(remote.resolve(next.shareToken).version,2);
  assert.equal(demo.update('cloud','publish').version,1);
  assert.equal(demo.resolve(next.shareToken).version,1);
  assert.equal(demo.update('cloud','revoke').status,'expired');
  const issued = demo.update('cloud','issue');
  assert.notEqual(issued.token,token);
  assert.equal(demo.resolve(next.shareToken),null);
  assert.equal(demo.resolve(token),null);
  assert.equal(demo.resolve(issued.token).version,1);
  assert.doesNotMatch(previewPath(issued.token),/SJ-D|客户|\.glb|https|sample=/);
});

test('expired, corrupt and unknown shares never return models or customer data', () => {
  const demo = fixture();
  for (const token of [undefined,null,'','demo-unknown-1-1999999999999','demo-rock-3-1999999999999','../../file','demo-cloud-1-0']) {
    assert.equal(demo.resolve(token),null);
  }
  for (const days of [1,7,30]) {
    const { token } = demo.update('rock','issue',days);
    const proof = demo.resolve(token);
    assert.ok(proof && !proof.client && !proof.number && !proof.token);
    demo.advance(days);
    assert.equal(demo.resolve(token),null);
  }
  assert.throws(() => demo.update('rock','issue',-1));
  assert.throws(() => demo.update('unknown','publish'));
});

test('2/3/5 boards, fixed SKU mappings, real local files and no duplicate shared plate', () => {
  for (const [key,count] of [['rock',2],['mist',3],['cloud',5]]) {
    const v1 = sampleProof(key,1), v2 = sampleProof(key,2);
    assert.notEqual(v1.color,v2.color);
    for (const { model, boards, skuKey, color } of [v1,v2]) {
      const config = model.config;
      assert.ok(isTrustedModelUrl(model.url));
      assert.equal(config.asset_id,model.id);
      assert.equal(config.sku_colors[skuKey],color);
      assert.deepEqual(config.material_indices,key === 'rock' ? [1,2,3] : [3,2]);
      assert.equal(boards.length,count);
      assert.equal(new Set(Object.values(config.proof.faces)).size,count);
      assert.equal(Object.keys(config.proof.faces).length,key === 'rock' ? 2 : 5);
      for (const board of boards) {
        assert.ok(existsSync(new URL('./fixtures' + board.src, import.meta.url)));
        const base = './fixtures/static/proof/' + config.proof.faces[board.id];
        for (const suffix of ['.png','-mask.png',...(board.id==='back'?[]:['-multiply.png'])])
          assert.ok(existsSync(new URL(base + suffix,import.meta.url)));
      }
    }
  }
});

test('front mask keeps grooves/seams clear, UV has separate coverage and paper stays untinted outside', () => {
  for (const name of ['cloud1','rock1']) {
    const png = ext => PNG.sync.read(readFileSync(new URL('./fixtures/static/proof/'+name+'-'+ext+'.png',import.meta.url)));
    const mask = png('mask'), tint=png('multiply');
    assert.equal(mask.data[3],0);
    assert.equal(tint.data[0],255);
    assert.ok(mask.data.some((v,i)=>i%4===2 && v>200));
    assert.ok(mask.data.some((v,i)=>i%4===1 && v>0 && v<255));
    assert.ok(tint.data.some((v,i)=>i%4===0 && Math.abs(v-195)<2));
  }
});
