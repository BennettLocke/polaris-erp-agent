// All API and image requests are local fixtures; no business/production writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { test } = require('node:test');
const { chromium } = require(process.argv[2] || 'playwright-core');
const base = process.argv[3] || 'http://127.0.0.1:5186';
const output = path.join(os.tmpdir(), 'sjagent-bag-import-browser');
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#f4f4f5"/><path d="M0 200H1200M0 400H1200M0 600H1200M300 0V800M600 0V800M900 0V800" stroke="#999"/><path d="M120 80L1080 120L1000 720L200 680Z" fill="#236b60"/><text x="600" y="420" text-anchor="middle" font-size="100" fill="white">SJ513 TEA</text></svg>';
const limits={image_bytes:104857600,archive_bytes:524288000,batch_bytes:524288000,image_pixels:100000000,max_files:100};

async function setup(browser, failLimits=false, polling=false) {
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  const page=await context.newPage(), writes=[], assets=[], errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const expires_at=new Date(Date.now()+86400000).toISOString();
  const make=(id,extra={})=>({id,batch_id:'quad-batch',index:1,filename:`${id}.png`,title:`${id} 泡袋`,code:'SJ513',bag_type:'岩茶',category_id:1,category_name:'岩茶泡袋',price:18,is_listed:true,revision:1,generated_revision:1,status:'ready',error:'',target_product:null,source_url:`/fixtures/raw-${id}`,editor_url:`/fixtures/editor-${id}`,rotation:0,crop:null,quad_points:null,expires_at,preview_stale:false,...extra});
  const item=make('quad');
  const legacy=make('legacy',{crop:{x:.1,y:.2,width:.6,height:.7}}); delete legacy.editor_url; delete legacy.quad_points;
  const pending=make('pending',{editor_url:null,editor_pending:true,status:polling?'failed':'ready'});
  const batch={id:'quad-batch',created_at:new Date().toISOString(),expires_at,defaults:{bag_type:'岩茶',price:18,is_listed:true},items:[item,legacy,pending]};
  await context.route('**/fixtures/**',r=>{assets.push(new URL(r.request().url()).pathname);return r.fulfill({contentType:'image/svg+xml',body:svg});});
  await context.route('**/api/**',route=>{
    const req=route.request(), url=new URL(req.url()), method=req.method();
    const json=data=>route.fulfill({json:{code:0,data}});
    if(method!=='GET') writes.push({path:url.pathname,method,body:req.postData()});
    if(url.pathname==='/api/web-auth/me') return json({user:{id:1,username:'test',display_name:'Test',role:'admin',is_admin:1,is_active:1,permissions:[]}});
    if(url.pathname==='/api/product/categories') return json({list:[{id:1,name:'岩茶泡袋',product_type:'bag'}],total:1});
    if(url.pathname==='/api/product/bag-import/limits') return failLimits ? route.fulfill({json:{code:1,msg:'limits unavailable'}}) : json(limits);
    if(url.pathname==='/api/images/upload-limits') throw new Error('bag imports must not fetch general limits');
    if(url.pathname==='/api/product/bag-import/batches') return json({batches:[batch]});
    const match=url.pathname.match(/\/bag-import\/items\/([^/]+)(?:\/(source|generate))?$/);
    if(match) {
      const target=batch.items.find(x=>x.id===match[1]);
      if(match[2]==='generate') {target.generated_revision=target.revision;target.preview_stale=false;return json(target);}
      if(match[2]==='source') {Object.assign(target,{rotation:0,crop:null,quad_points:null,revision:target.revision+1,preview_stale:true});return json(target);}
      const payload=req.postDataJSON(); assert.equal(payload.revision,target.revision);
      if(payload.quad_points!==undefined) assert.ok(payload.quad_points===null || payload.quad_points.length===4);
      assert.ok(!(payload.crop && payload.quad_points));
      Object.assign(target,payload,{revision:target.revision+1,preview_stale:true});
      return json(target);
    }
    return json({list:[],total:0});
  });
  await page.goto(`${base}/admin/products`);
  await page.getByRole('button',{name:'泡袋任务',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'泡袋导入',exact:true});
  await dialog.getByRole('button',{name:'编辑定位',exact:true}).waitFor();
  return {context,page,dialog,item,pending,writes,assets,errors};
}

test('quad dialog isolates draft, inverts zoom/pan, moves handles, saves revisions and restores geometry', {timeout:120000}, async()=>{
  fs.mkdirSync(output,{recursive:true});
  const browser=await chromium.launch({headless:true,channel:process.env.BAG_TEST_BROWSER || 'msedge'});
  const s=await setup(browser), {page,dialog,item,writes,assets}=s;
  const editing=page.getByRole('dialog',{name:'原稿定位',exact:true});
  const save=dialog.getByRole('button',{name:'保存修改',exact:true});
  const frame=editing.locator('.bag-import-crop-frame');
  async function clickPoint(x,y) {
    const b=await frame.boundingBox(); await page.mouse.click(b.x+b.width*x,b.y+b.height*y);
  }
  async function confirmSwitch() {await page.getByRole('alertdialog').getByRole('button',{name:'切换并清除',exact:true}).click();}
  try {
    await page.waitForFunction(()=>document.querySelector('.bag-import-crop-frame img')?.naturalWidth>0);
    assert.ok(assets.includes('/fixtures/editor-quad'));
    assert.ok(!assets.includes('/fixtures/raw-quad') && !assets.includes('/fixtures/raw-pending'));
    await dialog.getByRole('button',{name:'编辑定位',exact:true}).click();
    await editing.getByRole('tab',{name:'四点定位',exact:true}).click();
    await clickPoint(.1,.1);
    await editing.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await save.isEnabled(),false,'cancel never changes item draft');
    assert.equal(writes.length,0);
    await dialog.getByRole('button',{name:'编辑定位',exact:true}).click();
    await editing.getByRole('tab',{name:'四点定位',exact:true}).click();
    await clickPoint(.1,.1);
    assert.equal(await editing.getByRole('button',{name:'应用定位',exact:true}).isEnabled(),false);
    await editing.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await save.isEnabled(),false,'partial quad blocks persistence');
    assert.equal(writes.length,0);
    await dialog.getByRole('button',{name:'编辑定位',exact:true}).click();
    await editing.getByRole('tab',{name:'四点定位',exact:true}).click();
    await editing.getByRole('button',{name:'重新选择四点',exact:true}).click();
    const viewport=editing.locator('.bag-import-source-viewport');
    const vb=await viewport.boundingBox();
    await page.mouse.move(vb.x+vb.width/2,vb.y+vb.height/2);
    await page.mouse.wheel(0,-140);
    await page.waitForTimeout(100);
    assert.notEqual(await editing.locator('output').textContent(),'100%');
    await editing.getByRole('button',{name:'抓手平移',exact:true}).click();
    await page.mouse.move(vb.x+vb.width/2,vb.y+vb.height/2);await page.mouse.down();
    await page.mouse.move(vb.x+vb.width/2+35,vb.y+vb.height/2+25,{steps:4});await page.mouse.up();
    await editing.getByRole('button',{name:'抓手平移',exact:true}).click();
    const points=[[.2,.2],[.8,.2],[.8,.8],[.2,.8]];
    for(const p of points) await clickPoint(...p);
    const handle=editing.getByRole('button',{name:'左上定位点',exact:true});
    const hb=await handle.boundingBox(), fb=await frame.boundingBox();
    await page.mouse.move(hb.x+hb.width/2,hb.y+hb.height/2);await page.mouse.down();
    await page.mouse.move(fb.x+fb.width*.25,fb.y+fb.height*.25,{steps:5});await page.mouse.up();
    await page.screenshot({path:path.join(output,'bag-import-quad-zoom-pan-1440.png'),fullPage:true});
    await editing.getByRole('button',{name:'应用定位',exact:true}).click();
    assert.equal(writes.length,0,'apply is local only');
    await save.click(); await page.waitForTimeout(250);
    const patch=JSON.parse(writes.at(-1).body);
    assert.equal(patch.crop,null);
    assert.equal(patch.quad_points.length,4);
    const expected=[[.25,.25],...points.slice(1)];
    patch.quad_points.forEach((p,i)=>{assert.ok(Math.abs(p.x-expected[i][0])<.01);assert.ok(Math.abs(p.y-expected[i][1])<.01);});
    assert.equal(await dialog.getByRole('checkbox',{name:'选择 quad 泡袋',exact:true}).isEnabled(),false);
    assert.ok(!writes.some(x=>x.path.endsWith('/generate') || x.path.endsWith('/commit')));
    await page.reload();await page.getByRole('button',{name:'泡袋任务',exact:true}).click();
    await dialog.locator('.bag-import-quad-handle').first().waitFor();
    assert.equal(await dialog.locator('.bag-import-quad-handle').count(),4,'saved quad restored after refresh');
    await dialog.getByRole('button',{name:'编辑定位',exact:true}).click();
    await editing.getByRole('tab',{name:'矩形裁剪',exact:true}).click();await confirmSwitch();
    await editing.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await dialog.locator('.bag-import-quad-handle').count(),4,'cancelled switch preserves geometry');
    await dialog.getByRole('button',{name:'顺时针旋转 90 度',exact:true}).click();
    assert.equal(await dialog.locator('.bag-import-quad-handle').count(),0,'rotation clears quad');
    await save.click();await page.waitForTimeout(200);
    assert.equal(JSON.parse(writes.at(-1).body).quad_points,null);
    await dialog.getByRole('button',{name:'编辑定位',exact:true}).click();
    for(const [width,height] of [[1920,1080],[390,844]]) {
      await page.setViewportSize({width,height});await page.waitForTimeout(100);
      const b=await editing.boundingBox();assert.ok(b.x>=0 && b.y>=0 && b.x+b.width<=width+1 && b.y+b.height<=height+1);
      assert.equal(await editing.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
      await page.screenshot({path:path.join(output,`bag-import-location-${width}.png`),fullPage:true});
    }
    await page.setViewportSize({width:1440,height:1000});
    await editing.getByRole('button',{name:'取消',exact:true}).click();
    await dialog.locator('.bag-import-task-button').filter({hasText:'legacy.png'}).click();
    await dialog.locator('.bag-import-crop-rectangle').waitFor();
    await page.waitForTimeout(100);assert.ok(assets.includes('/fixtures/raw-legacy'),'legacy item uses original fallback');
    await dialog.getByRole('button',{name:'编辑定位',exact:true}).click();
    await editing.getByRole('button',{name:'重置定位',exact:true}).click();
    const b=await frame.boundingBox();
    await page.mouse.move(b.x+b.width*.1,b.y+b.height*.2);await page.mouse.down();
    await page.mouse.move(b.x+b.width*.7,b.y+b.height*.8,{steps:5});await page.mouse.up();
    await editing.getByRole('button',{name:'应用定位',exact:true}).click();await save.click();await page.waitForTimeout(200);
    const rect=JSON.parse(writes.at(-1).body).crop;assert.ok(Math.abs(rect.width-.6)<.01);
    await dialog.locator('.bag-import-task-button').filter({hasText:'pending.png'}).click();
    await dialog.getByText('编辑预览准备中',{exact:true}).waitFor();
    assert.equal(await dialog.getByRole('button',{name:'编辑定位',exact:true}).isEnabled(),false);
    assert.ok(!assets.includes('/fixtures/raw-pending'));
    assert.deepEqual(s.errors,[]);
    console.log(JSON.stringify({geometryWrites:writes.length,screenshots:output,lastRevision:item.revision}));
  } finally {await s.context.close();await browser.close();}
});

test('failed bag limits disable upload with explicit retry', {timeout:30000}, async()=>{
  const browser=await chromium.launch({headless:true,channel:process.env.BAG_TEST_BROWSER || 'msedge'});
  const s=await setup(browser,true);
  try {
    await s.dialog.getByRole('tab',{name:'添加泡袋',exact:true}).click();
    assert.equal(await s.dialog.getByRole('button',{name:'选择 PNG / ZIP',exact:true}).isEnabled(),false);
    assert.equal(await s.dialog.getByRole('button',{name:'创建任务',exact:true}).isEnabled(),false);
    await s.dialog.getByText('上传限制读取失败，上传已禁用',{exact:true}).waitFor();
    await s.dialog.getByRole('button',{name:'重新获取上传限制',exact:true}).waitFor();
    assert.equal(s.writes.length,0);
  } finally {await s.context.close();await browser.close();}
});

test('another tab revision invalidates open geometry instead of applying stale coordinates', {timeout:30000}, async()=>{
  const browser=await chromium.launch({headless:true,channel:process.env.BAG_TEST_BROWSER || 'msedge'});
  const s=await setup(browser,false,true);
  try {
    await s.dialog.getByRole('button',{name:'编辑定位',exact:true}).click();
    const editing=s.page.getByRole('dialog',{name:'原稿定位',exact:true});
    await editing.getByRole('tab',{name:'四点定位',exact:true}).click();
    Object.assign(s.item,{revision:2,rotation:90,editor_url:'/fixtures/new-editor',preview_stale:true});
    await editing.waitFor({state:'hidden'});
    await s.dialog.getByText('任务已在其他页面更新，请重新打开定位',{exact:true}).waitFor();
    assert.equal(s.writes.length,0);
    assert.equal(await s.dialog.getByRole('button',{name:'保存修改',exact:true}).isEnabled(),false);
    assert.deepEqual(s.errors,[]);
  } finally {await s.context.close();await browser.close();}
});

test('failed SJ image proxy completes through polling without manual refresh', {timeout:30000}, async()=>{
  const browser=await chromium.launch({headless:true,channel:process.env.BAG_TEST_BROWSER || 'msedge'});
  const s=await setup(browser,false,true);
  try {
    await s.dialog.locator('.bag-import-task-button').filter({hasText:'pending.png'}).click();
    await s.dialog.getByText('编辑预览准备中',{exact:true}).waitFor();
    Object.assign(s.pending,{editor_pending:false,editor_url:'/fixtures/editor-recovered'});
    await s.dialog.locator('.bag-import-crop-frame img[src="/fixtures/editor-recovered"]').waitFor();
    assert.equal(await s.dialog.getByRole('button',{name:'编辑定位',exact:true}).isEnabled(),true);
    assert.equal(s.writes.length,0);
  } finally {await s.context.close();await browser.close();}
});
