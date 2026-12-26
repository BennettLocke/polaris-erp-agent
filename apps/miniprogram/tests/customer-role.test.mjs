import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { productionCenter, canEditOrders } from '../src/utils/permission.js';
import { getOrderFlow } from '../src/api/orders.js';
import { canManageDesigns } from '../src/api/design-admin.js';

test('customer cannot inherit stale production, inventory or design access', () => {
  const user = {role:'customer', roles:['admin'], is_admin:1, workorder_scopes:['uv','tea','bag']};
  assert.equal(productionCenter(user), null);
  assert.equal(canEditOrders({token:'test',user}), false);
  assert.equal(canManageDesigns('test',user), false);
  const page = readFileSync(new URL('../src/pages/orderflow/index.vue',import.meta.url),'utf8');
  assert.match(page,/this.workCenter = productionCenter\(center\)/);
  assert.match(page,/!this.customerMode && this.permissions.canEdit/);
  assert.match(page,/if \(this.customerMode\) return 'customer'/);
});

test('production queue respects the five jobs and their authorized lines', () => {
  const all = ['uv','tea','bag'];
  for(const [role, scopes] of Object.entries({admin:all,designer:all,uv_staff:['uv'],tea_staff:['tea'],screen_staff:['bag']})){
    assert.deepEqual(productionCenter({role,workorder_scopes:all}),{role,scopes});
    assert.equal(productionCenter({role,workorder_scopes:[]}),null);
  }
});

test('failed customer order request never falls back to global endpoints',async()=>{
  const urls=[];
  globalThis.uni={getStorageSync:()=> 'test',request(options){
    urls.push(options.url);
    options.fail({errMsg:'offline'});
  }};
  try {
    await assert.rejects(getOrderFlow());
    assert.equal(urls.length,1);
    assert.match(urls[0],/mini\/orderflow\/list/);
  } finally { delete globalThis.uni; }
});
