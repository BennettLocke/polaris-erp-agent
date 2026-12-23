import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
const url = new URL('../src/utils/model-ar-errors.js', import.meta.url);
const errors = existsSync(url) ? await import(url) : {};
function diagnose(detail) {
  assert.equal(typeof errors.describeArFailure, 'function');
  return errors.describeArFailure(detail);
}
test('camera startup, native GPU and model errors retain distinct support codes', () => {
  const result = diagnose({ stage: 'capability', phase: 'camera-start', code: 'AR_SESSION_START_FAILED', vkVersion: 'v2', nativeCode: -1001, message: 'VK start failed' });
  assert.match(result.title, /相机/); assert.match(result.reference, /AR_SESSION_START_FAILED/);
  assert.equal(result.details.nativeCode, -1001); assert.equal(result.details.vkVersion, 'v2');
  assert.match(diagnose({ stage: 'renderer', code: 'AR_GL_ERROR', glError: 1282 }).title, /渲染/);
  assert.match(diagnose({ stage: 'asset', code: 'MODEL_PARSE_FAILED' }).title, /模型/);
});
test('diagnostics never copy resource addresses, credentials, camera frames or arbitrary fields', () => {
  const result = diagnose({ stage: 'renderer', code: 'AR_GL_ERROR', glError: 1282,
    message: 'https://private.test/a?token=secret wxfile://usr/a.glb openid=abc token=qwerty',
    cameraBuffer: [1,2,3], frame: {}, token: 'private' });
  const json = JSON.stringify(result);
  assert.doesNotMatch(json, /private\.test|qwerty|secret|abc|cameraBuffer|"frame"|wxfile/);
  assert.match(json, /1282/);
});
test('native error objects stringify meaningfully without leaking [object Object]', () => {
  const result = diagnose({ stage: 'capability', code: 'AR_SESSION_START_FAILED', nativeCode: 100, message: { errMsg: 'invalid gl context', errCode: 100 } });
  assert.match(result.details.message, /invalid gl context/);
  assert.doesNotMatch(result.details.message, /\[object Object\]/);
});

test('visible diagnostics include revision, VK version and exact failing step without clipboard access', () => {
  const result = diagnose({ stage: 'renderer', code: 'AR_GL_ERROR', glError: 1282, phase: 'camera-draw', vkVersion: 'v2' });
  assert.match(result.screenDetails, /20261109\.1/);
  assert.match(result.screenDetails, /camera-draw/);
  assert.match(result.screenDetails, /v2/);
});

test('implausible model units are a configuration error, not a broken camera or corrupt download', () => {
  const result = diagnose({ stage: 'configuration', code: 'AR_MODEL_SIZE_INVALID', message: 'Model size is not plausible in meters' });
  assert.equal(result.title, '模型尺寸异常，可返回查看 3D');
  assert.equal(result.details.stage, 'configuration');
  assert.equal(diagnose({ stage: 'configuration', code: 'AR_MODEL_CALIBRATION_INVALID' }).title, '模型尺寸配置异常，可返回查看 3D');
});

test('exact failing GL call is visible and only safe operation arguments are included', () => {
  const result = diagnose({ stage: 'renderer', code: 'AR_GL_ERROR', phase: 'camera-clear-reset', vkVersion: 'v1', glError: 1282,
    glCall: 'bindFramebuffer', glArguments: '36160,null' });
  assert.match(result.screenDetails, /bindFramebuffer\(36160,null\)/);
  assert.equal(result.details.glCall, 'bindFramebuffer');
  const unsafe = diagnose({ glCall: 'https://private', glArguments: 'token=secret' });
  assert.doesNotMatch(JSON.stringify(unsafe), /private|secret/);
});
