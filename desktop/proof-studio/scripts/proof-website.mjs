import {createHash,randomBytes} from 'node:crypto';
import {mkdir,writeFile,rename,unlink,readFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {normalizePalette} from './proof-palette.mjs';
import {modelId} from './proof-models.mjs';
import {protectSession} from './proof-session.mjs';
import {adminLogin} from '../design/admin-login.js';

const asset=/^https:\/\/img\.513sjbz\.com\/product_models\/[\w/-]+\.glb$/i;
const clean=s=>String(s).replace(/[\x00-\x1f|/\\]/g,' ').trim().slice(0,58);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

async function regular(path) {
  if((await lstat(path)).isSymbolicLink()) throw Error('本地缓存路径无效');
  return readFile(path);
}
async function replace(path,data){
  const tmp=path+'.'+randomBytes(12).toString('hex')+'.tmp';
  try{
    await writeFile(tmp,data,{flag:'wx',mode:0o600});
    await rename(tmp,path);
  } finally {await unlink(tmp).catch(()=>{});}
}

export function website(root,library,request=fetch,studioBase=null){
  const api=studioBase?'https://ai.513sjbz.com/design-test/api/':'https://ai.513sjbz.com/api/';
  const sessionPath=join(root,studioBase?'website-admin-session.bin':'website-session.bin');
  const persist=process.platform==='win32' && request===fetch;
  let session='',expires=0,cache,until=0,pending,etag='',epoch=0,restored;
  async function clear(){
    epoch++;
    session=etag='';cache=null;expires=until=0;pending=null;
    if(persist)await unlink(sessionPath).catch(e=>{if(e.code!=='ENOENT')throw e;});
  }
  async function restore(){
    if(!persist)return;
    try{
      const raw=await regular(sessionPath);
      const auth=JSON.parse(await protectSession(raw.toString(),!!studioBase,true));
      if(auth.expires>Date.now() && typeof auth.session==='string'){
        session=auth.session;expires=auth.expires;
      }else await clear();
    }catch(e){if(e.code!=='ENOENT')await clear();}
  }
  async function call(path,body,cookie=session){
    const generation=epoch,listing=path.startsWith('product/models/proof-library?');
    const headers={'Content-Type':'application/json',Accept:'application/json'};
    if(listing && cache && etag)headers['If-None-Match']=etag;
    if(cookie) headers.Cookie=cookie;
    const binary=Buffer.isBuffer(body);
    if(binary)headers['Content-Type']='image/png';
    const r=await request(api+path,{method:body?'POST':'GET',headers,
      body:binary?body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(studioBase?90000:12000)});
    if(generation!==epoch)throw Error('登录状态已变更');
    if(r.status===401 || r.status===403){
      if(session===cookie) await clear();
      if(studioBase)throw Error(r.status===403?'仅限北极星网站管理员登录':'请重新登录北极星');
      throw Error(r.status===403?'本账号无后台权限':path.endsWith('/login')?'账号或密码不正确':'请重新登录北极星');
    }
    if(listing && r.status===304 && cache)return cache;
    const result=await r.json().catch(()=>null);
    if(generation!==epoch)throw Error('登录状态已变更');
    if(!r.ok || result?.code!==0) throw Error(studioBase&&result?.msg|| (path.endsWith('/login')?'北极星登录失败，请检查账号密码':'网站暂时无法读取'));
    if(listing)etag=r.headers.get('etag')||'';
    const next=r.headers.getSetCookie().map(v=>v.split(';')[0])
      .filter(v=>!studioBase||v.startsWith('sj_proof_test=')).join('; ');
    if(next && cookie===session) session=next;
    return result.data;
  }
  async function catalog(force=false){
    if(!session || Date.now()>expires) {await clear();throw Error('请登录北极星');}
    if(!force && Date.now()<until && cache) return cache;
    const generation=epoch;
    if(!pending) pending=call('product/models/proof-library?layout=3').then(data=>{
      if(!session || !Array.isArray(data?.items) || data.profile?.engine?.version!=='0.186.1')
        throw Error('请更新本地预览服务');
      until=Date.now()+30000;
      return cache=data;
    }).finally(()=>{if(epoch===generation)pending=null;});
    return pending;
  }
  function snapshot(item,listing){
    const palette=normalizePalette({product_code:item.codes[0],model:{id:item.assetId,materials:item.materials},
      model_config:item.config,product_group_data:item.skus.map(s=>({...s,native_status:'active',is_listed:1,status:0}))});
    return {palette,profile:listing.profile.settings,renderRevision:listing.renderRevision};
  }
  function matches(item,site,sha){
    return item.enabled && item.assetId===site.assetId && item.revision===site.revision &&
      item.spuId===site.spuId && item.sha256===sha;
  }
  async function resolve(model){
    const path=join(root,'models',model.id+'.site.json');
    let saved;
    try{saved=JSON.parse((await regular(path)).toString());}catch{}
    if(session){
      const listing=await catalog().catch(()=>null);
      const item=listing?.items.find(i=>matches(i,model.site,model.original));
      if(item){
        const next=snapshot(item,listing);
        if(JSON.stringify(saved)!==JSON.stringify(next)) await replace(path,JSON.stringify(next));
        return next;
      }
    }
    if(saved) return saved;
    throw Error('请重新从网站选用此模型');
  }
  async function bytes(item){
    if(!modelId.test(item.sha256)||!asset.test(item.url)||!Number.isSafeInteger(item.bytes) ||
       item.bytes<20||item.bytes>128*1024*1024) throw Error('网站模型信息无效');
    const dir=join(root,'models');
    try{
      if((await lstat(dir)).isSymbolicLink()) throw Error('模型目录无效');
      const local=await regular(join(dir,item.sha256+'.glb'));
      if(local.length===item.bytes && hash(local)===item.sha256) return local;
      throw Error('本地模型副本损坏，请检查模型库');
    }catch(e){if(e.code!=='ENOENT') throw e;}
    const builtin=await readFile(new URL('../public/models/xiyue-half.glb',import.meta.url)).catch(()=>null);
    if(builtin?.length===item.bytes && hash(builtin)===item.sha256) return builtin;
    // The test station already verified and archived this exact GLB at import.
    const local=studioBase && session;
    const res=await request(local?api+'product/models/proof-library/'+item.sha256:item.url,{
      ...(local?{headers:{Cookie:session}}:{}),redirect:'error',signal:AbortSignal.timeout(90000)});
    if(!res.ok) throw Error('网站模型下载失败，请重试');
    const chunks=[];
    let total=0;
    for await(const part of res.body){
      total+=part.length;
      if(total>item.bytes) throw Error('模型大小异常');
      chunks.push(part);
    }
    const data=Buffer.concat(chunks);
    if(total!==item.bytes || hash(data)!==item.sha256) throw Error('模型文件校验失败，请重新选择');
    return data;
  }
  async function command(params){
    await (restored??=restore());
    const {action,username,password,assetId,revision,sha256,spuId}=params;
    if(studioBase&&['prepare','publish','lookup'].includes(action)){
      const listing=await catalog(true);
      if(action==='publish'){
        const {publish}=await import('./design-publish.mjs');
        return publish({root,base:studioBase(),library,listing,params,snapshot,call});
      }
      if(action==='lookup'){
        const {items}=await call('design/list',{keyword:params.number,pageSize:10});
        const order=items.find(x=>x.orderNo===params.number);
        if(!order)throw Error('未找到设计单，请检查单号');
        return order;
      }
      const model=await library.get(params.model);
      const item=listing.items.find(i=>model.site&&matches(i,model.site,model.original));
      if(!item||!['shared','individual'].includes(item.mode))throw Error('请从测试站选择标准礼盒模板');
      const choice=snapshot(item,listing).palette?.colors.find(c=>c.key===params.skuKey);
      if(!choice||choice.hex!==params.hex)throw Error('请重新选择网站盒色');
      return {designer:listing.designer,box:item.title,color:choice.label,catalogVersion:listing.catalogVersion};
    }
    if(action==='logout'){
      const old=session;
      await clear();
      if(old) await call('web-auth/logout',{},old).catch(()=>{});
      return {};
    }
    if(action==='login'){
      await clear();
      if(!username || !password) throw Error('请输入账号和密码');
      const generation=epoch;
      const auth=studioBase?await adminLogin(request,username,password):{username,password};
      if(generation!==epoch)throw Error('登录状态已变更');
      await call('web-auth/login',auth);
      expires=Date.now()+8*3600000;
    }
    if(!['login','list','sync','import'].includes(action)) throw Error('操作无效');
    if(!session && (action==='list'||action==='sync')) return {login:true};
    const listing=await catalog(true);
    if(action==='login' && persist){
      const blob=await protectSession(JSON.stringify({session,expires}),!!studioBase);
      await replace(sessionPath,blob);
    }
    if(action!=='import') return {items:listing.items.map(({assetId,spuId,title,revision,codes,boards,mode,sha256,layout})=>
      ({assetId,spuId,title,revision,codes,boards,mode,sha256,sheets:layout?.sheets?.length}))};
    const item=listing.items.find(i=>matches(i,{assetId,spuId,revision},sha256));
    if(!item) throw Error('网站模板已变更，请刷新重选');
    const data=await bytes(item);
    const title=clean(item.title),codes=item.codes.map(clean);
    const model=await library.importWebsite(data,{...item,title,codes});
    await replace(join(root,'models',model.id+'.site.json'),JSON.stringify(snapshot(item,listing)));
    return {id:model.id,mode:item.mode,name:model.name};
  }
  async function initialize(){
    await mkdir(root,{recursive:true});
    if((await lstat(root)).isSymbolicLink()) throw Error('本地目录无效');
    const key=randomBytes(32).toString('hex');
    await replace(join(root,'website-key.txt'),key);
    return key;
  }
  let keyPromise,working=false;
  async function serve(req,res){
    const reply=(code,data)=>{res.statusCode=code;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
    if(req.method!=='POST'||!['null','file://'].includes(req.headers.origin)) return reply(403,{});
    res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
    res.setHeader('Cross-Origin-Resource-Policy','cross-origin');
    const key=await (keyPromise??=initialize());
    const chunks=[];
    let size=0;
    for await(const part of req){
      size+=part.length;
      if(size>4096) return reply(413,{});
      chunks.push(part);
    }
    const body=JSON.parse(Buffer.concat(chunks).toString());
    if(body?.action==='ready') return reply(200,{ready:true,...(studioBase?{designTest:true,adminLogin:true}:{})});
    if(body?.key!==key) return reply(403,{error:'面板连接已过期，请重试'});
    if(working) return reply(409,{error:'正在读取网站，请稍后再试'});
    working=true;
    try{return reply(200,await command(body));}
    catch(e){
      return reply(400,{login:!session,error:e.code||e.name!=='Error'?'网站连接失败，请检查网络':e.message});
    } finally {working=false;}
  }
  return {serve,resolve,command};
}
