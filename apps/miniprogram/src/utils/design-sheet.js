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

function arrange(box, pouch, filter) {
  const main = [], pouches = [], extras = [], inner = [];
  for (const f of box?.tiles || []) {
    if (filter !== 'all' && filter !== f.type) continue;
    const key = (f.key || '').replace(/[-_]/g, '').toLowerCase();
    const number = /^(?:inner|innerbox|smallbox|small)(\d+)$/.exec(key);
    if (number) {
      inner.push(panel([f], f.count > 1 ? f.name : '小盒 ' + Number(number[1]), 'inner'));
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
  for (const c of pouch?.columns || []) {
    if (c.name === '正面' || c.name === '完整背面') {
      pouches.push(panel(c.images, c.name === '正面' ? '泡袋正面' : '泡袋背面', 'pouch'));
    } else extras.push(panel(c.images, '泡袋' + c.name, 'extra'));
  }
  const first = box || pouch;
  const split = main.length === 3 && pouches.length === 2;
  const sharedInner = inner.length === 1 && inner[0].images[0].count > 1;
  return {
    id: first.id, displayTitle: first.displayTitle || first.title,
    pouchTitle: box && pouch && pouch.displayTitle !== box.displayTitle ? pouch.displayTitle : '',
    main, pouches, extras, inner, split,
    innerTitle: sharedInner ? '内小盒共用设计' : '内小盒独立设计',
  };
}

export function sheetCards(style, filter = 'all', includeEffects = true) {
  const source = style.cards?.length ? style.cards : [
    ...(style.tiles?.length ? [{ id:'box', kind:'box', displayTitle:style.displayTitle, tiles:style.tiles }] : []),
    ...(style.pouches || []).map(p => ({ ...p, kind:'pouch' })),
  ];
  const boxes = source.filter(c => c.kind !== 'pouch' && filter !== 'pouch');
  const pouches = source.filter(c => c.kind === 'pouch' && ['all','pouch'].includes(filter));
  const pairs = new Map();
  for (const box of boxes) {
    // A single complementary pair forms one suite. With multiple products
    // only join panels belonging to the exact same archive version.
    const match = pouches.find(p => box.versionId && p.versionId === box.versionId)
      || (boxes.length === 1 && pouches.length === 1 ? pouches[0] : null);
    if (match) pairs.set(match, box);
  }
  const result = [];
  const byVersion = new Map();
  for (const entry of source) {
    if (pairs.has(entry)) continue;
    const box = boxes.includes(entry) ? entry : null;
    const pouch = box ? pouches.find(p => pairs.get(p) === box) : pouches.includes(entry) ? entry : null;
    if (!box && !pouch) continue;
    const card = arrange(box, pouch, filter);
    if (!(card.main.length || card.inner.length || card.pouches.length || card.extras.length)) continue;
    result.push(card);
    for (const product of [box, pouch]) if (product) byVersion.set(product.versionId, card);
  }
  if (includeEffects && filter === 'all') {
    for (const effect of style.effects || []) {
      let card = byVersion.get(effect.version);
      if (!card) {
        card = arrange({ id: effect.version, displayTitle: style.displayTitle }, null, filter);
        result.push(card);
      }
      card.extras.push(panel([effect], effect.name, 'effect'));
    }
  }
  return result;
}

export function sheetDetails(style, customer, note) {
  const rows = [];
  if (customer) rows.push(['客户名称', customer]);
  const products = style.products || [];
  for (const [i, p] of products.entries()) {
    const qty = p.quantity > 0 ? (p.quantity + ' ' + (p.unit || '')).trim() : '';
    rows.push([i ? '' : '礼盒 / 产品', [p.title, qty].filter(Boolean).join(' · ')]);
  }
  const times = products.map(p => typeof p.publishedAt === 'number' ? p.publishedAt * 1000 : Date.parse(p.publishedAt));
  const latest = Math.max(...times.filter(t => Number.isFinite(t) && t < 8640000000000000 - 28800000));
  if (latest > 0) rows.push(['生成时间', new Date(latest + 28800000).toISOString().slice(0,16).replace('T',' ')]);
  const remark = note || products.map(p => p.remark).filter(Boolean).join('；');
  if (remark) rows.push(['备注', remark]);
  return rows;
}
