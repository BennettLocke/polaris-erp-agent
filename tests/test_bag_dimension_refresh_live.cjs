// Explicit opt-in QA, restricted to the disposable loopback application.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { chromium } = require(process.argv[2] || 'C:/Users/chuji/Downloads/glb-preview/node_modules/playwright');
const base = 'http://127.0.0.1:5186';
const output = path.join(os.tmpdir(), 'sjagent-dimension-refresh');

(async () => {
  assert.equal(process.env.SJAGENT_RUN_LOCAL_BAG_QA, '1');
  assert.ok(process.env.BAG_QA_USERNAME && process.env.BAG_QA_PASSWORD);
  fs.mkdirSync(output, {recursive:true});
  const browser = await chromium.launch({headless:true, channel:'msedge'});
  const context = await browser.newContext({viewport:{width:1280,height:1000}});
  let item;
  async function json(response) {
    const result = await response.json();
    assert.equal(result.code, 0, JSON.stringify(result));
    return result.data;
  }
  async function ready(id) {
    for (let i=0; i<180; i++) {
      const batch = await json(await context.request.get(`${base}/api/product/bag-import/batches/${id}`));
      item = batch.items[0];
      assert.notEqual(item.status, 'failed', item.error);
      if (item.status === 'ready' && !item.preview_stale) return item;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error('Local renderer did not finish');
  }
  const page = await context.newPage();
  const errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.method() !== 'GET') writes.push(request.url()); });
  try {
    await json(await context.request.post(`${base}/api/web-auth/login`, {data:{
      username:process.env.BAG_QA_USERNAME, password:process.env.BAG_QA_PASSWORD
    }}));
    const batch = await json(await context.request.post(`${base}/api/product/bag-import/batches`, {multipart:{
      request_id:crypto.randomUUID(), bag_type:'岩茶', price:'18', is_listed:'1',
      files:{name:'尺寸标注验证.png',mimeType:'image/png',buffer:fs.readFileSync(path.join(__dirname,'../scripts/render/bag_template/SJ0506-raw-standard.png'))}
    }}));
    await ready(batch.id);
    const originalPoints = structuredClone(item.auto_quad_points);
    const originalStandard = await (await context.request.get(base + item.standard_url)).body();
    const oldMain = item.main_url;
    await page.goto(base + '/admin/products');
    await page.getByRole('button',{name:'泡袋任务',exact:true}).click();
    const dialog = page.locator('.bag-import-dialog');
    await dialog.locator('#bag-item-height').fill('149.99');
    const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().includes(`/items/${item.id}`));
    await dialog.getByRole('button',{name:'保存修改',exact:true}).click();
    item = await json(await saved);
    assert.equal(item.status, 'queued');
    assert.equal(item.dimensions_updating, true);
    await dialog.getByText('更新尺寸标注中',{exact:true}).first().waitFor();
    await page.screenshot({path:path.join(output,'updating-1280.png')});
    await ready(batch.id);
    await page.waitForTimeout(2500);
    assert.deepEqual(item.auto_quad_points, originalPoints);
    assert.deepEqual(await (await context.request.get(base + item.standard_url)).body(), originalStandard);
    assert.notEqual(item.main_url, oldMain);
    assert.equal(item.dimensions_mm.height,149.99);
    assert.equal(item.dimensions_updating,false);
    assert.equal(writes.filter(url => url.endsWith('/generate')).length, 0);
    for (const width of [1280,390]) {
      await page.setViewportSize({width,height:width===390?844:1000});
      await page.screenshot({path:path.join(output,`complete-${width}.png`)});
      assert.equal(await dialog.locator('#bag-item-height').inputValue(),'149.99');
    }
    await page.reload();
    await page.getByRole('button',{name:'泡袋任务',exact:true}).click();
    assert.equal(await dialog.locator('#bag-item-height').inputValue(),'149.99');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({automatic_refresh:true,standard_unchanged:true,geometry_unchanged:true,
      no_generate_post:true,refresh_restored:true,desktop_mobile:true,output}));
  } finally {
    try {
      if(item) {
        const current = await json(await context.request.get(`${base}/api/product/bag-import/batches/${item.batch_id}`));
        const latest = current.items[0];
        await context.request.delete(`${base}/api/product/bag-import/items/${latest.id}`,{data:{revision:latest.revision}});
      }
    } finally { await browser.close(); }
  }
})().catch(error => {console.error(error); process.exitCode=1;});
