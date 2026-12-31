import { getModelMaterialIndices } from './model-materials.js';

const MODEL_HOSTS = ['img.513sjbz.com'];
const text = (value) => String(value ?? '').trim();

function positiveId(value) {
  if (!['number', 'string'].includes(typeof value) || !/^\d+$/.test(text(value))) return 0;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

export function isTrustedModelUrl(value) {
  // Mini programs do not consistently provide the browser URL constructor.
  const match = /^https:\/\/([^/?#]+)(\/[^#\s\\]*)$/i.exec(text(value));
  return Boolean(match && MODEL_HOSTS.includes(match[1].toLowerCase()));
}

function objectConfig(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function finiteVector(value, positive = false) {
  return Array.isArray(value) && value.length === 3 && value.every(v => typeof v === 'number' && Number.isFinite(v) && (!positive || v > 0));
}

function hexColor(value) {
  const color = text(value).toLowerCase();
  if (/^#[\da-f]{6}$/.test(color)) return color;
  if (/^#[\da-f]{3}$/.test(color)) return '#' + [...color.slice(1)].map(c => c + c).join('');
  return '';
}

function isLiveSku(sku) {
  if (!sku || typeof sku !== 'object') return false;
  if (['is_delete', 'is_deleted', 'deleted', 'hidden', 'is_hidden'].some(key => [true, 1, '1'].includes(sku[key]))) return false;
  if (sku.deleted_at && sku.deleted_at !== '0') return false;
  if (sku.status !== undefined && ![0, '0', 1, '1', true, 'active', 'published', 'listed', 'enabled', 'on', 'available', 'normal', 'live'].includes(sku.status)) return false;
  return !['is_shelves', 'is_listed', 'is_visible', 'visible', 'is_show', 'enabled'].some(key => [false, 0, '0'].includes(sku[key]));
}

function skuId(sku) {
  return positiveId(sku.id ?? sku.goods_id ?? sku.product_id ?? sku.sku_id);
}

export function normalizeProductModel(raw = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const model = objectConfig(raw.model) || {};
  const id = positiveId(model.id ?? model.asset_id ?? raw.model_id);
  const url = text(model.url || raw.model_url);
  if (!id || !isTrustedModelUrl(url)) return null;
  const candidate = objectConfig(model.config ?? raw.model_config);
  let config = null;
  const colors = [];
  if (candidate && [1, 2].includes(candidate.version) && positiveId(candidate.asset_id) === id) {
    const materialIndices = getModelMaterialIndices(candidate);
    const live = new Map();
    const seen = new Set();
    for (const sku of [raw, ...(Array.isArray(raw.product_group_data) ? raw.product_group_data : [])]) {
      const id = sku && skuId(sku);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (isLiveSku(sku)) live.set(String(id), sku);
    }
    const skuColors = objectConfig(candidate.sku_colors) || {};
    for (const [key, sku] of live) {
      if (!materialIndices.length || !Object.prototype.hasOwnProperty.call(skuColors, key)) continue;
      const entry = skuColors[key];
      const hex = hexColor(typeof entry === 'string' ? entry : entry?.hex);
      if (hex) colors.push({ skuKey: key, label: text(sku.color || sku.color_name || sku.spec || sku.title || key), hex });
    }
    config = { version: candidate.version, asset_id: id,
      ...(candidate.version === 2 ? { material_indices: materialIndices } : { material_index: materialIndices[0] ?? null }),
      sku_colors: Object.fromEntries(colors.map(c => [c.skuKey, c.hex])) };
    if (candidate.version === 2) {
      const overrides = {};
      for (const { skuKey } of colors) {
        const row = objectConfig(candidate.material_colors?.[skuKey]);
        for (const index of materialIndices) {
          const tone = hexColor(row?.[index]);
          if (tone) (overrides[skuKey] ??= {})[index] = tone;
        }
      }
      if (Object.keys(overrides).length) config.material_colors = overrides;
      const fixed = candidate.lining, tone = hexColor(fixed?.color);
      const indices = getModelMaterialIndices({ version: 2, material_indices: fixed?.indices });
      if (tone && indices.length && indices.every(i => !materialIndices.includes(i))) {
        config.lining = { indices, color: tone };
      }
    }
    if (['open', 'closed'].includes(candidate.default_pose)) config.default_pose = candidate.default_pose;
  }
  const ar = objectConfig(model.ar_config ?? raw.ar_config ?? raw.model_ar_config);
  const arConfig = ar && ar.version === 1 && positiveId(ar.asset_id) === id
    && typeof ar.meters_per_unit === 'number' && Number.isFinite(ar.meters_per_unit) && ar.meters_per_unit > 0 && ar.meters_per_unit <= 1000
    && finiteVector(ar.rotation_deg) && finiteVector(ar.origin_offset) && finiteVector(ar.size_mm, true) && ar.size_mm.every(v => v <= 10000)
    ? { version: 1, asset_id: id, meters_per_unit: ar.meters_per_unit, rotation_deg: [...ar.rotation_deg], origin_offset: [...ar.origin_offset], size_mm: [...ar.size_mm] } : null;
  const defaultKey = text(candidate?.default_sku_key ?? candidate?.default_sku_id ?? skuId(raw));
  const nonnegativeInteger = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0;
  return {
    id, url,
    byteSize: nonnegativeInteger(model.byte_size ?? raw.model_byte_size),
    animationCount: nonnegativeInteger(model.animation_count ?? raw.model_animation_count),
    config, arConfig, colors,
    ...(model.schemaVersion === 4 ? {
      packageType: model.packageType, schemaVersion: 4, sealStyle: model.sealStyle, size_mm: model.size_mm,
      designAreas: model.designAreas, modelLayout: model.modelLayout, animations: model.animations,
      modelSha256: model.modelSha256 ?? model.sha256, contractRevision: model.contractRevision,
      designRegions: model.designRegions, pouchSharedSide: candidate?.pouch_shared_side !== false,
    } : {}),
    ...(model.schemaVersion === 3 && model.packageType === 'pouch' ? {
      packageType: 'pouch', schemaVersion: 3, sealStyle: model.sealStyle, size_mm: model.size_mm,
      designRegions: model.designRegions, pouchSharedSide: candidate?.pouch_shared_side !== false,
    } : {}),
    ...(raw.render_profile?.version === 2 ? { renderProfile: raw.render_profile } : {}),
    defaultSkuKey: colors.some(c => c.skuKey === defaultKey) ? defaultKey : colors[0]?.skuKey || '',
  };
}

export function allowedModelColor(model, skuKey) {
  const entry = model?.colors?.find(color => color.skuKey === String(skuKey));
  return entry ? hexColor(entry.hex) || null : null;
}

