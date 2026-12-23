import {readFile,lstat,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {PNG} from 'pngjs';
import assert from 'node:assert/strict';
import {digest,checkEnvironment,standardLayout} from './design-package.mjs';
import {inspectModel} from './proof-models.mjs';

export async function verifyHalf(root){
  const m=JSON.parse(await readFile(join(root,'manifest.json'),'utf8'));
  const {resources:r,render,model,boards}=m;
  assert.equal(m.schemaVersion,1);assert.equal(m.versionNo,1);
  assert.equal(m.export.source,'synthetic');assert.equal(m.export.format,'SJBZ4');
  assert.deepEqual(m.faceToBoard,{front:'front',back:'back'});
  assert.equal(m.cover,boards.front.flat);assert.notEqual(m.shareCover,m.cover);
  assert.deepEqual(m.color.indices,[1,2,3]);assert.equal(m.color.skuKey,'10');
  assert.equal(m.finish.uvHeightMm,.52);assert.equal(m.finish.uvGlossPct,20);
  assert.equal(m.finish.manualGrainPct,55);assert.deepEqual(m.finish.autoOpacityPct,[30]);
  const files=new Map(),paths=new Set(['manifest.json']);
  for(const [key,desc] of Object.entries(r)){
    const path=desc.path;
    assert.match(path,/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(json|glb|bin|png)$/);
    assert.ok(!paths.has(path));paths.add(path);
    let abs=root;
    for(const part of path.split('/')){
      abs=join(abs,part);assert.ok(!(await lstat(abs)).isSymbolicLink());
    }
    const raw=await readFile(abs);
    assert.equal(raw.length,desc.bytes,key+' size');assert.equal(digest(raw),desc.sha256,key+' SHA-256');
    if(path.endsWith('.png')){
      const png=PNG.sync.read(raw);
      assert.equal(desc.mime,'image/png');
      assert.deepEqual([png.width,png.height],[desc.width,desc.height]);
      files.set(key,png);
    }else files.set(key,raw);
  }
  for(const entry of await readdir(root,{recursive:true,withFileTypes:true})){
    assert.ok(!entry.isSymbolicLink());
    if(!entry.isFile())continue;
    const path=join(entry.parentPath,entry.name).slice(root.length+1).replaceAll('\\','/');
    assert.ok(paths.has(path),'Unlisted resource '+path);
  }
  const profile=JSON.parse(files.get(render.profile));
  checkEnvironment(files.get(render.environment),render.environmentMeta,profile);
  assert.equal(render.engine,'three@'+profile.engine.version);
  assert.equal(model.closedAt,'end');assert.equal(model.defaultPose,'closed');
  assert.ok(files.has(m.shareCover));
  const bytes=files.get(model.glb);
  const original=await inspectModel(bytes,'half.glb');
  const expected=await standardLayout(bytes,{...original,original:original.id,site:{mode:m.mode}},
    {model:original.id,mode:m.mode,sides:['front','back']});
  assert.deepEqual(m.layout,JSON.parse(JSON.stringify(expected.layout)));
  assert.equal(model.durationSec,expected.durationSec);
  for(const key of ['front','back','open'])assert.ok(files.has(m.references[key].image));
  for(const side of ['front','back']){
    const b=boards[side],front=side==='front';
    assert.deepEqual(b.sizeMm,[350,223]);
    assert.equal(b.blank,false);
    const images=[b.art,b.mask,b.flat,...(front?[b.multiply]:[])].map(id=>files.get(id));
    if(!front)assert.equal(b.multiply,null);
    for(const img of images)assert.deepEqual([img.width,img.height],[2048,1305]);
    const [art,mask,flat,mul]=images.map(p=>p.data);
    const paper=Buffer.from(m.color.hex.slice(1),'hex');
    let grain=0,uv=0,uvSoft=0,white=0,ink=0,out=0,minFactor=255;
    for(let i=0;i<mask.length;i+=4){
      if(flat[i+3]!==255)throw Error('Non-opaque flat');
      if(!mask[i+3]){
        out++;
        if(mask[i]||mask[i+1]||mask[i+2]||art[i+3])throw Error('Print outside perimeter');
        for(let k=0;k<3;k++)if(flat[i+k]!==paper[k]||mul&&mul[i+k]!==255)throw Error('Edge tint');
      }
      if(mask[i]>141)throw Error('Manual grain exceeds 55%');
      if(mask[i])grain++;
      if(mask[i+2])uv++;
      if(mask[i+1]&&!mask[i+2])uvSoft++;
      if(art[i+3])ink++;
      if(mul){minFactor=Math.min(minFactor,mul[i],mul[i+1],mul[i+2]);if(mul[i]===255)white++;}
    }
    assert.ok(grain>0&&uv>0&&uvSoft>0&&ink>uv);
    if(front){
      assert.ok(out>0&&white>0&&minFactor>184&&minFactor<194);
      for(const mm of [6,11,13,28,322,337,339,344]){
        const i=4*(652*2048+Math.round(mm*2048/350));
        assert.equal(art[i+3],mm<12||mm>338?0:255);
        assert.equal(mask[i+2],art[i+3]);
      }
    }else assert.equal(out,0);
    console.log(side,{ink,grain,uv,uvSoft,out,minFactor});
  }
  console.log('Verified',files.size,'resources',m.versionId);
  return m;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await verifyHalf(resolve(process.argv[2]));
