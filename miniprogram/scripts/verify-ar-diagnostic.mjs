import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { build } from 'esbuild';
import { parse, compileTemplate } from '@vue/compiler-sfc';

const require = createRequire('C:/Users/chuji/Downloads/glb-preview/package.json');
const { chromium } = require('playwright');
const root = new URL('../', import.meta.url), out = new URL('../.tmp/ar-device-validation/', import.meta.url);
await mkdir(out, { recursive: true });
const pageFile = new URL('src/package-model/ar/diagnostic.vue', root);
const descriptor = parse(await readFile(pageFile, 'utf8')).descriptor;
const template = descriptor.template.content.replace(/<!-- #ifndef MP-WEIXIN -->[\s\S]*?<!-- #endif -->/g, '')
  .replace(/<(\/?)view(?=[\s>])/g, '<$1div')
  .replace(/<(\/?)text(?=[\s>])/g, '<$1span').replace(/<image\b/g, '<img').replace(/@tap=/g, '@click=');
const compiled = compileTemplate({ source: template, id: 'diagnostic', compilerOptions: { isCustomElement: tag => tag === 'sj-three-scene' } });
assert.deepEqual(compiled.errors, []);
const ui = await build({ stdin: { contents: `
import {createApp} from 'vue';import Diagnostic from 'diagnostic:page';
window.calls=[];window.wx={getDeviceInfo:()=>({brand:'Xiaomi',model:'Long device name for responsive diagnostic layout',system:'Android 15',platform:'android'}),getAppBaseInfo:()=>({version:'8.0.test',SDKVersion:'3.6.5'}),isVKSupport:v=>v==='v1',createVKSession(){throw new Error('UI must not create session');},hideShareMenu(){},requirePrivacyAuthorize(){calls.push('privacy');}};
window.uni={getWindowInfo:()=>({windowWidth:innerWidth,windowHeight:innerHeight,pixelRatio:2,statusBarHeight:44}),showModal:o=>{calls.push('confirmation');o.success({cancel:true});},showToast(){},setClipboardData:o=>o.fail({}),navigateBack(){},switchTab(){},redirectTo(){}};
window.getCurrentPages=()=>[];window.vm=createApp(Diagnostic).mount('#root');Diagnostic.onLoad.call(vm,{id:'13',force:'1'});Diagnostic.onShow.call(vm);window.ready=true;
`, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife', platform: 'browser', define: { 'import.meta.env': '{}' }, plugins: [{ name: 'diagnostic-page', setup(b) {
  b.onResolve({ filter: /^diagnostic:page$/ }, a => ({ path: a.path, namespace: 'diagnostic' }));
  b.onLoad({ filter: /.*/, namespace: 'diagnostic' }, () => ({ contents: descriptor.script.content.replace('export default', 'const component =') + '\n' + compiled.code + '\nexport default {...component,render};', loader: 'js', resolveDir: dirname(fileURLToPath(pageFile)) }));
  b.onLoad({ filter: /[\\/]utils[\\/]model-resource\.js$/ }, () => ({ contents: 'export const acquireModelScene=()=>()=>{};', loader: 'js' }));
} }] });
const engine = await build({ stdin: { contents: `export {createArProbeScene} from './src/package-model/three/ar-probe.js';export {PerspectiveCamera,Matrix4} from 'three';`, resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', platform: 'browser' });
const probeHtml = `<!doctype html><meta charset="utf-8"><style>body{margin:0}canvas{display:block}</style><canvas></canvas><script type="module">
import {createArProbeScene,PerspectiveCamera,Matrix4} from '/probe.js';
window.boot=async({force=false,support=true,actual='v2',sdk='3.6.5',fault=false,mutateImport=false}={})=>{
 window.runtime?.dispose();window.release?.();const old=document.querySelector('canvas'),canvas=document.createElement('canvas');canvas.style.width='390px';canvas.style.height='760px';old.replaceWith(canvas);
 const gl=canvas.getContext('webgl2',{antialias:true,preserveDrawingBuffer:true});window.clock=0;window.creations=0;window.stops=0;window.destroys=0;window.cameraFrames=true;window.hitEnabled=true;window.timestamp=1;
 const camera=new PerspectiveCamera(55,390/760,.01,100);camera.position.set(0,.4,.6);camera.lookAt(0,0,0);camera.updateMatrixWorld();
 const textures=[];const texture=bytes=>{const t=gl.createTexture();textures.push(t);gl.bindTexture(gl.TEXTURE_2D,t);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(bytes));return t;};
 const yTexture=texture([166,0,0,255]),uvTexture=texture([128,0,0,128]);
 const nativeTarget=gl.createTexture(),nativeFb=gl.createFramebuffer();gl.bindTexture(gl.TEXTURE_2D,nativeTarget);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,512,512,0,gl.RGBA,gl.UNSIGNED_BYTE,null);gl.bindFramebuffer(gl.FRAMEBUFFER,nativeFb);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,nativeTarget,0);gl.bindFramebuffer(gl.FRAMEBUFFER,null);
 const clear=gl.clear.bind(gl);gl.clear=mask=>{clear(mask);if(fault)gl.drawArrays(gl.TRIANGLE_STRIP,0,4);};
 window.release=()=>{textures.forEach(t=>gl.deleteTexture(t));gl.deleteTexture(nativeTarget);gl.deleteFramebuffer(nativeFb);gl.getExtension('WEBGL_lose_context')?.loseContext();};
 const session={version:actual,start:cb=>cb(),on(){},off(){},stop(){stops++;},destroy(){destroys++;},getVKFrame:()=>cameraFrames?({timestamp:timestamp++,camera:{viewMatrix:camera.matrixWorldInverse.toArray(),getProjectionMatrix:()=>camera.projectionMatrix.toArray()},getCameraTexture:()=>{if(mutateImport){gl.bindFramebuffer(gl.FRAMEBUFFER,nativeFb);gl.viewport(3,3,8,8);gl.enable(gl.SCISSOR_TEST);gl.scissor(0,0,8,8);}return {yTexture,uvTexture};},getDisplayTransform:()=>[1,0,0,0,1,0,0,0,1]}):null,hitTest:()=>hitEnabled?[{transform:new Matrix4().toArray()}]:[]};
 const api={isVKSupport:()=>support,createVKSession:config=>{creations++;window.config=config;return session;},getAppBaseInfo:()=>({SDKVersion:sdk})};
 window.runtime=await createArProbeScene({canvas,context:gl,api,width:780,height:1520,probeForce:force}, {now:()=>clock});runtime.render(0);
 const sdkStateRestored=!mutateImport||(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)===nativeFb&&gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)===nativeFb&&gl.getParameter(gl.VIEWPORT)[2]===8&&gl.isEnabled(gl.SCISSOR_TEST));
 const pixels=new Uint8Array(780*1520*4);gl.bindFramebuffer(gl.READ_FRAMEBUFFER,null);gl.readPixels(0,0,780,1520,gl.RGBA,gl.UNSIGNED_BYTE,pixels);let ringPixels=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i+1]>220&&pixels[i]<100)ringPixels++;
 return {state:runtime.getState(),ready:runtime.ready,render:runtime.renderingDiagnostics,corner:[...pixels.slice(0,4)],ringPixels,creations,forceOption:config.track.plane.force===true,sdkStateRestored};
};window.ready=true;
</script>`;
const server = createServer(async (request, response) => {
  if (request.url.startsWith('/static/')) {
    try { response.setHeader('Content-Type', 'image/png'); response.end(await readFile(new URL('src' + request.url, root))); }
    catch { response.statusCode = 404; response.end(); } return;
  }
  const script = request.url === '/ui.js' ? ui.outputFiles[0].contents : request.url === '/probe.js' ? engine.outputFiles[0].contents : null;
  response.setHeader('Content-Type', script ? 'text/javascript' : 'text/html');
  response.end(script || (request.url === '/probe' ? probeHtml : `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;font-family:'Microsoft YaHei',Arial,sans-serif;letter-spacing:0}button{font-family:inherit;cursor:pointer;border:0}img{display:block}${descriptor.styles[0].content}</style><div id="root"></div><script src="/ui.js"></script>`));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
const report = { scope: 'DOM/real WebGL2 with synthetic VK frames; NOT physical phone/camera/scale acceptance', layouts: [], gpu: {} };
try {
  browser = await chromium.launch({ headless: true, executablePath: 'C:/Users/chuji/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe', args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const [width, height] of [[320, 740], [390, 844], [1024, 768]]) {
    await page.setViewportSize({ width, height }); await page.goto(base); await page.waitForFunction(() => window.ready);
    assert.equal(await page.evaluate(() => vm.device.v2), 'unsupported');
    assert.equal(await page.getByRole('button', { name: '标准 V2 测试' }).isDisabled(), true);
    await page.getByRole('button', { name: '兼容测试（实验）' }).click();
    assert.deepEqual(await page.evaluate(() => calls), ['confirmation']);
    await page.getByRole('button', { name: '复制检测报告' }).click();
    await page.waitForFunction(() => vm.reportVisible);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    const badButtons = await page.locator('button').evaluateAll(nodes => nodes.filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.textContent));
    assert.deepEqual(badButtons, []);
    await page.screenshot({ path: fileURLToPath(new URL(`diagnostic-${width}.png`, out)), fullPage: true });
    report.layouts.push({ width, height, noHorizontalOverflow: true, forceCancelledWithoutCamera: true, copyFailureSelectableReport: true });
  }
  await page.setViewportSize({ width: 390, height: 760 }); await page.goto(base + '/probe'); await page.waitForFunction(() => window.ready);
  const normal = await page.evaluate(() => boot());
  assert.equal(normal.ready, true); assert.equal(normal.state.phase, 'plane-found'); assert.equal(normal.state.actualVersion, 'v2');
  assert.ok(normal.ringPixels > 100); assert.ok(normal.corner.slice(0, 3).every(v => Math.abs(v - 166) <= 3)); assert.equal(normal.forceOption, false);
  await page.screenshot({ path: fileURLToPath(new URL('probe-webgl.png', out)) });
  const force = await page.evaluate(() => boot({ force: true, support: false }));
  assert.equal(force.forceOption, true); assert.equal(force.state.forced, true); assert.equal(force.state.phase, 'plane-found');
  const mutatedImport = await page.evaluate(() => boot({ mutateImport: true }));
  assert.ok(mutatedImport.ringPixels > 100, 'the reticle must draw onscreen even when the SDK import changes framebuffer/viewport/scissor');
  assert.equal(mutatedImport.sdkStateRestored, true);
  const blocked = await page.evaluate(async () => { try { await boot({ force: true, support: false, sdk: '3.6.4' }); return null; } catch(e) { return {code:e.code,creations}; } });
  assert.deepEqual(blocked, { code: 'AR_UNSUPPORTED', creations: 0 });
  const mismatch = await page.evaluate(async () => { try { await boot({ force: true, support: false, actual: 'v1' }); return null; } catch(e) { return {code:e.code,stops,destroys}; } });
  assert.deepEqual(mismatch, { code: 'AR_VERSION_MISMATCH', stops: 1, destroys: 1 });
  const fault = await page.evaluate(async () => { try { await boot({ fault: true }); return null; } catch(e) { runtime?.dispose(); return {code:e.code,phase:e.phase,glError:e.glError}; } });
  assert.deepEqual(fault, { code: 'AR_GL_ERROR', phase: 'probe-camera-clear', glError: 1282 });
  await page.evaluate(() => { runtime?.dispose(); release?.(); });
  assert.deepEqual(errors, []);
  report.gpu = { normal, force, mutatedImport, blocked, mismatch, fault }; report.result = 'passed';
  await writeFile(new URL('report.json', out), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ result: report.result, layouts: report.layouts.length, ringPixels: normal.ringPixels, phase: normal.state.phase, report: fileURLToPath(new URL('report.json', out)) }, null, 2));
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
