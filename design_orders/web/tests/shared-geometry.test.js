import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three';
import { frontWindow } from '../src/design-region.js';
import { bagDimensions, createPaperBag, measureClosedBox } from '../src/paper-bag.js';

test('design orders retain the lid for material binding and use fixed 22 × 450 mm handles', () => {
  const lid = new Mesh(new BoxGeometry(.28, .046, .205), new MeshStandardMaterial());
  const closed = measureClosedBox(lid);
  assert.equal(closed.lid, lid);
  assert.equal(closed.cover, lid.material);
  const dimensions = bagDimensions(closed.size);
  assert.deepEqual(dimensions, { width: 295, height: 235, depth: 56 });
  const band = strap => createPaperBag(dimensions, undefined, { strap }).group
    .getObjectByName('内扣织带').geometry.attributes.position.array;
  assert.deepEqual(band(), band({ width: 22, length: 450 }));
  assert.notDeepEqual(band(), band({ width: 20 }));
  assert.notDeepEqual(band(), band({ length: 390 }));
});

test('millimetre margins clip the authored contour without growing or mutating it', () => {
  const region = { board: [100, 70], outline: [[5, 0], [95, 0], [95, 70], [5, 70]] };
  const clipped = frontWindow(region, [10, 20, 5, 2]);
  assert.deepEqual(clipped.size, [75, 55]);
  assert.deepEqual(clipped.outline, [[5, 65], [5, 10], [80, 10], [80, 65]]);
  assert.deepEqual(region.outline[0], [5, 0]);
  assert.throws(() => frontWindow(region, [0, 50, 0, 50]), /至少为 1 mm/);
});
