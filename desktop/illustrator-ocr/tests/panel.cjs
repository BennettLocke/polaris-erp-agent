// node tests/panel.cjs [optional path to an 800x800 PNG]
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {pathToFileURL} = require('node:url');

(async()=>{
  const b=await chromium.launch({channel:'msedge'});
  try {
    for (const w of [365,285]) {
      const p=await b.newPage({viewport:{width:w,height:w===365?742:535}});
      const errors=[];
      p.on('pageerror',e=>errors.push(e.message));
      const fixture=process.argv[2]?readFileSync(process.argv[2]).toString('base64'):null;
      await p.addInitScript(png=>{
        window.log=[];
        window.__adobe_cep__={evalScript(code,cb){
          log.push(code);
          const args=JSON.parse('['+code.slice(12,-1)+']');
          const result={fonts:'fonts|MicrosoftYaHei,Microsoft%20YaHei',prepare:window.live?'text|124|Native%201':'image|123|preview.png',release:'ok',verify:window.stale?'error|moved':'ok',restore:'done|1'};
          setTimeout(()=>cb(result[args[0]]),4);
        }};
        const rows=[
          ['65MM',161,73,214,88],['编号：SJ1983',408,67,540,86],['大红袍',410,100,636,173],
          ['雅致非凡，尽显格调',408,188,624,213],['大红袍',52,206,327,364],['宽版泡袋',408,230,498,252],
          ['规格：65MMx130MM',518,236,628,249],['奉匠人之心·制匠心好茶',175,320,313,332],
          ['DA HONG PAO',175,345,272,357],['130MM',376,380,391,442]
        ].map(([text,...box])=>({text,box}));
        const fs={statSync:()=>({size:1}),readFileSync:()=>({toString:()=>{
          if(png)return png;
          const c=document.createElement('canvas');c.width=c.height=800;
          return c.toDataURL().split(',')[1];
        }})};
        const https={request(options,done){
          return {setTimeout(){},on(){},end(payload){
            log.push(options);
            const auth=options.path.endsWith('login');
            const data=options.method==='GET'?{name:'校对员'}:{width:800,height:800,lines:rows};
            setTimeout(()=>{
              const callbacks={};
              done({statusCode:200,headers:auth?{'set-cookie':['session=fixture; HttpOnly']}: {},
                setEncoding(){},on(k,f){callbacks[k]=f;}});
              callbacks.data(JSON.stringify({code:0,data}));
              callbacks.end();
            },40);
          }};
        }};
        window.cep_node={require:n=>({fs,https,buffer:{Buffer:{byteLength:v=>v.length||1}}})[n]};
      },fixture);
      await p.goto(pathToFileURL(join(__dirname,'../panel/index.html')).href);
      p.setDefaultTimeout(4000);
      const click=id=>p.locator('#'+id).click();
      const snap=async state=>{if(process.env.OCR_SHOTS)await p.screenshot({path:join(process.env.OCR_SHOTS,'ocr-'+w+'-'+state+'.png')});};
      await click('scan');await p.locator('#confirm').waitFor();
      await snap('review');
      assert.equal(await p.evaluate(()=>log.filter(v=>v.path).length),0);
      await click('read');await p.fill('#name','fixture');await p.fill('#password','abc123');
      await click('accept');await p.locator('#exit').waitFor();
      assert.equal(await p.inputValue('#password'),'');
      await p.evaluate(()=>{window.stale=true;});
      await click('read');
      await p.getByText('moved',{exact:true}).waitFor();
      assert.equal(await p.evaluate(()=>log.filter(v=>v.path==='/api/design/ocr'&&v.method==='POST').length),0);
      await p.evaluate(()=>{window.stale=false;});
      await p.evaluate(()=>{document.getElementById('read').click();document.getElementById('read').click();});
      await p.locator('#results').waitFor();
      const posts=await p.evaluate(()=>log.filter(v=>v.path==='/api/design/ocr'&&v.method==='POST'));
      assert.equal(posts.length,1);
      assert.equal(posts[0].headers.Cookie,'session=fixture');
      assert.equal(posts[0].headers['X-SJ-OCR'],'confirm');
      assert.equal(await p.locator('.line').count(),10);
      assert.equal(await p.locator('.line input[type=number]').last().inputValue(),'-90');
      await p.locator('#regions button').nth(2).click();
      await snap('rows');
      assert.equal(await p.evaluate(()=>document.activeElement.value),'大红袍');
      assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth && document.querySelector('main').scrollWidth<=innerWidth));
      await click('all');
      assert.equal(await p.locator('#apply').isDisabled(),true);
      const row=p.locator('.line').nth(2);
      await row.locator('input[type=checkbox]').check();
      await row.locator('textarea').fill('新 | 文, % " 字');
      await click('scan');await click('cancel');
      await click('apply');await p.locator('#empty').waitFor();
      const cmd=await p.evaluate(()=>log.filter(s=>typeof s==='string'&&s.includes('"restore"')).at(-1));
      const payload=JSON.parse('['+cmd.slice(12,-1)+']')[2].split('|');
      assert.equal(payload.length,3);
      assert.equal(decodeURIComponent(payload[2].split(',')[0]),'新 | 文, % " 字');
      await p.evaluate(()=>{window.live=true;log.length=0;});
      await click('scan');await p.locator('#results').waitFor();
      assert.equal(await p.locator('textarea').inputValue(),'Native 1');
      assert.equal(await p.evaluate(()=>log.filter(v=>v.path).length),0);
      assert.deepEqual(errors,[]);
      console.log(w,'OK');
      await p.close();
    }
  }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
