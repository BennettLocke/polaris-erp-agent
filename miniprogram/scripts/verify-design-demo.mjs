import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { startPreview } from './design-preview.mjs';
import { checkWxEngine } from './design-wx-check.mjs';
import { sampleProof } from '../src/api/design-demo.js';

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve('playwright', { paths: [process.cwd(), process.env.PROOF_STUDIO || (process.env.USERPROFILE + '/Downloads/glb-preview')] }));
const out = fileURLToPath(new URL('../.tmp/design-demo/', import.meta.url));
await mkdir(out, { recursive: true });
const server = await startPreview(0);
const url = 'http://127.0.0.1:' + server.address().port;
// Read an optional local SJBZ4 test export in memory only. It must match the
// validated 3-box template, and must never be exposed on the HTTP server.
async function illustratorPlates(folder) {
  const raw = await readFile(resolve(folder, 'proof.txt'), 'utf8');
  const [format,,color,strength,gloss,height,levels,template,layout] = raw.trim().split('|');
  assert.equal(format, 'SJBZ4');
  assert.equal(color, '#F94D00');
  assert.equal(layout, 'shared');
  assert.equal(height, '52');
  assert.equal(gloss, '20');
  assert.equal(template, '67f94411a2746a1ed544b1ffc6516924f1ddc7a722267141299193883d6a57ad');
  const images = new Map();
  for (const [id,name] of [['front','mist1'],['back','three-back'],['inner1','inner1']]) {
    const read = async suffix => PNG.sync.read(await readFile(resolve(folder, id + '-' + suffix + '.png')));
    const ink = await read('art'), uv = await read('uv'), grain = await read('grain');
    const { width, height } = ink;
    const mask = new PNG({width,height}), tint = new PNG({width,height});
    tint.data.fill(255);
    let printed = 0;
    for (let i=0;i<ink.data.length;i+=4) {
      const x=(i/4%width+.5)*280/width, y=(Math.floor(i/4/width)+.5)*205/height;
      if (id==='front' && (x<6.8 || x>273.2 || y>198.2)) continue;
      mask.data[i]=Math.round(grain.data[i+3]*Number(strength)/100);
      mask.data[i+1]=mask.data[i+2]=uv.data[i+3];
      mask.data[i+3]=255;
      if (ink.data[i+3]) printed++;
    }
    if (id!=='back') assert.ok(printed>100);
    for (const level of levels.split(',')) {
      assert.match(level,/^\d{1,5}$/);
      const layer = await read('auto-' + level);
      assert.equal(layer.data.length,ink.data.length);
      for(let i=0;i<ink.data.length;i+=4) {
        const alpha = layer.data[i+3]/255*Number(level)/10000;
        for(let c=0;c<3;c++) tint.data[i+c]=Math.round(tint.data[i+c]*(1-alpha+alpha*layer.data[i+c]/255));
      }
    }
    for (const [suffix,png] of [['',ink],['-mask',mask],['-multiply',tint]]) {
      images.set(name+suffix+'.png',PNG.sync.write(png));
    }
  }
  return images;
}
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true });
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...points) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: points.map(([x, y], id) => ({ id, x, y })),
  });
  const paper = () => page.locator('.print').evaluate(el => {
    const m = new DOMMatrix(getComputedStyle(el).transform);
    return { scale: m.a, x: m.e, y: m.f };
  });
  async function pinch() {
    const { width, height } = page.viewportSize();
    const x = width / 2, y = height / 2;
    await touch('touchStart', [x-60,y], [x+60,y]);
    await touch('touchMove', [x-90,y], [x+90,y]);
    await touch('touchEnd');
    await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.print')).transform).a > 1.4);
    assert.equal((await paper()).scale, 1.5);
  }
  page.on('pageerror', e => console.log(e.stack));
  const jsErrors = [];
  const dependencies = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/^\/(models\/|environment(?:$|-)|box-scene-|static\/proof\/.+\.png$)/.test(path)) dependencies.push(path);
  });
  const show3D = () => page.getByText('3D 预览', { exact: true }).click();
  async function checkFirstView(key) {
    await page.waitForFunction(() => document.querySelector('.print')?.naturalWidth > 0);
    assert.deepEqual(await page.locator('.mode').allTextContents(), ['设计稿','3D 预览']);
    assert.equal(await page.locator('.mode.chosen').innerText(), '设计稿');
    assert.equal(await page.locator('.choice.selected').innerText(), '正面');
    if (key) await shot(key + '-first');
    await page.locator('.choice').nth(1).click();
    assert.equal(await page.locator('.zoom, .value').count(), 0);
    await pinch();
    if (key === 'cloud') {
      await touch('touchStart', [200,320]);
      await touch('touchMove', [126,330]);
      await touch('touchEnd');
      assert.ok((await paper()).x < -50);
      assert.equal(await page.locator('.choice.selected').innerText(), '背面');
      await page.touchscreen.tap(160,320);
      await page.touchscreen.tap(162,322);
      assert.deepEqual(await paper(), { scale:1, x:0, y:0 });
      await touch('touchStart', [110,320]);
      await touch('touchMove', [230,320]);
      await touch('touchEnd');
      assert.equal(await page.locator('.choice.selected').innerText(), '正面');
      await page.locator('.choice').nth(1).click();
      await pinch();
    }
    assert.equal(await page.locator('canvas').count(),0);
    assert.deepEqual(dependencies, [], 'Viewing the flat boards should not load 3D resources');
  }
  page.on('console', m => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource:')) jsErrors.push(m.text()); });
  const shot = name => page.screenshot({ path: out + name + '.png', timeout: 30000 });
  const pixels = () => page.evaluate(() => {
    const canvas = document.querySelector('canvas'), gl = canvas.getContext('webgl2');
    const { width:w, height:h } = canvas;
    const rgba = new Uint8Array(w*h*4);
    gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    let count=0,gold=0,left=w,top=h,right=0,bottom=0;
    for (let i=0; i<w*h; i++) {
      if (Math.abs(rgba[i*4] - rgba[0]) < 18 && Math.abs(rgba[i*4+1] - rgba[1]) < 18) continue;
      const x=i%w,y=Math.floor(i/w);
      left=Math.min(left,x); right=Math.max(right,x);
      top=Math.min(top,y); bottom=Math.max(bottom,y);
      if (rgba[4*i]>165 && rgba[4*i+1]>140 && rgba[4*i+2]<rgba[4*i]-25) gold++;
      count++;
    }
    return { w,h,left,right,top,bottom,count,gold };
  });
  const ready = async () => {
    await page.waitForFunction(() => window.scene || document.body.innerText.includes('暂不可用'), null, {timeout:40000});
    assert.ok(await page.evaluate(() => !!window.scene), await page.locator('body').innerText());
  };
  await page.goto(url);
  await page.locator('.order').first().waitFor();
  await shot('orders');
  await page.locator('.order .preview').first().click();
  await page.getByRole('button', { name:'返回设计单管理' }).click();
  await page.locator('.order').first().waitFor();
  await page.locator('.manage').first().click();
  await page.getByText('发布 V2').click();
  await page.getByText('当前版本 V2').waitFor();
  await page.getByText('恢复 V1').click();
  await page.getByText('当前版本 V1').waitFor();
  await page.locator('.sheet .clear').click();
  await page.locator('.keyword').fill('云涧');
  assert.equal(await page.locator('.order').count(), 1);
  await page.locator('.order .primary').click();
  await page.locator('.print').waitFor();
  assert.equal(await page.locator('.proof-back, .order, [open-type="share"]').count(),0);
  assert.deepEqual(Array.from(new URL(page.url()).searchParams.keys()), ['s']);
  for (const key of ['cloud','rock','mist']) {
    if (key !== 'cloud') {
      dependencies.length = 0;
      await page.setViewportSize(key === 'rock' ? { width: 1160, height: 760 } : { width: 320, height: 640 });
      await page.goto(url + '/pages/design/preview?sample=' + key + '&v=1');
    }
    await checkFirstView(key);
    await show3D();
    await ready();
    const firstLoad = dependencies.slice();
    assert.equal(firstLoad.filter(p => p.startsWith('/models/')).length, 1);
    assert.ok(firstLoad.some(p => p.startsWith('/box-scene-')));
    assert.ok(firstLoad.includes('/environment'));
    await shot(key);
    const closed = await pixels();
    console.log(key, closed);
    assert.ok(closed.count > 4000 && closed.gold > 20 && closed.left>0 && closed.top>0 && closed.right<closed.w-1 && closed.bottom<closed.h-1);
    await page.locator('.main').click();
    await page.waitForFunction(() => window.scene.getState().openness === 1, null, { timeout: 30000 });
    await shot(key + '-open');
    const opened = await pixels();
    console.log('open', opened);
    assert.ok(opened.count > 4000 && opened.count !== closed.count && opened.left>0 && opened.top>0);
    const before = await page.evaluate(() => window.scene.getState().yaw);
    await page.mouse.move(135,270);
    await page.mouse.down();
    await page.mouse.move(219,285,{steps:5});
    await page.mouse.up();
    await page.waitForFunction(yaw => Math.abs(window.scene.getState().yaw - yaw) > .01, before);
    await page.mouse.wheel(0,-240);
    await page.waitForFunction(() => window.scene.getState().zoom>1.01);
    await page.getByText('重置视角').click();
    await page.waitForFunction(() => Math.abs(window.scene.getState().zoom-1)<.001);
    await page.getByText('设计稿', { exact:true }).click();
    assert.equal(await page.locator('.choice.selected').innerText(), '背面');
    assert.equal((await paper()).scale, 1.5);
    assert.equal(await page.locator('.choice').count(), {cloud:5,rock:2,mist:3}[key]);
    await page.locator('.choice').last().click();
    await pinch();
    await page.waitForFunction(() => document.querySelector('.print')?.naturalWidth > 0);
    await shot(key + '-flat');
    await show3D();
    await page.locator('canvas').waitFor({state:'visible'});
    assert.deepEqual(dependencies, firstLoad);
    assert.equal(await page.evaluate(() => scene.getState().openness),1);
    const presets = page.locator('.preset');
    assert.deepEqual(await presets.allTextContents(), ['正面','背面','左前','右前','俯视','内部']);
    const icons = await page.locator('.cube').evaluateAll(els => els.map(el => el.naturalWidth));
    assert.ok(icons.length === 6 && icons.every(Boolean));
    for (const [i, pitch, openness] of [[0,62,0],[1,-70,0],[2,37,0],[3,37,0],[4,88,0],[5,57,1]]) {
      await presets.nth(i).click();
      await page.waitForFunction(([pitch, openness, i]) => {
        const state = scene.getState();
        return Math.abs(state.pitch * 180 / Math.PI - pitch) < .01 && state.openness === openness
          && Math.abs(Math.sin(state.yaw - [0,0,-36,36,0,-8][i] * Math.PI / 180)) < .0001;
      }, [pitch,openness,i]);
      assert.ok(await presets.nth(i).evaluate(el => el.classList.contains('current')));
      await shot(key + '-pose-' + i);
      const box = await pixels();
      assert.ok(box.count > 3000 && box.left>0 && box.top>0 && box.right<box.w-1 && box.bottom<box.h-1, key + ' ' + i + ' ' + JSON.stringify(box));
    }
    await presets.nth(3).click();
    await page.mouse.move(135,250);
    await page.mouse.down();
    await page.mouse.move(210,260,{steps:4});
    await page.mouse.up();
    await page.waitForFunction(() => !scene.getState().preset);
    assert.equal(await page.evaluate(() => scene.getState().openness), 1);
    await page.getByText('重置视角').click();
    assert.deepEqual(dependencies, firstLoad);
    if (key === 'rock') {
      await page.setViewportSize({width:760,height:360});
      await page.waitForFunction(() => document.querySelector('canvas').width === 760);
      await shot('landscape');
      const resized = await pixels();
      assert.ok(resized.count>2000 && resized.top>0 && resized.bottom<resized.h-1);
    }
  }
  await page.goto(url + '/pages/design/preview?s=invalid');
  await page.getByText('这份分享已失效').waitFor();
  assert.equal(await page.locator('canvas').count(),0);
  assert.equal(await page.locator('.proof-back, .order, .print').count(),0);
  await shot('expired-share');
  await page.getByText('关闭预览').click();
  await page.waitForURL('about:blank');
  await page.goto(url + '/pages/design/preview?s=&sample=cloud&v=1');
  await page.getByText('这份分享已失效').waitFor();
  // Execute the actual minified wx bundle against a WebGL2 canvas with local
  // sandbox file and pointer adapters. This is not a WeChat device test.
  const result = await checkWxEngine(page, sampleProof('cloud',1));
  console.log('MP bundle',result);
  assert.ok(result.ready && result.state.zoom>1 && result.state.pan?.length===3 && result.plates===14 && result.remaining===0);
  await page.route('**/models/15', route => route.abort());
  dependencies.length = 0;
  await page.goto(url + '/pages/design/preview?sample=rock&v=2');
  await checkFirstView();
  await show3D();
  await page.getByText('查看设计稿').click();
  await page.waitForFunction(() => document.querySelector('.print')?.naturalWidth > 0);
  assert.equal(await page.locator('.choice').count(),2);
  if (process.argv[2]) {
    const images = await illustratorPlates(resolve(process.argv[2]));
    const requests = new Set();
    await page.route('**/static/proof/*.png', route => {
      const key = route.request().url().split('/').pop();
      requests.add(key);
      return route.fulfill({ contentType: 'image/png', body: images.get(key) });
    });
    await page.setViewportSize({width:600,height:820});
    await page.goto(url + '/pages/design/preview?sample=mist&v=1');
    await show3D();
    await ready();
    const printed = await pixels();
    assert.equal(requests.size,8);
    assert.ok(printed.count > 50000);
    await page.evaluate(() => { scene.setOpenness(1); scene.render(performance.now()); });
    const open = await pixels();
    assert.ok(open.count>50000 && open.count!==printed.count);
    console.log('SJBZ4: plates', requests.size, 'closed/open pixels', printed.count, open.count);
  }
  assert.deepEqual(jsErrors, []);
} finally { await browser.close(); server.close(); }
