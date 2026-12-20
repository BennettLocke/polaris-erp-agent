// Offline SJ1045 acceptance fixture. No CEP calls, real clients, uploads or user cache.
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {mkdtemp,mkdir,readFile,writeFile,rename,rm,lstat} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {verifyHalf} from './verify-half.mjs';
import {dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {PNG} from 'pngjs';
import {proofPlugin,state} from './proof-server.mjs';
import {modelLibrary} from './proof-models.mjs';
import {normalizePalette} from './proof-palette.mjs';
import {json,finish,checkEnvironment,standardLayout,packageFiles,convertBoards} from './design-package.mjs';

const [catalogPath,envMeta,envPath,output]=process.argv.slice(2);
if(!output)throw Error('Usage: node scripts/half-handoff.mjs catalog.json env.json env.bin new-output-directory');
const {item,profile,renderRevision}=JSON.parse(await readFile(catalogPath,'utf8'));
const meta=JSON.parse(await readFile(envMeta,'utf8')),bin=await readFile(envPath);
const glb=await readFile('public/models/xiyue-half.glb');
checkEnvironment(bin,meta,profile);
assert.ok(item.enabled&&item.mode==='shared'&&glb.length===item.bytes&&item.boards.length===2);
const palette=normalizePalette({product_code:'SJ1045',model:{id:item.assetId,materials:item.materials},
  model_config:item.config,product_group_data:item.skus.map(s=>({...s,status:0,native_status:'active',is_listed:1}))});
const color=palette.colors.find(c=>c.key===palette.defaultKey);
assert.ok(color);
const dest=resolve(output);
if(await lstat(dest).catch(e=>{if(e.code!=='ENOENT')throw e;}))throw Error('请使用新的交付目录');
await mkdir(dirname(dest),{recursive:true});
const build=await mkdtemp(join(dirname(dest),'.building-'));
const {resources,add}=packageFiles(build);
const root=await mkdtemp(join(tmpdir(),'sj-offline-'));
const rev=String(Date.now());
const batch=join(root,rev);
const server=await createServer({configFile:false,cacheDir:join(root,'vite'),publicDir:false,
  plugins:[proofPlugin(root),{name:'read-camera',enforce:'pre',transform(code,id){
    if(id.endsWith('/src/main.js'))return code+'\nwindow.readShot=()=>({...shot(),front:profile.view.front,target:controls.target.toArray(),position:camera.position.toArray(),near:camera.near,far:camera.far,fov:camera.fov,rotationX:model.rotation.x,modelScale:model.scale.x,pivot:model.children[0].position.toArray()});';
  }}],server:{host:'127.0.0.1',port:0,open:false,hmr:false}});
let browser;
try{
  const model=await modelLibrary(root).importWebsite(glb,{...item,title:'喜悦半斤',codes:['SJ1045']});
  await writeFile(join(root,'models',model.id+'.site.json'),json({palette,profile:profile.settings,renderRevision}));
  await server.listen();
  const base='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const p=await browser.newPage({viewport:{width:1440,height:1054}});
  const errors=[];
  p.on('pageerror',err=>{errors.push(err.message);console.error(err.message);});
  p.on('console',m=>{if(m.type()==='error')console.warn(m.text().slice(0,150));});
  p.setDefaultTimeout(45000);
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  await p.route(base+'/plates.html',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><title>Proof</title>'}));
  await p.goto(base+'/plates.html');
  await mkdir(batch);
  for(const region of model.regions){
    const pngs=await p.evaluate(async region=>(await import('/tests/half-proof-art.js')).halfProofArt(region),region);
    for(const [key,b64] of Object.entries(pngs))await writeFile(join(batch,region.key+'-'+key+'.png'),Buffer.from(b64,'base64'));
  }
  const share=Buffer.from(await p.evaluate(async()=>(await import('/tests/half-proof-art.js')).genericCover()),'base64');
  await writeFile(join(batch,'proof.txt'),['SJBZ4',rev,color.hex,55,20,52,3000,model.id,item.mode,'sku:'+color.key].join('|'));
  await writeFile(join(root,'current.txt'),rev);
  const active=await state(root);
  assert.equal(active.rev,rev);assert.equal(active.skuKey,color.key);
  const {faceToBoard,layout,durationSec}=await standardLayout(glb,model,active);
  const boards=await convertBoards({page:p,batch,model,state:active,color,add});
  assert.ok(boards.front.multiply&&!boards.back.multiply);
  const manifest={schemaVersion:1,versionId:'offline_sj1045_v1_'+rev,versionNo:1,
    title:'云岫茶礼',boxLabel:'喜悦半斤',export:{format:'SJBZ4',exporter:'offline-half/1.0',source:'synthetic',rev,createdAt:new Date(+rev).toISOString()},
    cover:boards.front.flat,shareCover:await add('genericCover','covers/share.png','image/png',share),
    model:{assetId:item.assetId,templateRevision:item.revision,glb:await add('model','model/model.glb','model/gltf-binary',glb),
      closedAt:'end',durationSec,defaultPose:'closed',autoOpen:false,autoRotate:false},
    color:{skuKey:color.key,label:color.label,hex:color.hex,indices:palette.indices,overrides:color.overrides},
    render:{engine:'three@'+profile.engine.version,renderRevision,
      profile:await add('profile','render/profile.json','application/json',json(profile)),
      environment:await add('environment','render/environment.bin','application/octet-stream',bin),environmentMeta:meta},
    mode:active.mode,layout,faceToBoard,boards,finish:finish(active),resources,references:{}};
  console.log('Plates ready',build,rev);
  await p.goto(base+'/?panel=proof&box='+model.id);
  await p.waitForSelector('#viewer[data-proof="'+rev+'"][data-pose=closed]');
  await p.waitForFunction(hex=>document.querySelector('#proof-color').textContent.includes(hex),color.hex);
  async function capture(name,pose,side,save=true){
    await p.waitForSelector('#viewer[data-pose='+pose+'] #proof-'+side+'[aria-pressed=true]');
    const info=await p.evaluate(async()=>{
      for(let n=0;n<3;n++)await new Promise(requestAnimationFrame);
      const cv=document.querySelector('#canvas-container canvas'),gl=cv.getContext('webgl2');
      return {b64:cv.toDataURL().split(',')[1],error:gl.getError(),view:window.readShot(),timeSec:Number(document.querySelector('#viewer').dataset.animationTime)};
    });
    assert.equal(info.error,0);
    const bytes=Buffer.from(info.b64,'base64');
    const {width,height,data}=PNG.sync.read(bytes);
    let ink=0, edge=0;
    for(let i=0;i<data.length;i+=4){
      if(Math.abs(data[i]-237)+Math.abs(data[i+1]-240)+Math.abs(data[i+2]-242)<25)continue;
      ink++;
      const x=i/4%width,y=Math.floor(i/4/width);
      if(Math.min(x,y,width-1-x,height-1-y)<2)edge++;
    }
    console.log(name,pose,width,height,ink,edge,info.view.yaw,info.view.pitch);
    assert.ok(ink>width*height*.04&&edge===0,'Check framing on '+name);
    if(save)manifest.references[name]={image:await add(name+'View','reference/'+name+'.png','image/png',bytes),
      side,pose,timeSec:info.timeSec,view:info.view};
  }
  await capture('front','closed','front');
  await p.click('#proof-back');
  await capture('back','closed','back');
  await p.click('#proof-front');
  await p.click('#box-toggle');
  await p.waitForSelector('#viewer[data-pose=opening]');
  await p.locator('#openness').evaluate(el=>{el.value='100';el.dispatchEvent(new Event('input'));});
  await capture('open','open','front');
  await p.setViewportSize({width:390,height:844});
  await capture('mobileOpen','open','front',false);
  await p.locator('#openness').evaluate(el=>{el.value='0';el.dispatchEvent(new Event('input'));});
  await capture('mobileClosed','closed','front',false);
  assert.deepEqual(errors,[]);
  await writeFile(join(build,'manifest.json'),json(manifest),{flag:'wx'});
  await verifyHalf(build);
  await browser.close();browser=null;
  for(let retry=0;;retry++){
    try{await rename(build,dest);break;}
    catch(e){
      if(retry===6||!['EPERM','EBUSY'].includes(e.code))throw e;
      await sleep(500);
    }
  }
  console.log(dest,manifest.versionId);
}finally{
  await browser?.close();await server.close();
  await rm(root,{recursive:true,force:true});
}
