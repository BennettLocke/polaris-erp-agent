// Optional source PNG and previously enhanced 2x PNG. No credentials or external requests.
const {chromium}=require('playwright');
const {join}=require('node:path');
const {pathToFileURL}=require('node:url');
const {readFileSync}=require('node:fs');
const assert=require('node:assert/strict');

(async()=>{
  const b=await chromium.launch({channel:'msedge'});
  try {
    for (const width of [365,285]) {
      const p=await b.newPage({viewport:{width,height:width===365?742:535}});
      p.setDefaultTimeout(6500);
      const errors=[];
      p.on('pageerror',e=>errors.push(e.message));
      await p.addInitScript(({fixture,enhanced})=>{
        window.posts=[];window.operations=[];window.writes=[];
        window.__adobe_cep__={evalScript(s,cb){
          const [op,id,arg]=JSON.parse('['+s.slice(12,-1)+']');
          operations.push([op,id,arg]);
          const response={
            fonts:'fonts',upscale:'source|abc|in.png|out.png|linked',release:'ok',
            verify:window.stale?'error|moved':'ok',replaceImage:window.fail?'error|embed':'done|1'
          };
          setTimeout(()=>cb(response[op]),5);
        }};
        const bytes=s=>Uint8Array.from(atob(s),v=>v.charCodeAt(0));
        function png(c) {return bytes(c.toDataURL('image/png').split(',')[1]);}
        const fs={
          statSync:()=>({size:125}),
          readFileSync(){
            if(fixture && !window.alpha) return bytes(fixture);
            const c=document.createElement('canvas');c.width=400;c.height=300;
            const ctx=c.getContext('2d');
            ctx.fillStyle='#fb6868';ctx.fillRect(10,10,360,270);
            ctx.fillStyle='white';ctx.font='50px sans-serif';ctx.fillText('测试',100,128);
            return png(c);
          },
          openSync(f,mode){writes.push([f,mode]);return 11;},
          writeFileSync(fd,data){writes.push([fd,data.length]);},
          closeSync(){},unlinkSync(f){writes.push(['remove',f]);}
        };
        const https={request(opts,done){return {setTimeout(){},on(){},end(body){
          if(opts.path.endsWith('upscale'))posts.push(opts.headers);
          setTimeout(()=>{
            const handlers={},binary=opts.path.endsWith('upscale');
            done({statusCode:200,headers:{'set-cookie':['s=example; HttpOnly'],'content-type':binary?'image/png':'application/json'},
              setEncoding(){},on(k,f){handlers[k]=f;}});
            if(binary){
              const im=document.querySelector('#hdBefore'),c=document.createElement('canvas');
              const k=window.wrong?1:Number(opts.headers['X-SJ-Multiple']);
              c.width=k*im.naturalWidth;c.height=k*im.naturalHeight;
              const g=c.getContext('2d');g.fillStyle='white';g.fillRect(0,0,c.width,c.height);
              g.drawImage(im,0,0,c.width,c.height);
              handlers.data(!window.alpha && enhanced && k===2?bytes(enhanced):png(c));
            }else handlers.data(JSON.stringify({code:0,data:{name:'设计'}}));
            handlers.end();
          },60);
        }}}};
        window.cep_node={require:k=>({fs,https,buffer:{Buffer:{
          from:b=>new Uint8Array(b),concat:chunks=>chunks[0],byteLength:v=>v.length
        }}})[k]};
      },{fixture:process.argv[2]?readFileSync(process.argv[2]).toString('base64'):null,
         enhanced:process.argv[3]?readFileSync(process.argv[3]).toString('base64'):null});
      await p.goto(pathToFileURL(join(__dirname,'../panel/index.html')).href);
      const click=id=>p.locator('#'+id).click();
      const snap=async id=>{if(process.env.OCR_SHOTS)await p.screenshot({path:join(process.env.OCR_SHOTS,'hd-'+width+'-'+id+'.png')});};
      const status=async t=>p.locator('#status').filter({hasText:t}).waitFor();
      await click('hdMode');await click('scan');await status('尚未上传');
      await snap('before');
      await click('hdRun');await p.fill('#name','tester');await p.fill('#password','private');
      await click('accept');await status('登录成功');
      assert.equal(await p.evaluate(()=>posts.length),0);
      await p.evaluate(()=>{document.querySelector('#hdRun').click();document.querySelector('#hdRun').click();});
      await status('放大完成');
      assert.equal(await p.evaluate(()=>posts.length),1);
      const head=await p.evaluate(()=>posts[0]);
      assert.equal(head['X-SJ-Multiple'],'2');assert.equal(head['X-SJ-Upscale'],'confirm');
      assert.equal(head.Cookie,'s=example');
      await snap('after');
      assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth && document.querySelector('main').scrollWidth<=innerWidth));
      await p.locator('#hdSplit').fill('73');
      assert.equal(await p.evaluate(()=>document.querySelector('#hdPicture').style.getPropertyValue('--split')),'73%');
      const frameHeight=await p.locator('#hdView').evaluate(e=>e.offsetHeight);
      await click('hd-plus');await click('hd-plus');
      assert.equal(await p.locator('#hdView').evaluate(e=>e.offsetHeight),frameHeight);
      await p.evaluate(()=>{
        const v=document.getElementById('hdView');
        document.getElementById('hdSplit').value='64';
        document.getElementById('hdSplit').dispatchEvent(new Event('input'));
        v.scrollTop=0;v.scrollLeft=0.64*v.scrollWidth-v.clientWidth/2;
      });
      await snap('detail');await click('hd-fit');
      await click('textMode');await click('cancel');
      await p.evaluate(()=>{window.stale=true;});
      await click('hdApply');await status('moved');
      assert.equal(await p.evaluate(()=>writes.length),0);
      await p.evaluate(()=>{window.stale=false;window.fail=true;});
      await click('hdApply');await status('embed');
      assert.deepEqual(await p.evaluate(()=>writes.at(-1)),['remove','out.png']);
      await p.evaluate(()=>{window.fail=false;});
      await click('hdApply');await status('已隐藏');
      assert.equal(await p.evaluate(()=>operations.at(-1)[2]),'keep');
      assert.equal(await p.evaluate(()=>posts.length),1);
      await p.evaluate(()=>{window.alpha=true;window.wrong=true;});
      await click('scan');await status('尚未上传');
      await p.locator('[data-factor="4"]').click();await click('hdRun');await status('尺寸不符');
      assert.equal(await p.locator('#hdApply').isVisible(),false);
      await p.evaluate(()=>{window.wrong=false;});
      await click('hdRun');await status('放大完成');
      assert.equal(await p.evaluate(()=>posts.at(-1)['X-SJ-Multiple']),'4');
      assert.deepEqual(await p.evaluate(()=>{
        const im=document.querySelector('#hdAfter'),c=document.createElement('canvas');
        c.width=im.naturalWidth;c.height=im.naturalHeight;
        const ctx=c.getContext('2d');ctx.drawImage(im,0,0);
        return [c.width,c.height,ctx.getImageData(0,0,1,1).data[3],ctx.getImageData(100,100,1,1).data[3]];
      }),[1600,1200,0,255]);
      await click('hdKeep');await click('hdApply');await click('cancel');
      await click('hdApply');await click('accept');await status('未保留');
      assert.equal(await p.evaluate(()=>operations.at(-1)[2]),'replace');
      await click('textMode');await p.locator('#empty').waitFor();
      assert.deepEqual(errors,[]);
      console.log('OK',width);await p.close();
    }
  }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
