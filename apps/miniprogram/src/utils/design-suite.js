import { specTags } from './design-terms.js';

const tabs = { all: '全部', box: '礼盒', pouch: '泡袋', model: '3D立体' };
const clean = (key = "") => key.replace(/[-_]/g, '').toLowerCase();

// Mirror archive.product_rank for historical snapshots and locally assembled batches.
export function productRank(item) {
  const keys = Object.keys(item.faces || {}).map(clean);
  const kind = item.product_kind || item.packageType || item.productPreview?.packageType;
  if (/^(pouch|泡袋)$/i.test(kind) || (keys.length && keys.every(k => k.startsWith('pouch')))) return 2;
  if (/^(bag|carry_bag|handbag|提袋|手提袋)$/i.test(kind)
    || (keys.length && keys.every(k => /^(bag|carrybag|handbag)/.test(k)))) return 1;
  if (/^(box|gift_box|礼盒)$/i.test(kind)) return 0;
  return /pouch|泡袋/i.test((item.templateId || '') + (item.productPreview?.title || ''))
    || (!keys.some(k => /bag|box/i.test(k)) && /泡袋/.test(item.title))
    || keys.some(k => /^(backleft|backright|gusset)/.test(k)) ? 2 : 0;
}

export function isPouch(item) {
  return productRank(item) === 2 || Object.keys(item.faces || {}).some(k => clean(k).startsWith('pouch'));
}

export function suiteStyle(style) {
  const items = [...style.items].sort((a,b) => productRank(a) - productRank(b));
  const tiles = [], pouches = [], cards = [], models = [], renders = [];
  const rank = face => face.type === 'bag' ? 3 : ({ front: 0, back: 1 })[clean(face.key)] ?? 2;
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const custom = item.templateId === 'custom:gift-box';
    if (!custom && item.render3d && item.productPreview?.hasModel !== false)
      renders.push({ version: item.versionId, title: item.productPreview?.title || item.title });
    const kind = productRank(item);
    const bag = {}, parts = {}, innerByHash = new Map();
    const itemTiles = [];
    for (const [key, id] of Object.entries(item.faces || {})) {
      const k = clean(key);
      const resource = item.resources?.[id] || {};
      const face = { id, key, version: item.versionId, hash: resource.sha256, url: resource.url,
        ratio: resource.width > 0 && resource.height > 0 ? resource.width / resource.height : 1,
        name: item.productPreview?.names?.[key] || '', src: '' };
      if (/^(bag|carrybag|handbag)/.test(k) || kind === 1) {
        bag[k.replace(/^(carrybag|handbag|bag)/, '') || 'front'] = face;
      } else if (kind === 2 || k.startsWith('pouch')) {
        const part = k.replace(/^pouch/, '').replace('gusset', 'side').replace(/^(left|right)(side|back)$/, '$2$1');
        const id = part.replace(/^side(left|right)$/, '$1').replace(/^(side|sharedside)$/, 'left');
        const region = item.designRegions?.find(r => clean(r.id || r.regionKey) === id);
        if (region && region.uvChannel === 0) {
          const width = region.widthMm ?? region.width_mm, height = region.heightMm ?? region.height_mm;
          if (width > 0 && height > 0) Object.assign(face, { ratio: width / height, width, height,
            materialIndex: region.materialIndex, uvChannel: 0, sealMarginsMm: region.sealMarginsMm ?? region.sealMargins_mm });
        }
        parts[part] = face;
      } else {
        face.type = 'box';
        face.name ||= ({ front: '主盒正面', back: '主盒背面', lid: '盒盖', top: '顶面', bottom: '底面',
          left: '左侧', right: '右侧', inner: '内衬' })[k] || (/small|inner/.test(k) ? '小盒' + k.replace(/[^0-9]/g, '') : '礼盒 · ' + key);
        if (/^(inner|innerbox|smallbox|small)\d+$/.test(k)) {
          const hash = item.face_shas?.[key]?.trim() || face.hash?.trim();
          if (hash) {
            const shared = innerByHash.get(hash);
            if (shared) {
              shared.count++;
              shared.name = '小盒（×' + shared.count + ' 共用）';
              continue;
            }
            face.count = 1;
            innerByHash.set(hash, face);
          }
        }
        itemTiles.push(face);
      }
    }
    const front = bag.front || bag.back;
    if (front) {
      const distinct = item.bag_diff_sides === true || (item.schemaVersion === 2 && item.bag_diff_sides == null);
      const diff = bag.front && bag.back && (custom || (distinct && (!bag.back.hash || bag.back.hash !== front.hash)));
      const name = !bag.front ? '提袋背面' : diff ? '提袋正面' : '提袋';
      itemTiles.push({ ...front, type: 'bag', name });
      if (diff) itemTiles.push({ ...bag.back, type: 'bag', name: '提袋背面' });
    }
    for (const [key, face] of Object.entries(bag)) {
      if (!['front', 'back'].includes(key))
        itemTiles.push({ ...face, type: 'bag', name: face.name || (key === 'side' ? '手提袋侧面' : face.key) });
    }
    itemTiles.sort((a, b) => rank(a) - rank(b));
    if (itemTiles.length) {
      tiles.push(...itemTiles);
      const boxTitle = item.displayTitle || item.productPreview?.title || item.title || '礼盒';
      cards.push({
        id: (item.versionId || 'item-' + idx) + ':box',
        versionId: item.versionId || '',
        kind: itemTiles.every(f => f.type === 'bag') ? 'bag' : 'box',
        title: boxTitle,
        displayTitle: boxTitle,
        tiles: itemTiles,
      });
    }
    const columns = [];
    function column(name, ...faces) {
      const images = faces.filter(Boolean);
      if (images.length) columns.push({ name, images, ratio: images.reduce((n, f) => n + f.ratio, 0) });
    }
    column('正面', parts.front);
    if (parts.back) column('完整背面', parts.back);
    else column('完整背面', parts.backleft || parts.leftback, parts.backright || parts.rightback);
    const shared = item.pouch_shared_side ?? (item.schemaVersion !== 2);
    column(shared ? '侧面 · 左右相同' : '左侧', parts.side || parts.sideleft || parts.sharedside || parts.left || (shared && (parts.sideright || parts.right)));
    if (!shared) column('右侧', parts.sideright || parts.right);
    const used = columns.flatMap(c => c.images);
    for (const f of Object.values(parts)) {
      const mirrored = shared && /^(pouch)?(side|gusset)?(left|right)(side|gusset)?$/.test(clean(f.key));
      if (!used.includes(f) && !mirrored) column(f.name || f.key, f);
    }
    if (columns.length) {
      const pouchTitle = item.displayTitle || item.productPreview?.title || item.title || '泡袋';
      const pouchCard = {
        id: (item.versionId || 'item-' + idx) + ':pouch',
        versionId: item.versionId || '',
        kind: 'pouch',
        title: pouchTitle,
        displayTitle: pouchTitle,
        columns,
      };
      const flat = item.pouchFlat === 'pouch_flat' && item.resources?.pouch_flat;
      if (flat?.url && flat.width > 0 && flat.height > 0) {
        pouchCard.flat = { id: 'pouch_flat', key: 'pouchFlat', version: item.versionId,
          url: flat.url, thumbnail: flat.thumbnailUrl, ratio: flat.width / flat.height, src: '' };
      }
      pouches.push(pouchCard);
      cards.push(pouchCard);
    }
    if (!custom && item.has_3d_model && item.glb_url) models.push(item.versionId);
  }
  tiles.sort((a, b) => rank(a) - rank(b));
  const types = new Set(['all']);
  if (tiles.length) types.add('box');
  if (pouches.length) types.add('pouch');
  if (models.length) types.add('model');
  const order = { box: 0, bag: 1, pouch: 2 };
  cards.sort((a,b) => order[a.kind] - order[b.kind]);
  const displayTitle = style.displayTitle || items[0]?.displayTitle || items[0]?.title;
  const products = items.map(item => ({
    title: item.productPreview?.title || item.title || item.displayTitle,
    quantity: item.planned_quantity, unit: item.planned_unit,
    publishedAt: item.publishedAt, remark: item.publicRemark,
  }));
  const effects = items.filter(item => item.render3d && item.resources?.[item.render3d]?.url)
    .map(item => ({ version: item.versionId, url: item.resources[item.render3d].url, name: '效果图', key: 'render3d' }));
  return { name: style.name, styleName: items[0]?.style_group_name ?? style.name, versionId: items[0]?.versionId,
    displayTitle, products, effects, specs: specTags(items), hasPouch: items.some(isPouch),
    hasCustomBox: items.some(item => item.templateId === 'custom:gift-box'), tiles, pouches, cards, models, renders,
    tabs: Object.keys(tabs).filter(id => types.has(id)).map(id => ({ id, name: tabs[id] })) };
}

export function sheetTabs(style) {
  return ['all', 'box', 'pouch'].map(id => ({
    id, name: tabs[id], disabled: !style.tabs.some(tab => tab.id === id),
  }));
}

const FLAT_TABS = new Set(['all', 'box', 'bag', 'pouch']);
let pendingSuiteTab = null;

export function normalizeSuiteTab(tab) {
  if (tab === 'bag') return 'box';
  return FLAT_TABS.has(tab) ? tab : '';
}

export function extractSuiteTabMessage(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const item = messages[i];
    if (item && item.type === 'suite-tab' && FLAT_TABS.has(item.tab)) {
      const style = Number.isInteger(item.style) && item.style >= 0 ? item.style : 0;
      return { tab: item.tab, style };
    }
  }
  return null;
}

export function setPendingSuiteTab(payload) {
  if (!payload || !FLAT_TABS.has(payload.tab)) return null;
  pendingSuiteTab = {
    tab: payload.tab,
    style: Number.isInteger(payload.style) && payload.style >= 0 ? payload.style : 0,
  };
  return pendingSuiteTab;
}

export function consumePendingSuiteTab() {
  const value = pendingSuiteTab;
  pendingSuiteTab = null;
  return value;
}
