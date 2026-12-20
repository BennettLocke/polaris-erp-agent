import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {finish,checkEnvironment,digest,packageFiles,standardLayout} from '../scripts/design-package.mjs';

test('Finish units are not applied twice and zero is a real value',()=>{
  const values=finish({uvGloss:0,uvHeight:0,grain:0,auto:[0,3000,10000]});
  assert.deepEqual(values.autoOpacityPct,[0,30,100]);
  assert.deepEqual([values.uvHeightMm,values.uvGlossPct,values.manualGrainPct],[0,0,0]);
  assert.ok(values.manualStrengthBaked&&values.multiplyOpacityBaked);
  assert.equal(finish({auto:[]}).grainContrast,0);
});

test('Check the uncompressed environment independently of the file fingerprint',()=>{
  const raw=Buffer.alloc(336*64*8,11),bin=deflateSync(raw);
  const profile={engine:{version:'0.186.1'},settings:{environment:{type:'SoftStudio',sigma:.04}}};
  const meta={size:16,width:336,height:64,version:1,three:'0.186.1',environment:'SoftStudio',sigma:.04,
    rawBytes:raw.length,compressedBytes:bin.length,sha256:digest(raw)};
  checkEnvironment(bin,meta,profile);
  assert.throws(()=>checkEnvironment(bin,{...meta,sha256:digest(bin)},profile),/摘要/);
  assert.throws(()=>checkEnvironment(bin,{...meta,environment:'RoomEnvironment'},profile),/类型/);
});

test('Package refuses duplicate IDs, paths, empty files and mixed template bindings',async()=>{
  const root=await mkdtemp(join(tmpdir(),'sjpkg-'));
  try{
    const {add}=packageFiles(root),bytes=Buffer.from('sample');
    await add('model','model/model.glb','model/gltf-binary',bytes);
    await assert.rejects(add('model','model/b.glb','model/gltf-binary',bytes),/资源/);
    await assert.rejects(add('bad','../a.glb','model/gltf-binary',bytes),/路径/);
    await assert.rejects(add('bad','model/model.glb','model/gltf-binary',bytes),{code:'EEXIST'});
    await assert.rejects(add('bad','empty.glb','model/gltf-binary',Buffer.alloc(0)),/内容/);
    await assert.rejects(standardLayout(bytes,{original:digest(bytes),id:'template'},{model:'other'}),/版本/);
  }finally{await rm(root,{recursive:true,force:true});}
});
