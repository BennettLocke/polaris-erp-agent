import {createHash} from 'node:crypto';

const keyPattern=/^[1-9]\d{0,15}$/;
const hex=value=>typeof value==='string' && /^#[\da-f]{6}$/i.test(value)?value.toUpperCase():null;

// Verified immutable upload paths, not palettes. A replaced asset needs a new file check.
const hints=new Map([
  ['cfe36c8537611662037f57233baf437ab30a278f248eb94ddd8fce725ade3e43',
    {id:13,asset:15,path:'/product_models/20261216/ba4630b22ad64960a9f7499e231f194c.glb'}],
  ['2ab523358238923db1d0a737122ceb3abfa820c018105f45e4178265cdecb21f',
    {id:652,asset:16,path:'/product_models/20261219/0e27872ddd804482869740ac5414ec27.glb'}]
]);

export function normalizePalette(goods){
  const {model,model_config:config}=goods;
  if(!model || !config || !keyPattern.test(model.id) || Number(config.asset_id)!==Number(model.id)) return null;
  const raw=config.version===1?[config.material_index]:config.version===2?config.material_indices:null;
  const known=new Set(model.materials?.map(m=>m.index));
  if(!Array.isArray(raw)||!raw.length||!raw.every(n=>Number.isSafeInteger(n)&&n>=0&&known.has(n))) return null;
  const indices=[...new Set(raw)],colors=[];
  for(const sku of goods.product_group_data||[]){
    const key=String(sku.product_id??sku.id),base=hex(config.sku_colors?.[key]);
    if(!keyPattern.test(key)||!base||sku.native_status!=='active'||sku.status!==0||sku.is_listed!==1) continue;
    const overrides={};
    for(const i of indices){
      const value=hex(config.material_colors?.[key]?.[i]);
      if(value) overrides[i]=value;
    }
    const code=typeof sku.sku_no==='string'?sku.sku_no.trim():'';
    colors.push({key,label:String(sku.color||base).slice(0,40),hex:base,overrides,...(code?{code}:{})});
  }
  if(!colors.length) return null;
  const selected=colors.find(c=>c.key===String(config.default_sku_key))||colors[0];
  return {productCode:goods.product_code,assetId:model.id,indices,colors,defaultKey:selected.key};
}

export function paletteService(readModel,request=fetch,now=Date.now){
  const bindings=new Map(hints),cache=new Map(),pending=new Map(),fingerprints=new Map();
  let catalog,expires=0;
  async function api(path,params){
    const r=await request('https://ai.513sjbz.com/api/mini/'+path,{
      method:'POST',headers:{'Content-Type':'application/json','Cache-Control':'no-cache'},
      body:JSON.stringify(params),redirect:'error',signal:AbortSignal.timeout(7000)
    });
    if(!r.ok) throw Error('商品接口暂不可用');
    const {data}=await r.json();
    if(!data) throw Error('商品数据不可用');
    return data;
  }
  async function discover(){
    const ids=new Set();
    for(let page=1;page<=20;page++){
      const result=await api('search/datalist',{page,page_size:100,wd:''});
      for(const g of result.data) if(g.has_model && keyPattern.test(g.id)) ids.add(g.id);
      if(!result.data.length || page>=result.last_page) break;
    }
    return ids;
  }
  async function fingerprint(original){
    if(fingerprints.has(original)) return fingerprints.get(original);
    const bytes=await readModel(original);
    const hash=createHash('sha256').update(bytes).digest('hex');
    if(original!=='xiyue' && hash!==original) throw Error('模型文件不匹配');
    const md5=createHash('md5').update(bytes).digest('base64');
    const data={hash,md5,length:bytes.length};
    fingerprints.set(original,data);
    return data;
  }
  async function resolve(original){
    const {hash,md5,length}=await fingerprint(original);
    const hint=bindings.get(hash);
    async function match(id){
      const {goods}=await api('goods/detail',{id});
      if(!goods?.model?.url) return null;
      const url=new URL(goods.model.url);
      if(url.origin!=='https://img.513sjbz.com'||!url.pathname.startsWith('/product_models/')||url.username||url.password) return null;
      if(hint?.asset===goods.model.id && hint.path===url.pathname) return goods;
      const head=()=>request(url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(6000)});
      const res=await head().catch(head);
      if(!res.ok) throw Error('无法验证模型文件');
      if(Number(res.headers.get('content-length'))!==length || res.headers.get('content-md5')!==md5) return null;
      return goods;
    }
    // Never send the local filename, model bytes or artwork to the website.
    if(!hint && (!catalog || expires<now())){
      expires=now()+300000;
      catalog=discover().catch(e=>{catalog=null;throw e;});
    }
    let found;
    const ids=hint?[hint.id]:await catalog;
    for(const id of ids){
      const goods=await match(id);
      if(!goods) continue;
      if(found && found.product_code!==goods.product_code) return null;
      found=goods;
    }
    if(!found) return null;
    bindings.set(hash,{id:found.id,asset:found.model.id,path:new URL(found.model.url).pathname});
    return normalizePalette(found);
  }
  return async original=>{
    const saved=cache.get(original);
    if(saved?.expires>now()) return saved.value;
    if(!pending.has(original)){
      pending.set(original,resolve(original).then(value=>{
        cache.set(original,{value,expires:now()+25000});
        return value;
      }).finally(()=>pending.delete(original)));
    }
    return pending.get(original);
  };
}
