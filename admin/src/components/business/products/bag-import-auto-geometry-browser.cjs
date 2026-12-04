// All API/image requests are local fixtures. No production writes or server startup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require(process.argv[2] || 'C:/Users/chuji/Downloads/glb-preview/node_modules/playwright');
const base = process.argv[3] || 'http://127.0.0.1:5186';
const output = path.join(os.tmpdir(), 'sjagent-bag-import-auto-browser');
const auto = [{x:.1,y:.1},{x:.9,y:.15},{x:.83,y:.9},{x:.17,y:.85}];
const manual = [{x:.2,y:.2},{x:.8,y:.2},{x:.8,y:.8},{x:.2,y:.8}];
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#f4f4f5"/><path d="M120 80L1080 120L996 720L204 680Z" fill="#236b60"/><text x="600" y="420" text-anchor="middle" font-size="100" fill="white">SJ513 TEA</text></svg>';

async function setup(extra = {}, polling = false, failSource = false) {
  const browser = await chromium.launch({headless:true,channel:'msedge'});
  const context = await browser.newContext({viewport:{width:1440,height:1000}});
  const page = await context.newPage(), writes = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const expires_at = new Date(Date.now()+86400000).toISOString();
  const item = {id:'auto',batch_id:'auto-batch',index:1,filename:'auto.png',title:'Auto bag',code:'SJ513',
    bag_type:'岩茶',category_id:1,category_name:'岩茶泡袋',price:18,is_listed:true,
    revision:1,generated_revision:1,status:'ready',error:'',target_product:null,
    source_url:'/fixtures/raw',editor_url:'/fixtures/editor',rotation:0,crop:null,quad_points:null,
    auto_quad_points:auto,expires_at,preview_stale:false,...extra};
  const batch = {id:'auto-batch',created_at:new Date().toISOString(),expires_at,
    defaults:{bag_type:'岩茶',price:18,is_listed:true},items:[item,
      ...(polling ? [{...item,id:'pending',status:'preparing',editor_pending:true}] : [])]};
  let releaseSource;
  const sourceGate = new Promise(resolve => { releaseSource = resolve; });
  await context.route('**/fixtures/**', route => route.fulfill({contentType:'image/svg+xml',body:svg}));
  await context.route('**/api/**', async route => {
    const req=route.request(), url=new URL(req.url()), method=req.method();
    const json = data => route.fulfill({json:{code:0,data}});
    if (method !== 'GET') writes.push({path:url.pathname,method,body:req.postData()});
    if (url.pathname === '/api/web-auth/me') return json({user:{id:1,username:'test',display_name:'Test',role:'admin',is_admin:1,is_active:1,permissions:[]}});
    if (url.pathname === '/api/product/categories') return json({list:[{id:1,name:'岩茶泡袋',product_type:'bag'}],total:1});
    if (url.pathname === '/api/product/bag-import/limits') return json({image_bytes:104857600,archive_bytes:524288000,batch_bytes:524288000,image_pixels:100000000,max_files:100});
    if (url.pathname === '/api/product/bag-import/batches') return json({batches:[batch]});
    if (url.pathname.endsWith('/items/auto/source')) {
      await sourceGate;
      if(failSource) return route.fulfill({json:{code:1,msg:'Replacement failed'}});
      Object.assign(item,{source_url:'/fixtures/replaced-raw',editor_url:'/fixtures/replaced-editor',
        rotation:0,crop:null,quad_points:null,auto_quad_points:null,revision:item.revision+1,preview_stale:true});
      return json(item);
    }
    if (url.pathname.endsWith('/items/auto') && method === 'PATCH') {
      const payload=req.postDataJSON();
      assert.equal(payload.revision,item.revision);
      assert.ok(!('auto_quad_points' in payload) && !('auto_quad_error' in payload));
      assert.ok(!(payload.crop && payload.quad_points));
      if (payload.rotation !== undefined && payload.rotation !== item.rotation) item.auto_quad_points=null;
      Object.assign(item,payload,{revision:item.revision+1,preview_stale:true});
      return json(item);
    }
    return json({list:[],total:0});
  });
  await page.goto(`${base}/admin/products`);
  await page.getByRole('button',{name:'泡袋任务',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'泡袋导入',exact:true});
  await dialog.getByRole('button',{name:'编辑定位',exact:true}).waitFor();
  const editing=page.getByRole('dialog',{name:'原稿定位',exact:true});
  const open=()=>dialog.getByRole('button',{name:'编辑定位',exact:true}).click();
  const save=dialog.getByRole('button',{name:'保存修改',exact:true});
  async function points(root, expected) {
    await root.locator('.bag-import-quad-handle').first().waitFor();
    const actual=await root.locator('.bag-import-quad-handle').evaluateAll(nodes=>nodes.map(node=>({
      x:parseFloat(node.style.left)/100,y:parseFloat(node.style.top)/100
    })));
    assert.equal(actual.length,expected.length);
    actual.forEach((p,i)=>{
      assert.ok(Math.abs(p.x-expected[i].x)<.002,`corner ${i} x: actual ${p.x}, expected ${expected[i].x}`);
      assert.ok(Math.abs(p.y-expected[i].y)<.002,`corner ${i} y: actual ${p.y}, expected ${expected[i].y}`);
    });
  }
  async function close() { releaseSource(); await context.close(); await browser.close(); }
  return {page,dialog,editing,item,writes,errors,open,save,points,close,releaseSource};
}

test('auto overlay and modal use actual corners, preserve fields, drag under zoom/pan, cancel, apply then save', {timeout:90000}, async()=>{
  const s=await setup(), {page,dialog,editing,writes}=s;
  try {
    await s.points(dialog,auto);
    await dialog.getByLabel('名称',{exact:true}).fill('Edited title');
    await dialog.getByLabel('价格（元/捆）',{exact:true}).fill('19.50');
    await s.save.click();
    await page.waitForFunction(()=>document.querySelector('.bag-import-editor-actions button')?.disabled);
    assert.deepEqual(JSON.parse(writes[0].body),{revision:1,title:'Edited title',price:19.5});
    await s.open();
    assert.equal(await editing.getByRole('tab',{name:'四点定位',exact:true}).getAttribute('aria-selected'),'true');
    await s.points(editing,auto);
    await editing.getByRole('button',{name:'放大',exact:true}).click();
    const viewport=editing.locator('.bag-import-source-viewport'), vb=await viewport.boundingBox();
    await editing.getByRole('button',{name:'抓手平移',exact:true}).click();
    await page.mouse.move(vb.x+vb.width/2,vb.y+vb.height/2); await page.mouse.down();
    await page.mouse.move(vb.x+vb.width/2+25,vb.y+vb.height/2+20,{steps:4}); await page.mouse.up();
    await editing.getByRole('button',{name:'抓手平移',exact:true}).click();
    const frame=await editing.locator('.bag-import-crop-frame').boundingBox();
    const handle=await editing.getByRole('button',{name:'左上定位点',exact:true}).boundingBox();
    await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2); await page.mouse.down();
    await page.mouse.move(frame.x+frame.width*.25,frame.y+frame.height*.25,{steps:5}); await page.mouse.up();
    await s.points(editing,[{x:.25,y:.25},...auto.slice(1)]);
    await editing.getByRole('button',{name:'恢复自动定位点',exact:true}).click();
    await s.points(editing,auto);
    await editing.getByRole('button',{name:'重新选择四点',exact:true}).click();
    assert.equal(await editing.locator('.bag-import-quad-handle').count(),0);
    assert.equal(await editing.getByRole('button',{name:'应用定位',exact:true}).isEnabled(),false);
    await editing.getByRole('button',{name:'恢复自动定位点',exact:true}).click();
    await editing.getByRole('button',{name:'左上定位点',exact:true}).press('ArrowRight');
    await editing.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await s.save.isEnabled(),false);
    assert.equal(writes.length,1);
    await s.points(dialog,auto);
    assert.equal(await dialog.getByLabel('名称',{exact:true}).inputValue(),'Edited title');
    assert.equal(await dialog.getByLabel('价格（元/捆）',{exact:true}).inputValue(),'19.5');
    await s.open(); await s.points(editing,auto);
    await editing.getByRole('button',{name:'应用定位',exact:true}).click();
    assert.equal(writes.length,1,'Apply is local only');
    assert.equal(await s.save.isEnabled(),true);
    await s.save.click();
    await page.waitForTimeout(150);
    assert.deepEqual(JSON.parse(writes[1].body),{revision:2,crop:null,quad_points:auto});
    assert.ok(!writes.some(w=>w.path.endsWith('/generate') || w.path.endsWith('/commit')));
    assert.deepEqual(s.errors,[]);
  } finally { await s.close(); }
});

test('manual points win, restore reads current auto points, rectangle stays exclusive, layouts fit', {timeout:90000}, async()=>{
  const s=await setup({quad_points:manual},true), {page,dialog,editing}=s;
  try {
    await s.points(dialog,manual); await s.open(); await s.points(editing,manual);
    const fresh=auto.map(p=>({x:p.x*.95,y:p.y*.95}));
    s.item.auto_quad_points=fresh;
    // Polling a current item refreshes Restore, never the local/manual geometry.
    await page.waitForTimeout(2300);
    await s.points(editing,manual);
    await editing.getByRole('button',{name:'恢复自动定位点',exact:true}).click();
    await s.points(editing,fresh);
    fs.mkdirSync(output,{recursive:true});
    for(const [width,height] of [[1920,1080],[390,844]]) {
      await page.setViewportSize({width,height}); await page.waitForTimeout(150);
      const b=await editing.boundingBox();
      assert.ok(b.x>=0 && b.y>=0 && b.x+b.width<=width+1 && b.y+b.height<=height+1);
      assert.equal(await editing.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
      const apply=await editing.getByRole('button',{name:'应用定位',exact:true}).boundingBox();
      assert.ok(apply.y+apply.height<=height && apply.y>=0);
      await page.screenshot({path:path.join(output,`auto-points-${width}.png`),fullPage:true});
    }
    await page.setViewportSize({width:1440,height:1000});
    await editing.getByRole('tab',{name:'矩形裁剪',exact:true}).click();
    await page.getByRole('alertdialog').getByRole('button',{name:'切换并清除',exact:true}).click();
    assert.equal(await editing.locator('.bag-import-quad-handle').count(),0);
    assert.equal(await editing.getByRole('button',{name:'恢复自动定位点',exact:true}).count(),0);
    const b=await editing.locator('.bag-import-crop-frame').boundingBox();
    await page.mouse.move(b.x+b.width*.2,b.y+b.height*.2); await page.mouse.down();
    await page.mouse.move(b.x+b.width*.8,b.y+b.height*.8,{steps:5}); await page.mouse.up();
    await editing.getByRole('button',{name:'应用定位',exact:true}).click(); await s.save.click();
    await page.waitForTimeout(150);
    const payload=JSON.parse(s.writes.at(-1).body);
    assert.equal(payload.quad_points,null); assert.ok(payload.crop);
    assert.equal(await dialog.locator('.bag-import-quad-handle').count(),0);
    await s.open();
    assert.equal(await editing.getByRole('tab',{name:'矩形裁剪',exact:true}).getAttribute('aria-selected'),'true');
    assert.deepEqual(s.errors,[]);
  } finally { await s.close(); }
});

test('rotation round trip and pending replacement immediately invalidate automatic corners', {timeout:60000}, async()=>{
  const s=await setup(), {page,dialog,editing}=s;
  try {
    await s.points(dialog,auto);
    for(let i=0;i<4;i++) await dialog.getByRole('button',{name:'顺时针旋转 90 度',exact:true}).click();
    assert.equal(await dialog.locator('.bag-import-quad-handle').count(),0);
    await s.open();
    assert.equal(await editing.locator('.bag-import-quad-handle').count(),0);
    await editing.getByText(/请重新生成以获取自动定位点/).waitFor();
    await editing.getByRole('tab',{name:'四点定位',exact:true}).click();
    assert.equal(await editing.getByRole('button',{name:'恢复自动定位点',exact:true}).isEnabled(),false);
    await editing.getByRole('button',{name:'取消',exact:true}).click();
    await page.reload(); await page.getByRole('button',{name:'泡袋任务',exact:true}).click();
    await s.points(dialog,auto);
    await dialog.locator('input[type=file]').setInputFiles({name:'replacement.png',mimeType:'image/png',buffer:Buffer.from('fixture')});
    await page.waitForTimeout(100);
    assert.equal(await dialog.locator('.bag-import-quad-handle').count(),0,'clear before replacement response');
    s.releaseSource(); await page.waitForTimeout(150);
    await s.open();
    assert.equal(await editing.locator('.bag-import-quad-handle').count(),0);
    assert.equal(s.writes.length,1);
    assert.deepEqual(s.errors,[]);
  } finally { await s.close(); }
});

test('legacy/malformed automatic data gives regeneration guidance without fabricated corners or writes', {timeout:60000}, async()=>{
  for(const extra of [{auto_quad_points:undefined},{auto_quad_points:null,auto_quad_error:'No contour'},
    {auto_quad_points:auto.slice(0,3)}]) {
    const s=await setup(extra);
    try {
      assert.equal(await s.dialog.locator('.bag-import-quad-handle').count(),0);
      await s.open();
      await s.editing.getByText(/请重新生成以获取自动定位点/).waitFor();
      if(extra.auto_quad_error) await s.editing.getByText(/No contour/).waitFor();
      await s.editing.getByRole('tab',{name:'四点定位',exact:true}).click();
      assert.equal(await s.editing.getByRole('button',{name:'恢复自动定位点',exact:true}).isEnabled(),false);
      assert.equal(await s.editing.locator('.bag-import-quad-handle').count(),0);
      await s.editing.getByRole('button',{name:'取消',exact:true}).click();
      assert.equal(s.writes.length,0);
    } finally { await s.close(); }
  }
});

test('failed source replacement restores old automatic corners without dirtying the draft', {timeout:45000}, async()=>{
  const s=await setup({},false,true);
  try {
    await s.points(s.dialog,auto);
    await s.dialog.locator('input[type=file]').setInputFiles({name:'replacement.png',mimeType:'image/png',buffer:Buffer.from('fixture')});
    await s.page.waitForTimeout(100);
    assert.equal(await s.dialog.locator('.bag-import-quad-handle').count(),0);
    s.releaseSource();
    await s.dialog.getByText('Replacement failed',{exact:true}).waitFor();
    await s.points(s.dialog,auto);
    assert.equal(await s.save.isEnabled(),false);
    await s.open(); await s.points(s.editing,auto);
    assert.equal(s.writes.length,1);
  } finally { await s.close(); }
});

test('saved manual geometry does not show legacy automatic-only regeneration guidance', {timeout:30000}, async()=>{
  for(const geometry of [{quad_points:manual},{crop:{x:.1,y:.2,width:.7,height:.6}}]) {
    const s=await setup({auto_quad_points:null,...geometry});
    try {
      await s.open();
      assert.equal(await s.editing.getByText(/请重新生成以获取自动定位点/).count(),0);
      assert.equal(await s.editing.getByRole('button',{name:'应用定位',exact:true}).isEnabled(),true);
      if(geometry.quad_points) await s.points(s.editing,manual);
      else assert.equal(await s.editing.locator('.bag-import-crop-rectangle').count(),1);
      assert.equal(s.writes.length,0);
    } finally { await s.close(); }
  }
});

test('revision guard closes an auto-initialized modal and rejects stale local changes', {timeout:30000}, async()=>{
  const s=await setup({},true);
  try {
    await s.open(); await s.points(s.editing,auto);
    await s.editing.getByRole('button',{name:'左上定位点',exact:true}).press('ArrowRight');
    Object.assign(s.item,{revision:2,rotation:90,auto_quad_points:null,editor_url:'/fixtures/revision2'});
    await s.editing.waitFor({state:'hidden'});
    await s.dialog.getByText('任务已在其他页面更新，请重新打开定位',{exact:true}).waitFor();
    assert.equal(await s.save.isEnabled(),false); assert.equal(s.writes.length,0);
    assert.deepEqual(s.errors,[]);
  } finally { await s.close(); }
});

test('out-of-bounds and crossed auto corners display exactly but cannot Apply until corrected', {timeout:60000}, async()=>{
  const outside=[{x:-.023679,y:.1},{x:1.023679,y:.1},{x:.9,y:1.00667},{x:.1,y:.9}];
  for(const points of [outside,[auto[0],auto[2],auto[1],auto[3]]]) {
    const s=await setup({auto_quad_points:points,auto_quad_error:'自动边界无效或超出原图'});
    try {
      await s.points(s.dialog,points); await s.open(); await s.points(s.editing,points);
      assert.equal(await s.editing.getByRole('button',{name:'应用定位',exact:true}).isEnabled(),false);
      await s.editing.getByText(points===outside ? /定位点越界/ : /四角不能交叉/).waitFor();
      await s.editing.getByRole('button',{name:'恢复自动定位点',exact:true}).click();
      await s.points(s.editing,points);
      assert.equal(await s.editing.getByRole('button',{name:'应用定位',exact:true}).isEnabled(),false);
      if(points===outside) {
        for(const [index,p] of manual.entries()) {
          const frame=await s.editing.locator('.bag-import-crop-frame').boundingBox();
          const handle=await s.editing.locator('.bag-import-quad-handle').nth(index).boundingBox();
          await s.page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2); await s.page.mouse.down();
          await s.page.mouse.move(frame.x+frame.width*p.x,frame.y+frame.height*p.y,{steps:5}); await s.page.mouse.up();
        }
        await s.points(s.editing,manual);
        assert.equal(await s.editing.getByRole('button',{name:'应用定位',exact:true}).isEnabled(),true);
        await s.editing.getByRole('button',{name:'恢复自动定位点',exact:true}).click();
        await s.points(s.editing,outside);
      }
      await s.editing.getByRole('button',{name:'重新选择四点',exact:true}).click();
      const b=await s.editing.locator('.bag-import-crop-frame').boundingBox();
      for(const p of manual) await s.page.mouse.click(b.x+b.width*p.x,b.y+b.height*p.y);
      assert.equal(await s.editing.getByRole('button',{name:'应用定位',exact:true}).isEnabled(),true);
      await s.editing.getByRole('button',{name:'取消',exact:true}).click();
      assert.equal(s.writes.length,0);
    } finally { await s.close(); }
  }
});
