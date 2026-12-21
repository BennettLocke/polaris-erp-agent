import {readFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {convertBoards,digest,finish,standardLayout} from './design-package.mjs';
import {state} from './proof-server.mjs';
import {PNG} from 'pngjs';

// Intercept only this export's PNGs. No /current.txt or live palette/preview reads.
export async function convert(root,base,job,model,color) {
  const folder=join(root,job.rev);
  const files={},resources={};
  const browser=await chromium.launch({headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try {
    const page=await browser.newPage();
    const prefix=base+'/__proof/'+job.rev+'/';
    const allowed=new Map();
    for(const side of job.sides)for(const pass of ['art','grain','uv',...job.auto.map(x=>'auto-'+x)]){
      const name=side+'-'+pass+'.png',path=join(folder,name);
      if(!(await lstat(path)).isFile()) throw Error('分版文件缺失');
      allowed.set(prefix+name,await readFile(path));
    }
    await page.route('**/*',async r=>{
      const url=r.request().url();
      if(url===base+'/convert.html')return r.fulfill({contentType:'text/html',body:'<!doctype html><title>Proof</title>'});
      if(allowed.has(url))return r.fulfill({contentType:'image/png',body:allowed.get(url)});
      if(url.startsWith(base+'/')&&!url.startsWith(base+'/__proof/'))return r.continue();
      return r.abort();
    });
    await page.goto(base+'/convert.html');
    const boards=await convertBoards({page,batch:folder,model,state:job,color,add:async(id,path,mime,bytes)=>{
      if(id.endsWith('Art')&&!bytes.equals(allowed.get(prefix+id.slice(0,-3)+'-art.png')))throw Error('稿件已变化，请重新发布');
      const {width,height}=PNG.sync.read(bytes);
      files[id]=bytes;
      resources[id]={mime,width,height,bytes:bytes.length,sha256:digest(bytes)};
      return id;
    }});
    return {boards,resources,files};
  }finally{await browser.close();}
}

export async function publish({root,base,library,listing,params,snapshot,call}){
  if(!/^\d{13}$/.test(params.rev))throw Error('请从当前文档重新导出');
  const job=await state(root,params.rev);
  if(job.model!==params.model||!job.skuKey||!['shared','individual'].includes(job.mode))
    throw Error('请确认测试站盒型、标准画板和颜色');
  const model=await library.get(job.model);
  const item=listing.items.find(i=>i.assetId===model.site?.assetId&&i.spuId===model.site.spuId&&
    i.sha256===model.original&&i.enabled&&i.revision===model.site.revision);
  if(!item||!listing.catalogVersion||params.catalogVersion!==listing.catalogVersion)
    throw Error('盒型、灯光或配色已变更，请重新选盒确认');
  const {palette}=snapshot(item,listing);
  const selected=palette?.colors.find(c=>c.key===job.skuKey);
  if(!selected||selected.hex!==job.color.toUpperCase())throw Error('请重新选择网站配色');
  const color={skuKey:selected.key,label:selected.label,indices:palette.indices,hex:selected.hex,overrides:selected.overrides};
  if(job.bag){
    const src=item.bagSource;
    if(!src)throw Error('测试站缺少该版本的提袋材质');
    const hex=color.indices.includes(src.material)?color.overrides?.[src.material]||color.hex:src.hex;
    job.bag.body=(job.bag.finish.mode==='custom'?job.bag.body:hex).toUpperCase();
  }
  const glb=await readFile(join(root,'models',model.original+'.glb'));
  await standardLayout(glb,model,job);
  const {boards,resources,files}=await convert(root,base,job,model,color);
  const binding={...model.site,sha256:model.original,boards:model.regions.map(r=>r.board),
    renderRevision:listing.renderRevision,catalogVersion:listing.catalogVersion};
  const body={...params.fields,requestId:params.requestId,binding,skuKey:job.skuKey,color,
    boxMode:job.mode,bagMode:job.bag?.mode??'none',bagHex:job.bag?.body,
    boards,resources,finish:finish(job),rev:job.rev};
  const start=await call('design/publish/start',body);
  if(start.receipt)return start.receipt;
  for(const key of start.missing){
    if(!Object.hasOwn(files,key))throw Error('分版编号异常');
    await call('design/publish/upload/'+start.batchId+'/'+key,files[key]);
  }
  return call('design/publish/commit',{batchId:start.batchId});
}
