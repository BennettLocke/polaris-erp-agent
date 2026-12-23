import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getModelMaterialIndices as indices } from '../src/utils/model-materials.js';

test('v2 material indices deduplicate in first-seen order without mutating input', () => {
  const config = Object.freeze({ version: 2, material_indices: Object.freeze([3, 0, 3, 2, 0]), material_index: 9 });
  const result = indices(config);
  assert.deepEqual(result, [3, 0, 2]);
  result.push(7);
  assert.deepEqual(indices(config), [3, 0, 2]);
});

test('v2 rejects the whole list on any malformed member rather than filtering or scalar fallback', () => {
  for (const invalid of [-1, 0.5, NaN, Infinity, -Infinity, '1', null, undefined, true, {}, [], 1n]) {
    for (const material_indices of [[0, invalid, 2], [invalid, 0], [0, invalid]]) {
      assert.deepEqual(indices({ version: 2, material_indices, material_index: 4 }), []);
    }
  }
  for (const material_indices of [new Array(2), [0, , 2]]) {
    assert.deepEqual(indices({ version: 2, material_indices, material_index: 4 }), []);
  }
});

test('v2 missing empty or non-array indices never fall back to legacy scalar', () => {
  for (const material_indices of [undefined, [], null, 0, '0', {}, new Uint8Array([0, 1])]) {
    assert.deepEqual(indices({ version: 2, material_indices, material_index: 4 }), []);
  }
});

test('v1 and absent version support only a nonnegative integer legacy scalar', () => {
  for (const version of [1, undefined]) {
    for (const material_index of [0, 3]) {
      assert.deepEqual(indices({ version, material_index, material_indices: [7] }), [material_index]);
    }
    for (const material_index of [undefined, null, -1, 0.5, '0', false, NaN, Infinity, {}, []]) {
      assert.deepEqual(indices({ version, material_index, material_indices: [7] }), []);
    }
  }
  assert.deepEqual(indices({ material_index: 0 }), [0]);
  assert.deepEqual(indices(), []);
});

test('unknown versions cannot opt into either material schema', () => {
  for (const version of [0, 3, -1, '1', '2', null, false, {}, NaN]) {
    assert.deepEqual(indices({ version, material_index: 0, material_indices: [0, 1] }), []);
  }
});
