import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('root directly renders Three and offers current and multi-UV model samples', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /src="\/src\/main.js"/);
  assert.match(html, /id="model-select"/);
  assert.match(html, /value="huanxi"/);
  assert.match(html, /value="multi-uv"/);
  const vite = await readFile(new URL('../vite.config.js', import.meta.url), 'utf8');
  assert.doesNotMatch(vite, /xrLab|xr-bridge|lab\.html/);
});
