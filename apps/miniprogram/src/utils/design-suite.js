import { specTags } from './design-terms.js';

const tabs = { all: '全部', box: '礼盒', bag: '提袋', pouch: '泡袋', model: '3D立体' };
const clean = key => key.replace(/[-_]/g, '').toLowerCase();

function pouchProduct(item) {
  const keys = Object.keys(item.faces || {});
  if (item.packageType === "pouch" || /pouch|泡袋/i.test(item.product_kind)) return true;
  if (/^(box|bag|gift_box|礼盒|提袋)$/i.test(item.product_kind)) return false;
  return /pouch|泡袋/i.test((item.templateId || '') + (item.productPreview?.title || ''))
    || (!keys.some(k => /bag|box/i.test(k)) && /泡袋/.test(item.title))
    || keys.some(k => /^(backleft|backright|gusset)/.test(clean(k)));
}

export function isPouch(item) {
  return pouchProduct(item) || Object.keys(item.faces || {}).some(k => clean(k).startsWith('pouch'));
}

export function suiteStyle(style) {
  const tiles = [], pouches = [], cards = [], models = [], renders = [];
  const rank = face => face.type === 'bag' ? 3 : ({ front: 0, back: 1 })[clean(face.key)] ?? 2;
  for (let idx = 0; idx < style.items.length; idx++) {
    const item = style.items[idx];
    const custom = item.templateId === 'custom:gift-box';
    if (!custom && item.render3d && item.productPreview?.hasModel !== false)
      renders.push({ version: item.versionId, title: item.productPreview?.title || item.title });
    const kind = item.packageType || item.product_kind || '';
    const pouch = pouchProduct(item);
    const bag = {}, parts = {}, innerByHash = new Map();
    const itemTiles = [];
    for (const [key, id] of Object.entries(item.faces)) {
      const k = clean(key);
      const face = { id, key, version: item.versionId, hash: item.resources[id].sha256, ratio: item.resources[id].width / item.resources[id].height,
        name: item.productPreview?.names?.[key] || '', src: '' };
      if (/^(bag|carrybag|handbag)/.test(k) || kind === 'bag') {
        bag[k.replace(/^(carrybag|handbag|bag)/, '') || 'front'] = face;
      } else if (pouch || k.startsWith('pouch')) {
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
        if (/^inner[123]$/.test(k)) {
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
    const front = bag.front || bag.back || bag.side;
    if (front) {
      const diff = custom ? bag.front && bag.back : item.bag_diff_sides === true && bag.back && bag.back.hash !== front.hash;
      const name = custom && !bag.front ? '提袋背面' : diff ? '提袋正面' : '提袋';
      itemTiles.push({ ...front, type: 'bag', name });
      if (diff) itemTiles.push({ ...bag.back, type: 'bag', name: '提袋背面' });
    }
    itemTiles.sort((a, b) => rank(a) - rank(b));
    if (itemTiles.length) {
      tiles.push(...itemTiles);
      const boxTitle = item.displayTitle || item.productPreview?.title || item.title || '礼盒';
      cards.push({
        id: (item.versionId || 'item-' + idx) + ':box',
        versionId: item.versionId || '',
        kind: 'box',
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
    const shared = item.pouch_shared_side !== false;
    column(shared ? '侧面 · 左右相同' : '左侧', parts.side || parts.sideleft || parts.sharedside || parts.left || (shared && parts.sideright));
    if (!shared) column('右侧', parts.sideright || parts.right);
    const used = columns.flatMap(c => c.images);
    for (const f of Object.values(parts)) {
      if (!used.includes(f) && !/side|gusset|right|left/i.test(f.key)) column(f.name || f.key, f);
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
      pouches.push(pouchCard);
      cards.push(pouchCard);
    }
    if (!custom && item.has_3d_model && item.glb_url) models.push(item.versionId);
  }
  tiles.sort((a, b) => rank(a) - rank(b));
  const types = new Set(['all', ...tiles.map(t => t.type)]);
  if (pouches.length) types.add('pouch');
  if (models.length) types.add('model');
  const displayTitle = style.displayTitle || style.items[0]?.displayTitle || style.items[0]?.title;
  return { name: style.name, displayTitle, specs: specTags(style.items), hasPouch: style.items.some(isPouch),
    hasCustomBox: style.items.some(item => item.templateId === 'custom:gift-box'), tiles, pouches, cards, models, renders,
    tabs: Object.keys(tabs).filter(id => types.has(id)).map(id => ({ id, name: tabs[id] })) };
}

const FLAT_TABS = new Set(['all', 'box', 'bag', 'pouch']);
let pendingSuiteTab = null;

export function normalizeSuiteTab(tab) {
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
