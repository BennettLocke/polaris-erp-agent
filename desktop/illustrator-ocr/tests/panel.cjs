// node tests/panel.cjs [optional 800x800 PNG] [optional 1350x570 label]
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
      const label=process.argv[3]?readFileSync(process.argv[3]).toString('base64'):null;
      await p.addInitScript(({png,label})=>{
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
        // Two interleaved columns. The label is optional and never leaves this mock.
        const columns=[
          ['品名：牛栏坑肉桂',82,80,344,107],['产地：福建',579,81,956,109],
          ['产品标准号：GB/T18745',577,119,936,147],['配料：武夷岩茶',81,121,312,148],
          ['质量等级：一级',81,158,305,187],['冲泡方法：开水冲泡',578,158,1198,186],
          ['贮存方法：密封',578,198,1145,225],['净含量：8.3克 × 12泡',82,199,425,226],
          ['保质期：三年',82,236,275,262],['生产日期：2025年08月08日',579,237,968,263],
          ['销售商：测试',82,276,540,302]
        ].map(([text,...box])=>({text,box}));
        const fs={statSync:()=>({size:1}),readFileSync:()=>({toString:()=>{
          if(window.label && label)return label;
          if(!window.label && png)return png;
          const c=document.createElement('canvas');c.width=window.label?1350:800;c.height=window.label?570:800;
          return c.toDataURL().split(',')[1];
        }})};
        const https={request(options,done){
          return {setTimeout(){},on(){},end(payload){
            log.push(options);
            const auth=options.path.endsWith('login');
            const data=options.method==='GET'?{name:'校对员'}:window.label?
              {width:1350,height:570,lines:columns}:{width:800,height:800,lines:rows};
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
      },{png:fixture,label});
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
      {
        await p.evaluate(()=>{window.label=true;log.length=0;});
        await click('scan');await click('read');await p.locator('#results').waitFor();
        const mode=m=>p.locator('[data-mode='+m+']').click();
        const blocks=()=>p.locator('.blockTitle').count();
        const check=n=>p.locator('.line input[type=checkbox]').nth(n).click();
        assert.equal(await blocks(),2);
        assert.deepEqual(await p.locator('.n').allTextContents(),Array.from({length:11},(_,n)=>String(n+1)));
        assert.deepEqual(await p.locator('.blockTitle').allTextContents(),['段落 1 · 6 行','段落 2 · 5 行']);
        await snap('smart');
        await p.locator('.line textarea').nth(1).fill('配料：测试;|');
        await mode('lines');
        assert.equal(await blocks(),0);
        assert.match(await p.locator('#total').innerText(),/11 框/);
        await mode('smart');await mode('manual');
        await p.locator('.split').first().click();
        assert.equal(await blocks(),1);
        await click('mark');await check(0);await check(1);
        await snap('mark');
        assert.ok(await p.locator('#apply').isDisabled());
        assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth && document.querySelector('main').scrollWidth<=innerWidth));
        await click('merge');
        assert.equal(await blocks(),2);
        assert.match(await p.locator('#total').innerText(),/11 \/ 11 行 · 6 框/);
        await mode('lines');await mode('manual');
        assert.equal(await blocks(),2);
        await click('separate');assert.equal(await blocks(),0);
        await mode('smart');
        await check(10);await click('apply');await p.locator('#empty').waitFor();
        const calls=await p.evaluate(()=>log.filter(v=>v.path==='/api/design/ocr'&&v.method==='POST'));
        assert.equal(calls.length,1);
        const restore=await p.evaluate(()=>log.find(v=>typeof v==='string' && v.includes('"restore"')));
        const frames=JSON.parse('['+restore.slice(12,-1)+']')[2].split('|').slice(2)
          .map(g=>g.split(';').map(r=>decodeURIComponent(r.split(',')[0])));
        assert.deepEqual(frames.map(g=>g.length),[6,4]);
        assert.equal(frames[0][1],'配料：测试;|');
        assert.equal(frames[1][0],'产地：福建');
      }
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
