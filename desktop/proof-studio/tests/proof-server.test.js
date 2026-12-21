import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {modelLibrary} from '../scripts/proof-models.mjs';
import {proofPlugin,state} from '../scripts/proof-server.mjs';

test('Optional bag keeps physical dimensions, sheet IDs and order snapshot separate',async t=>{
  const root=await mkdtemp(join(tmpdir(),'sj-bag-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const rev='1797676614414';
  await mkdir(join(root,rev));
  const file=join(root,rev,'proof.txt');
  const library=modelLibrary(root);
  const glb=await readFile('public/models/xiyue-half.glb');
  const model=await library.add(glb,'半斤.glb');
  for(const [suffix,mode] of [['','shared'],['|'+model.id+'|shared','individual']]){
    const base=(suffix?'SJBZ4':'SJBZ3')+'|'+rev+'|#C11515|55|20|52|3000'+suffix;
    await writeFile(file,base+'|bag:'+mode+'|sku:10');
    const job=await state(root,rev);
    assert.equal(job.skuKey,'10');
    assert.deepEqual(job.bag.dimensions,{width:365,height:253,depth:82});
    assert.deepEqual(job.bag.size,[265,153]);
    assert.equal(job.bag.placements[1].sheet,mode==='shared'?'bagFront':'bagBack');
    assert.deepEqual(job.bag.resources.map(r=>r.uv),mode==='shared'?['bagFront-uv.png']:['bagFront-uv.png','bagBack-uv.png']);
    assert.deepEqual(job.sides,['front','back','bagFront',...(mode==='shared'?[]:['bagBack'])]);
    await writeFile(file,base+'|bag:invalid');
    await assert.rejects(state(root,rev));
  }
});

test('Front margins preserve the detected trim, original GLB and saved Illustrator templates',async t=>{
  const root=await mkdtemp(join(tmpdir(),'sj-front-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const lib=modelLibrary(root);
  const input=await readFile(new URL('../public/models/xiyue-half.glb',import.meta.url));
  const base=await lib.add(input,'喜悦半斤.glb');
  assert.deepEqual(base.regions[0].size,[326,199]);
  await assert.rejects(lib.adjust(base.id,[0,180,0,180]),/留白过大/);
  const edited=await lib.adjust(base.id,[14,16,18,20]);
  assert.deepEqual(edited.regions[0].board,[350,223]);
  assert.deepEqual(edited.regions[0].size,[314,191]);
  assert.deepEqual(edited.regions[1],base.regions[1]);
  assert.deepEqual(await lib.adjust(edited.id,[14,16,18,20]),edited);
  assert.deepEqual(await lib.adjust(edited.id,[0,0,0,0]),base);
  assert.deepEqual(await lib.get(base.id),base);
  assert.equal((await lib.list()).length,2);
  assert.ok(input.equals(await readFile(join(root,'models',edited.id+'.glb'))));
  const file=join(root,'models',edited.id+'.txt');
  await writeFile(file,'invalid');
  await assert.rejects(lib.adjust(base.id,[14,16,18,20]),/模板/);
  assert.equal(await readFile(file,'utf8'),'invalid');
});

test('Only completed local SJ1045 sheets are served, never an AI file or stale version',async t=>{
  const root=await mkdtemp(join(tmpdir(),'sj-proof-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let handler;
  proofPlugin(root,{palette:async id=>({id})}).configureServer({middlewares:{use:(_,fn)=>{handler=fn;}}});
  const req=async(url,host='127.0.0.1:5188',origin)=>{
    const res={statusCode:200,setHeader(){},end(payload){this.body=payload;}};
    await handler({method:'GET',url,headers:{host,origin},socket:{remoteAddress:'127.0.0.1'}},res);
    return res;
  };
  assert.equal(await state(root),null);
  const rev='1797670759591';
  await mkdir(join(root,rev));
  await writeFile(join(root,'current.txt'),'../outside');
  assert.equal((await req('/state')).statusCode,503);
  await writeFile(join(root,'current.txt'),'\uFEFF'+rev);
  const manifest=join(root,rev,'proof.txt');
  for(const bad of ['SJBZ1|'+rev+'|invalid|55|88','SJBZ1|'+rev+'|#ABCDEF|0|110','SJBZ1|1797670759592|#ABCDEF|0|80']){
    await writeFile(manifest,bad);
    await assert.rejects(state(root));
  }
  await writeFile(manifest,'SJBZ1|'+rev+'|#C11515|55|82');
  assert.deepEqual(JSON.parse((await req('/state')).body),{rev,color:'#C11515',grain:55,uvHeight:.52,uvGloss:20});
  await writeFile(join(root,rev,'front-uv.png'),'fixture');
  assert.equal((await req('/'+rev+'/front-uv.png')).body.toString(),'fixture');
  for(const url of ['/'+rev+'/x.ai','/'+rev+'/proof.txt','/'+rev+'/../foo','/1797670759592/front-uv.png']) {
    assert.equal((await req(url)).statusCode,404);
  }
  assert.equal((await req('/state','example.org')).statusCode,403);
  assert.equal((await req('/state','localhost:5188','https://example.org')).statusCode,403);
  assert.equal((await req('/state','localhost:5188','null')).statusCode,403);
  assert.equal((await req('/models','localhost:5188','null')).statusCode,403);
  assert.equal((await req('/palette/xiyue','localhost:5188','https://example.org')).statusCode,403);
  assert.equal((await req('/palette/xiyue','localhost:5188','null')).body,'{"id":"xiyue"}');
  const v2='SJBZ2|'+rev+'|#C11515|55|82|';
  for(const values of ['-1','0200','1,1','3000,2000','10001','NaN','../outside','50|500']){
    await writeFile(manifest,v2+values);
    await assert.rejects(state(root));
  }
  await writeFile(manifest,v2+'0,3000,7560,10000');
  assert.equal((await req('/state')).statusCode,503);
  for(const side of ['front','back']) for(const pass of ['art','grain','uv','auto-0','auto-3000','auto-7560','auto-10000'])
    await writeFile(join(root,rev,side+'-'+pass+'.png'),side+'-'+pass);
  const active=JSON.parse((await req('/state')).body);
  assert.deepEqual(active.auto,[0,3000,7560,10000]);
  assert.equal(active.uvHeight,.52);
  assert.equal(active.uvGloss,20);
  assert.notEqual(active.keys.front,active.keys.back);
  assert.equal((await req('/'+rev+'/front-auto-3000.png')).body.toString(),'front-auto-3000');
  assert.equal((await req('/'+rev+'/back-auto-5000.png')).statusCode,404);
  const next=String(Number(rev)+1);
  await mkdir(join(root,next));
  await writeFile(join(root,next,'proof.txt'),v2.replace(rev,next)+'0,3000,7560,10000');
  for(const side of ['front','back']) for(const pass of ['art','grain','uv','auto-0','auto-3000','auto-7560','auto-10000'])
    await writeFile(join(root,next,side+'-'+pass+'.png'),side+'-'+pass+(side==='front'?'x':''));
  await writeFile(join(root,'current.txt'),next);
  const newer=JSON.parse((await req('/state')).body);
  assert.notEqual(active.keys.front,newer.keys.front);
  assert.equal(active.keys.back,newer.keys.back);
});

test('UV thickness and gloss are independent; a disabled legacy effect stays disabled',async t=>{
  const root=await mkdtemp(join(tmpdir(),'sj-uv-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const rev='1797676614414';
  await mkdir(join(root,rev));
  await writeFile(join(root,'current.txt'),rev);
  const manifest=join(root,rev,'proof.txt');
  await writeFile(manifest,'SJBZ2|'+rev+'|#C11515|55|0|');
  assert.deepEqual(await state(root),{rev,color:'#C11515',grain:55,uvGloss:0,uvHeight:0,auto:[]});
  const prefix='SJBZ3|'+rev+'|#C11515|55|';
  await writeFile(manifest,prefix+'20|52||sku:10');
  assert.equal((await state(root)).skuKey,'10');
  await writeFile(manifest,prefix+'20|52||sku:x');
  await assert.rejects(state(root));
  for(const [gloss,height] of [[20,52],[100,0],[0,52],[21,15]]){
    await writeFile(manifest,prefix+gloss+'|'+height+'|3000');
    assert.deepEqual(await state(root),{rev,color:'#C11515',grain:55,uvGloss:gloss,uvHeight:height/100,auto:[3000]});
  }
  for(const invalid of ['100|53|','101|52|','20||','0|-2|','0|0.52|','20|52']){
    await writeFile(manifest,prefix+invalid);
    await assert.rejects(state(root));
  }
});
