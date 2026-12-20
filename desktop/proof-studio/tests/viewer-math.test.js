import test from 'node:test';
import assert from 'node:assert/strict';
import { frameSphere, validateGlb } from '../src/viewer-math.js';

for (const aspect of [0.45, 1, 16 / 9, 3]) {
  test(`camera frames the whole model at aspect ${aspect}`, () => {
    const { distance, near, far } = frameSphere(3, aspect, 40);
    const vertical = 40 * Math.PI / 180;
    const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * aspect);
    assert.ok(distance * Math.sin(Math.min(vertical, horizontal) / 2) >= 3 * 1.1);
    assert.ok(near > 0 && near < distance - 3 && far > distance + 3);
  });
}

test('invalid bounds and viewport sizes cannot create an unusable camera', () => {
  for (const args of [[0, 1, 40], [NaN, 1, 40], [1, 0, 40], [1, 1, 180]]) {
    assert.throws(() => frameSphere(...args));
  }
});

test('GLB validation rejects renamed non-GLB files and truncated uploads', () => {
  const bytes = new ArrayBuffer(20);
  const header = new DataView(bytes);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, bytes.byteLength, true);
  assert.equal(validateGlb(bytes), true);
  header.setUint32(8, 1000, true);
  assert.throws(() => validateGlb(bytes), /完整/);
  assert.throws(() => validateGlb(new ArrayBuffer(12)), /GLB/);
});
