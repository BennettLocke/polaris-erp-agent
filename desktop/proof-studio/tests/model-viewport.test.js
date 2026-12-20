import test from 'node:test';
import assert from 'node:assert/strict';
import * as math from '../src/viewer-math.js';

test('mobile framing reserves the real toolbar, animation and lighting panel bounds', () => {
  assert.equal(typeof math.modelViewport, 'function', 'responsive model viewport is missing');
  const bounds = math.modelViewport(390, 844, { toolbarBottom: 170, animationTop: 680, panel: { x: 18, y: 364 } });
  assert.ok(bounds.y > 170);
  assert.ok(bounds.y + bounds.height < 364);
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
});

test('desktop framing reserves the sidebar and never creates invalid camera dimensions', () => {
  assert.ok(math.modelViewport);
  const bounds = math.modelViewport(1440, 1000, { toolbarBottom: 130, animationTop: 820, panel: { x: 1114, y: 88 } });
  assert.ok(bounds.x + bounds.width < 1114);
  assert.ok(bounds.y > 130 && bounds.y + bounds.height < 820);
  for (const [w, h] of [[320, 568], [768, 600], [2560, 1000]]) {
    const region = math.modelViewport(w, h);
    assert.ok(region.width > 0 && region.height > 0);
    assert.ok(region.x >= 0 && region.y >= 0);
    assert.ok(region.x + region.width <= w && region.y + region.height <= h);
  }
});

test('short landscape phones reserve a side panel rather than collapsing the model height', () => {
  assert.ok(math.modelViewport);
  const bounds = math.modelViewport(568, 320, { toolbarBottom: 74, animationTop: 230, panel: { x: 321, y: 82 } });
  assert.ok(bounds.height > 100);
  assert.ok(bounds.x + bounds.width < 321);
  assert.ok(bounds.y > 74);
});
