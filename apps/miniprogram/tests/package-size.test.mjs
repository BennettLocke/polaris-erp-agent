import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMainPackage } from '../scripts/package-size.mjs';

test('main includes static assets and similarly named siblings, excluding only declared roots', () => {
  const files = [
    { path: 'app.json', bytes: 10 },
    { path: 'static/images/fallback.png', bytes: 20 },
    { path: 'pages/tools-extra/index.js', bytes: 30 },
    { path: 'package-model/engine.js', bytes: 40 },
    { path: 'pages/tools/index.js', bytes: 50 },
  ];
  for (const key of ['subPackages', 'subpackages']) {
    const app = { [key]: [{ root: 'package-model' }, { root: 'pages/tools/' }] };
    assert.equal(checkMainPackage(app, files), 60);
  }
  assert.equal(checkMainPackage({}, files), 150);
});

test('1850 KB passes, one extra byte fails with the largest ten main files in order', () => {
  const app = { subPackages: [{ root: 'other' }] };
  const files = Array.from({ length: 10 }, (_, i) => ({ path: `file-${i}.js`, bytes: i + 1 }));
  files.push({ path: 'other/ignored.png', bytes: 2000000 });
  files.push({ path: 'big.png', bytes: 1850 * 1024 - 55 });
  assert.equal(checkMainPackage(app, files), 1850 * 1024);
  files.at(-1).bytes++;
  assert.throws(() => checkMainPackage(app, files), error => {
    assert.match(error.message, /1850\.00 KB \(1894401 bytes\)/);
    assert.deepEqual(error.message.match(/[\w-]+\.(?:js|png)/g), [
      'big.png', 'file-9.js', 'file-8.js', 'file-7.js', 'file-6.js',
      'file-5.js', 'file-4.js', 'file-3.js', 'file-2.js', 'file-1.js',
    ]);
    return true;
  });
});
