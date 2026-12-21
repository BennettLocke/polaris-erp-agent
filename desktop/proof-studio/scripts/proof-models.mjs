import {registerDesignManifest} from "../src/guide-axes.js";
import {createHash, randomBytes} from 'node:crypto';
import {mkdir, lstat, readFile, readdir, writeFile, rename, unlink, link, copyFile, constants} from 'node:fs/promises';
import {join} from 'node:path';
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

export const modelId=/^[a-f0-9]{64}$/;
const limit=128*1024*1024;
const digest=data=>createHash('sha256').update(data).digest('hex');
const templateId=(original,margins,site)=>digest(JSON.stringify(site?[original,margins,site]:[original,margins]));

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

// Plain numbered rows, readable by ExtendScript without evaluating imported text.
export function serializeModel({name,clips,shared,regions,original,margins,site,bag}){
  // Extra fields at the end of each row are ignored by the 1.4 CEP panel.
  const mapped=site?.mode==='mapped';
  const header=[mapped?'SJM2':'SJM1',encodeURIComponent(name),clips,Number(shared)];
  if(original) header.push(original,margins.join(','));
  if(site) header.push(site.assetId,site.revision,site.mode,site.spuId);
  if(bag){
    while(header.length<10)header.push('');
    header.push([bag.dimensions.width,bag.dimensions.height,...bag.margins,
      bag.finish.mode==='custom'?bag.body:''].join(','),encodeURIComponent(JSON.stringify(bag)));
  }
  return [header.join('|'),
    ...regions.map(r=>[r.key,...r.board,...r.size,r.outline.flat().join(','),r.source,...(r.holes?.length||mapped?[(r.holes||[]).map(h=>h.flat().join(',')).join(';')]:[]),...(mapped?[r.sheet,encodeURIComponent(r.label),r.pose,encodeURIComponent(JSON.stringify(r.binding))]:[])].join('|'))].join('\n');
}
function summary(id,text){
  const [head,...rows]=text.trim().split('\n');
  const [version,name,clips,shared,original,values,assetId,revision,mode,spuId]=head.split('|');
  const site=assetId?{assetId:+assetId,revision:+revision,mode,spuId:+spuId}:undefined;
  const margins=values?.split(',').map(Number);
  if(site && !original || original && (!modelId.test(original)||margins?.length!==4||templateId(original,margins,site)!==id))
    throw Error('正面模板校验失败');
  const mapped=mode==='mapped'&&!!site;
  if(mapped?(version!=='SJM2'||!rows.length||rows.length>24):(version!=='SJM1'||rows.length<2||rows.length>MAX_INNERS+2)) throw Error('模型模板无效');
  const regions=rows.map((row,i)=>{
    const [key,w,h,x,y,coords,source='named',exclude,sheet,label,pose,binding]=row.split('|');
    if(mapped?!/^(front|back|(?:panel|inner)[1-9]\d{0,2})$/.test(key)||!/^sheet([1-9]|1\d|2[0-4])$/.test(sheet):key!==(['front','back'][i]||'inner'+(i-1))) throw Error('模板区域顺序错误');
    function unpack(s){
      const a=s.split(',').map(Number), points=[];
      if(a.length<6||a.length%2||!a.every((v,i)=>v>=0&&v<=Number(i%2?h:w))) throw Error('设计区域坐标无效');
      for(let i=0;i<a.length;i+=2)points.push([a[i],a[i+1]]);
      return points;
    }
    return {key,board:[+w,+h],size:[+x,+y],source,...(mapped?{label:decodeURIComponent(label),sheet,pose,binding:JSON.parse(decodeURIComponent(binding))}:{}),...(site?{outline:unpack(coords),holes:exclude?exclude.split(';').map(unpack):[]}:{})};
  });
  const encoded=head.split('|')[11];
  const bag=encoded?JSON.parse(decodeURIComponent(encoded)):undefined;
  if(bag){
    const d=bag.dimensions,e=bag.extra;
    bagTemplate({length:d.width-e.width,width:d.height-e.height,height:d.depth-e.depth},bag);
  }
  return {id,name:decodeURIComponent(name),clips:+clips,shared:shared==='1',regions,original:original||undefined,
    margins:values?margins:undefined,...(site?{site}:{}),...(bag?{bag}:{})};
}
async function safe(path){
  try { if((await lstat(path)).isSymbolicLink()) throw Error('模型路径不能是链接'); }
  catch(error){ if(error.code!=='ENOENT') throw error; }
}
export function modelLibrary(root){
  const dir=join(root,'models');
  const token=randomBytes(24).toString('hex');
  async function paths(id){
    if(!modelId.test(id)) throw Error('模型编号无效');
    const glb=join(dir,id+'.glb'), file=join(dir,id+'.txt');
    for(const path of [root,dir,glb,file]) await safe(path);
    return {glb,file};
  }
  async function get(id){
    const {file}=await paths(id);
    return summary(id,await readFile(file,'utf8'));
  }
  async function list(){
    await safe(root);await safe(dir);
    const files=await readdir(dir).catch(e=>{if(e.code==='ENOENT')return []; throw e;});
    const items=[];
    for(const file of files){
      const id=file.slice(0,-4);
      if(!file.endsWith('.txt')||!modelId.test(id)||!files.includes(id+'.glb')) continue;
      try {items.push(await get(id));} catch { /* one damaged entry must not block other models */ }
    }
    return items.sort((a,b)=>a.name.localeCompare(b.name,'zh'));
  }
  async function add(bytes,name){
    if(bytes.length>limit) throw Error('单个模型不能超过 128 MB');
    const model=await inspectModel(bytes,name);
    const {glb,file}=await paths(model.id);
    await mkdir(dir,{recursive:true});
    // Publish the template last; never replace another revision or the source GLB.
    for(const [target,data] of [[glb,bytes],[file,serializeModel(model)]]){
      const tmp=target+'.'+randomBytes(10).toString('hex')+'.tmp';
      try {
        await writeFile(tmp,data,{flag:'wx'});
        try {
          const old=await readFile(target);
          if(target===glb && digest(old)!==model.id) throw Error('模型库副本损坏，请检查本地文件');
        } catch(error){
          if(error.code!=='ENOENT') throw error;
          await rename(tmp,target);
        }
      } finally {await unlink(tmp).catch(()=>{});}
    }
    return get(model.id);
  }
  async function adjust(id,margins){
    const saved=await get(id);
    if(saved.site) throw Error('请在网站修改打样设置');
    const original=saved.original||id;
    const base=await get(original);
    const input=(await paths(original)).glb;
    const bytes=await readFile(input);
    if(digest(bytes)!==original) throw Error('模型库副本损坏');
    const model=await inspectModel(bytes,base.name+'.glb');
    return publish(model,input,margins);
  }
  async function importWebsite(bytes,entry){
    const model=await inspectModel(bytes,entry.title+'.glb',entry);
    if(model.id!==entry.sha256) throw Error('模型文件校验失败');
    const {glb}=await paths(model.id);
    await mkdir(dir,{recursive:true});
    // Cache only the source bytes; the untrimmed master is not a selectable template.
    try{
      const existing=await readFile(glb);
      if(digest(existing)!==model.id) throw Error('模型库副本损坏');
    }catch(error){
      if(error.code!=='ENOENT') throw error;
      const tmp=glb+'.'+randomBytes(10).toString('hex')+'.tmp';
      try{
        await writeFile(tmp,bytes,{flag:'wx'});
        await rename(tmp,glb);
      }finally{await unlink(tmp).catch(()=>{});}
    }
    return publish(model,glb,entry.margins,entry);
  }
  async function publish(model,input,margins,entry){
    const original=model.id;
    const front=entry && margins.every(v=>v===0)?model.regions[0]:frontWindow(model.regions[0],margins);
    if(!entry && sameBoard(model.regions[0],front)) return get(original);
    if(entry){
      const {assetId,revision,mode,spuId}=entry;
      if(entry.sha256!==original || ![assetId,revision,spuId].every(v=>Number.isSafeInteger(v)&&v>0) ||
         !['shared','individual','mapped'].includes(mode) || mode==='shared'&&!model.shared ||
         JSON.stringify(entry.boards)!==JSON.stringify(model.regions.map(r=>r.board)))
        throw Error('网站画板与模型不一致，请在后台重新识别');
      model.site={assetId,revision,mode,spuId};
    }
    if(entry?.layout){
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
    model.name=entry?'网站 · '+entry.codes[0]+' '+entry.title+' V'+entry.revision:model.name+' · 正面 '+front.size.join('×');
    const {file,glb}=await paths(model.id);
    // Preserve the previous Illustrator template. A hard link gives CEP
    // the expected <id>.glb path without duplicating large embedded images.
    try {await link(input,glb);}
    catch(e){
      if(e.code==='EEXIST'){
        if(digest(await readFile(glb))!==original) throw Error('模型库副本损坏');
      } else if(['EPERM','ENOTSUP','EXDEV'].includes(e.code)) await copyFile(input,glb,constants.COPYFILE_EXCL);
      else throw e;
    }
    const data=serializeModel(model);
    const tmp=file+'.'+randomBytes(10).toString('hex')+'.tmp';
    try {
      await writeFile(tmp,data,{flag:'wx'});
      try {await link(tmp,file);}
      catch(e){
        if(!['EPERM','ENOTSUP','EXDEV'].includes(e.code)) throw e;
        await copyFile(tmp,file,constants.COPYFILE_EXCL);
      }
    } catch(error){
      if(error.code!=='EEXIST') throw error;
      const prior=await readFile(file,'utf8');
      const legacy=!entry?.bag && prior.split('\n',1)[0].split('|').length<=10;
      const expected=legacy?serializeModel({...model,bag:undefined}):data;
      if(prior!==expected && (!entry || prior.slice(prior.indexOf('|',5))!==expected.slice(expected.indexOf('|',5))))
        throw Error('已有模板内容不一致，请检查本机模型库');
    } finally {await unlink(tmp).catch(()=>{});}
    return get(model.id);
  }
  async function serve(req,res){
    const reply=(code,data)=>{res.statusCode=code;res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(data));};
    if(req.method==='GET'){
      if(req.url==='/models') return reply(200,{items:await list(),token});
      const match=/^\/models\/([a-f0-9]{64})\.glb$/.exec(req.url);
      if(!match) return reply(404,{});
      const {glb}=await paths(match[1]);
      const data=await readFile(glb);
      const model=await get(match[1]);
      if(digest(data)!==(model.original||model.id)) return reply(409,{error:'模型库副本损坏'});
      res.setHeader('Content-Type','model/gltf-binary');
      return res.end(data);
    }
    const edit=/^\/models\/([a-f0-9]{64})\/front$/.exec(req.url);
    if(req.method!=='POST'||(!edit && req.url!=='/models')||req.headers.origin!=='http://'+req.headers.host ||
       req.headers['x-proof-token']!==token) return reply(403,{});
    try{
      const chunks=[];
      let length=0;
      for await(const chunk of req){
        length+=chunk.length;
        if(edit && length>1024) return reply(413,{error:'留白数据过长'});
        if(length>limit) return reply(413,{error:'单个模型不能超过 128 MB'});
        chunks.push(chunk);
      }
      if(edit) return reply(200,await adjust(edit[1],JSON.parse(Buffer.concat(chunks).toString('utf8'))));
      return reply(200,await add(Buffer.concat(chunks),decodeURIComponent(req.headers['x-model-name']||'')));
    }catch(error){
      return reply(400,{error:error.code?'无法写入本机模型库':error.message});
    }
  }
  return {serve,add,list,get,adjust,importWebsite};
}
