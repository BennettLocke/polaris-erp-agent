// Pure presentation projection. Keep the same image objects so native snapshot
// downloads can populate src/original without changing the archived 3D maps.
export function legacyItem(manifest) {
  if (manifest.faces) return manifest;
  const faces = {};
  const used = new Set();
  for (const [face, id] of Object.entries(manifest.faceToBoard || {})) {
    const board = manifest.boards?.[id];
    if (board?.flat && !board.blank) {
      faces[face] = board.flat;
      used.add(id);
    }
  }
  for (const [key, board] of Object.entries(manifest.boards || {})) {
    if (board.flat && !board.blank && !used.has(key)) faces[key] = board.flat;
  }
  for (const [key, board] of Object.entries(manifest.carryBag?.boards || {})) {
    const name = /^bag/i.test(key) ? key : 'bag' + key[0].toUpperCase() + key.slice(1);
    if (board.flat && !board.blank) faces[name] = board.flat;
  }
  return { ...manifest, faces, bag_diff_sides: !!manifest.carryBag };
}

function panel(images, name, role) {
  const ratio = images.reduce((n, f) => n + (f.ratio || 1), 0);
  return { images, name, role, ratio, fractions: images.map(f => (f.ratio || 1) / ratio) };
}

function arrange(entry) {
  const main = [], pouches = [], extras = [], inner = [];
  for (const f of entry.tiles || []) {
    const key = (f.key || '').replace(/[-_]/g, '').toLowerCase();
    const number = /^(?:inner|innerbox|smallbox|small)(\d+)$/.exec(key);
    if (number || key === 'smallbox' || key === 'innerbox') {
      inner.push(panel([f], f.count > 1 ? f.name : number ? '小盒 ' + Number(number[1]) : '小盒', 'inner'));
    } else if (f.type === 'bag') {
      const back = /back$/.test(key);
      const name = back ? '手提袋背面' : /front$|bag$/.test(key) ? '手提袋正面' : f.name;
      (name === '手提袋正面' ? main : extras).push(panel([f], name, 'bag'));
    } else if (key === 'front' || key === 'back') {
      main.push(panel([f], key === 'front' ? '礼盒正面' : '礼盒背面', key));
    } else extras.push(panel([f], f.name || f.key, 'extra'));
  }
  const index = f => Number(f.images[0].key.match(/\d+$/)?.[0]);
  inner.sort((a, b) => index(a) - index(b));
  for (const c of entry.columns || []) {
    const label = c.name === '侧面 · 左右相同' ? '共用侧' : c.name;
    pouches.push(panel(c.images, label, 'pouch'));
  }
  // Scale all weights equally so even a pair of narrow panels fills the row (sum >= 1fr).
  const pouchLayout = pouches.map(f => `minmax(0,${f.ratio * 1000}fr)`).join(' ');
  const pouchWidth = `calc(var(--cap) * ${pouches.reduce((n, f) => n + f.ratio, 0)} + ${(pouches.length - 1) * 8}px)`;
  const sides = main.filter(f => f.role !== 'front');
  const portrait = inner.length === 1 && inner[0].ratio < 1 && sides.length > 0;
  let layout = sides.length > 1 ? 'repeat(2,minmax(0,1fr))' : 'minmax(0,1fr)';
  if (portrait) {
    const small = inner.shift();
    // Match the height of a lone companion. For two, reserve 59% for the stack.
    const left = sides.length > 1 ? 59 : Math.min(75, 100 * sides[0].ratio / (sides[0].ratio + small.ratio));
    layout = `minmax(0,${left}fr) minmax(0,${100 - left}fr)`;
    // Cap very thin artwork at the combined height of its neighbours plus the intervening caption.
    const scale = sides.reduce((sum, f) => sum + 1 / f.ratio, 0) * left / (100 - left);
    small.maxWidth = `calc(${100 * scale * small.ratio}% + ${sides.length > 1 ? 32 * small.ratio : 0}px)`;
    main.push(small);
  }
  const sharedInner = inner.length === 1 && inner[0].images[0].count > 1;
  return {
    id: entry.id, displayTitle: entry.displayTitle || entry.title, kind: entry.kind,
    innerLayout: inner.length >= 3 && inner.length !== 4 ? 'repeat(3,minmax(0,1fr))' : 'repeat(2,minmax(0,1fr))',
    pouchLayout, pouchWidth, main, layout, stacked: portrait && sides.length === 2, pouches, extras, inner,
    innerTitle: sharedInner ? '内小盒共用设计' : '内小盒独立设计',
  };
}

export function sheetCards(style, filter = 'all', includeEffects = true) {
  const source = style.cards?.length ? style.cards : [
    ...(style.tiles?.length ? [{ id:'box', kind:'box', displayTitle:style.displayTitle, tiles:style.tiles }] : []),
    ...(style.pouches || []).map(p => ({ ...p, kind:'pouch' })),
  ];
  const result = [];
  const byVersion = new Map();
  for (const entry of source) {
    if (entry.kind === 'pouch' ? !['all','pouch'].includes(filter) : filter === 'pouch') continue;
    const card = arrange(entry);
    if (!(card.main.length || card.inner.length || card.pouches.length || card.extras.length)) continue;
    result.push(card);
    if (!byVersion.has(entry.versionId)) byVersion.set(entry.versionId, card);
  }
  if (includeEffects && filter === 'all') {
    for (const effect of style.effects || []) {
      let card = byVersion.get(effect.version);
      if (!card) {
        card = arrange({ id: effect.version, displayTitle: style.displayTitle });
        result.push(card);
      }
      card.extras.push(panel([effect], effect.name, 'effect'));
    }
  }
  return result;
}

export function sheetHeading(customer, style, fallback) {
  return [...new Set([customer, style].filter(Boolean))].join(' · ') || fallback;
}

export function sheetDetails(style, customer, note) {
  const rows = [];
  if (customer) rows.push(['客户名称', customer]);
  const products = style.products || [];
  const firstProduct = rows.length;
  for (const p of products) {
    const qty = p.quantity > 0 ? (p.quantity + ' ' + (p.unit || '')).trim() : '';
    const value = [p.title, qty].filter(Boolean).join(' · ');
    if (value) rows.push([rows.length === firstProduct ? '礼盒 / 产品' : '', value]);
  }
  const times = products.map(p => typeof p.publishedAt === 'number' ? p.publishedAt * 1000 : Date.parse(p.publishedAt));
  const latest = Math.max(...times.filter(t => Number.isFinite(t) && t < 8640000000000000 - 28800000));
  if (latest > 0) rows.push(['生成时间', new Date(latest + 28800000).toISOString().slice(0,16).replace('T',' ')]);
  const remark = note || products.map(p => p.remark).filter(Boolean).join('；');
  if (remark) rows.push(['备注', remark]);
  return rows;
}
