import {chromium} from 'playwright';
import {createServer} from 'vite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readFile,mkdir,mkdtemp,writeFile,rm,readdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {proofPlugin,state} from '../scripts/proof-server.mjs';
import {fixtureGLB,withoutGuides} from './proof-fixture.mjs';
import {inspectModel,modelLibrary} from '../scripts/proof-models.mjs';

const original=await readFile(process.argv[2]);
const glb=withoutGuides(original);
const root=await mkdtemp(join(tmpdir(),'sj-model-preview-'));
const server=await createServer({configFile:false,cacheDir:join(root,'vite'),plugins:[proofPlugin(root,{palette:async()=>null})],server:{host:'127.0.0.1',port:0,open:false,hmr:false}});
let browser;
try{
  await server.listen();
  const base='http://127.0.0.1:'+server.httpServer.address().port;
  const detected=await inspectModel(glb,'无辅助面.glb');
  assert.deepEqual(detected.regions.map(r=>r.source),Array(5).fill('auto'));
  const withGuides=await inspectModel(original,'真实文件.glb');
  const partial=await inspectModel(withoutGuides(original,true),'保留正面.glb');
  assert.deepEqual(partial.regions.map(r=>r.source),[withGuides.regions[0].source,...Array(4).fill('auto')]);
  assert.deepEqual(detected.regions.map(r=>r.board),withGuides.regions.map(r=>r.board));
  console.log('original/auto',withGuides.clips,detected.clips,detected.regions.map(r=>[r.key,r.size]));
  const mismatch=await fixtureGLB(glb,(node,i)=>{if(i===3){node.scale=[.9,1,1];node.translation=[-.014,0,0];}});
  assert.equal((await inspectModel(mismatch,'不同.glb')).shared,false);
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const p=await browser.newPage({viewport:{width:1140,height:850}});
  const errors=[];
  p.on('pageerror',err=>errors.push(err.message));
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  p.setDefaultTimeout(45000);
  await p.goto(base+'/?panel=proof&models=1');
  await p.waitForSelector('#proof-library[open]');
  await p.locator('#proof-file').setInputFiles({name:'喜悦三小盒.glb',mimeType:'model/gltf-binary',buffer:glb});
  await p.getByText('已入库 · 5 个设计区域').waitFor();
  await p.screenshot({path:'.tmp/model-library.png'});
  const lib=modelLibrary(root);
  const [baseModel]=await lib.list();
  assert.equal(baseModel.clips,5);
  assert.equal(baseModel.shared,true);
  assert.deepEqual(baseModel.regions[0].size,[280,205]);
  assert.deepEqual(baseModel.regions[3].board,[64,150]);
  assert.equal((await lib.add(glb,'其他文件名.glb')).id,baseModel.id);
  assert.equal((await readdir(join(root,'models'))).length,2);
  await p.locator('section[data-selected]').getByText('设置正面').click();
  await p.waitForSelector('#front-window');
  const first=p.locator('.margins input').first();
  await first.fill('125');
  assert.ok(await p.getByText('另存模板').isDisabled());
  await first.fill('12');
  assert.equal(await p.locator('#front-window output').innerText(),'256 × 181 mm');
  await p.screenshot({path:'.tmp/three-front-desktop.png'});
  await p.setViewportSize({width:375,height:812});
  await p.click('#equal-margins');
  await first.fill('8');
  assert.equal(await p.locator('#front-window output').innerText(),'256 × 185 mm');
  await p.screenshot({path:'.tmp/three-front-phone.png'});
  await first.fill('12');
  await p.getByText('另存模板').click();
  await p.waitForURL(url=>!url.searchParams.has('edit') && url.searchParams.get('box')!==baseModel.id);
  await p.waitForSelector('#viewer[data-boundary=manual]');
  const rec=await lib.get(new URL(p.url()).searchParams.get('box'));
  assert.deepEqual(rec.regions[0].size,[256,181]);
  assert.equal(rec.original,baseModel.id);
  assert.equal((await lib.list()).length,2);
  assert.equal((await lib.adjust(rec.id,[12,12,12,12])).id,rec.id);
  assert.deepEqual((await lib.get(baseModel.id)).regions[0].size,[280,205]);
  assert.ok((await readFile(join(root,'models',rec.id+'.txt'),'utf8')).includes('front|280|205|256|181|'));
  await p.setViewportSize({width:1140,height:850});
  await p.click('#models');
  const colors=['#ffdf86','#344fa5','#31c8c4','#8056da','#ef9837'];
  const sheets=await p.evaluate(colors=>{
    const cv=document.createElement('canvas'),ctx=cv.getContext('2d');
    return colors.map((c,i)=>{
      cv.width=i<2?560:256;cv.height=i<2?410:600;
      const blank=cv.toDataURL();
      ctx.fillStyle=c;
      ctx.fillRect(0,0,cv.width,cv.height);
      ctx.fillStyle='#151918';ctx.font='bold 96px Arial';ctx.textAlign='center';
      ctx.fillText(['A','B','1','2','3'][i],cv.width/2,cv.height/2);
      return {art:cv.toDataURL(),uv:blank,grain:blank};
    });
  },colors);
  async function publish(mode){
    const rev=mode==='shared'?'1797676614400':'1797676614401';
    const folder=join(root,rev);
    await mkdir(folder);
    for(const [i,{key}] of rec.regions.slice(0,mode==='shared'?3:5).entries()){
      for(const [pass,url] of Object.entries(sheets[i]))
        await writeFile(join(folder,key+'-'+pass+'.png'),Buffer.from(url.split(',')[1],'base64'));
    }
    await writeFile(join(folder,'proof.txt'),['SJBZ4',rev,'#C11515',55,20,52,'',rec.id,mode].join('|'));
    await writeFile(join(root,'current.txt'),rev);
    const active=await state(root);
    assert.equal(active.sides.length,mode==='shared'?3:5);
    assert.equal((await fetch(base+'/__proof/'+rev+'/inner3-art.png')).status,mode==='shared'?404:200);
    console.log('publish',mode,active.sides);
    return rev;
  }
  const lightLink=await p.locator('section[data-selected]').getByText('调光').getAttribute('href');
  assert.equal(lightLink,'?model='+rec.id);
  await p.click('#close-models');
  await p.waitForSelector('#proof-inner3');
  assert.equal(await p.getByRole('button',{name:'设计边界'}).getAttribute('aria-pressed'),'true');
  await p.screenshot({path:'.tmp/boxes-guides.png'});
  await p.click('#proof-outline');
  assert.equal(await p.locator('#proof-outline').getAttribute('aria-pressed'),'false');
  const shared=await publish('shared');
  await p.waitForSelector('#viewer[data-proof="'+shared+'"]');
  const snap=async(name)=>{
    const result=await p.evaluate(async()=>{
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      const canvas=document.querySelector('#canvas-container canvas'),gl=canvas.getContext('webgl2');
      const pixels=new Uint8Array(canvas.width*canvas.height*4);
      gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      let changed=0,red=0;
      for(let i=0;i<pixels.length;i+=4){
        if(Math.max(...pixels.subarray(i,i+3))-Math.min(...pixels.subarray(i,i+3))>30)red++;
        if(window.previous && Math.abs(window.previous[i]-pixels[i])>8)changed++;
      }
      window.previous=pixels;
      return {changed,red,error:gl.getError()};
    });
    assert.equal(result.error,0);
    assert.ok(result.red>1000);
    if(name!=='front')assert.ok(result.changed>100);
    console.log(name,result);
    await p.screenshot({path:'.tmp/boxes-'+name+'.png'});
  };
  await snap('front');
  await p.click('#proof-back');await snap('back');
  await p.click('#proof-inner3');await snap('shared');
  assert.equal(await p.locator('#viewer').getAttribute('data-pose'),'open');
  const individual=await publish('individual');
  await p.waitForSelector('#viewer[data-proof="'+individual+'"]');
  await snap('individual');
  await p.click('#proof-inner2');await snap('second');
  await p.setViewportSize({width:375,height:812});
  await p.click('#proof-inner1');await snap('mobile');
  await p.click('#box-toggle');
  await p.waitForSelector('#viewer[data-pose="closed"]');
  assert.equal(await p.locator('#proof-front').getAttribute('aria-pressed'),'true');
  await snap('closed');
  await p.goto(base+'/'+lightLink);
  await p.waitForSelector('#viewer[data-state=ready]');
  assert.equal(await p.locator('#model-select').inputValue(),rec.id);
  assert.equal(await p.locator('#model-name').innerText(),rec.name);
  assert.deepEqual(errors,[]);
} finally {
  await browser?.close();
  await server.close();
  await rm(root,{recursive:true,force:true});
}
