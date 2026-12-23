// Local API fixtures only; no production records or giftbox jobs are created.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.argv[2] || 'C:/Users/chuji/Downloads/glb-preview/node_modules/playwright');
const base = process.argv[3] || 'http://127.0.0.1:5187';
const output = path.join(os.tmpdir(), 'sjagent-bag-export-browser');
const image = fs.readFileSync(path.resolve(__dirname,'../../../../../../scripts/render/bag_template/SJ0506-raw-standard.png'));
const id = 'bix-' + 'a'.repeat(32);
const product = (kind, id, title) => ({id, spu_id:id, product_type:kind, title, price:18, images:'/fixtures/main.png', is_listed:1, colors:['黄色'], sku_ids:[id]});
const preview = {product_id:12, spu_id:12, title:'大红袍宽版泡袋', manifest_token:'manifest', image_count:4,
  groups:[{key:'main',label:'主图',images:[{url:'/fixtures/main.png',name:'主图'}]},
    {key:'color',label:'颜色图',images:[{url:'/fixtures/color.png',name:'黄色'}]},
    {key:'detail',label:'详情图',images:[{url:'/fixtures/detail1.png',name:'详情图'},{url:'/fixtures/detail2.png',name:'详情图'}]}]};

(async () => {
  fs.mkdirSync(output, {recursive:true});
  const browser = await chromium.launch({headless:true,channel:'msedge'});
  try {
    for (const width of [1280,1920,2560,390]) {
      const context = await browser.newContext({viewport:{width,height:width===390?844:1080},acceptDownloads:true});
      const page=await context.newPage(), errors=[], calls=[];
      let complete=false, expired=false, downloads=0, starts=0;
      const job=()=>({job_id:id,product_id:12,status:complete?'completed':'running',progress:complete?100:30,
        include_main_image:true,filename:'bag-images.zip',message:'泡袋图片',steps:[{key:'images',label:'读取商品图片',status:complete?'completed':'running'}]});
      page.on('pageerror',e=>errors.push(e.message));
      await context.route('**/fixtures/**',r=>r.fulfill({contentType:'image/png',body:image}));
      await context.route('**/api/**',route=>{
        const req=route.request(),url=new URL(req.url()),method=req.method();calls.push([method,url.pathname]);
        const json=data=>route.fulfill({json:{code:0,data}});
        if(url.pathname.includes('taobao-detail-export')) throw new Error('Bag export must not call giftbox APIs');
        if(url.pathname==='/api/web-auth/me') return json({user:{id:1,username:'qa',role:'admin',is_admin:1,is_active:1,permissions:[]}});
        if(url.pathname==='/api/product/list') return json({list:[product('bubble_bag',12,'大红袍宽版泡袋'),product('gift_box',13,'喜悦半斤礼盒'),product('bag',14,'水仙泡袋')],total:3,page:1,page_size:30});
        if(url.pathname==='/api/product/categories') return json({list:[],total:0});
        if(url.pathname==='/api/product/bag-image-export/batch/preview') return json({products:req.postDataJSON().product_ids.map(id=>({...preview,product_id:id,spu_id:id})),manifest_token:'batch',image_count:8,title:'泡袋批量导出（2款）'});
        if(url.pathname==='/api/product/bag-image-export/batch/jobs') {assert.deepEqual(req.postDataJSON().product_ids,[12,14]);return json(job());}
        if(url.pathname.endsWith('/bag-image-export/preview')) return json(preview);
        if(url.pathname==='/api/product/12/bag-image-export/jobs' && method==='POST') {
          starts++; assert.equal(req.postDataJSON().manifest_token,'manifest');return json(job());
        }
        if(url.pathname==='/api/product/bag-image-export/jobs') return json({list:expired?[]:[job()]});
        if(url.pathname.endsWith('/download')) {downloads++;return route.fulfill({contentType:'application/zip',headers:{'Content-Disposition':'attachment; filename="bag-images.zip"'},body:Buffer.from('ZIP')});}
        return json({list:[],total:0});
      });
      await page.goto(`${base}/admin/products`);
      const bag=page.locator('.product-spu-card').filter({hasText:'大红袍宽版泡袋'});
      await bag.getByRole('button',{name:'更多操作'}).click();
      await page.getByRole('menuitem',{name:'导出泡袋图片',exact:true}).click();
      const dialog=page.getByRole('dialog',{name:'导出泡袋图片',exact:true});
      await dialog.locator('img').first().waitFor();
      assert.deepEqual(await dialog.locator('h3').allTextContents(),['主图1 张','颜色图1 张','详情图2 张']);
      assert.equal(await dialog.locator('input[type=file]').count(),0);
      await page.waitForFunction(()=>[...document.querySelectorAll('.bag-image-export-dialog img')].every(i=>i.complete&&i.naturalWidth>0));
      assert.equal(await dialog.locator('img').evaluateAll(items=>items.every(i=>i.complete&&i.naturalWidth>0)),true);
      const box=await dialog.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+1);
      await page.screenshot({path:path.join(output,`preview-${width}.png`)});
      await dialog.getByRole('button',{name:'开始导出',exact:true}).click();
      await dialog.waitFor({state:'hidden'});assert.equal(starts,1);assert.equal(downloads,0);
      complete=true;
      await page.getByRole('button',{name:'下载压缩包',exact:true}).waitFor({timeout:10000}).catch(async e=>{await page.screenshot({path:path.join(output,'failure.png')});console.log(JSON.stringify({calls,errors,body:await page.locator('body').innerText()}));throw e;});assert.equal(downloads,0);
      const download=page.waitForEvent('download');
      await page.getByRole('button',{name:'下载压缩包',exact:true}).click();await download;assert.equal(downloads,1);
      await page.reload();
      await page.locator('.taobao-export-task-chip').click();
      await page.getByRole('button',{name:'下载压缩包',exact:true}).waitFor();assert.equal(downloads,1);
      expired=true;await page.reload();await page.locator('.taobao-export-task-chip').click();
      await page.getByText('任务已过期，请重新导出',{exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'下载压缩包',exact:true}).count(),0);
      await page.getByRole('button',{name:'移除导出任务',exact:true}).click();
      const gift=page.locator('.product-spu-card').filter({hasText:'喜悦半斤礼盒'});
      await gift.getByRole('button',{name:'更多操作'}).click();
      await page.getByRole('menuitem',{name:'导出淘宝详情页',exact:true}).click();
      const giftDialog=page.getByRole('dialog',{name:'导出淘宝资料',exact:true});
      await giftDialog.waitFor();assert.equal(await giftDialog.locator('input[type=file]').count(),1);
      await giftDialog.getByRole('button',{name:'取消',exact:true}).click();
      await page.keyboard.press('Escape');
      await page.getByRole('button',{name:'批量导出泡袋',exact:true}).click();
      const batchDialog=page.getByRole('dialog',{name:'批量导出泡袋',exact:true});
      assert.equal(await batchDialog.getByRole('checkbox').count(),3);
      await batchDialog.getByText('全选',{exact:true}).click();
      await batchDialog.getByText('已选 2/20 款 · 8 张原图 · 1 个 ZIP',{exact:true}).waitFor();
      const squares=await batchDialog.getByRole('checkbox').evaluateAll(nodes=>nodes.map(n=>({w:n.getBoundingClientRect().width,h:n.getBoundingClientRect().height})));
      assert.ok(squares.every(s=>Math.abs(s.w-s.h)<1));
      await page.screenshot({path:path.join(output,`batch-${width}.png`)});
      await batchDialog.getByRole('button',{name:'开始导出',exact:true}).click();
      await batchDialog.waitFor({state:'hidden'});
      assert.equal(calls.some(c=>c[1].includes('taobao-detail-export')),false);
      assert.deepEqual(errors,[]);
      await context.close();
      console.log(`PASS ${width}: preview, manual download, restore/expiry, giftbox entry unchanged`);
    }
  } finally {await browser.close();}
  console.log(`Screenshots: ${output}`);
})().catch(error=>{console.error(error);process.exitCode=1;});
