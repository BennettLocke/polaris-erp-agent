import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Group,Mesh,MeshStandardMaterial} from 'three';
import {normalizePalette,paletteService} from '../scripts/proof-palette.mjs';
import {proofColors,selectedColor} from '../src/proof-colors.js';

const goods=()=>({
  id:652,product_code:'SJ1336',
  model:{id:16,materials:[0,1,2,3].map(index=>({index})),url:'https://img.513sjbz.com/product_models/current.glb'},
  product_group_data:[652,651,650,649].map(id=>({product_id:id,native_status:id===650?'disabled':'active',
    status:0,is_listed:id===649?0:1,color:String(id)})),
  model_config:{asset_id:16,version:2,material_indices:[2,3,2],default_sku_key:'652',
    sku_colors:{652:'#60392c',651:'#F34300',650:'#222222',649:'#111111',648:'#000000'},
    material_colors:{652:{1:'#111111',3:'#49160a'}}}
});

test('Only the active website SKUs and selected material overrides are exposed',()=>{
  const g=goods(),p=normalizePalette(g);
  assert.deepEqual(p.indices,[2,3]);
  assert.deepEqual(p.colors.map(c=>c.key),['652','651']);
  assert.deepEqual(p.colors[0].overrides,{3:'#49160A'});
  assert.equal(selectedColor(p,null).key,'652');
  assert.equal(selectedColor(p,{color:'#60392c'}).key,'652');
  assert.equal(selectedColor(p,{color:'#C11515'}).key,'custom');
  assert.equal(selectedColor(p,{color:'#60392C',skuKey:'651'}).hex,'#F34300');
  p.colors[1].hex=p.colors[0].hex;
  assert.equal(selectedColor(p,{color:'#60392c'}).key,'custom');
  assert.equal(selectedColor(p,{color:'#60392c',skuKey:'651'}).key,'651');
  g.model_config.version=1;
  g.model_config.material_index=0;
  assert.deepEqual(normalizePalette(g).indices,[0]);
  for(const invalid of [-1,null,1.5,'1',99]) {
    g.model_config.material_index=invalid;
    assert.equal(normalizePalette(g),null);
  }
  g.model_config.material_index=1;g.model_config.asset_id=100;
  assert.equal(normalizePalette(g),null);
});

test('Switching SKUs changes every mapped clone, never the seam; failure restores originals',()=>{
  const model=new Group(),associations=new Map();
  const colors=[1,2,3,2].map((n,i)=>{
    const mat=new MeshStandardMaterial({color:0x112233+i});
    mat.name='封线';
    associations.set(mat,{materials:n});
    model.add(new Mesh(undefined,mat));
    return mat.color;
  });
  const snapshot=()=>colors.map(c=>c.getHexString());
  const original=snapshot();
  const apply=proofColors(model,{associations}),p=normalizePalette(goods());
  assert.ok(apply(p,p.colors[0]));
  assert.deepEqual(snapshot(),['112233','60392c','49160a','60392c']);
  assert.ok(apply(p,p.colors[1]));
  assert.deepEqual(snapshot(),['112233','f34300','f34300','f34300']);
  assert.ok(!apply({...p,indices:[2,0]},p.colors[0]));
  assert.deepEqual(snapshot(),original);
  apply(p,p.colors[0]);apply(null);
  assert.deepEqual(snapshot(),original);
});

test('Discovery verifies exact content before applying a palette and coalesces concurrent reads',async()=>{
  const bytes=Buffer.from('example'),sha=createHash('sha256').update(bytes).digest('hex');
  const digest=createHash('md5').update(bytes).digest('base64');
  const g=goods();
  let checks=0,md5='wrong';
  const api=async(url,options)=>{
    if(options.method==='HEAD'){
      checks++;
      return new Response(null,{headers:{'content-length':String(bytes.length),'content-md5':md5}});
    }
    assert.doesNotMatch(options.body,/example|glb/);
    return Response.json({data:url.endsWith('detail')?{goods:g}:{data:[{id:g.id,has_model:true}],last_page:1}});
  };
  assert.equal(await paletteService(async()=>bytes,api)(sha),null);
  md5=digest;
  let time=0;
  const service=paletteService(async()=>bytes,api,()=>time);
  const [a,b]=await Promise.all([service(sha),service(sha)]);
  assert.deepEqual(a,normalizePalette(g));
  assert.equal(a,b);
  assert.equal(await service(sha),a);
  assert.equal(checks,2);
  g.model_config.material_colors[652][3]='#557711';
  time+=30000;
  assert.equal((await service(sha)).colors[0].overrides[3],'#557711');
  assert.equal(checks,2);
  g.model.url='https://img.513sjbz.com/product_models/replaced.glb';
  md5='different';
  time+=30000;
  assert.equal(await service(sha),null);
  assert.equal(checks,3);
  g.model.url='https://example.org/product_models/untrusted.glb';
  assert.equal(await paletteService(async()=>bytes,api)(sha),null);
  assert.equal(checks,3);
});
