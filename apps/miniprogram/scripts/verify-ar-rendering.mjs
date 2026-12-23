import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { normalizeProductModel } from '../src/utils/product-model.js';
import { fileURLToPath } from 'node:url';

const require = createRequire('C:/Users/chuji/Downloads/glb-preview/package.json');
const { chromium } = require('playwright');
const out = new URL('../.tmp/ar-validation/', import.meta.url);
await mkdir(out, { recursive: true });
const profile = JSON.parse(await readFile(new URL('../src/config/model-render-profile.json', import.meta.url)));
const products = [];
for (const id of [13, 652, 742]) {
  const response = await fetch('https://ai.513sjbz.com/api/mini/goods/detail', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }), signal: AbortSignal.timeout(60000),
  });
  assert.equal(response.status, 200);
  const raw = (await response.json()).data?.goods, model = normalizeProductModel(raw);
  assert.ok(model, `product ${id} must have a valid currently bound model`);
  const old = new URL(`../.tmp/full-frame-validation/product-${id}.json`, import.meta.url);
  let buffer;
  try {
    const previous = JSON.parse(await readFile(old));
    if (previous.model.url === model.url) buffer = await readFile(new URL(`model-${model.id}.glb`, old));
  } catch { /* A newer binding must be downloaded, not replaced with a stale model. */ }
  if (!buffer) {
    const source = await fetch(model.url, { signal: AbortSignal.timeout(240000) });
    assert.equal(source.status, 200); buffer = Buffer.from(await source.arrayBuffer());
  }
  assert.equal(buffer.readUInt32LE(0), 0x46546c67); assert.equal(buffer.readUInt32LE(8), buffer.length);
  products.push({ id, model, buffer, sha256: createHash('sha256').update(buffer).digest('hex') });
}
const bundle = await build({ stdin: { contents: `export {createArScene} from './src/package-model/three/ar-scene.js'; export {createArBackground} from './src/package-model/three/ar-background.js'; export * as THREE from 'three';`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'esm', platform: 'browser' });
const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0}canvas{display:block}</style><canvas></canvas><script type="module">
import {createArScene, createArBackground, THREE} from '/engine.js';
window.verifyCompositorState = () => {
 const canvas=document.createElement('canvas'),gl=canvas.getContext('webgl2'),vao=gl.createVertexArray(),buffer=gl.createBuffer();
 const textures=[gl.createTexture(),gl.createTexture()],sampler=gl.createSampler();
 gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.activeTexture(gl.TEXTURE0+5);gl.bindTexture(gl.TEXTURE_2D,textures[0]);
 gl.activeTexture(gl.TEXTURE0+6);gl.bindTexture(gl.TEXTURE_2D,textures[1]);gl.bindSampler(6,sampler);
 const snap=()=>[gl.getParameter(gl.VERTEX_ARRAY_BINDING),gl.getParameter(gl.ARRAY_BUFFER_BINDING),gl.getParameter(gl.ACTIVE_TEXTURE),gl.getParameter(gl.TEXTURE_BINDING_2D),gl.getParameter(gl.SAMPLER_BINDING)];
 const before=snap(),compositor=createArBackground(gl);
 if(snap().some((v,i)=>v!==before[i]))throw new Error('Camera initialization damaged native state');
 const make=value=>{const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,2,2,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([...value,...value,...value,...value]));return t;};
 const y=make([166,0,0,255]),uv=make([128,0,0,128]);gl.bindTexture(gl.TEXTURE_2D,textures[1]);
 gl.samplerParameteri(sampler,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);gl.samplerParameteri(sampler,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
 compositor.render({getCameraTexture:()=>({yTexture:y,uvTexture:uv}),getDisplayTransform:()=>[1,0,0,0,1,0,0,0,1]},300,150);
 if(snap().some((v,i)=>v!==before[i])||gl.getError()!==gl.NO_ERROR)throw new Error('Camera draw damaged native state');
 const pixel=new Uint8Array(4);gl.readPixels(150,75,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
 if([...pixel.slice(0,3)].some(v=>Math.abs(v-166)>3))throw new Error('External sampler corrupted camera colors: '+[...pixel]);
 compositor.dispose();for(const t of [...textures,y,uv])gl.deleteTexture(t);gl.deleteSampler(sampler);gl.deleteBuffer(buffer);gl.deleteVertexArray(vao);
 gl.getExtension('WEBGL_lose_context')?.loseContext();return true;
};
window.boot = async ({id,model,version='v2',width=390,height=760,startDelay=0,frames=true,faultPhase='',forceV2=false}) => {
 window.runtime?.dispose(); const old=document.querySelector('canvas'), canvas=document.createElement('canvas'); old.replaceWith(canvas);
 const gl=canvas.getContext('webgl2',{antialias:true,preserveDrawingBuffer:true});
 window.nativeFrameSeen=false;window.defaultTargetReselections=0;
 const originalDrawBuffers=gl.drawBuffers.bind(gl),originalPixelStore=gl.pixelStorei.bind(gl);
 gl.drawBuffers=buffers=>{if(window.nativeFrameSeen&&buffers[0]===gl.BACK)window.defaultTargetReselections++;return originalDrawBuffers(buffers);};
 gl.pixelStorei=(name,value)=>{originalPixelStore(name,value);if(window.nativeFrameSeen&&faultPhase==='camera-clear'&&name===gl.UNPACK_ALIGNMENT){const program=gl.getParameter(gl.CURRENT_PROGRAM);gl.useProgram(null);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);gl.useProgram(program);}};
 const camera=new THREE.PerspectiveCamera(55,width/height,.01,100); camera.position.set(0,.42,.95); camera.lookAt(0,.12,0); camera.updateMatrixWorld();
 const textures=[]; const makeTexture=bytes=>{const t=gl.createTexture();textures.push(t);gl.bindTexture(gl.TEXTURE_2D,t);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(bytes));return t;};
 const yTexture=makeTexture([166,0,0,255]),uvTexture=makeTexture([128,0,0,128]);
 window.clock=0;Date.now=()=>window.clock;window.frameEnabled=frames;window.textureEnabled=true;window.frameTimestamp=null;window.frameError=false;let seq=0; const listeners={};
 const session={state:1,start(done){if(canvas.width!==width||canvas.height!==height)throw new Error('VK session requires measured backing dimensions before start');window.clock+=startDelay;done();},on(name,fn){listeners[name]=fn;},off(name){delete listeners[name];},stop(){this.state=2;},destroy(){textures.forEach(t=>gl.deleteTexture(t));window.sessionDisposed=true;},
 getVKFrame(){if(window.frameError)throw new Error('Synthetic VK frame interruption');window.nativeFrameSeen=true;if(faultPhase==='default-draw-disabled'){gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.drawBuffers([gl.NONE]);}return window.frameEnabled?{timestamp:window.frameTimestamp??++seq,camera:{viewMatrix:camera.matrixWorldInverse.toArray(),getProjectionMatrix:()=>camera.projectionMatrix.toArray()},getDisplayTransform:()=>[1,0,0,0,1,0,0,0,1],getCameraTexture:(_gl,format)=>{if(format!=='yuv')throw new Error('Native YUV format must be explicit');if(faultPhase==='camera-texture-import'){const program=gl.getParameter(gl.CURRENT_PROGRAM);gl.useProgram(null);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);gl.useProgram(program);}return window.textureEnabled?({yTexture,uvTexture}):null;}}:null;},
 hitTest(){return [{transform:new THREE.Matrix4().toArray()}];}};
 window.sessionCreations=0;
 const api={isVKSupport:v=>v===version,getAppBaseInfo:()=>({SDKVersion:'3.6.5'}),createVKSession:opts=>{window.sessionCreations++;window.forceApplied=opts.track.plane.force;return session;}}; window.sessionDisposed=false;
 window.plane=event=>listeners[event]([{id:0,type:0,transform:new THREE.Matrix4().toArray()}]);
 window.states=[];
 window.runtime=await createArScene({api,canvas,context:gl,width,height,displayWidth:width,displayHeight:height,forceV2,
 buffer:await fetch('/model/'+id).then(r=>r.arrayBuffer()),profile:${JSON.stringify(profile)},environmentData:null,
 config:model.config,arConfig:model.arConfig,skuKey:model.defaultSkuKey,openness:0,onState:s=>states.push(s)});
 runtime.render(0); return {state:runtime.getState(),ready:runtime.ready,diagnostics:runtime.renderingDiagnostics};
};
window.step=(time)=>{runtime.render(time);return runtime.getState();};
window.touch=(type,touches,changedTouches)=>runtime.touch({type,touches,changedTouches});
window.pixels=()=>{const c=document.querySelector('canvas'),gl=c.getContext('webgl2'),p=new Uint8Array(c.width*c.height*4);gl.readPixels(0,0,c.width,c.height,gl.RGBA,gl.UNSIGNED_BYTE,p);let count=0,r=0,g=0,b=0;for(let i=0;i<p.length;i+=16){if(Math.abs(p[i]-p[i+1])+Math.abs(p[i+1]-p[i+2])>35){count++;r+=p[i];g+=p[i+1];b+=p[i+2];}}return {count,mean:count?[r/count,g/count,b/count]:[0,0,0],corner:[...p.slice(0,4)]};};
window.ready=true;
</script>`;
const server = createServer((request, response) => {
  const product = products.find(item => request.url === `/model/${item.id}`);
  response.setHeader('Content-Type', product ? 'model/gltf-binary' : request.url === '/engine.js' ? 'text/javascript' : 'text/html');
  response.end(product ? product.buffer : request.url === '/engine.js' ? bundle.outputFiles[0].contents : html);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
const report = { scope: 'Headless Chromium WebGL2 + latest real GLBs + synthetic VK frames. NOT WeChat camera/phone/true-scale acceptance.',
  date: new Date().toISOString(), products: products.map(({ id, model, sha256, buffer }) => ({ id, modelId: model.id, url: model.url, bytes: buffer.length, sha256 })), runs: [] };
try {
  browser = await chromium.launch({ headless: true, executablePath: 'C:/Users/chuji/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe',
    args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 760 } });
  page.setDefaultTimeout(120000);
  const errors = []; page.on('pageerror', error => errors.push(error.message)); page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => window.ready);
  assert.equal(await page.evaluate(() => verifyCompositorState()), true);
  for (const product of process.env.AR_FAULTS_ONLY ? [] : products) {
    const first = await page.evaluate(({ id, model }) => boot({ id, model }), { id: product.id, model: product.model });
    assert.equal(first.ready, true); assert.equal(first.state.phase, 'ready-to-place'); assert.equal(first.diagnostics.vkVersion, 'v2');
    assert.equal(first.state.metric, true);
    assert.equal(first.state.dimensionsMm.length, 3);
    assert.ok(first.state.dimensionsMm.every(value => Number.isFinite(value) && value > 0));
    assert.deepEqual(first.diagnostics.dimensionsMm, first.state.dimensionsMm);
    if (!product.model.arConfig) assert.equal(first.state.scaleSource, 'model');
    const before = await page.evaluate(() => pixels()); assert.equal(before.count, 0, 'camera-only gray frame has no colored model');
    const touch = { identifier: 1, x: 195, y: 380 };
    await page.evaluate(t => { step(50); touch('touchstart', [t], [t]); touch('touchend', [], [t]); step(100); }, touch);
    const placed = await page.evaluate(() => ({ state: runtime.getState(), pixels: pixels() }));
    assert.equal(placed.state.placed, true, JSON.stringify(placed.state)); assert.ok(placed.pixels.count > 200, 'actual model must render nonblank pixels after placement');
    const originalBackground = placed.pixels.corner;
    const colorRuns = [];
    for (const color of product.model.colors) {
      const result = await page.evaluate(color => { runtime.setSku(color.skuKey); step((window.time=(window.time||100)+50)); return pixels(); }, color);
      assert.deepEqual(result.corner, originalBackground, 'model color/exposure must not recolor camera'); colorRuns.push({ color: color.label, ...result });
    }
    if (colorRuns.length > 1) assert.ok(colorRuns.some(item => item.mean.some((channel, i) => Math.abs(channel-colorRuns[0].mean[i]) > 8)), 'real rendered pixels must change for SKU colors');
    await page.evaluate(() => { runtime.command({type:'open'}); for(let i=0;i<35;i++)step((window.time=(window.time||0)+100)); });
    assert.ok((await page.evaluate(() => runtime.getState())).openness > .99);
    assert.deepEqual((await page.evaluate(() => runtime.getState())).dimensionsMm, first.state.dimensionsMm, 'opening must not change the closed-box size baseline');
    const scaled = await page.evaluate(() => {
      const a={identifier:1,x:150,y:380}, b={identifier:2,x:250,y:380}, c={...b,x:300};
      touch('touchstart',[a,b],[a,b]);touch('touchmove',[a,c],[c]);touch('touchend',[],[a,c]);
      const zoom=runtime.getState();runtime.command({type:'scale-reset'});return {zoom,reset:runtime.getState()};
    });
    assert.equal(scaled.zoom.scale, 1.5); assert.equal(scaled.reset.scale, 1);
    assert.deepEqual(scaled.reset.dimensionsMm, first.state.dimensionsMm);
    await page.screenshot({ path: fileURLToPath(new URL(`product-${product.id}.png`, out)) });
    await page.evaluate(() => { runtime.command({type:'re-place'}); step((window.time+=100)); });
    assert.equal((await page.evaluate(() => runtime.getState())).placed, false);
    await page.evaluate(() => runtime.dispose()); assert.equal(await page.evaluate(() => sessionDisposed), true);
    report.runs.push({ productId: product.id, initial: first, placed, scaled, colors: colorRuns });
  }
  const oldVersion = await page.evaluate(async value => {
    try { await boot({...value,version:'v1'}); return null; }
    catch(error) { return {code:error.code,stage:error.stage,sessionCreations}; }
  }, { id: products[0].id, model: products[0].model });
  assert.deepEqual(oldVersion, {code:'AR_UNSUPPORTED',stage:'capability',sessionCreations:0}, 'v1 must not create a session or substitute an effect size');
  const firstProduct = { id: products[0].id, model: products[0].model };
  for (const [width,height] of [[390,760],[1024,700]]) {
    await page.setViewportSize({width,height});
    const test = await page.evaluate(async value => {
      const first = await boot({...value,version:'v1',forceV2:true});
      const t={identifier:1,x:value.width/2,y:value.height/2};
      const tap=()=>{touch('touchstart',[t],[t]);touch('touchend',[],[t]);};
      tap(); const unconfirmed=runtime.getState();
      plane('addAnchors');
      for(let i=1;i<=9;i++) step(window.clock=i*50);
      tap(); step(window.clock=500);
      return {forceApplied,unconfirmed,placed:runtime.getState(),pixels:pixels()};
    }, {...firstProduct,width,height});
    assert.equal(test.forceApplied,true); assert.equal(test.unconfirmed.placed,false);
    assert.equal(test.unconfirmed.metric,false); assert.equal(test.placed.placed,true);
    assert.ok(test.pixels.count>200);
    await page.screenshot({path:fileURLToPath(new URL(`compatible-${width}.png`,out))});
    const lost=await page.evaluate(()=>{plane('removeAnchors');step(window.clock=600);return {state:runtime.getState(),pixels:pixels()};});
    assert.equal(lost.state.placed,false); assert.equal(lost.pixels.count,0);
    const code=await page.evaluate(()=>{try{step(window.clock=21000);}catch(e){return e.code;}});
    assert.equal(code,'AR_PLANE_UNSTABLE');
    (report.compatibility ||= []).push({width,height,...test,lost,code});
  }
  await page.setViewportSize({width:390,height:760});
  await page.evaluate(value => boot(value), firstProduct);
  assert.equal(await page.evaluate(() => defaultTargetReselections), 0, 'first clear must not re-select the default draw buffer after reset');
  const stalePlacement = await page.evaluate(() => {
    frameTimestamp=1;clock=900;step(50);
    const t={identifier:1,x:195,y:380};touch('touchstart',[t],[t]);touch('touchend',[],[t]);
    const stale=runtime.getState();frameTimestamp=null;clock=934;step(100);return {stale,fresh:runtime.getState()};
  });
  assert.equal(stalePlacement.stale.phase, 'lost'); assert.equal(stalePlacement.stale.placed, false);
  assert.equal(stalePlacement.fresh.placed, false, 'fresh frames must not resurrect a stale first placement');
  const vanished = await page.evaluate(() => {
    const t={identifier:1,x:195,y:380};touch('touchstart',[t],[t]);touch('touchend',[],[t]);step(150);
    const before=pixels();textureEnabled=false;clock=1000;step(200);const after=pixels();
    return {before,after,state:runtime.getState()};
  });
  assert.ok(vanished.before.count>200);assert.equal(vanished.after.count,0,'missing camera textures must erase all old model pixels');
  assert.equal(vanished.state.phase,'lost');assert.equal(vanished.state.showModel,false);
  await page.evaluate(() => runtime.dispose());
  const slowStart = await page.evaluate(value => boot({...value,startDelay:9000,frames:false}), firstProduct);
  assert.equal(slowStart.ready,false);
  const deadline = await page.evaluate(() => {clock=10100;try{step(50);return null;}catch(e){return e.code;}});
  assert.equal(deadline,null,'first-frame allowance must start after VK startup, not before it');
  await page.evaluate(() => runtime.dispose());
  await page.evaluate(value => boot(value), firstProduct);
  const interrupted = await page.evaluate(() => { frameError=true;clock=1000;const result=runtime.render(50);return {result,disposed:sessionDisposed,resumes:runtime.render(100)}; });
  assert.deepEqual(interrupted,{result:false,disposed:true,resumes:false});
  const nativeImportError = await page.evaluate(async value => {
    try { await boot({...value,faultPhase:'camera-texture-import'}); return null; }
    catch(error) { const details={code:error.code,glError:error.glError,phase:error.phase,vkVersion:error.vkVersion};runtime?.dispose();return details; }
  }, firstProduct);
  assert.deepEqual(nativeImportError,{code:'AR_GL_ERROR',glError:1282,phase:'camera-texture-import',vkVersion:'v2'});
  const clearCallError = await page.evaluate(async value => {
    try { await boot({...value,faultPhase:'camera-clear'}); return null; }
    catch(error) { const details={code:error.code,glError:error.glError,phase:error.phase,vkVersion:error.vkVersion,glCall:error.glCall,glArguments:error.glArguments};runtime?.dispose();return details; }
  }, firstProduct);
  assert.deepEqual(clearCallError,{code:'AR_GL_ERROR',glError:1282,phase:'camera-clear-reset',vkVersion:'v2',glCall:'pixelStorei',glArguments:'3317,4'});
  await page.evaluate(value => boot({...value,faultPhase:'default-draw-disabled'}), firstProduct);
  const disabledDrawRecovery = await page.evaluate(() => ({pixel:pixels().corner,restores:defaultTargetReselections}));
  assert.ok(disabledDrawRecovery.pixel.slice(0,3).every(value => Math.abs(value-166)<=3), 'a disabled draw buffer must not produce a falsely ready black camera');
  assert.equal(disabledDrawRecovery.restores,1); await page.evaluate(() => runtime.dispose());
  report.regressions={stalePlacement,missingTextureErasesModel:true,slowStartGetsFullFrameAllowance:true,sessionInterruptionDisposes:true,
    nativeGlBindingsRestored:true,nativeImportError,defaultTargetReselections:0,unsupportedV1:oldVersion,clearCallError,disabledDrawRecovery};
  assert.deepEqual(errors, []); report.errors = errors; report.result = 'passed';
  await writeFile(new URL('report.json', out), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ result: report.result, products: report.products, runs: report.runs.length, cameraExposureIsolated: true, v2Only: true, report: fileURLToPath(new URL('report.json', out)) }, null, 2));
} finally {
  await browser?.close(); await new Promise(resolve => server.close(resolve));
}
