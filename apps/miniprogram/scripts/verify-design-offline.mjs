// node scripts/verify-design-offline.mjs [SJ1045-V1 directory] [output directory]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { startPreview } from './design-preview.mjs';
import { openOffline } from './design-offline.mjs';
import { checkWxEngine } from './design-wx-check.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve('playwright', { paths: [process.cwd(), process.env.PROOF_STUDIO || (process.env.USERPROFILE + '/Downloads/glb-preview')] }));
const offline = await openOffline(process.argv[2]);
const { client, manifest: m } = offline;
const out = resolve(process.argv[3] || (process.env.USERPROFILE + '/Documents/Codex/礼盒设计单/小程序联调结果/SJ1045-V1'));
await mkdir(out, { recursive: true });
const results = { versionId: m.versionId, source: m.export.source, references: {}, frames: {} };

async function verifyAssets() {
  for (const id of Object.keys(m.resources)) await offline.resource(id);
  results.verified = Object.keys(m.resources).length;
  assert.equal(results.verified, 14);
  const { width, height, data } = await offline.pixels(m.boards.front.mask);
  const { data: ink } = await offline.pixels(m.boards.front.art);
  const zones = { sun:0, title:0, mountainInk:0, mountainUV:0 };
  let outside = 0;
  for (let i = 0; i < data.length; i += 4) {
    const x = (i/4 % width) * 350 / width;
    const y = Math.floor(i/4 / width) * 223 / height;
    if (x > 160 && x < 190 && y > 45 && y < 70 && data[i+2]) zones.sun++;
    if (x > 100 && x < 250 && y > 70 && y < 130 && data[i+2]) zones.title++;
    if (x > 40 && x < 310 && y > 130 && y < 160) {
      if (ink[i+3]) zones.mountainInk++;
      if (data[i+2]) zones.mountainUV++;
    }
    if (data[i+3]) continue;
    assert.equal(data[i] | data[i+1] | data[i+2] | ink[i+3], 0);
    outside++;
  }
  assert.equal(outside, 452396);
  assert.ok(zones.sun > 100 && zones.title > 1000 && zones.mountainInk > 1000 && !zones.mountainUV);
  const edges = [];
  let prev = false;
  for (let x = 0; x < width; x++) {
    const i = (Math.floor(height / 2) * width + x) * 4;
    const gold = ink[i+3] > 10 && ink[i] > 240 && ink[i+2] < 200;
    if (gold !== prev) edges.push(Number((x * 350 / width).toFixed(2)));
    prev = gold;
  }
  const spans = [...edges.slice(0,2), ...edges.slice(-2)];
  assert.ok([12,30,320,338].every((x,i) => Math.abs(x - spans[i]) < .2));
  results.mask = { outside, spans, zones };
}

function diff(a, b) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let sum = 0, changed = 0, pixels = 0, bad = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (a.data[i] === 237 && b.data[i] === 237 && a.data[i+1] === 240 && b.data[i+1] === 240) continue;
    pixels++;
    let error = 0;
    let max = 0;
    for (let c = i; c < i + 3; c++) {
      const delta = Math.abs(a.data[c] - b.data[c]);
      error += delta;
      max = Math.max(max, delta);
    }
    if (max > 8) bad++;
    sum += error;
    if (error) changed++;
  }
  return { mae: sum / (3 * pixels), pixels, bad, changed };
}

async function compare(page) {
  const info = await page.evaluate(() => {
    window.scene.setActive(false);
    const { gltf, faces, animation } = window.inspectProof;
    const materials = {};
    gltf.scene.traverse(node => {
      for (const mat of [node.material].flat()) {
        const index = gltf.parser.associations.get(mat)?.materials;
        if (index != null) materials[index] = mat.color.getHexString();
      }
    });
    const frames = {};
    for (const [id, { part, region }] of Object.entries(faces)) {
      const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' };
      part.material[0].onBeforeCompile(shader);
      const u = shader.uniforms;
      frames[id] = { size: region.size, outline: region.outline.length, lift: u.sjStrength.value.y, gloss: u.sjGloss.value,
        contrast: u.sjContrast.value, multiply: !!u.sjMultiply.value, triangles: part.geometry.groups[0].count / 3 };
    }
    return { animation: animation.getState(), materials, frames, lighting: window.scene.lightingDiagnostics };
  });
  console.log(info);
  results.scene = info;
  assert.equal(info.animation.clipCount, 3);
  assert.equal(info.animation.duration, m.model.durationSec);
  for (const face of m.layout.surfaces) {
    const frame = info.frames[face.id];
    assert.equal(frame.outline, face.outline.length);
    assert.equal(frame.multiply, face.id === 'front');
    assert.deepEqual([frame.lift, frame.gloss, frame.contrast], [1,.2,.78]);
    assert.ok(frame.triangles > 1000);
  }
  for (const id of m.color.indices) assert.equal(info.materials[id], m.color.hex.slice(1).toLowerCase());
  assert.equal(info.materials[0], 'c9a13a');
  assert.equal(info.materials[4], 'bc9566');
  assert.deepEqual(info.frames.front.size, [326,199]);
  assert.deepEqual(info.frames.back.size, [350,223]);
  for (const [name, ref] of Object.entries(m.references)) {
    const expected = await offline.pixels(ref.image);
    const capture = async (disable = '') => {
      const uri = await page.evaluate(({ view, timeSec, width, height, disable, side }) => {
        const { model, pivot, animation, renderer, camera, scene, faces } = window.inspectProof;
        renderer.setRenderTarget(null);
        renderer.setSize(width, height, false);
        animation.seek(timeSec);
        pivot.position.fromArray(view.pivot);
        model.scale.setScalar(view.modelScale);
        model.rotation.set(view.rotationX, 0, 0);
        camera.position.fromArray(view.position);
        camera.lookAt(...view.target);
        Object.assign(camera, { near: view.near, far: view.far, fov: view.fov, aspect: width / height });
        camera.updateProjectionMatrix();
        const mat = faces[side].part.material[0];
        const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' };
        mat.onBeforeCompile(shader);
        const u = shader.uniforms;
        if (disable === 'uv') { u.sjStrength.value.y = 0; u.sjGloss.value = 0; }
        if (disable === 'manual') u.sjContrast.value = 0;
        if (disable === 'multiply') { delete mat.defines.SJ_MULTIPLY; mat.needsUpdate = true; }
        renderer.render(scene, camera);
        const frame = renderer.domElement.toDataURL();
        if (disable === 'multiply') { mat.defines.SJ_MULTIPLY = 1; mat.needsUpdate = true; }
        u.sjStrength.value.y = 1;
        u.sjGloss.value = .2;
        u.sjContrast.value = .78;
        return frame;
      }, { ...ref, width: expected.width, height: expected.height, disable });
      const data = Buffer.from(uri.split(',')[1], 'base64');
      if (!disable) await writeFile(resolve(out, name + '.png'), data);
      return PNG.sync.read(data);
    };
    const actual = await capture();
    const record = results.references[name] = diff(actual, expected);
    if (name !== 'open') {
      for (const layer of name === 'front' ? ['uv', 'manual', 'multiply'] : ['uv', 'manual']) {
        record[layer] = diff(actual, await capture(layer)).changed;
        assert.ok(record[layer] > 0);
      }
    }
    console.log(name, record);
    assert.ok(record.pixels > 50000 && record.mae < 1 && record.bad / record.pixels < .01);
  }
}

await verifyAssets();
const server = await startPreview(0, offline, true);
const url = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  const executablePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  results.browser = browser.version();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors = [];
  const requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('request', r => {
    const { pathname, origin, protocol } = new URL(r.url());
    if (protocol === 'blob:' || protocol === 'data:') return;
    assert.equal(origin, url);
    if (pathname.startsWith(client.prefix)) requests.push(pathname.slice(client.prefix.length));
    assert.doesNotMatch(pathname, /^\/(static\/proof|models|environment$)/);
  });
  await page.goto(url);
  const shot = name => page.screenshot({ path: resolve(out, name + '.png') });
  const frame = async name => {
    const info = await page.evaluate(() => {
      const { renderer, faces } = window.inspectProof;
      const gl = renderer.getContext(), { width: w, height: h } = renderer.domElement;
      const rgba = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      let count = 0, left = w, right = 0, bottom = h, top = 0;
      for (let i = 0; i < w * h; i++) {
        if (Math.abs(rgba[i*4] - 237) < 16 && Math.abs(rgba[i*4+1] - 240) < 16) continue;
        const x = i % w, y = Math.floor(i/w);
        left = Math.min(x,left); right = Math.max(right,x);
        bottom = Math.min(y,bottom); top = Math.max(top,y);
        count++;
      }
      const { part } = faces.front;
      return { count, w, h, margins: [left,w-1-right,bottom,h-1-top], error: gl.getError(),
        state: window.scene.getState(), lid: part.matrixWorld.toArray(), mesh: part.geometry.uuid };
    });
    results.frames[name] = info;
    await shot(name);
    assert.ok(info.count > 5000 && info.margins.every(v => v > 0) && !info.error, name + JSON.stringify(info));
    return info;
  };
  async function waitPose(open, pitch) {
    await page.waitForFunction(([open,pitch]) => {
      const s = window.scene?.getState();
      return s?.openness === open && (!pitch || Math.abs(s.pitch * 180 / Math.PI - pitch) < .01);
    }, [open, pitch], { timeout: 60000 });
  }
  await page.waitForFunction(() => document.querySelector('.print')?.naturalWidth === 2048);
  assert.deepEqual(requests, ['frontFlat']);
  assert.equal(await page.locator('canvas,.proof-back').count(), 0);
  results.first = requests.slice();
  await shot('flat-front');
  await page.locator('.choice').last().click();
  await page.waitForFunction(() => {
    const img = document.querySelector('.print');
    return img?.src.endsWith('/backFlat') && img.naturalHeight === 1305;
  });
  assert.deepEqual(requests, ['frontFlat','backFlat']);
  await shot('flat-back');
  await page.locator('.mode').last().click();
  await page.waitForFunction(() => window.scene || document.querySelector('.notice .action'));
  assert.deepEqual(errors, []);
  assert.deepEqual(requests.slice(2).sort(), ['model','environment','profile','frontMask.rgba','frontArt.rgba',
    'frontMultiply.rgba','backMask.rgba','backArt.rgba'].sort());
  results.first3D = requests.slice(2);
  const first = await frame('mobile-initial');
  assert.equal(first.state.openness, 0);
  await page.locator('.preset').nth(0).click();
  await waitPose(0, 62);
  await frame('mobile-front');
  await page.locator('.preset').nth(1).click();
  await waitPose(0,70);
  await frame('mobile-back');
  await page.locator('.commands .main').click();
  await page.waitForFunction(() => window.scene.getState().openness > .25 && window.scene.getState().openness < .85);
  const mid = await frame('mobile-moving');
  await waitPose(1,57);
  const open = await frame('mobile-open');
  assert.notDeepEqual(first.lid, mid.lid);
  assert.notDeepEqual(open.lid, mid.lid);
  assert.equal(open.mesh, first.mesh);
  await page.locator('.commands .main').click();
  await waitPose(0);
  const closed = await frame('mobile-reclosed');
  assert.deepEqual(first.lid, closed.lid);
  await page.locator('.mode').first().click();
  await page.waitForFunction(() => document.querySelector('.print')?.naturalWidth === 2048);
  assert.equal(await page.locator('.choice.selected').innerText(), '背面');
  await page.locator('.mode').last().click();
  assert.equal(requests.filter(p => p === 'model' || p.endsWith('.rgba')).length, 6);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.waitForFunction(() => document.querySelector('canvas').width > 1000);
  await page.locator('.commands .action').last().click();
  await waitPose(0,48);
  await frame('desktop');
  console.log('Preview OK', results.mask);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.print')?.naturalWidth === 2048);
  const wx = await checkWxEngine(page, client.proof, client);
  const { back, ...bundle } = wx;
  assert.ok(bundle.ready && bundle.plates === 5 && bundle.remaining === 0 && bundle.glError === 0);
  assert.ok(bundle.state.zoom > 1 && bundle.state.pan.length === 3);
  await writeFile(resolve(out, 'wx-back.png'), Buffer.from(back.split(',')[1], 'base64'));
  console.log('MP bundle',bundle);
  results.wx = bundle;
  assert.deepEqual(errors, []);
  await page.route('**/frontMask.rgba', route => route.abort());
  await page.locator('.mode').last().click();
  await page.getByText('设计分版加载失败').waitFor();
  await page.getByText('查看设计稿').click();
  await page.waitForFunction(() => document.querySelector('.print')?.naturalWidth === 2048);
  assert.equal(await page.locator('canvas').count(), 0);
  results.missingMask = 'flat';
  await browser.close();
  // Use the handoff's exact software rasterizer for pixel comparisons only.
  browser = await chromium.launch({ executablePath, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const replay = await browser.newPage({ viewport: { width: 1440, height: 729 } });
  await replay.goto(url);
  await replay.locator('.mode').last().click();
  await replay.waitForFunction(() => window.scene);
  await compare(replay);
  await writeFile(resolve(out, 'checks.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  server.close();
}
