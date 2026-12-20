import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';

const serverModule = await import('../scripts/profile-server.mjs').catch((error) => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return null;
  throw error;
});

test('malformed request targets return 400 without rejecting the middleware', async () => {
  assert.ok(serverModule);
  const middleware = serverModule.createProfileMiddleware(tmpdir());
  let status;
  const response = { writeHead(code) { status = code; }, end() {} };
  await assert.doesNotReject(middleware({ url: '//[', headers: { host: '127.0.0.1:5188' }, socket: { remoteAddress: '127.0.0.1' } }, response, () => assert.fail('malformed URL must not reach the next handler')));
  assert.equal(status, 400);
});

test('local save validates origin and token and writes only the fixed profile file', async () => {
  assert.equal(typeof serverModule?.createProfileMiddleware, 'function', 'local profile saving is missing');
  const root = await mkdtemp(join(tmpdir(), 'glb-profile-test-'));
  const middleware = serverModule.createProfileMiddleware(root);
  const server = createServer((req, res) => middleware(req, res, () => { res.writeHead(404); res.end(); }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const info = await (await fetch(base + '/__render-profile')).json();
    assert.ok(info.token);
    const { DEFAULT_PROFILE, serializeProfile } = await import('../src/render-profile.js');
    const body = serializeProfile({ ...DEFAULT_PROFILE, exposure: 1.1 });
    for (const headers of [{ Origin: 'https://untrusted.example', 'X-Profile-Token': info.token }, { Origin: base, 'X-Profile-Token': 'bad' }]) {
      assert.equal((await fetch(base + '/__render-profile', { method: 'POST', headers, body })).status, 403);
    }
    const headers = { Origin: base, 'X-Profile-Token': info.token, 'Content-Type': 'application/json' };
    assert.equal((await fetch(base + '/__render-profile', { method: 'POST', headers, body: '{}' })).status, 400);
    const response = await fetch(base + '/__render-profile', { method: 'POST', headers, body });
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(await readFile(join(root, 'profiles/current.json'), 'utf8')).settings.exposure, 1.1);
    assert.equal((await (await fetch(base + '/__render-profile')).json()).profile.settings.exposure, 1.1);
    const updated = serializeProfile({ ...DEFAULT_PROFILE, exposure: .95 });
    assert.equal((await fetch(base + '/__render-profile', { method: 'POST', headers, body: updated })).status, 200);
    assert.equal(JSON.parse(await readFile(join(root, 'profiles/current.json'), 'utf8')).settings.exposure, .95);
    assert.equal((await fetch(base + '/__render-profile?path=../../other.json', { method: 'POST', headers, body })).status, 400);
    assert.equal((await fetch(base + '/__render-profile', { method: 'POST', headers, body: 'x'.repeat(70000) })).status, 413);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});
