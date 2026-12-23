import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

const path = new URL('../src/utils/model-render.js', import.meta.url);
const api = existsSync(path) ? await import(path) : {};
const build = (options) => {
  assert.equal(typeof api.buildModelRenderConfig, 'function');
  return api.buildModelRenderConfig(options);
};

test('render profiles cap at four without exceeding actual device density', () => {
  for (const [mode, ratio] of [['preview', 4], ['viewer', 4]]) {
    const result = build({ width: 320, height: 240, pixelRatio: 5, mode });
    assert.equal(result.width, 320 * ratio);
    assert.equal(result.height, 240 * ratio);
    assert.equal(result.pixelRatio, ratio);
    assert.equal(result.antialias, true);
    assert.equal('fxaa' in result, false);
  }
  assert.equal(build({ width: 320, height: 240, pixelRatio: 1.25 }).width, 400);
  assert.equal(build({ width: 320, height: 240, pixelRatio: 1 }).width, 320);
});

test('one explicit retry separates postprocess initialization from GPU allocation', () => {
  assert.equal(typeof api.buildModelRenderRetry, 'function');
  for (const detail of [
    { stage: 'postprocess', code: 'POSTPROCESS_INIT_FAILED' },
    { stage: 'postprocess', message: 'FXAA initialization failed' },
    { stage: 'postprocess', code: 'FRAMEBUFFER_INCOMPLETE_ATTACHMENT' },
  ]) {
    assert.deepEqual(api.buildModelRenderRetry(detail), { postprocessing: false, compatibility: false });
    assert.equal(api.buildModelRenderRetry(detail, true), null);
  }
  for (const stage of ['renderer', 'postprocess']) {
    for (const message of ['OUT_OF_MEMORY', 'Failed to allocate framebuffer', 'Failed to allocate texture']) {
      assert.deepEqual(api.buildModelRenderRetry({ stage, message }), { postprocessing: false, compatibility: true });
      assert.equal(api.buildModelRenderRetry({ stage, message }, true), null);
    }
  }
  for (const stage of ['asset', 'resource', 'model', 'shader', 'capability', 'color']) {
    assert.equal(api.buildModelRenderRetry({ stage, message: 'OUT_OF_MEMORY' }), null);
  }
  for (const detail of [null, {}, { stage: 'renderer', message: 'WebGL2 unavailable' },
    { stage: 'renderer', code: 'FRAMEBUFFER_INCOMPLETE_ATTACHMENT' },
    { stage: 'postprocess', phase: 'render', message: 'draw failed' }]) {
    assert.equal(api.buildModelRenderRetry(detail), null);
  }
});

test('render buffers respect pixel and edge budgets without stretching', () => {
  for (const [mode, budget] of [['preview', 3000000], ['viewer', 3000000]]) {
    for (const [width, height] of [[1000, 1200], [10000, 100], [700, 2200]]) {
      const result = build({ width, height, pixelRatio: 4, mode });
      assert.ok(result.width * result.height <= budget);
      assert.ok(Math.max(result.width, result.height) <= 4096);
      assert.ok(Math.abs(result.width - width * result.pixelRatio) < 1);
      assert.ok(Math.abs(result.height - height * result.pixelRatio) < 1);
    }
  }
});

test('render helper rejects unmeasured dimensions and tolerates missing density', () => {
  for (const value of [0, -1, NaN, Infinity, undefined, '320']) {
    assert.equal(build({ width: value, height: 240, pixelRatio: 3 }), null);
    assert.equal(build({ width: 320, height: value, pixelRatio: 3 }), null);
  }
  for (const pixelRatio of [undefined, NaN, Infinity, 0, -2]) {
    assert.equal(build({ width: 320, height: 240, pixelRatio }).pixelRatio, 1);
  }
});

test('compatibility rendering disables MSAA and caps density at 1.5', () => {
  const result = build({ width: 320, height: 240, pixelRatio: 3, compatibility: true });
  assert.equal(result.width, 480);
  assert.equal(result.height, 360);
  assert.equal(result.antialias, false);
  assert.equal(build({ width: 320, height: 240, pixelRatio: 1, compatibility: true }).width, 320);
});

test('only explicit renderer allocation errors allow one compatibility retry', () => {
  assert.equal(typeof api.shouldRetryModelRender, 'function');
  const retry = api.shouldRetryModelRender;
  for (const detail of [
    { stage: 'renderer', code: 'OUT_OF_MEMORY' },
    { stage: 'renderer', message: 'Failed to allocate framebuffer' },
    { stage: 'renderer', message: 'GL_OUT_OF_MEMORY' },
    { stage: 'renderer', message: 'Failed to allocate texture' },
  ]) {
    assert.equal(retry(detail, false), true);
    assert.equal(retry(detail, true), false);
  }
  for (const detail of [undefined, {}, { message: 'download failed' },
    { stage: 'postprocess', message: 'FXAA initialization failed' },
    { stage: 'renderer', code: 'WEBGL2_UNSUPPORTED', message: 'WebGL2 unavailable' },
    { stage: 'renderer', code: 'FRAMEBUFFER_INCOMPLETE_ATTACHMENT' },
    { stage: 'renderer', code: 'FRAMEBUFFER_INCOMPLETE_MULTISAMPLE' },
    { stage: 'model', message: 'OUT_OF_MEMORY while parsing GLB' },
    { stage: 'model', message: 'FXAA texture URL download failed' },
    { stage: 'renderer', message: '3D initialization timed out' },
    { stage: 'renderer', message: 'invalid GLB' }]) {
    assert.equal(retry(detail, false), false);
  }
});
