// Synthetic two-version roundtrip. Only loopback or the explicitly provisioned test site.
import {mkdtemp,readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {modelLibrary} from '../scripts/proof-models.mjs';
import {website} from '../scripts/proof-website.mjs';
import {PNG} from 'pngjs';
import assert from 'node:assert/strict';
const dest=process.argv[2], remote=process.argv[3];
const url=remote?'https://ai.513sjbz.com/design-test/':'http://127.0.0.1:18759/';
const password=remote?(await readFile(join(remote,'employee.txt'),'utf8')).trim().split(/\r?\n/).pop():'local-fixture';
const root=await mkdtemp(join(tmpdir(),'sj-test-'));
const server=await createServer({configFile:false,publicDir:false,server:{host:'127.0.0.1',port:0,hmr:false}});
let browser;
try{
  await server.listen();
  const base='http://127.0.0.1:'+server.httpServer.address().port;
  await mkdir(dest,{recursive:true});
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const p=await browser.newPage({viewport:{width:1360,height:830}});
  const errors=[];
  p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  p.on('console',m=>{if(m.type()==='error')console.warn(m.text().slice(0,220));});
  await p.route(base+'/test.html',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Proof</title>'}));
  await p.goto(base+'/test.html');
  const library=modelLibrary(root);
  const site=website(root,library,async (path,opts)=>{
    if(path.startsWith('https://img.513sjbz.com/product_models/'))return new Response(await readFile('public/models/xiyue-half.glb'));
    assert.ok(path.startsWith('https://ai.513sjbz.com/design-test/'));
    return fetch(path.replace('https://ai.513sjbz.com/design-test/',url),opts);
  },()=>base);
  const {items}=await site.command({action:'login',username:'proof-admin',password});
  const {id}=await site.command({action:'import',...items[0]});
  const model=await library.get(id);
  const {catalogVersion}=await site.command({action:'prepare',model:id,skuKey:'10',hex:'#C11515'});
  let order;
  if(process.env.REPLAY_ORDER)order={orderNo:process.env.REPLAY_ORDER};
  for(const second of order?[]:[false,true]){
    const rev=String(Date.now()),batch=join(root,rev);
    await mkdir(batch);
    for(const region of model.regions){
      const pngs=await p.evaluate(async args=>(await import('/tests/half-proof-art.js')).halfProofArt(...args),[region,second]);
      for(const [key,b64] of Object.entries(pngs))await writeFile(join(batch,region.key+'-'+key+'.png'),Buffer.from(b64,'base64'));
    }
    await writeFile(join(batch,'proof.txt'),['SJBZ4',rev,'#C11515',55,20,52,3000,id,'shared','sku:10'].join('|'));
    await writeFile(join(root,'current.txt'),'0000000000000');
    const fields={action:second?'update':'new',customer:'联调样例',internalName:'半斤双面工艺验证',title:second?'山岚茶礼':'云岫茶礼'};
    if(order)Object.assign(fields,{orderId:order.orderId,baseVersionId:order.versionId});
    const params={action:'publish',model:id,rev,catalogVersion,requestId:randomUUID(),fields};
    order=await site.command(params);
    console.log(order.orderNo,order.versionNo);
    assert.equal(order.versionNo,second?2:1);
  }
  await p.goto(url);
  await p.fill('#username','proof-admin');await p.fill('#password',password);await p.click('#login button');
  const row=p.locator('tr').filter({hasText:order.orderNo});
  await row.locator('button').click();
  await p.waitForSelector('#stage img');
  await p.screenshot({path:join(dest,'detail.png')});
  for(const [w,h] of [[1360,830],[390,844]]){
    await p.setViewportSize({width:w,height:h});
    await p.click('[data-side=back]');await p.waitForSelector('#stage img');
    await p.click('[data-side=model]');await p.waitForSelector('#stage canvas',{timeout:16000});
    await p.waitForTimeout(600);
    const shot=async name=>{
      const data=await p.locator('#stage').screenshot({path:join(dest,w+name+'.png')});
      const png=PNG.sync.read(data);
      let red=0;
      for(let i=0;i<png.data.length;i+=4)if(png.data[i]>png.data[i+1]+45)red++;
      console.log(w,name,png.width,png.height,red);
      assert.ok(red>png.width*png.height*.035);
      return data;
    };
    const closed=await shot('closed');
    await p.click('#toggle');await p.waitForTimeout(4200);
    assert.ok(!closed.equals(await shot('open')));
    await p.screenshot({path:join(dest,w+'screen.png')});
    await p.click('#flip');await p.click('#reset');await p.click('[data-side=front]');
  }
  await p.click('#versions button:last-child');
  await p.waitForSelector('#restore');await p.waitForSelector('#stage img');
  assert.match(await p.textContent('#name'),/云岫茶礼/);
  assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();await rm(root,{recursive:true,force:true});}
