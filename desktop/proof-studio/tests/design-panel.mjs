// Test the installed CEP HTML and the real loopback bridge. No Illustrator automation or uploads.
import {chromium} from 'playwright';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const root=join(process.env.APPDATA,'Adobe','SJBZ-Proof-Test');
const site='http://127.0.0.1:5298/__proof/website';
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
try {
  const ready=await fetch(site,{method:'POST',headers:{Origin:'null'},body:JSON.stringify({action:'ready'})});
  assert.equal((await ready.json()).designTest,true);
  const key=await readFile(join(root,'website-key.txt'),'utf8');
  const [,,password]=(await readFile(join(process.argv[2],'employee.txt'),'utf8')).trim().split(/\r?\n/);
  async function send(params){
    const r=await fetch(site,{method:'POST',headers:{Origin:'null'},body:JSON.stringify({...params,key})});
    const data=await r.json();
    assert.ok(r.ok,data.error);
    return data;
  }
  const {items}=await send({action:'login',username:'proof-admin',password});
  const {id}=await send({...items[0],action:'import'});
  const file=await readFile(join(root,'models',id+'.txt'),'utf8');
  const p=await browser.newPage({viewport:{width:318,height:730}});
  const errors=[];
  p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  p.setDefaultTimeout(8000);
  await p.addInitScript(({key,id,file})=>{
    window.cep={fs:{
      readFile:path=>({data:path.endsWith('website-key.txt')?key:file,err:0}),
      readdir:()=>({err:0,data:[id+'.txt',id+'.glb']})}};
    window.__adobe_cep__={getSystemPath:()=>'/test',
      evalScript:(cmd,reply)=>{
        if(cmd.includes('.models('))return reply('');
        if(!cmd.includes('"status"')&&!cmd.includes('"preview"'))throw Error('Unexpected host command');
        reply(['OK','#C11515',55,20,'',cmd.includes('"preview"')?'1797759829415':'','Demo','Demo:uuid',52,id,'shared','10'].join('|'));
      }};
  },{key,id,file});
  await p.route(site,async r=>{
    if(r.request().postDataJSON()?.action==='publish'){
      const job=r.request().postDataJSON();
      assert.equal(job.rev,'1797759829415');
      assert.equal(job.fields.action,'new');
      await r.fulfill({headers:{'Access-Control-Allow-Origin':'null'},json:{orderNo:'SYNTHETIC',versionNo:1,versionId:'revision'}});
    }else await r.continue();
  });
  await p.goto(pathToFileURL(join(process.env.APPDATA,'Adobe/CEP/extensions/com.sjbz.proof.test/index.html')).href);
  await p.waitForSelector('#swatches button');
  await p.click('#show-publish');await p.waitForSelector('#publish-pane');
  await p.fill('#customer','测试');await p.fill('#internal','半斤');await p.fill('#title','测试稿件');
  await p.screenshot({path:'.tmp/test-panel.png'});
  await p.click('#commit');await p.waitForFunction(()=>document.querySelector('#status').textContent.includes('SYNTHETIC'));
  assert.deepEqual(errors,[]);
  console.log('Installed panel: site login, real GLB import, SKU, host stub, publish form OK');
  await send({action:'logout'});
}finally{await browser.close();}
