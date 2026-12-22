import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {website} from '../scripts/proof-website.mjs';
import {protectSession} from '../scripts/proof-session.mjs';
import {modelLibrary} from '../scripts/proof-models.mjs';
import {withoutGuides} from './proof-fixture.mjs';

test('Encrypted sessions cannot cross between the two sites',{skip:process.platform!=='win32'},async()=>{
  const input='{"session":"test-stub"}';
  const blob=await protectSession(input,true);
  assert.ok(!blob.includes('test-stub'));
  assert.equal(await protectSession(blob,true,true),input);
  await assert.rejects(protectSession(blob,false,true));
});
test('Sync revalidates the catalog, honors 304, and drops rejected sessions',async()=>{
  let count=0;
  const site=website('',null,async(url,{headers})=>{
    if(url.endsWith('/login'))return Response.json({code:0},{headers:{'Set-Cookie':'session=fixture'}});
    if(count++===0)return Response.json({code:0,data:{items:[],profile:{engine:{version:'0.186.1'}}}},{headers:{etag:'"1"'}});
    assert.equal(headers['If-None-Match'],'"1"');
    return new Response(null,{status:count===2?304:401});
  });
  const sync=()=>site.command({action:'sync'});
  assert.deepEqual(await sync(),{login:true});
  await site.command({action:'login',username:'test',password:'fixture'});
  assert.deepEqual(await sync(),{items:[]});
  await assert.rejects(sync(),/重新登录/);
  assert.deepEqual(await sync(),{login:true});
});
async function setup(t,isolated=false){
  const root=await mkdtemp(join(tmpdir(),'sj-proof-site-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const library=modelLibrary(root);
  const glb=withoutGuides(await readFile(new URL('../public/models/xiyue-half.glb',import.meta.url)));
  const item={title:'测试半斤',assetId:22,spuId:1,revision:1,enabled:true,
    boards:[[350,223],[350,223]],mode:'shared',margins:[0,0,0,0],
    sha256:createHash('sha256').update(glb).digest('hex'),bytes:glb.length,
    url:'https://img.513sjbz.com/product_models/test/test.glb',codes:['SJ1045'],
    config:{asset_id:22,version:2,material_indices:[1,3],sku_colors:{10:'#c11515'}},
    materials:[{index:1},{index:3}],skus:[{id:10,color:'红色'}]};
  const listing={items:[item],profile:{engine:{version:'0.186.1'},settings:{exposure:.7}}};
  let downloads=0;
  const site=website(root,library,async(url,options)=>{
    if(url===item.url){
      assert.ok(!isolated);
      assert.equal(options.headers,undefined);
      downloads++;
      return new Response(glb);
    }
    if(isolated && url==='https://ai.513sjbz.com/api/web-auth/design-login'){
      assert.equal(options.credentials,'omit');
      assert.equal(options.redirect,'error');
      assert.equal(options.headers.Cookie,undefined);
      assert.deepEqual(JSON.parse(options.body),{username:'test',password:'fixture'});
      return Response.json({code:0,data:{ticket:'scoped'}},{headers:{'Set-Cookie':'session=erp'}});
    }
    const cookie=isolated?'sj_proof_test=stub':'session=stub';
    if(url.endsWith('/login')){
      if(isolated){
        assert.equal(url,'https://ai.513sjbz.com/design-test/api/web-auth/login');
        assert.deepEqual(JSON.parse(options.body),{ticket:'scoped'});
        assert.equal(options.headers.Cookie,undefined);
      }
      return Response.json({code:0},{headers:{'Set-Cookie':cookie+'; HttpOnly'}});
    }
    assert.equal(options.headers.Cookie,cookie);
    if(isolated && url==='https://ai.513sjbz.com/design-test/api/product/models/proof-library/'+item.sha256){
      assert.equal(options.redirect,'error');
      downloads++;
      return new Response(glb);
    }
    return Response.json({code:0,data:listing});
  },isolated?()=>true:null);
  const login=()=>site.command({action:'login',username:'test',password:'fixture'});
  const use=(selected=item)=>site.command({action:'import',...selected});
  return {item,site,library,listing,downloads:()=>downloads,login,use};
}
test('Admin denial or missing ticket never falls back to a test password',async()=>{
  for(const status of [403,200,503]){
    const calls=[];
    const site=website('',null,async url=>{
      calls.push(url);
      return Response.json({code:status===200?0:status},{status});
    },()=>true);
    await assert.rejects(site.command({action:'login',username:'staff',password:'fixture'}),/管理员|验证/);
    assert.deepEqual(calls,['https://ai.513sjbz.com/api/web-auth/design-login']);
    assert.deepEqual(await site.command({action:'sync'}),{login:true});
  }
});
test('Isolated plugin fetches verified test GLBs only from the authenticated catalog',async t=>{
  const {login,use,downloads,item,site,library}=await setup(t,true);
  item.codes.push('SJ1046');
  item.skus.push({id:11,color:'橙色',sku_no:'SJ1046'});
  item.config.sku_colors['11']='#F34400';
  await login();
  const {id}=await use();
  const {palette}=await site.resolve(await library.get(id));
  assert.equal(palette.colors.find(c=>c.key==='11').code,'SJ1046');
  assert.equal(downloads(),1);
});
test('Bag changes stay bound to the selected website revision and must fit the closed model',async t=>{
  const {item,library,login,use}=await setup(t);
  await login();
  const first=await use();
  const prior=(await library.get(first.id)).bag;
  assert.deepEqual(prior.margins,[50,50,50,50]);
  item.revision++;
  item.bag={...prior,margins:[37.5,50,50,50],body:'#124578',finish:{...prior.finish,mode:'custom'}};
  const latest=await use();
  assert.notEqual(latest.id,first.id);
  assert.deepEqual((await library.get(latest.id)).bag,item.bag);
  assert.deepEqual((await library.get(first.id)).bag,prior);
  item.revision++;
  item.bag.dimensions.width+=5;
  await assert.rejects(use(),/提袋/);
});
test('V3 website bindings preserve order and model identity; old revisions stay available',async t=>{
  const {item,library,login,use}=await setup(t);
  await login();
  const first=await library.get((await use()).id);
  item.revision++;item.mode='mapped';
  const surfaces=first.regions.slice().reverse().map((r,i)=>({
    id:r.key,target:{binding:{auto:r.key},pose:'closed',label:['下盖','上盖'][i]},
    outline:r.outline,holes:[]
  }));
  item.layout={version:3,surfaces,
    sheets:surfaces.map(f=>({id:f.id,size:item.boards[0]})),
    placements:surfaces.map(f=>({face:f.id,sheet:f.id,matrix:[1,0,0,1,0,0]}))};
  const next=await library.get((await use()).id);
  assert.deepEqual(next.regions.map(r=>[r.label,r.sheet,r.binding.auto]),[['下盖','sheet1','back'],['上盖','sheet2','front']]);
  assert.deepEqual(await library.get(first.id),first);
  item.layout.placements[0].sheet='missing';
  await assert.rejects(use(),/画板/);
});

test('Website selection rechecks binding, preserves old revisions and caches the GLB by verified content',async t=>{
  const {item,site,library,listing,downloads,login,use}=await setup(t);
  await assert.rejects(use(),/登录/);
  const {items}=await login();
  assert.equal(items[0].url,undefined);
  const first=await use();
  const firstModel=await library.get(first.id);
  assert.deepEqual(await library.list(),[firstModel]);
  await assert.rejects(library.adjust(first.id,[0,0,0,0]),/网站/);
  assert.deepEqual(firstModel.regions[0].size,[326,199]);
  assert.equal((await use()).id,first.id);
  assert.equal(downloads(),1);
  item.config.sku_colors[10]='#999999';
  await site.command({action:'list'});
  assert.equal((await site.resolve(firstModel)).palette.colors[0].hex,'#999999');
  item.revision++;
  item.margins=[15,15,15,15];
  await assert.rejects(use(items[0]),/变更/);
  const second=await use();
  assert.notEqual(second.id,first.id);
  assert.deepEqual((await library.get(second.id)).regions[0].size,[320,193]);
  assert.equal(downloads(),1);
  listing.items=[];
  await assert.rejects(use(),/变更/);
  await site.command({action:'logout'});
  assert.deepEqual(await library.get(first.id),firstModel);
  assert.equal((await site.resolve(firstModel)).profile.exposure,.7);
});
test('Invalid origins, stale hashes and mismatched board dimensions never publish a website template',async t=>{
  const {item,library,login,use}=await setup(t);
  await login();
  const {url,sha256}=item;
  item.url='https://example.net/product_models/not-allowed.glb';
  await assert.rejects(use(),/无效/);
  item.url=url;
  item.sha256='0'.repeat(64);
  await assert.rejects(use(),/校验/);
  item.sha256=sha256;
  item.boards[0][0]=200;
  await assert.rejects(use(),/画板/);
  assert.ok((await library.list()).every(m=>!m.site));
});
test('Website V2 surfaces and cutouts survive import without changing old documents',async t=>{
  const {item,library,login,use}=await setup(t);
  await login();
  const old=await use();
  const before=await library.get(old.id);
  item.revision++;
  const holes=[[[30,30],[45,30],[45,55],[30,55]]];
  item.layout={version:2,surfaces:before.regions.map((r,i)=>({
    id:r.key,outline:i===0?[[20,20],[305,20],[305,200],[20,200]]:r.outline,holes:i===0?holes:[]
  }))};
  const next=await library.get((await use()).id);
  assert.deepEqual(next.regions[0].holes,holes);
  assert.deepEqual(next.regions[0].size,[285,180]);
  assert.deepEqual(next.regions[1].outline,before.regions[1].outline);
  assert.deepEqual(await library.get(old.id),before);
  item.revision++;
  item.layout.surfaces[0].outline[0][0]=-2;
  await assert.rejects(use(),/设计区域/);
});
