// Local API fixtures only: this suite never writes products or production data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require(process.argv[2] || 'C:/Users/chuji/Downloads/glb-preview/node_modules/playwright');
const base = process.argv[3] || 'http://127.0.0.1:5186';
const output = path.join(os.tmpdir(), 'sjagent-bag-inline-browser');
const auto = [{x:.35,y:.25},{x:.55,y:.25},{x:.55,y:.85},{x:.35,y:.85}];
const manual = [{x:.2,y:.2},{x:.8,y:.2},{x:.8,y:.8},{x:.2,y:.8}];
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#f4f4f5"/><path d="M420 200H660V680H420Z" fill="#236b60"/><text x="540" y="420" text-anchor="middle" font-size="46" fill="white">SJ513</text></svg>';

async function openTasks(page) {
  await page.getByRole('button',{name:'上架任务',exact:true}).click();
  await page.getByRole('button',{name:'泡袋任务',exact:true}).click();
}

test('bag upload is independent from review and returns to the product picker', {timeout:40000}, async()=>{
  const s=await setup({}, {mainFirst:true});
  try {
    const button=name=>s.page.getByRole('button',{name,exact:true});
    await button('关闭').last().click();
    await button('添加商品').click();
    await button('自动上架泡袋').click();
    await button('返回').click();
    await button('自动上架泡袋').click();
    const start=button('生成并预览');
    await start.waitFor();
    assert.equal(await start.isEnabled(),false);
    assert.equal(await s.editor.count(),0);
    const upload=s.page.locator('.bag-import-new');
    for(const width of [1280,375]) {
      await s.page.setViewportSize({width,height:800});
      await s.page.waitForTimeout(250);
      assert.ok(await upload.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await s.page.screenshot({path:path.join(output,'bag-upload-'+width+'.png')});
    }
    await upload.getByRole('combobox').selectOption('红茶');
    assert.equal(await upload.locator('#bag-default-price').inputValue(),'10');
    await upload.getByRole('combobox').selectOption('宽版');
    assert.equal(await upload.locator('#bag-default-price').inputValue(),'18');
    await upload.getByRole('checkbox',{name:'自动上架'}).uncheck();
    const files=upload.locator('input[type=file]:not([webkitdirectory])');
    const png={name:'a.png',mimeType:'image/png',buffer:Buffer.from('image')};
    const zip={name:'b.zip',mimeType:'application/zip',buffer:Buffer.from('archive')};
    await files.setInputFiles([png,zip]);
    assert.equal(await start.isEnabled(),false);
    await files.setInputFiles(zip);
    assert.equal(await start.isEnabled(),true);
    await upload.locator('.gi-drop').evaluate(root=>{
      const dataTransfer=new DataTransfer();
      for(const name of ['first.png','second.PNG'])dataTransfer.items.add(new File(['demo'],name,{type:'image/png'}));
      root.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));
    });
    await upload.getByText('first.png、second.PNG',{exact:true}).waitFor();
    const folder=fs.mkdtempSync(path.join(os.tmpdir(),'bag-folder-'));
    try {
      fs.mkdirSync(path.join(folder,'more'));
      fs.writeFileSync(path.join(folder,'one.png'),'png');
      fs.writeFileSync(path.join(folder,'more','two.png'),'png');
      fs.writeFileSync(path.join(folder,'notes.txt'),'ignored');
      await upload.locator('input[webkitdirectory]').setInputFiles(folder);
      await upload.getByText(/已选择 2 个文件/).waitFor();
      const names=await upload.locator('.bag-import-file-summary').textContent();
      assert.deepEqual(names.split('、').sort(),['one.png','two.png']);
    } finally {
      fs.unlinkSync(path.join(folder,'one.png'));
      fs.unlinkSync(path.join(folder,'more','two.png'));
      fs.unlinkSync(path.join(folder,'notes.txt'));
      fs.rmdirSync(path.join(folder,'more'));
      fs.rmdirSync(folder);
    }
    await files.setInputFiles([png,{...png,name:'b.png'}]);
    await button('泡袋任务').click();
    await button('新建任务').click();
    await start.click();
    await s.editor.waitFor();
    assert.equal(s.writes.length,1);
    assert.ok(s.writes[0].path.endsWith('/batches'));
    assert.deepEqual(s.errors,[]);
  } finally {await s.close();}
});

async function setup(extra={}, options={}) {
  const browser = await chromium.launch({headless:true,channel:'msedge'});
  const context = await browser.newContext({viewport:{width:1440,height:1000}});
  const page = await context.newPage(), writes=[], errors=[], assets=[];
  page.on('pageerror',error=>errors.push(error.message));
  const expires_at=new Date(Date.now()+86400000).toISOString();
  const item={id:'inline',batch_id:'batch',index:1,filename:'inline.png',title:'Inline bag',code:'SJ513',bag_type:'岩茶',category_id:1,category_name:'岩茶泡袋',price:18,is_listed:true,revision:1,generated_revision:1,status:'ready',error:'',target_product:null,source_url:'/fixtures/raw',editor_url:'/fixtures/editor',standard_url:'/fixtures/standard',main_url:'/fixtures/main',detail_url:'/fixtures/detail',rotation:0,crop:null,quad_points:null,auto_quad_points:auto,expires_at,preview_stale:false,dimensions_mm:{width:55,height:150},dimensions_custom:false,...extra};
  const other={...item,id:'other',index:2,filename:'other.png',title:'Other bag',editor_url:'/fixtures/other'};
  const batch={id:'batch',created_at:new Date().toISOString(),expires_at,defaults:{bag_type:'岩茶',price:18,is_listed:true},items:[item,other]};
  const batches=[batch];
  let failPatch=false,failGenerate=false;
  await context.route('**/fixtures/**',r=>{
    const path=new URL(r.request().url()).pathname;assets.push(path);
    return options.brokenMain && path==='/fixtures/main' ? r.fulfill({status:404,body:'missing'}) : r.fulfill({contentType:'image/svg+xml',body:svg});
  });
  await context.route('**/api/**',async route=>{
    const req=route.request(), url=new URL(req.url()), method=req.method();
    const json=data=>route.fulfill({json:{code:0,data}});
    if(method!=='GET') writes.push({path:url.pathname,method,body:req.postData()});
    if(url.pathname==='/api/web-auth/me') return json({user:{id:1,username:'test',display_name:'Test',role:'admin',is_admin:1,is_active:1,permissions:[]}});
    if(url.pathname==='/api/product/categories') return json({list:[{id:1,name:'岩茶泡袋',product_type:'bag'}],total:1});
    if(url.pathname==='/api/product/bag-import/limits') return options.failLimits ? route.fulfill({json:{code:1,msg:'limits unavailable'}}) : json({image_bytes:104857600,archive_bytes:524288000,batch_bytes:524288000,image_pixels:100000000,max_files:100});
    if(url.pathname==='/api/images/upload-limits') throw new Error('must use bag limits');
    if(url.pathname==='/api/product/bag-import/batches') {
      if(method==='GET') return json({batches});
      const uploaded={...batch,id:'uploaded',items:[{...other,batch_id:'uploaded'}]};batches.unshift(uploaded);return json(uploaded);
    }
    if(url.pathname.endsWith('/items/inline/source')) {
      if(options.failSource) return route.fulfill({json:{code:1,msg:'Replacement failed'}});
      Object.assign(item,{rotation:0,crop:null,quad_points:null,auto_quad_points:null,editor_url:'/fixtures/replaced',revision:item.revision+1,preview_stale:true});
      return json(item);
    }
    if(url.pathname.endsWith('/items/inline') && method==='PATCH') {
      if(failPatch) return route.fulfill({json:{code:1,msg:'Save failed'}});
      const payload=req.postDataJSON();
      assert.equal(payload.revision,item.revision);
      assert.ok(!('auto_quad_points' in payload));
      assert.ok(!(payload.crop && payload.quad_points));
      const previousSize=structuredClone(item.dimensions_mm);
      const visual=['title','bag_type','crop','quad_points','rotation','dimensions_mm'].some(k=>k in payload);
      if('rotation' in payload && payload.rotation!==item.rotation) item.auto_quad_points=null;
      Object.assign(item,payload,{revision:item.revision+1,preview_stale:visual});
      if('dimensions_mm' in payload) item.dimensions_custom=payload.dimensions_mm!==null;
      if(!item.dimensions_custom) item.dimensions_mm=item.bag_type==='红茶'?{width:52,height:110}:item.bag_type==='宽版'?{width:65,height:130}:{width:55,height:150};
      if(!visual) item.generated_revision=item.revision;
      const sizeChanged=JSON.stringify(previousSize)!==JSON.stringify(item.dimensions_mm);
      if(sizeChanged || options.patchStatus) {
        const status=options.patchStatus || options.dimensionStatus || 'ready';
        const pending=['queued','preparing','generating'].includes(status);
        const geometryChanged=['bag_type','crop','quad_points','rotation'].some(k=>k in payload);
        Object.assign(item,{status,dimensions_updating:pending && sizeChanged && !geometryChanged,preview_stale:status!=='ready',error:status==='failed'?'尺寸标注更新失败':''});
        if(status==='ready') item.generated_revision=item.revision;
      }
      return json(item);
    }
    if(url.pathname.endsWith('/items/inline/generate')) {
      assert.equal(req.postDataJSON().revision,item.revision);
      if(failGenerate) return route.fulfill({json:{code:1,msg:'Generate failed'}});
      Object.assign(item,{generated_revision:item.revision,preview_stale:false,status:'ready',dimensions_updating:false,error:''});
      return json(item);
    }
    return json({list:[],total:0});
  });
  await page.goto(`${base}/admin/products`);
  await openTasks(page);
  const dialog=page.locator('.bag-import-dialog');
  if(!options.mainFirst) await dialog.getByRole('tab',{name:'原稿',exact:true}).click();
  if(!options.noSource && !options.mainFirst) {
    await dialog.locator('.bag-import-crop-frame img').waitFor();
    await page.waitForFunction(()=>document.querySelector('.bag-import-crop-frame img')?.naturalWidth>0);
  }
  const editor=dialog.locator('.bag-import-editor');
  const save=editor.getByRole('button',{name:'保存修改',exact:true});
  const combined=editor.getByRole('button',{name:'保存并重新生成',exact:true});
  async function points(root,expected) {
    const actual=await root.locator('.bag-import-quad-handle').evaluateAll(nodes=>nodes.map(n=>({x:parseFloat(n.style.left)/100,y:parseFloat(n.style.top)/100})));
    assert.equal(actual.length,expected.length);
    actual.forEach((p,i)=>{assert.ok(Math.abs(p.x-expected[i].x)<.004,`corner ${i} x ${p.x} expected ${expected[i].x}`);assert.ok(Math.abs(p.y-expected[i].y)<.004,`corner ${i} y ${p.y} expected ${expected[i].y}`);});
  }
  async function drag(index,p,root=editor) {
    const frame=await root.locator('.bag-import-crop-frame').boundingBox();
    const h=await root.locator('.bag-import-quad-handle').nth(index).boundingBox();
    await page.mouse.move(h.x+h.width/2,h.y+h.height/2);await page.mouse.down();
    await page.mouse.move(frame.x+frame.width*p.x,frame.y+frame.height*p.y,{steps:6});await page.mouse.up();
  }
  return {page,context,browser,dialog,editor,item,other,writes,errors,assets,save,combined,points,drag,
    recoverMain:()=>{options.brokenMain=false},
    failPatch:()=>{failPatch=true},failGenerate:()=>{failGenerate=true},
    close:async()=>{await context.close();await browser.close();}};
}

test('inline automatic handles are editable without opening another dialog; save then generate uses returned revision', {timeout:60000},async()=>{
  const s=await setup();
  try {
    assert.equal(await s.editor.getByRole('button',{name:'编辑定位',exact:true}).count(),0);
    const h=s.editor.getByRole('button',{name:'左上定位点',exact:true});
    assert.equal(await h.isEnabled(),true);
    await s.points(s.editor,auto);
    await s.drag(0,{x:.38,y:.28});
    await s.points(s.editor,[{x:.38,y:.28},...auto.slice(1)]);
    assert.equal(await s.page.getByRole('dialog').count(),1);
    assert.equal(s.writes.length,0);
    assert.equal(await s.dialog.getByRole('checkbox',{name:'选择 Inline bag',exact:true}).isEnabled(),false);
    await s.combined.click();
    await s.page.waitForTimeout(250);
    assert.equal(s.writes.length,2);
    assert.equal(s.writes[0].method,'PATCH');
    assert.equal(JSON.parse(s.writes[0].body).quad_points.length,4);
    assert.equal(JSON.parse(s.writes[1].body).revision,2);
    assert.equal(s.writes[1].path.endsWith('/generate'),true);
    assert.ok(!s.writes.some(w=>w.path.endsWith('/commit')));
    await s.page.reload();await openTasks(s.page);
    await s.dialog.getByRole('tab',{name:'原稿',exact:true}).click();
    await s.points(s.editor,s.item.quad_points);
    assert.deepEqual(s.errors,[]);
  } finally {await s.close();}
});

test('metadata edits do not silently convert automatic corners to manual geometry', {timeout:45000},async()=>{
  const s=await setup();
  try {
    await s.editor.getByLabel('价格（元/捆）',{exact:true}).fill('19.50');
    await s.save.click();await s.page.waitForTimeout(200);
    assert.deepEqual(JSON.parse(s.writes[0].body),{revision:1,price:19.5});
    assert.equal(s.writes.length,1);
    await s.points(s.editor,auto);
  } finally {await s.close();}
});

test('inline restore, undo and expanded editor share draft; partial/crossed points block save', {timeout:60000},async()=>{
  const s=await setup({quad_points:manual});
  try {
    await s.points(s.editor,manual);
    await s.editor.getByRole('button',{name:'恢复自动定位点',exact:true}).click();
    await s.points(s.editor,auto);
    await s.editor.getByRole('button',{name:'撤销本次定位修改',exact:true}).click();
    await s.points(s.editor,manual);
    await s.editor.getByRole('button',{name:'放大预览',exact:true}).click();
    const expanded=s.page.getByRole('dialog',{name:'原稿 · Inline bag',exact:true});
    await expanded.getByRole('button',{name:'左上定位点',exact:true}).press('ArrowRight');
    await expanded.getByRole('button',{name:'Close',exact:true}).click();
    await s.points(s.editor,[{x:.201,y:.2},...manual.slice(1)]);
    await s.editor.getByRole('button',{name:'重新选择四点',exact:true}).click();
    assert.equal(await s.save.isEnabled(),false);
    assert.equal(await s.combined.isEnabled(),false);
    const frame=await s.editor.locator('.bag-import-crop-frame').boundingBox();
    for(const p of [manual[0],manual[2],manual[1],manual[3]]) await s.page.mouse.click(frame.x+frame.width*p.x,frame.y+frame.height*p.y);
    await s.editor.getByText(/四角不能交叉/).waitFor();
    assert.equal(await s.save.isEnabled(),false);
    assert.equal(s.writes.length,0);
  } finally {await s.close();}
});

test('leaving dirty task offers continue, discard and save; failed saves never navigate', {timeout:60000},async()=>{
  const s=await setup();
  try {
    const choose=()=>s.dialog.locator('.bag-import-task-button').filter({hasText:'other.png'}).click();
    await s.editor.getByLabel('名称',{exact:true}).fill('Changed name');
    await choose();
    await s.page.getByRole('alertdialog').getByRole('button',{name:'继续编辑',exact:true}).click();
    assert.equal(await s.editor.getByLabel('名称',{exact:true}).inputValue(),'Changed name');
    await choose();
    await s.page.getByRole('alertdialog').getByRole('button',{name:'保存后继续',exact:true}).click();
    await s.editor.getByLabel('名称',{exact:true}).filter({visible:true}).waitFor();
    await s.page.waitForTimeout(250);
    assert.equal(await s.editor.getByLabel('名称',{exact:true}).inputValue(),'Other bag');
    assert.equal(s.item.title,'Changed name');
    assert.equal(s.writes.length,1);
  } finally {await s.close();}
  const failed=await setup();
  try {
    await failed.editor.getByLabel('价格（元/捆）',{exact:true}).fill('22');failed.failPatch();
    await failed.dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await failed.page.getByRole('alertdialog').getByRole('button',{name:'保存后继续',exact:true}).click();
    await failed.page.getByRole('alertdialog').getByText('Save failed',{exact:true}).waitFor();
    assert.equal(await failed.page.locator('.bag-import-dialog').isVisible(),true);
    assert.equal(await failed.page.locator('#bag-item-price').inputValue(),'22');
    await failed.page.getByRole('alertdialog').getByRole('button',{name:'放弃修改',exact:true}).click();
    await failed.dialog.waitFor({state:'hidden'});
  } finally {await failed.close();}
});

test('save failure never generates; generation failure preserves saved corners and can retry without another PATCH', {timeout:60000},async()=>{
  const s=await setup();
  try {
    await s.editor.getByRole('button',{name:'左上定位点',exact:true}).press('ArrowRight');s.failPatch();
    await s.combined.click();await s.dialog.getByText('Save failed',{exact:true}).waitFor();
    assert.equal(s.writes.length,1);assert.equal(s.item.revision,1);
    assert.equal(await s.save.isEnabled(),true);
  } finally {await s.close();}
  const g=await setup();
  try {
    await g.editor.getByRole('button',{name:'左上定位点',exact:true}).press('ArrowRight');g.failGenerate();
    await g.combined.click();await g.dialog.getByText('Generate failed',{exact:true}).waitFor();
    assert.equal(g.item.revision,2);assert.equal(g.item.quad_points.length,4);
    assert.equal(await g.save.isEnabled(),false);
    await g.editor.getByRole('button',{name:'重新生成',exact:true}).click();await g.page.waitForTimeout(200);
    assert.equal(g.writes.filter(w=>w.method==='PATCH').length,1);
    assert.equal(g.writes.filter(w=>w.path.endsWith('/generate')).length,2);
  } finally {await g.close();}
});

test('readonly imported tasks cannot edit; external revisions block stale drafts instead of overwriting them', {timeout:60000},async()=>{
  const s=await setup({status:'committed'});
  try {
    assert.equal(await s.editor.getByRole('button',{name:'左上定位点',exact:true}).isEnabled(),false);
    assert.equal(await s.save.isEnabled(),false);
    assert.equal(s.writes.length,0);
  } finally {await s.close();}
  const stale=await setup();
  try {
    await stale.editor.getByRole('button',{name:'左上定位点',exact:true}).press('ArrowRight');
    Object.assign(stale.item,{revision:2,rotation:90,editor_url:'/fixtures/new',auto_quad_points:null});
    await stale.dialog.getByRole('button',{name:'刷新泡袋任务',exact:true}).click();
    await stale.editor.getByText(/任务已在其他页面更新/).waitFor();
    assert.equal(await stale.save.isEnabled(),false);assert.equal(await stale.combined.isEnabled(),false);
    assert.equal(stale.writes.length,0);
  } finally {await stale.close();}
});

test('inline controls fit desktop and mobile, focus/zoom do not modify geometry, source replacement and rotation clear points', {timeout:60000},async()=>{
  const s=await setup();
  try {
    fs.mkdirSync(output,{recursive:true});
    for(const [width,height] of [[1280,900],[1920,1080],[2560,1440],[390,844]]) {
      await s.page.setViewportSize({width,height});await s.page.waitForTimeout(100);
      await s.editor.getByRole('button',{name:'聚焦泡袋',exact:true}).click();
      await s.points(s.editor,auto);
      const b=await s.dialog.boundingBox();assert.ok(b.x>=0&&b.y>=0&&b.x+b.width<=width+1&&b.y+b.height<=height+1);
      assert.equal(await s.dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
      await s.editor.locator('.bag-import-preview').scrollIntoViewIfNeeded();
      await s.page.screenshot({path:path.join(output,`inline-${width}.png`),fullPage:true});
      assert.equal(s.writes.length,0);
    }
    await s.page.setViewportSize({width:1440,height:1000});
    await s.editor.getByRole('button',{name:'适应窗口',exact:true}).click();
    await s.points(s.editor,auto);
    assert.equal(await s.save.isEnabled(),false);
    await s.dialog.locator('input[type=file]').setInputFiles({name:'replace.png',mimeType:'image/png',buffer:Buffer.from('test')});
    await s.page.waitForTimeout(200);
    assert.equal(await s.editor.locator('.bag-import-quad-handle').count(),0);
    await s.editor.getByRole('button',{name:'顺时针旋转 90 度',exact:true}).click();
    assert.equal(await s.editor.locator('.bag-import-quad-handle').count(),0);
    assert.deepEqual(s.errors,[]);
  } finally {await s.close();}
});

module.exports={setup,auto,manual,output};

test('raw invalid automatic points are exact; manual edits must be valid and pan/zoom do not change them', {timeout:60000},async()=>{
  const outside=[{x:-.025,y:.1},{x:1.025,y:.1},{x:.9,y:1.01},{x:.1,y:.9}];
  const s=await setup({auto_quad_points:outside,auto_quad_error:'自动边界超出原图'});
  try {
    await s.points(s.editor,outside);
    await s.editor.getByRole('button',{name:'聚焦泡袋',exact:true}).click();
    await s.points(s.editor,outside);
    await s.editor.getByRole('button',{name:'恢复自动定位点',exact:true}).click();
    assert.equal(await s.save.isEnabled(),false);
    await s.editor.getByText(/定位点越界/).waitFor();
    for(const [index,p] of manual.entries()) await s.drag(index,p);
    await s.points(s.editor,manual);assert.equal(await s.save.isEnabled(),true);
    await s.editor.getByRole('button',{name:'适应窗口',exact:true}).click();
    await s.editor.getByRole('button',{name:'放大',exact:true}).click();
    const v=s.editor.locator('.bag-import-source-viewport'),b=await v.boundingBox();
    await s.editor.getByRole('button',{name:'抓手平移',exact:true}).click();
    await s.page.mouse.move(b.x+b.width/2,b.y+b.height/2);await s.page.mouse.down();
    await s.page.mouse.move(b.x+b.width/2+20,b.y+b.height/2+20,{steps:4});await s.page.mouse.up();
    await s.editor.getByRole('button',{name:'抓手平移',exact:true}).click();
    await s.drag(0,{x:.25,y:.25});
    await s.points(s.editor,[{x:.25,y:.25},...manual.slice(1)]);
    assert.equal(s.writes.length,0);
  } finally {await s.close();}
});

test('rectangle mode is exclusive, saved legacy crops are editable and missing corners can be selected inline', {timeout:60000},async()=>{
  const s=await setup();
  try {
    await s.editor.getByRole('tab',{name:'矩形裁剪',exact:true}).click();
    await s.page.getByRole('alertdialog').getByRole('button',{name:'保留当前',exact:true}).click();
    await s.points(s.editor,auto);
    await s.editor.getByRole('tab',{name:'矩形裁剪',exact:true}).click();
    await s.page.getByRole('alertdialog').getByRole('button',{name:'切换并清除',exact:true}).click();
    await s.editor.getByRole('button',{name:'适应窗口',exact:true}).click();
    const b=await s.editor.locator('.bag-import-crop-frame').boundingBox();
    await s.page.mouse.move(b.x+b.width*.2,b.y+b.height*.2);await s.page.mouse.down();
    await s.page.mouse.move(b.x+b.width*.8,b.y+b.height*.8,{steps:5});await s.page.mouse.up();
    await s.save.click();await s.page.waitForTimeout(180);
    const payload=JSON.parse(s.writes[0].body);
    assert.ok(payload.crop);assert.equal(payload.quad_points,null);
    await s.page.reload();await openTasks(s.page);
    await s.dialog.getByRole('tab',{name:'原稿',exact:true}).click();
    await s.editor.locator('.bag-import-crop-rectangle').waitFor();
    assert.equal(await s.editor.getByRole('tab',{name:'矩形裁剪',exact:true}).getAttribute('aria-selected'),'true');
    assert.equal(s.errors.length,0);
  } finally {await s.close();}
  const missing=await setup({auto_quad_points:null});
  try {
    await missing.editor.getByText(/暂无自动定位点/).waitFor();
    assert.equal(await missing.editor.getByRole('button',{name:'恢复自动定位点',exact:true}).isEnabled(),false);
    const b=await missing.editor.locator('.bag-import-crop-frame').boundingBox();
    for(const p of manual) await missing.page.mouse.click(b.x+b.width*p.x,b.y+b.height*p.y);
    await missing.points(missing.editor,manual);
    assert.equal(await missing.save.isEnabled(),true);
    assert.equal(missing.writes.length,0);
  } finally {await missing.close();}
});

test('rotation round trip and failed replacement never reuse stale corners or create dirty fallback geometry', {timeout:60000},async()=>{
  const s=await setup({}, {failSource:true});
  try {
    await s.dialog.locator('input[type=file]').setInputFiles({name:'replace.png',mimeType:'image/png',buffer:Buffer.from('test')});
    await s.dialog.getByText('Replacement failed',{exact:true}).waitFor();
    await s.points(s.editor,auto);assert.equal(await s.save.isEnabled(),false);
    for(let i=0;i<4;i++) await s.editor.getByRole('button',{name:'顺时针旋转 90 度',exact:true}).click();
    assert.equal(await s.editor.locator('.bag-import-quad-handle').count(),0);
    assert.equal(await s.editor.getByRole('button',{name:'恢复自动定位点',exact:true}).isEnabled(),false);
    assert.equal(s.writes.length,1);
  } finally {await s.close();}
});

test('failed upload limits block upload; missing editor proxy is not replaced with raw full-size image', {timeout:60000},async()=>{
  const s=await setup({}, {failLimits:true});
  try {
    await s.dialog.getByRole('button',{name:'新建任务',exact:true}).click();
    assert.equal(await s.page.getByRole('button',{name:'选择图片 / ZIP',exact:true}).isEnabled(),false);
    await s.page.getByRole('button',{name:'重新获取上传限制',exact:true}).waitFor();
    assert.equal(s.writes.length,0);
  } finally {await s.close();}
  const pending=await setup({editor_url:null,editor_pending:true,status:'failed'}, {noSource:true});
  try {
    await pending.editor.getByText('编辑预览准备中',{exact:true}).waitFor();
    assert.equal(pending.assets.includes('/fixtures/raw'),false);
    Object.assign(pending.item,{editor_url:'/fixtures/recovered',editor_pending:false});
    await pending.editor.locator('img[src="/fixtures/recovered"]').waitFor();
    assert.equal(await pending.editor.getByRole('button',{name:'左上定位点',exact:true}).isEnabled(),true);
    assert.equal(pending.writes.length,0);
  } finally {await pending.close();}
});

test('creating a new batch cannot bypass unsaved edit guard', {timeout:45000},async()=>{
  const s=await setup();
  try {
    await s.editor.getByLabel('名称',{exact:true}).fill('Unsaved title');
    await s.dialog.getByRole('button',{name:'新建任务',exact:true}).click();
    await s.page.getByRole('alertdialog').getByRole('button',{name:'继续编辑',exact:true}).click();
    assert.equal(s.writes.length,0);assert.equal(await s.editor.getByLabel('名称',{exact:true}).inputValue(),'Unsaved title');
    await s.dialog.getByRole('button',{name:'新建任务',exact:true}).click();
    await s.page.getByRole('alertdialog').getByRole('button',{name:'保存后继续',exact:true}).click();
    await s.page.locator('.bag-import-new input[type=file]:not([webkitdirectory])').setInputFiles({name:'new.png',mimeType:'image/png',buffer:Buffer.from('test')});
    await s.page.getByRole('button',{name:'生成并预览',exact:true}).click();
    await s.page.waitForTimeout(250);
    assert.equal(s.item.title,'Unsaved title');assert.equal(s.writes[0].method,'PATCH');
    assert.equal(s.writes[1].method,'POST');assert.equal(s.writes.length,2);
  } finally {await s.close();}
});

test('same-revision refresh preserves rectangle mode and a live rectangle drag', {timeout:45000},async()=>{
  const s=await setup({auto_quad_points:null});
  try {
    await s.editor.getByRole('tab',{name:'矩形裁剪',exact:true}).click();
    s.other.status='preparing';
    await s.dialog.getByRole('button',{name:'刷新泡袋任务',exact:true}).click();
    await s.page.waitForTimeout(180);
    assert.equal(await s.editor.getByRole('tab',{name:'矩形裁剪',exact:true}).getAttribute('aria-selected'),'true');
    const b=await s.editor.locator('.bag-import-crop-frame').boundingBox();
    await s.page.mouse.move(b.x+b.width*.2,b.y+b.height*.2);await s.page.mouse.down();
    await s.page.waitForTimeout(2300);
    await s.page.mouse.move(b.x+b.width*.8,b.y+b.height*.8,{steps:5});await s.page.mouse.up();
    assert.equal(await s.editor.getByRole('tab',{name:'矩形裁剪',exact:true}).getAttribute('aria-selected'),'true');
    assert.equal(await s.save.isEnabled(),true);
    assert.equal(s.writes.length,0);
  } finally {await s.close();}
});

test('restoring auto over a rectangle requires confirmation and cancel preserves crop', {timeout:45000},async()=>{
  const crop={x:.2,y:.2,width:.6,height:.6};
  const s=await setup({crop});
  try {
    await s.editor.getByRole('button',{name:'恢复自动定位点',exact:true}).click();
    await s.page.getByRole('alertdialog').getByRole('button',{name:'保留当前',exact:true}).click();
    assert.equal(await s.editor.locator('.bag-import-crop-rectangle').count(),1);
    assert.equal(await s.save.isEnabled(),false);
    await s.editor.getByRole('button',{name:'恢复自动定位点',exact:true}).click();
    await s.page.getByRole('alertdialog').getByRole('button',{name:'切换并清除',exact:true}).click();
    await s.points(s.editor,auto);assert.equal(await s.save.isEnabled(),true);
    assert.equal(s.writes.length,0);
  } finally {await s.close();}
});

test('each task opens main image first, source last; refresh never interrupts the selected view', {timeout:45000},async()=>{
  const s=await setup({}, {mainFirst:true});
  try {
    assert.equal(await s.dialog.getByRole('tab',{name:'主图',exact:true}).getAttribute('aria-selected'),'true');
    assert.deepEqual(await s.editor.locator('.bag-import-preview-heading [role=tab]').allTextContents(),['主图','详情图','标准图','原稿']);
    assert.equal(await s.editor.locator('img[alt="主图"]').count(),1);
    assert.equal(s.assets.includes('/fixtures/editor'),false,'checking the main image does not load the source');
    fs.mkdirSync(output,{recursive:true});
    for(const [width,height] of [[1280,900],[1920,1080],[2560,1440],[390,844]]) {
      await s.page.setViewportSize({width,height});await s.page.waitForTimeout(100);
      assert.equal(await s.dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
      await s.editor.getByLabel('宽度（mm）',{exact:true}).scrollIntoViewIfNeeded();
      const w=await s.editor.getByLabel('宽度（mm）',{exact:true}).boundingBox();
      const h=await s.editor.getByLabel('高度（mm）',{exact:true}).boundingBox();
      if(width>700) assert.ok(Math.abs(w.y-h.y)<1,'dimension inputs align');
      await s.page.screenshot({path:path.join(output,`dimensions-${width}.png`),fullPage:true});
    }
    await s.page.setViewportSize({width:1440,height:1000});
    await s.dialog.getByRole('tab',{name:'详情图',exact:true}).click();
    await s.dialog.getByRole('button',{name:'刷新泡袋任务',exact:true}).click();await s.page.waitForTimeout(150);
    assert.equal(await s.dialog.getByRole('tab',{name:'详情图',exact:true}).getAttribute('aria-selected'),'true');
    await s.dialog.locator('.bag-import-task-button').filter({hasText:'other.png'}).click();
    assert.equal(await s.dialog.getByRole('tab',{name:'主图',exact:true}).getAttribute('aria-selected'),'true');
  } finally {await s.close();}
});

test('dimensions follow template until customized, keep corners, validate blanks, reset and save size', {timeout:60000},async()=>{
  const s=await setup();
  try {
    const width=s.editor.getByLabel('宽度（mm）',{exact:true}),height=s.editor.getByLabel('高度（mm）',{exact:true});
    assert.equal(await width.inputValue(),'55');assert.equal(await height.inputValue(),'150');
    await s.editor.getByRole('combobox',{name:'任务模板',exact:true}).click();
    await s.page.getByRole('option',{name:'红茶',exact:true}).click();
    assert.equal(await width.inputValue(),'52');assert.equal(await height.inputValue(),'110');
    await s.editor.getByRole('combobox',{name:'任务模板',exact:true}).click();
    await s.page.getByRole('option',{name:'宽版',exact:true}).click();
    assert.equal(await width.inputValue(),'65');assert.equal(await height.inputValue(),'130');
    assert.equal(await s.editor.getByLabel('价格（元/捆）',{exact:true}).inputValue(),'18');
    await width.fill('65.5');await height.fill('160');
    await s.points(s.editor,auto);
    await s.editor.getByRole('combobox',{name:'任务模板',exact:true}).click();
    await s.page.getByRole('option',{name:'宽版',exact:true}).click();
    assert.equal(await width.inputValue(),'65.5');assert.equal(await height.inputValue(),'160');
    await width.fill('');assert.equal(await s.save.isEnabled(),false);assert.equal(await s.combined.isEnabled(),false);
    await width.fill('NaN');assert.equal(await s.save.isEnabled(),false);
    await width.fill('65.5');await s.save.click();await s.page.waitForTimeout(200);
    const payload=JSON.parse(s.writes[0].body);
    assert.deepEqual(payload.dimensions_mm,{width:65.5,height:160});assert.ok(!('quad_points' in payload));
    await s.page.reload();await openTasks(s.page);
    assert.equal(await width.inputValue(),'65.5');assert.equal(await height.inputValue(),'160');
    await s.editor.getByRole('button',{name:'恢复模板默认尺寸',exact:true}).click();
    assert.equal(await width.inputValue(),'65');assert.equal(await height.inputValue(),'130');
    await s.save.click();await s.page.waitForTimeout(150);
    assert.equal(JSON.parse(s.writes.at(-1).body).dimensions_mm,null);
  } finally {await s.close();}
});

test('dimension-only Save reports real stages, keeps old preview, blocks submit and exposes failed update retry', {timeout:60000},async()=>{
  const s=await setup({}, {mainFirst:true,dimensionStatus:'queued'});
  try {
    const selection=s.dialog.getByRole('checkbox',{name:'选择 Inline bag',exact:true});
    await selection.check();
    const oldPreview=s.editor.locator('img[alt="主图"]');
    await oldPreview.evaluate(img=>{img.dataset.dimensionPreview='original';});
    await s.editor.getByLabel('宽度（mm）',{exact:true}).fill('60');
    await s.save.click();
    await s.editor.getByRole('status').filter({hasText:'更新尺寸标注中'}).waitFor({timeout:3000});
    for(const status of ['queued','preparing','generating']) {
      Object.assign(s.item,{status});
      await s.dialog.getByRole('button',{name:'刷新泡袋任务',exact:true}).click();
      await s.editor.locator('.bag-import-editor-heading').getByText({queued:'排队中',preparing:'准备中',generating:'生成中'}[status],{exact:true}).waitFor();
      assert.equal(await oldPreview.getAttribute('src'),'/fixtures/main');
      assert.equal(await oldPreview.getAttribute('data-dimension-preview'),'original','polling must retain the old image node');
      assert.equal(await selection.isEnabled(),false);
      assert.equal(await s.dialog.getByRole('button',{name:'确认入库 (0)',exact:true}).isEnabled(),false);
      assert.equal(await s.editor.getByLabel('宽度（mm）',{exact:true}).isEnabled(),false);
      assert.equal(await s.editor.getByText('预览已过期，请重新生成',{exact:true}).count(),0);
      assert.doesNotMatch(await s.editor.locator('.bag-import-editor-status').innerText(),/\d+\s*%/);
    }
    assert.equal(s.writes.length,1);assert.equal(s.writes[0].method,'PATCH');
    fs.mkdirSync(output,{recursive:true});
    for(const [width,height] of [[1440,1000],[390,844]]) {
      await s.page.setViewportSize({width,height});
      const status=s.editor.getByRole('status').filter({hasText:'更新尺寸标注中'});
      await status.scrollIntoViewIfNeeded();
      const bounds=await status.boundingBox(),container=await s.editor.boundingBox();
      assert.ok(bounds.x>=container.x && bounds.x+bounds.width<=container.x+container.width+1,'status stays inside the editor');
      assert.equal(await s.dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
      await s.page.screenshot({path:path.join(output,`dimension-refresh-pending-${width}.png`),fullPage:true});
    }
    Object.assign(s.item,{status:'failed',dimensions_updating:false,error:'尺寸标注更新失败'});
    await s.editor.getByRole('alert').filter({hasText:'尺寸标注更新失败'}).waitFor({timeout:5000});
    assert.equal(await oldPreview.getAttribute('src'),'/fixtures/main');
    assert.equal(await s.editor.getByText('更新尺寸标注中',{exact:true}).count(),0);
    const retry=s.editor.getByRole('button',{name:'重试生成',exact:true});
    assert.equal(await retry.isEnabled(),true);
    await retry.click();
    await s.editor.locator('.bag-import-editor-heading').getByText('待确认',{exact:true}).waitFor();
    assert.equal(await selection.isEnabled(),true);assert.equal(await selection.isChecked(),false);
    assert.equal(s.writes.filter(w=>w.method==='PATCH').length,1);
    assert.equal(s.writes.filter(w=>w.path.endsWith('/generate')).length,1);
    assert.deepEqual(s.errors,[]);
    await s.page.screenshot({path:path.join(output,'dimension-refresh-retry.png'),fullPage:true});
  } finally {await s.close();}
});

test('size Save-and-generate never duplicates backend generation, including fast completion and mixed geometry', {timeout:90000},async()=>{
  for(const [status,geometry] of [['queued',false],['preparing',false],['generating',false],['ready',false],['failed',false],['queued',true],['ready',true]]) {
    const s=await setup({}, {dimensionStatus:status});
    try {
      await s.editor.getByLabel('宽度（mm）',{exact:true}).fill('60');
      if(geometry) await s.editor.getByRole('button',{name:'左上定位点',exact:true}).press('ArrowRight');
      await s.combined.click();await s.page.waitForTimeout(200);
      assert.equal(s.writes.length,1,`${status}, geometry=${geometry}: PATCH alone owns generation`);
      const patch=JSON.parse(s.writes[0].body);
      assert.deepEqual(patch.dimensions_mm,{width:60,height:150});
      assert.equal('quad_points' in patch,geometry);
      assert.equal(await s.editor.getByText('有未保存修改',{exact:true}).count(),0);
      if(geometry) assert.equal(await s.editor.getByText('更新尺寸标注中',{exact:true}).count(),0,'full generation is not mislabeled dimension-only');
      if(status==='failed') await s.editor.getByRole('alert').filter({hasText:'尺寸标注更新失败'}).waitFor();
      assert.deepEqual(s.errors,[]);
    } finally {await s.close();}
  }
});

test('queued PATCH without size changes also skips explicit generation', {timeout:30000},async()=>{
  const s=await setup({}, {patchStatus:'preparing'});
  try {
    await s.editor.getByLabel('名称',{exact:true}).fill('New title');
    await s.combined.click();await s.page.waitForTimeout(200);
    assert.equal(s.writes.length,1);
    assert.equal(s.item.status,'preparing');
  } finally {await s.close();}
});

test('numeric-equivalent sizes still explicitly regenerate, while real template/reset size changes do not', {timeout:60000},async()=>{
  for(const mode of ['format','reset-same','reset-changed','template']) {
    const extra=mode.startsWith('reset')?{dimensions_custom:true,dimensions_mm:mode==='reset-same'?{width:55,height:150}:{width:60,height:160}}:{};
    const s=await setup(extra);
    try {
      if(mode==='format') await s.editor.getByLabel('宽度（mm）',{exact:true}).fill('55.00');
      else if(mode.startsWith('reset')) await s.editor.getByRole('button',{name:'恢复模板默认尺寸',exact:true}).click();
      else {
        await s.editor.getByRole('combobox',{name:'任务模板',exact:true}).click();
        await s.page.getByRole('option',{name:'红茶',exact:true}).click();
      }
      await s.combined.click();await s.page.waitForTimeout(200);
      assert.equal(s.writes.filter(w=>w.method==='PATCH').length,1,mode);
      assert.equal(s.writes.filter(w=>w.path.endsWith('/generate')).length,['format','reset-same'].includes(mode)?1:0,mode);
      assert.deepEqual(s.errors,[]);
    } finally {await s.close();}
  }
});

test('failed size PATCH retains dirty draft and never generates; external revision still blocks size save', {timeout:45000},async()=>{
  const s=await setup();
  try {
    await s.editor.getByLabel('宽度（mm）',{exact:true}).fill('60');s.failPatch();
    await s.combined.click();await s.dialog.getByText('Save failed',{exact:true}).waitFor();
    assert.equal(s.writes.length,1);assert.equal(await s.save.isEnabled(),true);
    assert.equal(await s.editor.getByLabel('宽度（mm）',{exact:true}).inputValue(),'60');
    await s.dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await s.page.getByRole('alertdialog').getByRole('button',{name:'继续编辑',exact:true}).click();
    Object.assign(s.item,{revision:2,dimensions_mm:{width:65,height:150},dimensions_custom:true});
    await s.dialog.getByRole('button',{name:'刷新泡袋任务',exact:true}).click();
    await s.editor.getByRole('alert').filter({hasText:'任务已在其他页面更新'}).waitFor();
    assert.equal(await s.save.isEnabled(),false);assert.equal(await s.combined.isEnabled(),false);
    assert.equal(await s.editor.getByLabel('宽度（mm）',{exact:true}).inputValue(),'60');
    assert.equal(s.writes.length,1);
  } finally {await s.close();}
});

test('main image missing keeps selected main tab with real stage/error and an explicit source shortcut', {timeout:45000},async()=>{
  const s=await setup({main_url:null,status:'generating'}, {mainFirst:true});
  try {
    await s.editor.getByText(/生成中/).first().waitFor();
    assert.equal(await s.editor.locator('.bag-import-crop-frame').count(),0);
    Object.assign(s.item,{main_url:'/fixtures/completed',status:'ready'});
    await s.dialog.getByRole('button',{name:'刷新泡袋任务',exact:true}).click();
    await s.editor.locator('img[alt="主图"]').waitFor();
    assert.equal(await s.dialog.getByRole('tab',{name:'主图',exact:true}).getAttribute('aria-selected'),'true');
  } finally {await s.close();}
  const f=await setup({main_url:null,status:'failed',error:'No outline'}, {mainFirst:true});
  try {
    await f.editor.getByRole('button',{name:'查看原稿',exact:true}).click();
    await f.editor.locator('.bag-import-quad-handle').first().waitFor();
    assert.equal(f.writes.length,0);
  } finally {await f.close();}
});

test('source recovery stays accessible when its editor proxy failed without fetching full raw image', {timeout:30000},async()=>{
  const s=await setup({main_url:null,editor_url:null,status:'failed',editor_error:'Preview decode failed'}, {mainFirst:true,noSource:true});
  try {
    await s.editor.getByText('Preview decode failed',{exact:true}).waitFor({timeout:5000});
    await s.editor.getByRole('button',{name:'查看原稿',exact:true}).click();
    await s.editor.getByRole('button',{name:'替换原稿',exact:true}).waitFor();
    assert.equal(await s.editor.getByRole('button',{name:'重试预览',exact:true}).isEnabled(),true);
    assert.equal(s.assets.includes('/fixtures/raw'),false);assert.equal(s.writes.length,0);
  } finally {await s.close();}
});

test('failed main image request shows retry, recovers without writes, and new asset URL clears obsolete error', {timeout:45000},async()=>{
  const s=await setup({}, {mainFirst:true,brokenMain:true});
  try {
    await s.editor.getByText('主图加载失败',{exact:true}).waitFor({timeout:5000});
    assert.equal(await s.editor.getByRole('button',{name:'查看原稿',exact:true}).isEnabled(),true);
    s.item.main_url='/fixtures/replacement-without-retry';
    await s.dialog.getByRole('button',{name:'刷新泡袋任务',exact:true}).click();
    await s.editor.locator('img[alt="主图"][src*="replacement-without-retry"]').waitFor();
    s.item.main_url='/fixtures/main';
    await s.dialog.getByRole('button',{name:'刷新泡袋任务',exact:true}).click();
    await s.editor.getByText('主图加载失败',{exact:true}).waitFor({timeout:5000});
    s.recoverMain();
    await s.editor.getByRole('button',{name:'重试加载',exact:true}).click();
    await s.editor.locator('img[alt="主图"]').waitFor();
    await s.page.waitForFunction(()=>document.querySelector('img[alt="主图"]')?.naturalWidth>0);
    assert.equal(await s.dialog.getByRole('tab',{name:'主图',exact:true}).getAttribute('aria-selected'),'true');
    s.item.main_url='/fixtures/new-main';
    await s.dialog.getByRole('button',{name:'刷新泡袋任务',exact:true}).click();
    await s.editor.locator('img[alt="主图"][src*="new-main"]').waitFor();
    assert.equal(s.writes.length,0);assert.deepEqual(s.errors,[]);
  } finally {await s.close();}
});
