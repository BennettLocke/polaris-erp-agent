// Runs offline during catalog import, never against client-provided mesh coordinates.
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {modelLibrary,parseGeometry} from './proof-models.mjs';
import {standardLayout} from './design-package.mjs';
import {createBoxAnimation} from '../src/box-animation.js';
import {proofFaces} from '../src/proof-material.js';
import {measureClosedBox} from '../src/paper-bag.js';
import {bagLayout} from '../src/proof-bag-template.js';
import {Color} from 'three';

// The geometry-only loader strips materials. Read the original primitive and PBR factors
// from GLB JSON, never from the substitute material or the Illustrator ink layer.
async function bagSource(bytes,spec){
  const json=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
  const {scene,animations,parser}=await parseGeometry(bytes);
  const motion=createBoxAnimation(scene,animations);
  try{
    proofFaces(scene,true);
    const {size:closedBox,lid,basis}=measureClosedBox(scene);
    const {nodes:node,meshes:mesh,primitives:primitive}=parser.associations.get(lid);
    const material=json.meshes[mesh].primitives[primitive].material;
    const pbr=json.materials[material].pbrMetallicRoughness||{};
    const rgb=new Color().fromArray(pbr.baseColorFactor??[1,1,1,1]);
    const source={node,mesh,primitive,material,hex:'#'+rgb.getHexString().toUpperCase(),basis};
    const {board,size,outline}=bagLayout(spec,'shared');
    const finish=spec.finish.mode==='cover'?{mode:'cover',roughness:pbr.roughnessFactor??1,metalness:pbr.metallicFactor??1}:spec.finish;
    const {width:w,height:h,depth:d}=spec.dimensions,inside=spec.strap.type==='inside';
    const unit=Math.min(1,w/190,h/155,d/32),spacing=inside?Math.min(90,w*.247):Math.min(73,w*.21);
    const band=Math.min(spec.strap.width,w*.22,d*.83),radius=Math.min(3.4*unit,spacing*.12);
    const drop=inside?23*unit:Math.min(22*unit,Math.min(126,spacing*1.58)*.35);
    const avoid={bottomCreaseY:h-Math.min(d/2,h*.26),hardware:[-1,1].map(s=>({
      x:w/2+s*spacing,y:drop,radius:inside?Math.min(6.6*unit,band*.32)*1.03:radius*1.84}))};
    return {...spec,finish,source,closedBox,board,size,outline,avoid,units:'mm',generator:'sj-paper-bag@1',
      handle:inside?{bandWidth:band,length:spec.strap.length}:{diameter:2*radius}};
  }finally{motion?.dispose();}
}

const root=await mkdtemp(join(tmpdir(),'design-catalog-'));
try {
  const item=JSON.parse(await (async()=> {
    const chunks=[];
    for await(const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString();
  })());
  const bytes=await readFile(process.argv[2]);
  const library=modelLibrary(root);
  const {id}=await library.importWebsite(bytes,item);
  const model=await library.get(id);
  const sides=model.regions.slice(0,item.mode==='shared'?3:undefined).map(r=>r.key);
  const data=await standardLayout(bytes,model,{model:id,mode:item.mode,sides});
  if(model.bag)data.bag=await bagSource(bytes,model.bag);
  process.stdout.write(JSON.stringify(data));
} finally {
  await rm(root,{recursive:true,force:true});
}
