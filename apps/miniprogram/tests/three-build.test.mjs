import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
const module = await import('../scripts/model-component-plugin.mjs').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return null;
  throw error;
});

test('detail uses async native registration and AR reuses the same package-local component', () => {
  assert.equal(typeof module?.registerThreeComponent, 'function', 'async component registration is missing');
  const bundle = { 'components/SjProductModelPreview.json': { type: 'asset', source: JSON.stringify({ component: true, styleIsolation: 'apply-shared', usingComponents: { other: '/other' } }) }, 'package-model/ar/index.json': { type: 'asset', source: '{}' }, 'package-model/viewer/index.json': { type: 'asset', source: '{}' }, 'pages/home/index.json': { type: 'asset', source: '{}' } };
  module.registerThreeComponent(bundle);
  const json = JSON.parse(bundle['components/SjProductModelPreview.json'].source);
  assert.equal(json.usingComponents['sj-three-scene'], '/package-model/wxcomponents/three-scene/index');
  assert.equal(json.usingComponents.other, '/other');
  assert.equal(json.componentPlaceholder['sj-three-scene'], 'view');
  assert.equal(json.styleIsolation, 'apply-shared');
  assert.equal(bundle['pages/home/index.json'].source, '{}');
  const viewer = JSON.parse(bundle['package-model/viewer/index.json'].source);
  assert.equal(viewer.usingComponents?.['sj-three-scene'], undefined);
  assert.equal(viewer.componentPlaceholder, undefined);
  const ar = JSON.parse(bundle['package-model/ar/index.json'].source);
  assert.equal(ar.usingComponents['sj-three-scene'], '/package-model/wxcomponents/three-scene/index');
  assert.equal(ar.componentPlaceholder, undefined, 'same-package AR must not wait on a placeholder');
});

test('engine and approved profile versions are pinned without a plugin or old engine dependency', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));
  assert.equal(pkg.dependencies.three, '0.186.1');
  const profile = JSON.parse(await readFile(new URL('../src/config/model-render-profile.json', import.meta.url)));
  assert.equal(profile.engine.version, pkg.dependencies.three);
  assert.equal(profile.settings.environment.type, 'SoftStudio');
  assert.deepEqual(profile.settings.reflection, { enabled: true, intensity: .51, yaw: 174, mode: 'soft', anchorYaw: 0 });
  assert.deepEqual(profile.settings.fill, { enabled: true, intensity: .38 });
  assert.equal(profile.settings.fillSky, '#fffdf9');
  assert.equal(profile.settings.fillGround, '#dcd5cf');
  assert.equal(profile.settings.exposure, .75);
  assert.deepEqual(profile.settings.view, { front: 180, yaw: -25.3846, pitch: 25.8462 });
  assert.equal(profile.settings.motion, undefined, 'studio motion switches must not disable viewer demos');
  assert.ok(!pkg.dependencies['platformize-three']);
});
