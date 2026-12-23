// Default is fully offline. --live uses only the read-only employee account.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { openOffline } from './design-offline.mjs';
import { checkWxEngine } from './design-wx-check.mjs';

const live = process.argv.includes('--live');
const base = 'https://ai.513sjbz.com/design-test/';
const sample = live ? null : await openOffline();
const files = new Map();
const fs = {
  mkdirSync() {},
  writeFileSync(path, data) { files.set(path, Buffer.from(data)); },
  rmdirSync(root) { for (const key of files.keys()) if (key.startsWith(root + '/')) files.delete(key); },
};
const binary = buf => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const orderId = 'fixture123';
const number = 'DS202612205DA4F427E5';
const nativeNumber = 'DS2026122194DD60A23B';
const renewed = new Set();
const downloads = new Set();
function fixture(versionId) {
  const m = structuredClone(sample.manifest);
  m.versionId = versionId;
  m.versionNo = versionId === 'older' ? 1 : 2;
  m.title = versionId === 'older' ? m.title : '版本切换测试';
  delete m.references;
  delete m.shareCover;
  for (const [id,r] of Object.entries(m.resources)) {
    r.url = '/design-test/test/' + id + '?v=' + versionId;
    r.expiresAt = Date.now() + 600000;
  }
  return m;
}

async function transport({ url, method, data, header, redirect }) {
  assert.ok(url.startsWith(base));
  assert.equal(redirect, 'manual');
  if (live) {
    if (method === 'POST') {
      assert.ok(['list','detail','resources'].some(name => url === base + 'api/mini/design/' + name));
    } else {
      assert.ok(method === 'GET' && url.startsWith(base + 'api/design/file/'));
    }
    const res = await fetch(url, { method, redirect:'error', headers:header, body:data ? JSON.stringify(data) : undefined,
      signal: AbortSignal.timeout(30000) });
    if (!res.ok) console.error(method, 'HTTP', res.status);
    if (res.ok && url.endsWith('/resources')) renewed.add(data.versionId);
    return { statusCode:res.status, data:!res.ok ? null : method === 'POST' ? await res.json() : await res.arrayBuffer() };
  }
  if (method === 'GET') {
    const id = new URL(url).pathname.split('/').pop();
    return { statusCode:200, data:binary(await sample.resource(id)) };
  }
  const item = { orderId, orderNo:number, versionId:'latest', thumbnail:fixture('latest').resources.frontFlat };
  const payload = url.endsWith('/list') ? { items:[item], total:1 } :
    { order:item, manifest:fixture(data.versionId ?? 'latest'), history:[{versionId:'latest'},{versionId:'older'}] };
  return { statusCode:200, data:{code:0,data:payload} };
}
globalThis.__DESIGN_TEST_BASE__ = base;
globalThis.wx = {
  env:{USER_DATA_PATH:'/user'}, getFileSystemManager:()=>fs,
  getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),
  getSystemInfoSync:()=>({platform:'devtools', SDKVersion:'3.16.0'}),
  request(options) { transport(options).then(options.success, options.fail); return {}; },
};
const { connectStaff } = await import('../src/api/design-staff.js');
const { designSnapshot, checkPng } = await import('../src/utils/design-snapshot.js');
const client = connectStaff(live ? (await readFile(process.env.SJ_DESIGN_TOKEN_FILE,'utf8')).trim() : 'fixture');
const out = resolve('.tmp',live ? 'design-staff-live' : 'design-staff-mock');
const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve('playwright', { paths: [process.cwd(), process.env.PROOF_STUDIO || (process.env.USERPROFILE + '/Downloads/glb-preview')] }));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args:['--enable-unsafe-swiftshader'] });
async function compareFinishes(page,proof,size,baseline) {
  const decode = url => PNG.sync.read(Buffer.from(url.split(',')[1],'base64')).data;
  const changed = (a,b) => {
    const left = decode(a), right = decode(b);
    let count = 0;
    for (let i=0;i<left.length;i+=4) {
      if ([0,1,2].some(j => Math.abs(left[i+j]-right[i+j]) > 4)) count++;
    }
    return count;
  };
  // Alter only disposable copies inside the harness. Never edit a signed resource.
  for (const feature of ['uv','grain','multiply']) {
    const copy = structuredClone(proof);
    const config = copy.model.config.proof;
    if (feature === 'uv') Object.assign(config.finish,{uvHeightMm:0,uvGlossPct:0});
    if (feature === 'grain') config.finish.grainContrast = 0;
    if (feature === 'multiply') config.plates[config.faces.front].multiply = null;
    await page.reload();
    const other = await checkWxEngine(page,copy,{localFiles:true,capture:true,compare:true,size});
    assert.ok(other.ready && !other.glError && other.remaining === 0);
    const front = changed(baseline.frames.front,other.frames.front);
    const back = changed(baseline.back,other.back);
    console.log('Pixel delta >4:',feature,{front,back});
    assert.ok(front > 50 && (feature === 'multiply' ? back === 0 : back > 50));
  }
}
async function checkList(keyword) {
  const list = await client.list({keyword});
  const row = list.items.find(r=>r.orderNo === keyword);
  assert.ok(row, 'No matching test order');
  if (live) {
    assert.equal(row.status,'published');
    assert.ok(typeof row.color === 'string' && list.designers.includes(row.designer));
    for (const status of ['published','disabled']) {
      const filtered = await client.list({keyword, status, designer:row.designer});
      assert.equal(filtered.total, status === 'published' ? 1 : 0);
    }
  }
  const thumb = row.thumbnail;
  checkPng(await client.download(row.versionId, 'frontFlat', thumb), thumb);
  return row;
}
const signatures = m => Object.fromEntries(Object.entries(m.resources).map(([id,r])=>[id,r.sha256]));
async function testVersion(key, manifest, size) {
  const start = performance.now();
  const bundle = designSnapshot(client,manifest);
  const {proof} = bundle;
  const page = await browser.newPage({viewport: {width:size?.[0] || 640,height:size?.[1] || 900}});
  try {
    assert.equal(proof.title, manifest.title);
    const front = await bundle.flat(0);
    const flatMs = Math.round(performance.now()-start);
    assert.equal(files.size,1);
    const back = await bundle.flat(1);
    assert.equal(files.size,2);
    const begin3d = performance.now();
    const scene = await bundle.scene();
    const resourceMs = Math.round(performance.now()-begin3d);
    if (live) {
      assert.equal(files.size,10);
      assert.deepEqual(scene.config.material_indices,[1,2,3]);
      assert.equal(scene.config.proof.finish.uvHeightMm,.52);
      assert.equal(scene.config.proof.finish.uvGlossPct,20);
      assert.equal(scene.config.proof.plates[manifest.faceToBoard.back].multiply,null);
      for (const id of Object.keys(manifest.resources)) {
        assert.ok([...files.keys()].some(path=>path.includes('/'+id+'.')));
        downloads.add(manifest.versionId+':'+id);
      }
      await writeFile(resolve(out,key+'-front-flat.png'),files.get(front));
      await writeFile(resolve(out,key+'-back-flat.png'),files.get(back));
    }
    proof.model = { ...proof.model, url:scene.path, config:scene.config };
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://127.0.0.1') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType:'text/html',body:'<!doctype html>' });
      const data = files.get(url.pathname);
      return data ? route.fulfill({ contentType:'application/octet-stream',body:data }) : route.abort();
    });
    await page.goto('http://127.0.0.1/');
    const result = await checkWxEngine(page,proof,{localFiles:true,capture:live,size});
    assert.ok(result.ready && !result.glError && result.remaining === 0 && result.plates === 5);
    const views = {...result.frames, back:result.back};
    assert.equal(new Set(Object.values(views)).size,Object.keys(views).length);
    for (const [view,src] of Object.entries(views)) {
      const frame = Buffer.from(src.split(',')[1],'base64');
      const {data} = PNG.sync.read(frame);
      let red = 0;
      for (let i=0;i<data.length;i+=4) if (data[i] > data[i+1] + 40) red++;
      assert.ok(red>10000, key+' '+view+' is blank');
      await writeFile(resolve(out,key+'-'+view+'.png'),frame);
    }
    const fileBytes = [...files.values()].reduce((sum,b)=>sum+b.length,0);
    console.log(key, 'V'+proof.version, result.plates, 'plates', result.ready.lighting.environment,
      { flatMs,resourceMs,readyMs:result.readyMs,fileBytes });
    if (key === 'native') await compareFinishes(page,proof,size,result);
  } finally {
    await page.close();
    bundle.dispose();
    assert.equal(files.size,0);
  }
}
try {
  await mkdir(out, {recursive:true});
  const item = await checkList(number);
  const query = {orderId:item.orderId};
  const current = await client.detail(query);
  const previous = current.history.find(v=>v.versionId !== current.manifest.versionId);
  assert.ok(previous, 'Missing test history');
  const history = await client.detail({...query,versionId:previous.versionId});
  assert.notEqual(current.manifest.versionId, history.manifest.versionId);
  if (live) {
    const diff = Object.keys(current.manifest.resources).filter(k=>
      current.manifest.resources[k].sha256 !== history.manifest.resources[k].sha256);
    assert.deepEqual(diff.sort(),['backArt','backFlat','frontArt','frontFlat','frontMask']);
    assert.equal(current.manifest.title,'山岚茶礼');
    assert.equal(history.manifest.title,'云岫茶礼');
    console.log('Distinct V2 / V1 resources:',diff);
  }
  await testVersion('current',current.manifest);
  await testVersion('history',history.manifest);
  const again = await client.detail(query);
  assert.equal(again.manifest.versionId,current.manifest.versionId);
  assert.deepEqual(signatures(again.manifest),signatures(current.manifest));
  if (live) {
    const native = await checkList(nativeNumber);
    const {manifest} = await client.detail({orderId:native.orderId});
    assert.equal(manifest.title,'松韵茶礼');
    assert.deepEqual(manifest.finish.autoOpacityPct,[30]);
    assert.equal(manifest.finish.manualGrainPct,55);
    const ids = new Set();
    for (const page of [1,2]) {
      const list = await client.list({keyword:'SJ1045',designer:item.designer,pageSize:1,page,status:'published'});
      assert.equal(list.items.length,1);
      ids.add(list.items[0].orderId);
    }
    assert.deepEqual(ids,new Set([item.orderId,native.orderId]));
    console.log('List filters, pagination and current version restored on re-read OK');
    // Only simulate the local expiry threshold; renewal and GET both use the test site.
    for (const m of [again.manifest,history.manifest,manifest]) {
      const r = m.resources.frontFlat;
      checkPng(await client.download(m.versionId,'frontFlat',{...r,expiresAt:1}),r);
    }
    assert.equal(renewed.size,3);
    await testVersion('native',manifest,[780,1250]);
    await testVersion('native-wide',manifest,[1360,830]);
    assert.equal(downloads.size,30);
    console.log('Verified', downloads.size, 'distinct version resources;', renewed.size, 'same-version renewals');
  }
} finally {
  client.close();
  await browser.close();
}
