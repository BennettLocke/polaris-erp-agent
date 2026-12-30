// Run against Vite with all API traffic intercepted; no business database is used.
// node bag-import-browser.cjs <playwright-module-path> [base-url]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require(process.argv[2] || 'playwright');
const base = process.argv[3] || 'http://127.0.0.1:5186';
const output = path.join(os.tmpdir(), 'sjagent-bag-import-browser');
const image = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="480"><rect width="240" height="480" fill="#f4f4f5"/><rect x="35" y="20" width="170" height="440" rx="4" fill="#fff" stroke="#888"/><path d="M35 50h170M35 430h170" stroke="#bbb"/><rect x="55" y="100" width="130" height="250" fill="#236b60"/><text x="120" y="190" text-anchor="middle" font-size="26" fill="white">TEA</text><text x="120" y="235" text-anchor="middle" font-size="14" fill="white">SJ513</text></svg>`;
const expiry = () => new Date(Date.now() + 86400000).toISOString().replace('Z','');
function makeItem(id, extra={}) { return { id,batch_id:'batch-one',index:Number(id),filename:`SJ${id}.png`,title:`SJ${id} 岩茶泡袋`,code:`SJ${id}`,bag_type:'岩茶',category_id:1,category_name:'岩茶泡袋',price:18,is_listed:true,revision:1,generated_revision:1,status:'ready',error:'',target_product:null,editor_url:`/bag-fixture/${id}.svg`,dimensions_mm:{width:55,height:150},source_url:`/bag-fixture/${id}.svg`,standard_url:`/bag-fixture/std-${id}.svg`,main_url:`/bag-fixture/main-${id}.svg`,detail_url:`/bag-fixture/detail-${id}.svg`,rotation:0,crop:null,expires_at:expiry(),preview_stale:false,...extra }; }
test('bag import browser workflow, polling safety and responsive layouts', {timeout:180000}, async () => {
  fs.mkdirSync(output,{recursive:true});
  const browser = await chromium.launch({headless:true,channel:process.env.BAG_TEST_BROWSER || 'msedge'});
  const context = await browser.newContext({viewport:{width:1280,height:900}});
  const page = await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{ if(message.type()==='error') errors.push(message.text()); });
  const writes=[];
  let listReads=0, assetReads=0, concurrent=0, maxConcurrent=0;
  let steadyPollMax=0, holdNextRead=false, releaseRead=null, failNextWrite=false;
  const batches=[{id:'batch-one',created_at:new Date().toISOString(),expires_at:expiry(),defaults:{bag_type:'岩茶',price:18,is_listed:true},items:[
    makeItem('1',{target_product:{id:513,title:'已有泡袋 SJ1'}}),
    makeItem('2',{preview_stale:true,generated_revision:0}),
    makeItem('3',{status:'failed',generated_revision:null,error:'缺少 SJ 编号'}),
    makeItem('4',{status:'queued',generated_revision:null})
  ]}];
  let finishGeneration=false;
  const json = (route,data) => route.fulfill({json:{code:0,data}});
  await context.route('**/bag-fixture/**',route=>{assetReads++;return route.fulfill({contentType:'image/svg+xml',body:image});});
  await context.route('**/api/**', async route=>{
    const req=route.request(), url=new URL(req.url()), method=req.method();
    if (method!=='GET') writes.push({path:url.pathname,method,body:req.postData()});
    if (method!=='GET' && failNextWrite) {failNextWrite=false;return route.fulfill({json:{code:1,msg:'Generation retry refused'}});}
    if(url.pathname==='/api/web-auth/me') return json(route,{user:{id:1,username:'test',display_name:'Test',role:'admin',role_text:'admin',is_admin:1,is_active:1,permissions:[]}});
    if(url.pathname==='/api/product/categories') return json(route,{list:[{id:1,name:'岩茶泡袋',product_type:'bag'},{id:2,name:'红茶泡袋',product_type:'bag'}],total:2});
    if(url.pathname==='/api/product/bag-import/limits') return json(route,{image_bytes:100*1048576,archive_bytes:500*1048576,batch_bytes:500*1048576,image_pixels:100000000,max_files:100});
    if(url.pathname==='/api/product/list') return json(route,{list:[],total:0});
    if(url.pathname==='/api/product/bag-import/batches' && method==='GET') {
      listReads++; concurrent++; maxConcurrent=Math.max(maxConcurrent,concurrent);
      if (finishGeneration) for(const batch of batches) for(const item of batch.items) {
        if(item.status==='generating') Object.assign(item,{status:'ready',generated_revision:item.revision,preview_stale:false,error:''});
        if(item.status==='committing') item.status='committed';
      }
      const response=structuredClone(batches);
      if(holdNextRead) {holdNextRead=false;await new Promise(resolve=>{releaseRead=resolve;});}
      await new Promise(resolve=>setTimeout(resolve,80));
      concurrent--;
      return json(route,{batches:response});
    }
    if(url.pathname==='/api/product/bag-import/batches' && method==='POST') {
      const batch={...batches[0],id:'batch-two',items:[makeItem('5',{batch_id:'batch-two',status:'queued',generated_revision:null})]};
      batches.unshift(batch);return json(route,batch);
    }
    const match=url.pathname.match(/\/bag-import\/items\/(\d+)(?:\/(source|generate))?$/);
    if(match) {
      const item=batches.flatMap(batch=>batch.items).find(item=>item.id===match[1]);
      if(match[2]==='generate') {item.status='generating';return json(route,item);}
      if(match[2]==='source') {Object.assign(item,{rotation:0,crop:null,preview_stale:true,revision:item.revision+1});return json(route,item);}
      if(method==='DELETE') {item.status='removed';return json(route,item);}
      const payload=req.postDataJSON();
      assert.equal(payload.revision,item.revision);
      const visual=['title','bag_type','rotation','crop'].some(key=>Object.hasOwn(payload,key));
      Object.assign(item,payload,{revision:item.revision+1,preview_stale:visual});
      if(!visual) item.generated_revision=item.revision;
      return json(route,item);
    }
    if(url.pathname.endsWith('/commit')) {
      const batch=batches.find(batch=>url.pathname.includes(batch.id));
      for(const selected of req.postDataJSON().items) batch.items.find(item=>item.id===selected.id).status='committing';
      return json(route,batch);
    }
    return json(route,{list:[],total:0});
  });
  try {
    await page.goto(`${base}/admin/products`);
    await page.getByRole('button',{name:'上架任务',exact:true}).click();
    await page.getByRole('button',{name:'泡袋任务',exact:true}).click();
    const dialog=page.locator('.bag-import-dialog, .bag-import-new');
    await dialog.waitFor();
    await dialog.getByRole('tab',{name:'原稿',exact:true}).click();
    const check1=dialog.getByRole('checkbox',{name:'选择 SJ1 岩茶泡袋',exact:true});
    await check1.waitFor();
    assert.equal(await check1.isChecked(),false);
    assert.equal(await check1.isEnabled(),true);
    assert.equal(await dialog.getByRole('checkbox',{name:'选择 SJ2 岩茶泡袋',exact:true}).isEnabled(),false);
    assert.equal(await dialog.getByRole('checkbox',{name:'选择 SJ3 岩茶泡袋',exact:true}).isEnabled(),false);
    await page.waitForFunction(()=>document.querySelector('.bag-import-crop-frame img')?.naturalWidth>0);
    // StrictMode intentionally starts and aborts its first mount request. Measure steady-state polls.
    await page.waitForTimeout(150);
    maxConcurrent=0;
    const initialAssets=assetReads, initialReads=listReads;
    await page.waitForTimeout(4500);
    assert.ok(listReads-initialReads>=2 && listReads-initialReads<=3,`2s polling reads: ${listReads-initialReads}`);
    assert.equal(maxConcurrent,1,'poll requests never overlap');
    steadyPollMax=maxConcurrent;
    assert.equal(assetReads,initialAssets,'polling does not restart loaded image URLs');
    batches[0].items[3].status='ready';
    batches[0].items[3].generated_revision=1;
    await dialog.getByRole('button',{name:'刷新泡袋任务',exact:true}).click();
    await page.waitForTimeout(200);
    const idleReads=listReads;
    await page.waitForTimeout(2300);
    assert.equal(listReads,idleReads,'settled batches do not poll');
    for(const [width,height] of [[1280,900],[1920,1080],[2560,1440],[390,844]]) {
      await page.setViewportSize({width,height});
      await page.waitForTimeout(180);
      const bounds=await dialog.boundingBox();
      assert.ok(bounds.x>=0 && bounds.y>=0 && bounds.x+bounds.width<=width+1 && bounds.y+bounds.height<=height+1,`modal bounds at ${width}`);
      const checkbox=await check1.boundingBox();
      assert.ok(Math.abs(checkbox.width-checkbox.height)<1 && checkbox.width>=20,'square checkbox');
      const overflow=await dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1);
      assert.equal(overflow,false,`no horizontal overflow at ${width}`);
      await page.screenshot({path:path.join(output,`bag-import-${width}.png`),fullPage:true});
    }
    await page.setViewportSize({width:1280,height:900});
    await check1.check();
    await dialog.getByRole('button',{name:'顺时针旋转 90 度',exact:true}).click();
    assert.equal(await check1.isChecked(),false,'unsaved visual edit clears selection');
    const editing=dialog.locator('.bag-import-editor');
    await editing.getByRole('tab',{name:'矩形裁剪',exact:true}).click();
    await editing.locator('.bag-import-crop-frame img').evaluate(async img=>{if(!img.complete)await new Promise(r=>img.onload=r)});
    const frame=await editing.locator('.bag-import-crop-frame').boundingBox();
    await page.mouse.move(frame.x+frame.width*.1,frame.y+frame.height*.2);
    await page.mouse.down();
    await page.mouse.move(frame.x+frame.width*.8,frame.y+frame.height*.9,{steps:8});
    await page.mouse.up();
    await editing.locator('.bag-import-crop-rectangle').waitFor();
    await page.screenshot({path:path.join(output,'bag-import-crop-1280.png'),fullPage:true});
    await dialog.getByRole('button',{name:'保存修改',exact:true}).click();
    await page.waitForTimeout(300);
    const patch=JSON.parse(writes.find(write=>write.method==='PATCH').body);
    assert.equal(patch.rotation,90);
    assert.ok(Math.abs(patch.crop.x-.1)<.02 && Math.abs(patch.crop.width-.7)<.02);
    assert.equal(await check1.isEnabled(),false,'stale generated preview cannot commit');
    await dialog.getByRole('tab',{name:'主图',exact:true}).click();
    await dialog.locator('img[alt="主图"]').waitFor();
    await dialog.getByRole('button',{name:'重新生成',exact:true}).click();
    finishGeneration=true;
    await page.waitForTimeout(2500);
    assert.equal(await check1.isEnabled(),true);
    assert.equal(await check1.isChecked(),false,'regeneration never selects automatically');
    const generationWrites=writes.filter(write=>write.path.endsWith('/generate')).length;
    holdNextRead=true;
    await dialog.getByRole('button',{name:'刷新泡袋任务',exact:true}).click();
    for(let attempt=0; !releaseRead && attempt<30; attempt++) await page.waitForTimeout(20);
    assert.equal(typeof releaseRead,'function');
    await dialog.getByLabel('售价（元/捆）',{exact:true}).fill('23.50');
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await page.getByRole('alertdialog').getByRole('button',{name:'继续编辑',exact:true}).click();
    assert.equal(await dialog.getByLabel('售价（元/捆）',{exact:true}).inputValue(),'23.50');
    await dialog.getByRole('button',{name:'保存修改',exact:true}).click();
    await page.waitForTimeout(300);
    releaseRead();releaseRead=null;
    await page.waitForTimeout(200);
    assert.equal(await dialog.getByLabel('售价（元/捆）',{exact:true}).inputValue(),'23.5','obsolete read cannot overwrite saved revision');
    assert.equal(await check1.isEnabled(),true,'metadata save promotes generated revision');
    assert.equal(writes.filter(write=>write.path.endsWith('/generate')).length,generationWrites);
    await check1.check();
    await dialog.getByRole('button',{name:'确认入库 (1)',exact:true}).click();
    const confirm=page.getByRole('alertdialog');
    await confirm.getByText('已有泡袋 SJ1（#513）',{exact:true}).waitFor();
    await confirm.getByRole('button',{name:'确认',exact:true}).click();
    await page.waitForTimeout(300);
    const commit=writes.find(write=>write.path.endsWith('/commit'));
    assert.equal(JSON.parse(commit.body).confirm_updates,true);
    assert.equal(await check1.isChecked(),false);
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    const closedReads=listReads;
    await page.waitForTimeout(2300);
    assert.equal(listReads,closedReads,'closing stops polling');
    await page.getByRole('button',{name:'添加商品',exact:true}).click();
    await page.getByRole('button',{name:'自动上架泡袋',exact:true}).click();
    await dialog.getByRole('combobox',{name:/泡袋模板/}).selectOption('红茶');
    assert.equal(await dialog.locator('#bag-default-price').inputValue(),'10');
    assert.equal(await dialog.getByRole('checkbox',{name:'自动上架',exact:true}).isChecked(),true);
    await dialog.locator('input[type=file]:not([webkitdirectory])').setInputFiles([{name:'SJ5.png',mimeType:'image/png',buffer:Buffer.from('png')},{name:'all.zip',mimeType:'application/zip',buffer:Buffer.from('zip')}]);
    assert.equal(await dialog.getByRole('button',{name:'生成并预览',exact:true}).isEnabled(),false);
    await dialog.locator('input[type=file]:not([webkitdirectory])').setInputFiles([{name:'SJ5.png',mimeType:'image/png',buffer:Buffer.from('png')}]);
    await dialog.getByRole('button',{name:'生成并预览',exact:true}).click();
    await page.waitForTimeout(300);
    assert.equal(writes.filter(write=>write.path==='/api/product/bag-import/batches').length,1);
    assert.ok(!writes.some(write=>write.path.includes('/agent/') || write.path.includes('/session/')),'no chat dependency');
    await dialog.getByRole('combobox',{name:'选择泡袋批次',exact:true}).waitFor();
    await page.reload();
    await page.getByRole('button',{name:'上架任务',exact:true}).click();
    await page.getByRole('button',{name:'泡袋任务',exact:true}).click();
    await dialog.getByRole('checkbox',{name:'选择 SJ5 岩茶泡袋',exact:true}).waitFor();
    assert.equal(await dialog.getByRole('checkbox',{name:'选择 SJ5 岩茶泡袋',exact:true}).isChecked(),false);
    await dialog.getByRole('combobox',{name:'选择泡袋批次',exact:true}).click();
    await page.getByRole('option').filter({hasText:'one'}).click();
    await dialog.locator('.bag-import-task-button').filter({hasText:'SJ3.png'}).click();
    failNextWrite=true;
    await dialog.getByRole('button',{name:'重试生成',exact:true}).click();
    await page.waitForTimeout(400);
    assert.ok(await dialog.getByRole('alert').filter({hasText:'Generation retry refused'}).count(),'write error survives reconciliation fetch');
    await dialog.getByRole('button',{name:'重试生成',exact:true}).click();
    await page.waitForTimeout(2500);
    assert.equal(await dialog.getByRole('checkbox',{name:'选择 SJ3 岩茶泡袋',exact:true}).isEnabled(),true);
    assert.equal(await dialog.getByRole('checkbox',{name:'选择 SJ3 岩茶泡袋',exact:true}).isChecked(),false);
    assert.deepEqual(errors,[],'no browser exceptions');
    console.log(JSON.stringify({listReads,assetReads,steadyPollMax,writes:writes.length,screenshots:output}));
  } finally { await context.close(); await browser.close(); }
});
