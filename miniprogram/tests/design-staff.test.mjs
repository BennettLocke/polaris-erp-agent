import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { previewEntry, openManagedPreview } from '../src/utils/design-preview-entry.js';

const base = 'https://fixture.invalid/design-test/';
globalThis.__DESIGN_TEST_BASE__ = base;
const { connectStaff, staffSession, staffPublishedTime } = await import('../src/api/design-staff.js');
const bytes = new Uint8Array([1,2,3]).buffer;
const original = { url:'/design-test/files/a?x=1', expiresAt:Date.now()+600000,
  sha256:createHash('sha256').update(new Uint8Array(bytes)).digest('hex'), bytes:3 };
const ok = data => ({statusCode:200, data:{code:0, data}});
function setup(t, reply, envVersion = 'develop') {
  const calls = [];
  globalThis.wx = {
    getAccountInfoSync:()=>({miniProgram:{envVersion}}),
    getSystemInfoSync:()=>({platform:'ios',SDKVersion:'3.2.2'}),
    request(options) {
      calls.push(options);
      const result = reply(options, calls.length);
      queueMicrotask(() => options.success(result));
      return {};
    },
  };
  t.after(() => { staffSession()?.close(); delete globalThis.wx; });
  return { calls, client:connectStaff('fixture-only') };
}

test('staff build rejects release before requesting anything', t => {
  assert.throws(()=>setup(t,()=>assert.fail(), 'release'),{code:'FORBIDDEN'});
});
test('staff timestamps are Beijing time; shareStatus does not disable a published order', async t => {
  assert.equal(staffPublishedTime('2026-12-21T07:31:14.440638+00:00'),'2026-12-21 15:31');
  assert.equal(staffPublishedTime('2026-12-20T20:15:17Z'),'2026-12-21 04:15');
  assert.equal(staffPublishedTime(null),'');
  const item = {status:'published', shareStatus:'disabled', color:'红色'};
  const {client,calls} = setup(t,()=>ok({items:[item]}));
  assert.deepEqual((await client.list({pageSize:1, designer:'甲', status:'published'})).items,[item]);
  assert.deepEqual(calls[0].data,{keyword:'',status:'published',page:1,pageSize:1,designer:'甲'});
});
test('employee access requires one-shot management navigation', () => {
  const stack = [{route:'pages/design/index'}, {route:'pages/design/preview'}];
  const params = {staff:'1',orderId:'a',versionId:'b'};
  openManagedPreview({ navigateTo:({url})=>assert.equal(url,'/pages/design/preview?staff=1&orderId=a&versionId=b') },params);
  assert.deepEqual(previewEntry(params,stack), {managed:true});
  assert.ok(previewEntry(params,stack).restart);
});
test('current and history requests use distinct semantics; 401 ends only the test session', async t => {
  const { client,calls } = setup(t, ({data},n) => n === 4 ? {statusCode:401} : ok({
    order:{orderId:'abc',versionId:'B'},manifest:{versionId:data.versionId ?? 'B'},
  }));
  await client.list({keyword:'keyword', page:2, designer:'sample'});
  assert.deepEqual(calls[0].data,{keyword:'keyword',page:2,pageSize:12,status:'all',designer:'sample'});
  assert.equal((await client.detail({orderId:'abc'})).manifest.versionId,'B');
  assert.deepEqual(calls[1].data,{orderId:'abc'});
  assert.equal((await client.detail({orderId:'abc',versionId:'A'})).manifest.versionId,'A');
  await assert.rejects(client.list(), {code:'LOGIN_REQUIRED'});
  assert.equal(staffSession(),null);
  await assert.rejects(client.list(), {code:'LOGIN_REQUIRED'});
  assert.equal(calls.length,4);
});
test('expired links and HTTP 410 renew only the original version and ID', async t => {
  const { client,calls } = setup(t, ({method},n) => n===1 ? {statusCode:410} : method==='POST'
    ? ok({versionId:'A',resources:{file:original}}) : {statusCode:200,data:bytes});
  assert.equal(await client.download('A','file',original),bytes);
  assert.equal(await client.download('A','file',{...original,expiresAt:123}),bytes);
  assert.deepEqual(calls.map(c=>c.method),['GET','POST','GET','POST','GET']);
  for (const c of calls) {
    assert.equal(c.redirect,'manual');
    assert.equal(c.header['X-SJ-Token'],'fixture-only');
    assert.equal(c.header['X-SJ-Client'],'miniapp');
    if (c.method === 'POST') {
      assert.equal(c.url,base+'api/mini/design/resources');
      assert.deepEqual(c.data,{ versionId:'A',resourceIds:['file'] });
    } else assert.equal(c.url,base+'files/a?x=1');
  }
});
test('reject external paths, redirects, cross-version data, corrupted bytes and failed authorization', async t => {
  const { client,calls } = setup(t, (_,n) => [null, {statusCode:302}, ok({versionId:'B',resources:{file:original}}),
    {statusCode:200,data:new Uint8Array([3,2,1]).buffer}, {statusCode:403}][n]);
  for (const url of ['//other.invalid','https://other.invalid/', '/design-test/../a?x=1','/design-test/%2e%2e/a?x=1','/api/a?x=1']) {
    await assert.rejects(client.download('A','file',{...original,url}));
  }
  assert.equal(calls.length,0);
  await assert.rejects(client.download('A','file',original),{code:'NETWORK'});
  await assert.rejects(client.download('A','file',{...original,expiresAt:123}),{code:'VERSION_CONFLICT'});
  await assert.rejects(client.download('A','file',original),{code:'INTEGRITY'});
  await assert.rejects(client.download('A','file',original),{code:'FORBIDDEN'});
  assert.equal(staffSession(),null);
});
