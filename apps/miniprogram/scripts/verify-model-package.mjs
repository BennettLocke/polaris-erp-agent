import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { checkMainPackage } from './package-size.mjs';

const root = process.env.UNI_OUTPUT_DIR
  ? path.resolve(process.env.UNI_OUTPUT_DIR)
  : fileURLToPath(new URL('../dist/build/mp-weixin/', import.meta.url));
const appConfig = JSON.parse(await readFile(path.join(root, 'app.json'), 'utf8'));
const files = [];
let modelPackageBytes = 0;
const engineFiles = [];
async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) { await walk(file); continue; }
    const relative = path.relative(root, file).split(path.sep).join('/');
    assert.notEqual(entry.name, 'studio-map.bin', 'Remote studio map must not be packaged');
    const bytes = (await stat(file)).size;
    if (relative.startsWith('package-model/')) modelPackageBytes += bytes;
    files.push({ path: relative, bytes });
    if (entry.name === 'engine.cjs.js') engineFiles.push(relative);
    // Standard Three.js has its own unused WebXR internals; exclude that bundle.
    if (/\.(?:js|json|wxml)$/.test(file) && entry.name !== 'engine.cjs.js') {
      assert.doesNotMatch(await readFile(file, 'utf8'), /xr-frame|model-ar-scene|wxcomponents\/model-scene/);
    }
  }
}
await walk(root);
const mainBytes = checkMainPackage(appConfig, files);
assert.deepEqual(engineFiles, ['package-model/wxcomponents/three-scene/engine.cjs.js']);
assert.ok(!files.some(file => file.path.startsWith('static/proof/')), 'Demo proof fixtures must not ship');
assert.ok(modelPackageBytes < 2 * 1024 * 1024, 'model package exceeds 2 MiB');
// WeChat can expand the JS bundle during its own compilation.
assert.ok(modelPackageBytes <= 1792 * 1024, 'Keep 256 KiB free for WeChat compilation');
for (const file of ['components/SjProductModelPreview.json', 'pages/design/preview.json']) {
  const config = JSON.parse(await readFile(path.join(root, file), 'utf8'));
  assert.equal(config.usingComponents['sj-three-scene'], '/package-model/wxcomponents/three-scene/index');
  assert.equal(config.componentPlaceholder['sj-three-scene'], 'view');
}
const redirectConfig = JSON.parse(await readFile(path.join(root, 'package-model/viewer/index.json'), 'utf8'));
assert.equal(redirectConfig.usingComponents?.['sj-three-scene'], undefined);
const redirectTemplate = await readFile(path.join(root, 'package-model/viewer/index.wxml'), 'utf8');
assert.doesNotMatch(redirectTemplate, /sj-three-scene|slider|model-tool|model-viewer/);
await stat(path.join(root, 'package-model/wxcomponents/three-scene/NOTICE.txt'));
const arConfig = JSON.parse(await readFile(path.join(root, 'package-model/ar/index.json'), 'utf8'));
assert.equal(arConfig.usingComponents['sj-three-scene'], '/package-model/wxcomponents/three-scene/index');
assert.equal(arConfig.componentPlaceholder, undefined);
const arTemplate = await readFile(path.join(root, 'package-model/ar/index.wxml'), 'utf8');
assert.match(arTemplate, /mode="ar"/);
assert.doesNotMatch(arTemplate, /<camera\b|<web-view\b|canvas-to-temp-file-path|save-image-to-photos-album/);
const diagnosticConfig = JSON.parse(await readFile(path.join(root, 'package-model/ar/diagnostic.json'), 'utf8'));
assert.equal(diagnosticConfig.usingComponents['sj-three-scene'], '/package-model/wxcomponents/three-scene/index');
const diagnosticTemplate = await readFile(path.join(root, 'package-model/ar/diagnostic.wxml'), 'utf8');
assert.match(diagnosticTemplate, /mode="probe"/);
assert.doesNotMatch(diagnosticTemplate, /<camera\b|<web-view\b/);
assert.match(appConfig.permission['scope.camera'].desc, /AR.*不保存或上传/);
const environmentPath = 'package-model/wxcomponents/three-scene/room-environment.bin';
assert.deepEqual(await readFile(path.join(root, environmentPath)),
  await readFile(new URL('../src/' + environmentPath, import.meta.url)), 'Built-in soft environment changed');
const detailTemplate = await readFile(path.join(root, 'pages/product/detail.wxml'), 'utf8');
const modelSlotRoot = detailTemplate.match(/<view\b[^>]*\bslot="model"[^>]*>/)?.[0];
assert.ok(modelSlotRoot, 'model preview requires a static named slot root');
assert.match(modelSlotRoot, /style="[^"]*height:\s*100%/,
  'the generated native slot root must have a definite height');
const galleryTemplate = await readFile(path.join(root, 'components/SjProductGallery.wxml'), 'utf8');
const photoScroller = galleryTemplate.match(/<scroll-view\b[^>]*class="sj-product-gallery__thumbs\b[\s\S]*?<\/scroll-view>/)?.[0];
assert.ok(photoScroller, 'photo thumbnails require an independent scroller');
assert.match(photoScroller, /scroll-with-animation="\{\{true\}\}"/);
assert.doesNotMatch(photoScroller, /sj-product-gallery__model-button|sj-gallery-model/);
assert.ok(galleryTemplate.indexOf('id="sj-gallery-model"') < galleryTemplate.indexOf(photoScroller),
  'the pinned model entry must precede and stay outside the photo scroller');
assert.match(galleryTemplate, /<image\b[^>]*class="sj-product-gallery__model-poster\b[^>]*bindload=[^>]*binderror=/);
const previewTemplate = await readFile(path.join(root, 'components/SjProductModelPreview.wxml'), 'utf8');
assert.doesNotMatch(previewTemplate, /class="model-preview__actions\b|class="model-preview__top\b/,
  'WeChat must not keep ordinary Vue controls behind its native WebGL canvas');
for (const template of [previewTemplate, arTemplate]) assert.match(template, /render-profile=/);
assert.match(previewTemplate, /bindcontrol=/);
assert.match(previewTemplate, /controls-visible=/);
assert.match(previewTemplate, /scene-hidden=/);
const nativeTemplate = await readFile(path.join(root, 'package-model/wxcomponents/three-scene/index.wxml'), 'utf8');
assert.match(nativeTemplate, /<cover-view\b[^>]*aria-label="收起模型"[^>]*catchtap="onControlTap"/);
assert.match(nativeTemplate, /<cover-view\b[^>]*class="model-preview__top"/);
assert.match(nativeTemplate, /type="webgl2"/);
assert.match(nativeTemplate, /<canvas\b[^>]*hidden="\{\{sceneHidden\}\}"/);
assert.match(nativeTemplate, /data-action="ar"/);
assert.match(nativeTemplate, /data-action="re-place"/);
await stat(path.join(root, 'static/icons/lucide/model-back-cover.png'));
for (const name of ['model-box', 'model-box-open', 'model-reset', 'model-circle-arrow-up']) {
  await stat(path.join(root, `static/icons/lucide/${name}-cover.png`));
}
assert.match(previewTemplate, /bindposter=/);
assert.match(previewTemplate, /bindpostererror=/);
console.log(JSON.stringify({ mainBytes, mainKB: mainBytes / 1024, modelPackageBytes, engineFiles, oldXrReferences: 0, asyncRegistration: true }, null, 2));
