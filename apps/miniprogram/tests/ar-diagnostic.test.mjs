import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import * as routes from '../src/utils/route.js';
const url = new URL('../src/utils/model-ar-diagnostic.js', import.meta.url);
const diagnostic = existsSync(url) ? await import(url) : {};
const api = (v2 = true, sdk = '3.6.5') => ({
  isVKSupport: v => v === 'v2' ? v2 : true, createVKSession() { throw Error('environment inspection must never create a session'); },
  getDeviceInfo: () => ({ brand: 'Xiaomi', model: 'test phone', system: 'Android 15', platform: 'android', openid: 'private' }),
  getAppBaseInfo: () => ({ version: '8.0.test', SDKVersion: sdk, token: 'private' }),
});
function inspect(host) {
  assert.equal(typeof diagnostic.inspectArDevice, 'function');
  return diagnostic.inspectArDevice(host);
}
test('environment inspection reports V1/V2 independently and never opens camera or copies arbitrary identity', () => {
  const report = inspect(api(false));
  assert.equal(report.v1, 'supported'); assert.equal(report.v2, 'unsupported'); assert.equal(report.model, 'test phone');
  assert.equal(report.SDKVersion, '3.6.5'); assert.equal(report.sessionApi, true);
  assert.doesNotMatch(JSON.stringify(report), /openid|token|private/);
  assert.equal(diagnostic.canRunArProbe(report, false), false);
  assert.equal(diagnostic.canRunArProbe(report, true), true);
});
test('unknown, missing, thrown and nonboolean capabilities are never rewritten as a supported device', () => {
  assert.equal(inspect({}).v2, 'missing');
  for (const value of ['true', 1, null]) assert.equal(inspect(api(value)).v2, 'unknown');
  const throwing = api(); throwing.isVKSupport = v => { if (v === 'v2') throw Error('private token=foo'); return true; };
  assert.equal(inspect(throwing).v2, 'error'); assert.equal(inspect(throwing).v1, 'supported');
  assert.equal(inspect(null).sessionApi, false);
});
test('experimental force requires an explicit flag and correctly compared SDK, including double digit versions', () => {
  for (const sdk of ['3.6.5', '3.6.10', '3.10.0', '4.0.0']) assert.equal(diagnostic.canRunArProbe(inspect(api(false, sdk)), true), true);
  for (const sdk of ['3.6.4', '2.99.0', '', 'garbage', '3.6.5-beta']) assert.equal(diagnostic.canRunArProbe(inspect(api(false, sdk)), true), false);
  const missing = api(); delete missing.createVKSession;
  assert.equal(diagnostic.canRunArProbe(inspect(missing), true), false);
  assert.equal(diagnostic.canRunArProbe(inspect(api()), false), true);
});
test('modern getters can fail independently; legacy fallback remains allowlisted and bounded', () => {
  const host = api(); host.getDeviceInfo = () => { throw Error('unavailable'); };
  host.getSystemInfoSync = () => ({ model: 'legacy', system: 'Android', deviceId: 'private', SDKVersion: '1.0.0', version: 'old' });
  const report = inspect(host);
  assert.equal(report.model, 'legacy'); assert.equal(report.version, '8.0.test'); assert.equal(report.SDKVersion, '3.6.5');
  assert.doesNotMatch(JSON.stringify(report), /deviceId|private/);
});
test('diagnostic route cannot import intent, arbitrary URLs, or force camera activation', () => {
  assert.equal(routes.PAGE_ROUTES.modelArDiagnostic, '/package-model/ar/diagnostic');
  assert.equal(routes.buildModelArDiagnosticUrl(13), '/package-model/ar/diagnostic?id=13');
  for (const id of ['https://evil.test', {}, -1, '1e2', '9007199254740992']) assert.equal(routes.buildModelArDiagnosticUrl(id), '/package-model/ar/diagnostic');
});

test('copied reports allowlist environment and probe counters, never native frames, camera data or resource URLs', () => {
  assert.equal(typeof diagnostic.buildArDiagnosticReport, 'function');
  const report = diagnostic.buildArDiagnosticReport({ ...inspect(api()), token: 'private' },
    { phase: 'plane-found', actualVersion: 'v2', frames: 3, cameraDisplayed: true, planeSeen: true, forced: false, cameraBuffer: [1,2,3], frame: {} },
    { stage: 'renderer', code: 'AR_GL_ERROR', glError: 1282, phase: 'probe-camera-clear', message: 'wxfile://private token=secret' });
  assert.doesNotMatch(JSON.stringify(report), /cameraBuffer|"frame"|wxfile|private|secret|"token"/);
  assert.equal(report.test.frames, 3); assert.equal(report.error.glError, 1282);
});
