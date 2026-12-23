import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';

// Explicit maintenance command; normal builds validate the checked-in asset, not GPU-bake it.
const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const require = createRequire(option('--playwright-package') || new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const profile = JSON.parse(await readFile(new URL('../src/config/model-render-profile.json', import.meta.url)));
assert.equal(profile.engine.version, '0.186.1');
assert.equal(profile.settings.environment.sigma, .04);
const studio = args.includes('--studio');
const type = studio ? 'RoomEnvironment' : profile.settings.environment.type;
const stem = studio ? 'studio-map' : 'room-environment';
const size = studio ? 128 : 256;
const entry = `import * as THREE from 'three';import {createStudioEnvironment} from './src/package-model/three/studio-environment.js';
window.bake=()=>{if(THREE.REVISION!=='186')throw Error('Unexpected Three revision');
 const renderer=new THREE.WebGLRenderer({canvas:document.querySelector('canvas'),antialias:true});
 const room=createStudioEnvironment(${JSON.stringify(type)}),generator=new THREE.PMREMGenerator(renderer);
 const target=generator.fromScene(room,.04,.1,100,{size:${size}}),{width,height}=target;
 const pixels=new Uint16Array(width*height*4);renderer.readRenderTargetPixels(target,0,0,width,height,pixels);
 if(renderer.getContext().getError()!==0||!pixels.some(x=>x>0))throw Error('Environment GPU bake failed');
 const bytes=new Uint8Array(pixels.byteLength),view=new DataView(bytes.buffer);
 pixels.forEach((value,index)=>view.setUint16(index*2,value,true));
 let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
 const result={width,height,base64:btoa(text)};target.dispose();generator.dispose();room.dispose();renderer.dispose();return result;};`;
const built = await build({ stdin: { contents: entry, resolveDir: root }, bundle: true, write: false, format: 'iife', platform: 'browser' });
const server = createServer((request, response) => {
  response.setHeader('Content-Type', request.url === '/bundle.js' ? 'text/javascript' : 'text/html');
  response.end(request.url === '/bundle.js' ? built.outputFiles[0].contents : '<canvas></canvas><script src="/bundle.js"></script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: option('--chromium'),
    args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.waitForFunction(() => window.bake);
  const result = await page.evaluate(() => window.bake());
  assert.equal(result.width, 3 * size); assert.equal(result.height, 4 * size);
  const raw = Buffer.from(result.base64, 'base64'), compressed = deflateSync(raw, { level: 9 });
  const metadata = { version: 1, three: profile.engine.version, environment: type, sigma: .04,
    size, width: result.width, height: result.height, rawBytes: raw.length, compressedBytes: compressed.length,
    sha256: createHash('sha256').update(raw).digest('hex') };
  if (studio) {
    metadata.compressedSha256 = createHash('sha256').update(compressed).digest('hex');
    console.log('Publish before release: model_environments/' + metadata.compressedSha256 + '.bin');
  }
  const output = studio ? './studio-map.bin' : '../src/package-model/wxcomponents/three-scene/' + stem + '.bin';
  await writeFile(new URL(output, import.meta.url), compressed);
  await writeFile(new URL('../src/package-model/three/' + stem + '.json', import.meta.url), JSON.stringify(metadata, null, 2) + '\n');
  console.log(metadata);
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
