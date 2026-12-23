import {createHash} from 'node:crypto';
import {mkdir,writeFile,readFile,lstat} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {inflateSync} from 'node:zlib';
import {PNG} from 'pngjs';
import {parseGeometry} from './proof-models.mjs';
import {createBoxAnimation} from '../src/box-animation.js';
import {proofFaces} from '../src/proof-material.js';

export const digest=data=>createHash('sha256').update(data).digest('hex');
export const json=x=>Buffer.from(JSON.stringify(x,null,2)+'\n');
export function finish(state){
  return {uvHeightMm:state.uvHeight,uvGlossPct:state.uvGloss,manualGrainPct:state.grain,
    manualStrengthBaked:true,multiplyOpacityBaked:true,autoOpacityPct:state.auto.map(v=>v/100),
    grainContrast:state.auto.length ? .78 : 0};
}

export function checkEnvironment(bin,meta,profile){
  if(meta.environment!==profile.settings.environment.type||meta.sigma!==profile.settings.environment.sigma||
     meta.version!==1||meta.three!==profile.engine.version||meta.compressedBytes!==bin.length||
     meta.width!==3*Math.max(112,meta.size)||meta.height!==4*meta.size||
     meta.rawBytes!==8*meta.width*meta.height||meta.rawBytes>8*1024*1024)throw Error('环境类型或尺寸不匹配');
  const raw=inflateSync(bin,{maxOutputLength:meta.rawBytes});
  if(raw.length!==meta.rawBytes||digest(raw)!==meta.sha256)throw Error('环境数据摘要不匹配');
}

export async function standardLayout(bytes,model,state){
  const separate=model.site?.mode==='shared'&&state.mode==='individual'&&model.regions.length>2;
  if(model.original!==digest(bytes)||model.id!==state.model||(!separate && state.mode!==model.site?.mode)||
     !['shared','individual'].includes(state.mode))throw Error('请检查网站模型及标准画板版本');
  const {scene,animations,parser}=await parseGeometry(bytes);
  const motion=createBoxAnimation(scene,animations);
  try{
    const faces=proofFaces(scene,true),surfaces=[],placements=[],faceToBoard={};
    for(const {key:id,board,outline,holes=[]} of model.regions){
      const f=faces[id], binding=parser.associations.get(f?.part);
      if(!f || String(f.region.board)!==String(board)||!Number.isInteger(binding?.nodes)||
        !Number.isInteger(binding.meshes)||!Number.isInteger(binding.primitives)) throw Error('盒面定位不完整: '+id);
      const sheet=state.mode==='shared'&&id.startsWith('inner')?'inner1':id;
      if(!state.sides.includes(sheet))throw Error('缺少画板: '+sheet);
      faceToBoard[id]=sheet;
      surfaces.push({id,board,outline,holes,binding:{node:binding.nodes,mesh:binding.meshes,
        primitive:binding.primitives,nodeName:f.part.name,space:'mesh-local',units:'m',
        center:f.center.toArray(),right:f.x.toArray(),up:f.y.toArray(),normal:f.z.toArray()}});
      placements.push({face:id,sheet,matrix:[1,0,0,1,0,0]});
    }
    const sheets=[...new Set(Object.values(faceToBoard))].map(id=>({id,size:surfaces.find(s=>s.id===id).board}));
    return {faceToBoard,layout:{version:2,surfaces,sheets,placements},durationSec:motion?.getState().duration??0};
  }finally{motion?.dispose();}
}

export function packageFiles(root){
  const resources={};
  async function add(id,path,mime,bytes){
    if(!/^[a-z][a-zA-Z0-9]*$/.test(id)||resources[id]||!bytes.length||
      !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.[a-z]+$/.test(path))throw Error('资源键、内容或路径无效');
    const info={path,mime,bytes:bytes.length,sha256:digest(bytes)};
    if(mime==='image/png'){
      const {width,height}=PNG.sync.read(bytes);
      Object.assign(info,{width,height});
    }
    const file=join(root,path);
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,bytes,{flag:'wx'});
    resources[id]=info;
    return id;
  }
  return {add,resources};
}

// A caller must supply one specific export batch, never discover a "latest" job.
export async function convertBoards({page,batch,model,state,color,add}){
  const boards={};
  for(const side of state.sides){
    const isBag=state.bag?.sheets.some(s=>s.id===side);
    const region=isBag?state.bag:model.regions.find(r=>r.key===side);
    if(!region)throw Error('未知设计画板');
    const data=await page.evaluate(async args=>{
      const {mobilePlate}=await import(args.module);
      return mobilePlate(args);
    },{module:'/scripts/mobile-plate.mjs',region,side,state,hex:isBag?state.bag.body:color.hex});
    const {width,height}=data;
    const [mmW,mmH]=region.board;
    if(Math.abs(width*mmH-height*mmW)>Math.max(mmW,mmH))throw Error('画板比例不一致');
    if(isBag && data.blank){
      boards[side]={sizeMm:region.board,blank:true};
      continue;
    }
    const artPath=join(batch,side+'-art.png');
    if(!(await lstat(artPath)).isFile())throw Error('缺少印刷分版');
    const art=await readFile(artPath);
    const board={sizeMm:region.board,blank:false};
    for(const pass of ['art','mask','multiply','flat']){
      if(pass==='multiply'&&!data.multiply){board.multiply=null;continue;}
      const raw=pass==='art'?null:Buffer.from(data[pass],'base64');
      if(raw&&raw.length!==width*height*4)throw Error('分版数据不完整');
      const bin=raw?PNG.sync.write({width,height,data:raw}):art;
      const id=side+pass[0].toUpperCase()+pass.slice(1);
      board[pass]=await add(id,'boards/'+side+'/'+pass+'.png','image/png',bin);
    }
    boards[side]=board;
  }
  return boards;
}
