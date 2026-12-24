import {registerDesignManifest} from "../src/guide-axes.js";
import {createHash} from 'node:crypto';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {LoadingManager} from 'three';
import {validateGlb} from '../src/viewer-math.js';
import {bindFaces} from '../src/mapped-faces.js';
import {proofFaces} from '../src/proof-material.js';
import {createBoxAnimation} from '../src/box-animation.js';
import {measureClosedBox} from '../src/paper-bag.js';
import {bagTemplate} from '../src/proof-bag-template.js';
import {MAX_INNERS, frontWindow} from '../src/design-region.js';

const digest=data=>createHash('sha256').update(data).digest('hex');
const templateId=(original,margins,site)=>digest(JSON.stringify([original,margins,site]));

export async function parseGeometry(bytes){
  const buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
  validateGlb(buffer);
  const header=new DataView(buffer);
  const json=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,header.getUint32(12,true))));
  if([...json.buffers||[],...json.images||[]].some(x=>x.uri && !x.uri.startsWith('data:')))
    throw Error('请导出资源内嵌的 GLB');
  const manager=new LoadingManager();
  manager.setURLModifier(url=>{if(!url.startsWith('data:'))throw Error('模型引用了外部资源');return url;});
  const loader=new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
  loader.register(parser=>({name:'SJ_geometry_only',beforeRoot(){
    for(const mesh of parser.json.meshes) for(const primitive of mesh.primitives) delete primitive.material;
  }}));
  return registerDesignManifest(await loader.parseAsync(buffer,''));
}

// Compare cyclic polygons independent of their first vertex and winding.
function sameBoard(a,b){
  if(JSON.stringify(a.holes||[])!==JSON.stringify(b.holes||[])) return false;
  if(String(a.board)!==String(b.board) || a.outline.length!==b.outline.length) return false;
  const n=a.outline.length;
  const near=([x,y],[u,v])=>Math.hypot(x-u,y-v)<.01;
  return b.outline.some((p,j)=>near(a.outline[0],p) && [1,-1].some(dir=>
    a.outline.every((q,i)=>near(q,b.outline[(j+dir*i+n)%n]))));
}
function readBindings({layout,boards}){
  if(layout?.version!==3||!Array.isArray(layout.surfaces)||!layout.surfaces.length||
    layout.surfaces.length>24||layout.surfaces.length!==boards.length||
    layout.placements?.length!==boards.length)throw Error('网站模板映射无效');
  const ids=new Set(), sheets=[];
  const regions=layout.surfaces.map(({id:key,target},i)=>{
    const p=layout.placements[i],board=boards[i];
    const {label,binding,pose}=target||{};
    if(!/^(front|back|(?:panel|inner)[1-9]\d{0,2})$/.test(key)||ids.has(key)||p?.face!==key||
       JSON.stringify(p.matrix)!=='[1,0,0,1,0,0]'||!binding||!['open','closed'].includes(pose)||
       typeof label!=='string'||!label.trim()||label.length>48||/[\x00-\x1f|]/.test(label))throw Error('网站设计面无效');
    ids.add(key);
    if(p.sheet===key)sheets.push({id:key,size:board});
    const sheet=sheets.findIndex(s=>s.id===p.sheet);
    if(sheet<0||String(sheets[sheet].size)!==String(board))throw Error('画板引用无效');
    return {key,board,label,binding,pose,sheet:'sheet'+(sheet+1)};
  });
  if(layout.sheets?.length!==sheets.length||sheets.some((s,i)=>s.id!==layout.sheets[i]?.id||
    String(s.size)!==String(layout.sheets[i].size)))throw Error('网站画板顺序错误');
  return regions;
}

export async function inspectModel(bytes,filename,entry){
  const name=filename.replace(/\.glb$/i,'').trim();
  if(!/\.glb$/i.test(filename) || !name || name.length>90 || /[\\\/|\x00-\x1f]/.test(name))
    throw Error('请选择名称有效的 GLB 文件');
  const {scene,animations}=await parseGeometry(bytes);
  const motion=createBoxAnimation(scene,animations);
  let faces,bag;
  try {
    faces=entry?.mode==='mapped'?bindFaces(scene,readBindings(entry)):proofFaces(scene,true);
    const box=measureClosedBox(scene)?.size;
    if(box) {
      try {bag=bagTemplate(box,entry?.bag);}
      catch(error){if(entry?.bag)throw error;}
    }
  }
  finally {motion?.dispose();}
  const regions=Object.entries(faces).map(([key,{region:{board,size,outline,source}}])=>{
    if(board.some(v=>!Number.isFinite(v)||v<1||v>1000) || Math.max(...board)/Math.min(...board)>20 ||
       outline.length>4096 || size.some(v=>v<.1)) throw Error('请检查模型单位、尺寸及轮廓复杂度');
    return {key,board,size,outline,source};
  });
  const inner=regions.slice(2);
  const shared=entry?.mode!=='mapped'&&inner.every(r=>sameBoard(inner[0],r));
  return {id:digest(bytes),name,clips:animations.filter(a=>a.duration>0&&a.tracks.length).length,shared,regions,bag};
}


export async function catalogModel(bytes,entry){
  const model=await inspectModel(bytes,entry.title+".glb",entry);
  const {margins}=entry;
  if(!Array.isArray(margins)||margins.length!==4)throw Error("正面模板校验失败");
  const original=model.id;
  const front=margins.every(v=>v===0)?model.regions[0]:frontWindow(model.regions[0],margins);
  const {assetId,revision,mode,spuId}=entry;
  if(entry.sha256!==original || ![assetId,revision,spuId].every(v=>Number.isSafeInteger(v)&&v>0) ||
     !['shared','individual','mapped'].includes(mode) || mode==='shared'&&!model.shared ||
     JSON.stringify(entry.boards)!==JSON.stringify(model.regions.map(r=>r.board)))
    throw Error('网站画板与模型不一致，请在后台重新识别');
  model.site={assetId,revision,mode,spuId};
  if(entry.layout){
    const {version,surfaces}=entry.layout;
    const mapped=entry.mode==='mapped'?readBindings(entry):null;
    if(version!==(mapped?3:2)||surfaces?.length!==model.regions.length)throw Error('设计面与模型不一致');
    model.regions=model.regions.map((r,i)=>{
      const {id,outline,holes}=surfaces[i];
      const inside=ring=>Array.isArray(ring)&&ring.length>=3&&ring.length<=4096&&ring.every(p=>
        Array.isArray(p)&&p.length===2&&p.every((v,j)=>Number.isFinite(v)&&v>=0&&v<=r.board[j]));
      if(id!==r.key||!inside(outline)||!Array.isArray(holes)||holes.length>12||!holes.every(inside))
        throw Error('请检查网站设计区域');
      const size=[0,1].map(j=>{
        const v=outline.map(p=>p[j]);
        return +(Math.max(...v)-Math.min(...v)).toFixed(3);
      });
      return {...r,...mapped?.[i],outline,holes,size,source:'manual'};
    });
    if(mapped)for(const r of model.regions){
      if(!sameBoard(model.regions.find(b=>b.sheet===r.sheet),r))throw Error('共用画板边界不一致');
    }
    model.shared=!mapped&&model.regions.slice(3).every(r=>sameBoard(model.regions[2],r));
    if(entry.mode==='shared'&&!model.shared)throw Error('小盒区域不一致，不能统一设计');
  }else model.regions[0]=front;
  model.original=original;
  model.margins=margins;
  model.id=templateId(original,margins,model.site);
  const mapped=entry.mode==="mapped";
  if(!model.regions.length||model.regions.length>(mapped?24:MAX_INNERS+2)||(!mapped&&model.regions.length<2))throw Error("模型模板无效");
  for(const [i,r] of model.regions.entries()){
    if(!mapped && r.key!==(["front","back"][i]||"inner"+(i-1)))throw Error("模板区域顺序错误");
    if(r.outline.length<3||!r.outline.every(p=>p.every((v,j)=>v>=0&&v<=r.board[j])))throw Error("设计区域坐标无效");
  }
  if(model.bag){
    const {dimensions:d,extra:e}=model.bag;
    bagTemplate({length:d.width-e.width,width:d.height-e.height,height:d.depth-e.depth},model.bag);
  }
  return model;
}
