import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as modelApi from '../src/utils/product-model.js';
const { normalizeProductModel, allowedModelColor } = modelApi;
import { normalizeProduct, buildProductDetailPayload } from '../src/utils/product.js';

const url = 'https://img.513sjbz.com/models/box.glb';
const raw = () => ({ id: 10, color: 'Red', model: { id: 7, url, byte_size: 320, animation_count: 2 } });

test('model only uses authenticated detail URL fields and a positive integer asset id', () => {
  const value = normalizeProductModel(raw());
  assert.deepEqual(value, { id: 7, url, byteSize: 320, animationCount: 2, config: null, arConfig: null, colors: [], defaultSkuKey: '' });
  for (const bad of ['http://img.513sjbz.com/a.glb', 'https://evil.test/a.glb', 'https://img.513sjbz.com.evil.test/a.glb', 'https://user@img.513sjbz.com/a.glb', 'https://img.513sjbz.com:8443/a.glb', 'https://img.513sjbz.com/a.glb#x']) {
    assert.equal(normalizeProductModel({ ...raw(), model: { id: 7, url: bad } }), null);
  }
  for (const id of [0, -1, 1.5, true, '7x', Infinity]) assert.equal(normalizeProductModel({ ...raw(), model: { id, url } }), null);
  assert.equal(normalizeProductModel({ id: 10, glb_url: url, has_model: 1 }), null);
  assert.equal(normalizeProductModel({ ...raw(), model: null, model_id: '7', model_url: url }).id, 7);
});

test('config validates asset binding, material zero, visible live SKU ids, and exact allowed hex colors', () => {
  const product = raw();
  product.product_group_data = [{ id: 11, color: 'Blue' }, { id: 12, is_shelves: 0 }, { id: 13, is_visible: false }, { id: 14, is_delete: 1 }];
  product.model.config = { version: 1, asset_id: 7, material_index: 0, sku_colors: { 10: '#F00', 11: { hex: '#abcdef', label: 'Ignored override' }, 12: '#fff', 13: '#fff', 14: '#fff', Red: '#123456', 99: '#123456' } };
  const model = normalizeProductModel(product);
  assert.equal(model.config.material_index, 0);
  assert.deepEqual(model.colors, [{ skuKey: '10', label: 'Red', hex: '#ff0000' }, { skuKey: '11', label: 'Blue', hex: '#abcdef' }]);
  assert.equal(model.defaultSkuKey, '10');
  assert.equal(allowedModelColor(model, '11'), '#abcdef');
  assert.equal(allowedModelColor(model, '#ffffff'), null);
  product.model.config.asset_id = 8;
  assert.equal(normalizeProductModel(product).config, null);
  assert.deepEqual(normalizeProductModel(product).colors, []);
});

test('AR schema retains original local offset and rejects invalid vectors/scales or asset mismatch', () => {
  const product = raw();
  const ar = { version: 1, asset_id: 7, meters_per_unit: 0.001, rotation_deg: [0, 90, 0], origin_offset: [10, -2, 3], size_mm: [200, 80, 160] };
  product.model.ar_config = ar;
  assert.deepEqual(normalizeProductModel(product).arConfig, ar);
  for (const patch of [{ version: 2 }, { asset_id: 8 }, { meters_per_unit: 0 }, { meters_per_unit: 1001 }, { origin_offset: [0, NaN, 0] }, { rotation_deg: [0, 1] }, { size_mm: [0, 1, 1] }, { size_mm: [10001, 1, 1] }]) {
    product.model.ar_config = { ...ar, ...patch };
    assert.equal(normalizeProductModel(product).arConfig, null);
  }
});

test('camera is dropped while default pose survives optional recolorable material settings', () => {
  const product = raw();
  product.model.config = { version: 1, asset_id: 7, material_index: null, camera_direction: [1, 0.5, 2], default_pose: 'open', sku_colors: { 10: '#ffffff' } };
  let normalized = normalizeProductModel(product);
  assert.equal(Object.hasOwn(normalized.config, 'camera_direction'), false);
  assert.equal(normalized.config.default_pose, 'open');
  assert.equal(normalized.config.material_index, null);
  assert.deepEqual(normalized.colors, []);
  product.model.config.camera_direction = [0, 0, 0];
  product.model.config.default_pose = 'unsafe';
  normalized = normalizeProductModel(product);
  assert.equal(normalized.config.camera_direction, undefined);
  assert.equal(normalized.config.default_pose, undefined);
});

test('v2 canonicalizes multiple materials and filters colors and default by current live SKUs', () => {
  const product = raw();
  product.product_group_data = [{ id: 11, color: 'Blue', status: 0 }, { id: 12, is_hidden: 1 }, { id: 13, is_deleted: 1 }, { id: 14, is_listed: false }, { id: 15, status: 'inactive' }];
  const candidate = { version: 2, asset_id: '7', material_indices: [3, 0, 3, 2, 0], material_index: 9,
    camera_direction: [1, 2, 3], default_pose: 'closed', default_sku_key: '11',
    sku_colors: { 10: '#F00', 11: { hex: '#ABCDEF' }, 12: '#fff', 13: '#fff', 14: '#fff', 15: '#fff', 99: '#fff' } };
  product.model.config = candidate;
  const before = structuredClone(product);
  const normalized = normalizeProductModel(product);
  assert.deepEqual(normalized.config, { version: 2, asset_id: 7, material_indices: [3, 0, 2],
    sku_colors: { 10: '#ff0000', 11: '#abcdef' }, default_pose: 'closed' });
  assert.deepEqual(normalized.colors, [{ skuKey: '10', label: 'Red', hex: '#ff0000' }, { skuKey: '11', label: 'Blue', hex: '#abcdef' }]);
  assert.equal(normalized.defaultSkuKey, '11');
  assert.equal(allowedModelColor(normalized, 11), '#abcdef');
  assert.deepEqual(product, before);
  candidate.default_sku_key = '12';
  assert.equal(normalizeProductModel(product).defaultSkuKey, '10');
  product.is_listed = false;
  assert.deepEqual(normalizeProductModel(product).config.sku_colors, { 11: '#abcdef' });
  assert.equal(normalizeProductModel(product).defaultSkuKey, '11');
});

test('v2 missing empty or malformed material lists keep the model and pose without any colors', () => {
  for (const material_indices of [undefined, [], null, 0, '0', [0, '1'], [0, -1], [0, 1.5], [0, null], [0, NaN], [0, Infinity], new Array(2)]) {
    const product = raw();
    product.model.config = { version: 2, asset_id: 7, material_indices, material_index: 0,
      camera_direction: [1, 2, 3], default_pose: 'open', sku_colors: { 10: '#fff' } };
    const normalized = normalizeProductModel(product);
    assert.equal(normalized.id, 7);
    assert.deepEqual(normalized.config, { version: 2, asset_id: 7, material_indices: [], sku_colors: {}, default_pose: 'open' });
    assert.deepEqual(normalized.colors, []);
    assert.equal(normalized.defaultSkuKey, '');
  }
});

test('both config versions require explicit numeric version and matching positive asset binding', () => {
  for (const version of [1, 2]) {
    const product = raw();
    const config = { version, asset_id: 7, material_index: 0, material_indices: [0, 1], sku_colors: { 10: '#fff' } };
    product.model.config = JSON.stringify(config);
    assert.equal(normalizeProductModel(product).config?.version, version);
    for (const patch of [{ version: undefined }, { version: String(version) }, { version: 3 }, { asset_id: 0 }, { asset_id: true }, { asset_id: 8 }, { asset_id: '7x' }]) {
      product.model.config = { ...config, ...patch };
      const normalized = normalizeProductModel(product);
      assert.equal(normalized.config, null);
      assert.deepEqual(normalized.colors, []);
      assert.equal(normalized.defaultSkuKey, '');
    }
  }
});

test('v1 preserves its scalar schema and never falls back to a v2 material list', () => {
  for (const material_index of [null, undefined, -1, 0.5, '0', true]) {
    const product = raw();
    product.model.config = { version: 1, asset_id: 7, material_index, material_indices: [0, 1],
      camera_direction: [1, 2, 3], default_pose: 'closed', sku_colors: { 10: '#fff' } };
    const normalized = normalizeProductModel(product);
    assert.deepEqual(normalized.config, { version: 1, asset_id: 7, material_index: null, sku_colors: {}, default_pose: 'closed' });
    assert.deepEqual(normalized.colors, []);
    assert.equal(normalized.defaultSkuKey, '');
  }
});

test('v2 detail normalization accepts flat JSON config and live default_sku_id fallback', () => {
  const product = raw();
  product.product_group_data = [{ id: 11, color: 'Blue' }];
  product.model_config = JSON.stringify({ version: 2, asset_id: 7, material_indices: [0, 2],
    default_sku_id: 11, default_pose: 'unsafe', camera_direction: [0, 0, 1], sku_colors: { 10: '#fff', 11: '#123456' } });
  const normalized = normalizeProduct(product);
  assert.deepEqual(normalized.modelData.config, { version: 2, asset_id: 7, material_indices: [0, 2], sku_colors: { 10: '#ffffff', 11: '#123456' } });
  assert.equal(normalized.modelData.defaultSkuKey, '11');
  assert.deepEqual(buildProductDetailPayload(normalized).modelData, normalized.modelData);
});

test('only listed non-deleted active SKUs can be recolored, including the current product', () => {
  const product = raw();
  product.product_group_data = [{ id: 11, is_listed: false }, { id: 12, status: 0 }, { id: 13, status: 'inactive' }, { id: 14, deleted_at: '2026-01-01' }, { id: 15, status: 'active', deleted_at: null }];
  product.model.config = { version: 1, asset_id: 7, material_index: 0, sku_colors: Object.fromEntries([10, 11, 12, 13, 14, 15].map(id => [id, '#ffffff'])) };
  assert.deepEqual(normalizeProductModel(product).colors.map(c => c.skuKey), ['10', '12', '15']);
  product.is_listed = 0;
  assert.deepEqual(normalizeProductModel(product).colors.map(c => c.skuKey), ['12', '15']);
});

test('an excluded root SKU cannot be re-admitted by group duplicates or selected as default', () => {
  for (const version of [1, 2]) {
    for (const exclusion of [{ is_hidden: 1 }, { is_listed: false }, { is_deleted: 1 }, { deleted_at: '2026-01-01' }, { status: 'inactive' }]) {
      for (const defaultField of ['default_sku_key', 'default_sku_id']) {
        const product = Object.assign(raw(), { status: 0 }, exclusion);
        product.product_group_data = [{ id: '10', color: 'Duplicate Red', status: 0 }, { id: 11, color: 'Blue', status: '0' }];
        product.model.config = { version, asset_id: 7,
          ...(version === 1 ? { material_index: 0 } : { material_indices: [0, 2] }),
          [defaultField]: '10', sku_colors: { 10: '#f00', 11: '#00f' } };
        const normalized = normalizeProductModel(product);
        assert.deepEqual(normalized.colors, [{ skuKey: '11', label: 'Blue', hex: '#0000ff' }]);
        assert.deepEqual(normalized.config.sku_colors, { 11: '#0000ff' });
        assert.equal(normalized.defaultSkuKey, '11');
        assert.equal(allowedModelColor(normalized, '10'), null);
        product.product_group_data.pop();
        const excludedOnly = normalizeProductModel(product);
        assert.deepEqual(excludedOnly.colors, []);
        assert.deepEqual(excludedOnly.config.sku_colors, {});
        assert.equal(excludedOnly.defaultSkuKey, '');
      }
    }
  }
});

test('an excluded first group SKU remains excluded despite a later live same-ID row', () => {
  for (const version of [1, 2]) {
    for (const exclusion of [{ is_hidden: 1 }, { is_listed: 0 }, { is_deleted: true }, { deleted_at: '2026-01-01' }, { status: false }]) {
      const product = { ...raw(), status: '0' };
      product.product_group_data = [{ id: 11, color: 'Excluded Blue', ...exclusion },
        { id: '11', color: 'Duplicate Blue', status: 0 }, { id: 12, color: 'Green', status: 0 }];
      product.model.config = { version, asset_id: 7,
        ...(version === 1 ? { material_index: 0 } : { material_indices: [0, 2] }),
        default_sku_key: '11', sku_colors: { 10: '#f00', 11: '#00f', 12: '#0f0' } };
      const normalized = normalizeProductModel(product);
      assert.deepEqual(normalized.colors.map(c => c.skuKey), ['10', '12']);
      assert.deepEqual(normalized.config.sku_colors, { 10: '#ff0000', 12: '#00ff00' });
      assert.equal(normalized.defaultSkuKey, '10');
      assert.equal(allowedModelColor(normalized, '11'), null);
    }
  }
});

test('normal status zero and first authoritative labels survive later conflicting duplicate rows', () => {
  for (const version of [1, 2]) {
    const product = { ...raw(), status: 0 };
    product.product_group_data = [{ id: '10', color: 'Replacement Red', is_hidden: 1 },
      { id: 11, color: 'First Blue', status: '0' }, { id: '11', color: 'Replacement Blue', is_deleted: 1 }];
    product.model.config = { version, asset_id: 7,
      ...(version === 1 ? { material_index: 0 } : { material_indices: [0, 2] }),
      default_sku_key: '11', sku_colors: { 10: '#f00', 11: '#00f' } };
    const before = structuredClone(product);
    const normalized = normalizeProductModel(product);
    assert.deepEqual(normalized.colors, [{ skuKey: '10', label: 'Red', hex: '#ff0000' },
      { skuKey: '11', label: 'First Blue', hex: '#0000ff' }]);
    assert.equal(normalized.defaultSkuKey, '11');
    assert.deepEqual(product, before);
  }
});

test('invalid group IDs do not claim authority over later valid SKUs', () => {
  const product = raw();
  product.product_group_data = [null, undefined, {}, { id: 0 }, { id: '11x', is_hidden: 1 },
    { id: 11, color: 'Blue', status: 0 }];
  product.model.config = { version: 2, asset_id: 7, material_indices: [0, 2],
    default_sku_key: '11', sku_colors: { 10: '#f00', 11: '#00f' } };
  const normalized = normalizeProductModel(product);
  assert.deepEqual(normalized.colors.map(c => c.skuKey), ['10', '11']);
  assert.equal(normalized.defaultSkuKey, '11');
});

test('public detail normal status zero keeps all configured colors and backend default without admitting hidden SKUs', () => {
  const product = { id: 13, color: '咖色', status: 0, model: { id: 4, url },
    product_group_data: [{ id: 13, color: '咖色', status: 0 }, { id: 12, color: '橙色', status: '0' },
      { id: 10, color: '红色', status: 0 }, { id: 14, color: '蓝色', status: 0 }, { id: 11, color: '黄色', status: 0 },
      { id: 15, color: 'Hidden', status: 0, is_hidden: 1 }, { id: 16, color: 'Deleted', status: 0, is_deleted: 1 },
      { id: 17, color: 'Unlisted', status: 0, is_listed: false }, { id: 18, color: 'Disabled', status: false }],
    model_config: { version: 1, asset_id: 4, material_index: 3, default_sku_key: '10',
      sku_colors: { 13: '#723808', 12: '#F36A30', 10: '#E31C1C', 14: '#1480AD', 11: '#FBDF2D',
        15: '#ffffff', 16: '#ffffff', 17: '#ffffff', 18: '#ffffff', 999: '#ffffff' } } };
  const model = normalizeProductModel(product);
  assert.equal(model.config.material_index, 3);
  assert.deepEqual(model.colors.map(c => c.label), ['咖色', '橙色', '红色', '蓝色', '黄色']);
  assert.equal(model.defaultSkuKey, '10');
  assert.equal(allowedModelColor(model, '14'), '#1480ad');
});

test('modelData is additive to existing product fields and detail payload', () => {
  const product = normalizeProduct(raw());
  assert.equal(product.modelUrl, '');
  assert.equal(product.modelData.id, 7);
  assert.deepEqual(buildProductDetailPayload(product).modelData, product.modelData);
  assert.equal(normalizeProduct({ has_model: 1 }).hasModel, true);
  assert.equal(normalizeProduct({ has_model: 1 }).modelData, null);
});

test('product normalization no longer exports obsolete geometry or animation helpers', () => {
  assert.equal(modelApi.frameModel, undefined);
  assert.equal(modelApi.normalizedAnimationSamples, undefined);
});
