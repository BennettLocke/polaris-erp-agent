import { readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {modelLibrary,modelId,parseGeometry} from './proof-models.mjs';
import {bagLayout,bagTemplate} from '../src/proof-bag-template.js';
import {createBoxAnimation} from '../src/box-animation.js';
import {measureClosedBox} from '../src/paper-bag.js';
import {paletteService} from './proof-palette.mjs';
import {website} from './proof-website.mjs';

const version = /^\d{13}$/;
const plate = /^(front|back|bagFront|bagBack|sheet[1-9]\d?|inner[1-9]\d*)-(art|grain|uv|auto-(0|[1-9]\d{0,4}))\.png$/;
const legacySides=['front','back'];
async function read(root, ...segments) {
  let path=root;
  if ((await lstat(root)).isSymbolicLink()) throw Error('Invalid preview directory');
  for (const segment of segments) {
    path=join(path,segment);
    if ((await lstat(path)).isSymbolicLink()) throw Error('Invalid preview path');
  }
  return readFile(path);
}
const plain = buffer=>buffer.toString('utf8').replace(/^\uFEFF/,'').trim();
// Old local templates do not include the closed box depth. Measure it once, never guess it.
let previousBag;
async function legacyTemplate(root,model){
  if(!model)return bagTemplate({length:350,width:223,height:72});
  if(previousBag?.root===root && previousBag.id===model.id)return previousBag.spec;
  const bytes=await read(root,'models',model.id+'.glb');
  if(createHash('sha256').update(bytes).digest('hex')!==(model.original||model.id))throw Error('模型文件已改变');
  const {scene,animations}=await parseGeometry(bytes);
  const motion=createBoxAnimation(scene,animations);
  try{
    const box=measureClosedBox(scene).size;
    const [w,h]=model.regions[0].board;
    // Legacy Illustrator boards were rounded to whole mm. Keep their trim fixed
    // and absorb sub-mm differences in the physical clearance, never in the artwork.
    if(Math.abs(w-box.length)>.5 || Math.abs(h-box.width)>.5)
      throw Error('请重新从网站选择盒型以同步提袋');
    const base=bagTemplate(box);
    const width=w+base.extra.width,height=h+base.extra.height;
    const spec=bagTemplate(box,{...base,dimensions:{...base.dimensions,width,height},
      extra:{...base.extra,width:+(width-box.length).toFixed(2),height:+(height-box.width).toFixed(2)}});
    previousBag={root,id:model.id,spec};
    return spec;
  }finally{motion?.dispose();}
}
export async function state(root,revision) {
  if (!root) return null;
  let id;
  try { id=revision??plain(await read(root,'current.txt')); }
  catch(e) { if(e.code==='ENOENT') return null; throw e; }
  if(!version.test(id)) throw Error('Invalid preview id');
  const manifest=plain(await read(root,id,'proof.txt'));
  const fields=manifest.split('|');
  const skuKey=/^sku:([1-9]\d{0,15})$/.exec(fields.at(-1))?.[1];
  if(skuKey && ['SJBZ3','SJBZ4'].includes(fields[0])) fields.pop();
  const bagMode=/^bag:(shared|individual)$/.exec(fields.at(-1))?.[1];
  if(bagMode && ['SJBZ3','SJBZ4'].includes(fields[0]))fields.pop();
  const [format,rev,color,grain,uv]=fields;
  const custom=format==='SJBZ4';
  const separate=format==='SJBZ3'||custom;
  if(!(format==='SJBZ1' && fields.length===5 || format==='SJBZ2' && fields.length===6 || separate && fields.length===(custom?9:7)) ||
      rev!==id || !/^#[0-9a-f]{6}$/i.test(color) ||
      separate && (!/^\d{1,2}$/.test(fields[5]) || Number(fields[5])>52) ||
      ![grain,uv].every(v=>/^\d{1,3}$/.test(v) && Number(v)<=100)) throw Error('Invalid preview');
  const enabled=Number(uv)>0;
  const result={rev,color,grain:Number(grain),
    uvGloss:separate?Number(uv):enabled?20:0,
    uvHeight:separate?Number(fields[5])/100:enabled ? .52 : 0};
  if(skuKey) result.skuKey=skuKey;
  let model;
  if(custom){
    const [id,mode]=fields.slice(7);
    if(!modelId.test(id)||!['shared','individual','mapped'].includes(mode)) throw Error('Invalid model');
    model=await modelLibrary(root).get(id);
    if(!model.shared && mode==='shared') throw Error('Incompatible design areas');
    result.model=id;
    result.mode=mode;
    if((mode==='mapped')!==(model.site?.mode==='mapped'))throw Error('Template mode mismatch');
    result.sides=mode==='mapped'?[...new Set(model.regions.map(r=>r.sheet))]:model.regions.slice(0,mode==='shared'?3:undefined).map(r=>r.key);
  }
  if(bagMode){
    result.bag=bagLayout(model?.bag??await legacyTemplate(root,model),bagMode);
    result.sides=[...(result.sides||legacySides),...result.bag.sheets.map(s=>s.id)];
  }
  if(format!=='SJBZ1'){
    const levels=fields[separate?6:5];
    const strengths=levels?levels.split(','):[];
    if(!strengths.every((v,i)=>/^(0|[1-9]\d{0,3}|10000)$/.test(v) &&
      (!i || Number(v)>Number(strengths[i-1])))) throw Error('Invalid grain opacity');
    result.auto=strengths.map(Number);
  }
  // Portable order metadata only. Never include local paths or upload these files here.
  if(result.bag){
    result.bag.resources=result.bag.sheets.map(({id})=>({
      sheet:id,art:id+'-art.png',grain:id+'-grain.png',uv:id+'-uv.png',
      multiply:result.auto.map(opacity=>({opacity,file:id+'-auto-'+opacity+'.png'}))
    }));
  }
  return result;
}
async function signatures(root,{rev,auto,sides=legacySides}) {
  const keys={};
  for(const side of sides){
    const hash=createHash('sha256');
    for(const pass of ['art','grain','uv',...auto.map(n=>'auto-'+n)]){
      const png=await read(root,rev,side+'-'+pass+'.png');
      hash.update(pass).update(png);
    }
    keys[side]=hash.digest('hex');
  }
  return keys;
}
export function proofPlugin(root=process.env.APPDATA && join(process.env.APPDATA,'SJBZ-Proof'),options={}) {
  let cached;
  return {name:'local-illustrator-proof',configureServer(server) {
    const library=root && modelLibrary(root);
    const site=root && website(root,library,options.websiteRequest,options.designTest?
      ()=> 'http://127.0.0.1:'+server.httpServer.address().port:null);
    const palette=options.palette||paletteService(id=>id==='xiyue'
      ?readFile(new URL('../public/models/xiyue-half.glb',import.meta.url))
      :read(root,'models',id+'.glb'));
    server.middlewares.use('/__proof',async(req,res)=>{
      const reject=code=>{res.statusCode=code;res.end();};
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Cross-Origin-Resource-Policy','same-origin');
      const colorRequest=req.method==='GET' && /^\/palette\/(xiyue|[a-f0-9]{64})$/.exec(req.url);
      const panel=(colorRequest || req.url==='/website') && ['null','file://'].includes(req.headers.origin);
      if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
        || !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host)
        || !panel && (req.headers.origin && req.headers.origin!=='http://'+req.headers.host
        || req.headers['sec-fetch-site']==='cross-site')) return reject(403);
      try {
        if(site && req.url==='/website') return await site.serve(req,res);
        const render=req.method==='GET' && /^\/render\/([a-f0-9]{64})$/.exec(req.url);
        if(render){
          const model=await library.get(render[1]);
          if(!model.site) return reject(404);
          res.setHeader('Content-Type','application/json');
          return res.end(JSON.stringify((await site.resolve(model)).profile));
        }
        if(colorRequest){
          if(panel){
            res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
            res.setHeader('Cross-Origin-Resource-Policy','cross-origin');
          }
          const id=colorRequest[1];
          const model=id!=='xiyue' && await library.get(id);
          res.setHeader('Content-Type','application/json');
          const data=model.site?(await site.resolve(model)).palette:await palette(model.original||id);
          return res.end(JSON.stringify(data));
        }
        if(library && (req.url==='/models'||req.url.startsWith('/models/'))) return await library.serve(req,res);
        if(req.method!=='GET') return reject(403);
        const active=await state(root);
        if(req.url==='/state'){
          if(active?.auto){
            if(cached?.rev!==active.rev) cached={rev:active.rev,keys:await signatures(root,active)};
            active.keys=cached.keys;
          }
          res.setHeader('Content-Type','application/json');
          return res.end(JSON.stringify(active));
        }
        const parts=req.url.split('/');
        if(!active || parts.length!==3 || parts[1]!==active.rev) return reject(404);
        const match=plate.exec(parts[2]);
        if(!match || !(active.sides||legacySides).includes(match[1]) ||
           (match[3]!==undefined && !active.auto?.includes(Number(match[3])))) return reject(404);
        const image=await read(root,parts[1],parts[2]);
        res.setHeader('Content-Type','image/png');
        res.end(image);
      } catch { reject(503); }
    });
  }};
}
