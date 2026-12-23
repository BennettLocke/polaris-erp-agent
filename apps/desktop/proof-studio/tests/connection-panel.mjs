// Exercise the actual CEP UI without touching an Illustrator document.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {serializeModel} from '../scripts/proof-models.mjs';

const id='a'.repeat(64),old='b'.repeat(64);
const regions=['front','back','inner1','inner2','inner3'].map((key,i)=>{
  const board=i<2?[280,205]:[64,150];
  return {key,board,size:board,outline:[[0,0],[30,0],[30,50],[0,50]]};
});
const local=serializeModel({name:'Local',clips:1,shared:true,regions});
const site=serializeModel({name:'网站 · 三小盒',clips:3,shared:true,regions,original:old,margins:[0,0,0,0],
  site:{assetId:1,revision:2,mode:'shared',spuId:4}});
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
try{
  const p=await browser.newPage({viewport:{width:280,height:730}});
  p.setDefaultTimeout(5000);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(({id,old,site,local})=>{
    window.cep={fs:{readdir:()=>({err:0,data:[old+'.txt',old+'.glb',...(window.imported?[id+'.txt',id+'.glb']:[])]}),
      readFile:path=>({err:0,data:path.endsWith('website-key.txt')?'e'.repeat(64):path.includes(id)?site:local})}};
    window.__adobe_cep__={getSystemPath:()=>'/test',evalScript:(s,done)=>{
      if(s.includes('"open"'))window.legacy=true;
      if(s.includes('"new"'))window.legacy=false;
      done(window.legacy?'OK|#112233|55|20|||old|token|52|'+old+'|shared':'ERR|no document');
    }};
    window.fetch=async (url,{body}={})=>{
      const {action}=JSON.parse(body||'{}');
      let response;
      if(action==='ready')response={ready:true,designTest:!!window.wrong};
      else if(['list','sync'].includes(action)&&!window.loggedIn)response={login:true};
      else if(['login','list','sync'].includes(action)){
        window.loggedIn=true;
        response={items:[{title:'三小盒',codes:['SJ1336'],boards:[1,2,3,4,5].map(()=>[280,205]),
          revision:window.revision||2,assetId:1,spuId:4,sha256:old}]};
      }else if(action==='import'){
        window.imported=true;
        response={id,mode:'shared',name:'三小盒'};
      }else if(!action&&url.endsWith(id))response={productCode:'SJ1336',colors:[{key:'22',label:'蓝',hex:'#112255',overrides:{}}],defaultKey:'22'};
      else response=null;
      return new Response(JSON.stringify(response));
    };
  },{id,old,site,local});
  await p.goto(pathToFileURL(resolve('illustrator/index.html')).href);
  assert.equal(await p.locator('#library').count(),0);
  await p.waitForSelector('#connect[data-state=login]:enabled');
  assert.ok(await p.locator('#site').isHidden());
  assert.equal(await p.locator('#box').inputValue(),'');
  assert.equal(await p.locator('[data-action=new]').isDisabled(),true);
  await p.click('#connect');
  await p.waitForSelector('#site-auth');
  await p.fill('#site-user','tester');
  await p.fill('#site-password','fixture');
  await p.click('#site-login');
  await p.click('#site-list button');
  await p.waitForSelector('#swatches button');
  assert.equal(await p.locator('#connect').innerText(),'已连接');
  assert.equal(await p.locator('#box').inputValue(),id);
  assert.equal(await p.locator('#box option').count(),1);
  assert.equal(await p.locator('#color').inputValue(),'#112255');
  assert.equal(await p.locator('[data-action=new]').isEnabled(),true);
  await p.evaluate(()=>{window.revision=3;const now=Date.now();Date.now=()=>now+31000;});
  await p.waitForSelector('#site-note');
  assert.equal(await p.locator('[data-action=new]').isDisabled(),true);
  assert.equal(await p.locator('#box').inputValue(),id);
  await p.click('[data-action=open]');
  await p.waitForFunction(()=>document.getElementById('doc').textContent==='old');
  assert.equal(await p.locator('#box').inputValue(),old);
  assert.equal(await p.locator('[data-action=new]').isDisabled(),true);
  await p.evaluate(()=>{window.wrong=true;});
  await p.click('#connect');
  await p.locator('#site-info').filter({hasText:'不匹配'}).waitFor();
  assert.deepEqual(errors,[]);
  assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth));
  console.log('PASS: website only, login, import, palette, legacy document, environment isolation');
}finally{await browser.close();}
