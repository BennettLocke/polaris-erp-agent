// Deliberately public, fictional samples. These handles are NOT access tokens for real orders.
const samples = [
  { key: 'cloud', number: 'SJ-D1003', client: '云涧茶舍', title: '云涧三茗', kind: 'three', separate: true, initial: 'live' },
  { key: 'rock', number: 'SJ-D1002', client: '丹霞茶业', title: '丹霞岩韵', kind: 'half', initial: 'draft' },
  { key: 'mist', number: 'SJ-D1001', client: '山岚茶室', title: '山岚茶礼', kind: 'three', initial: 'expired' },
];
const models = {
  half: { id: 15, label: '喜悦 · 半斤', board: [350, 223], indices: [1, 2, 3],
    url: 'https://img.513sjbz.com/product_models/20261216/ba4630b22ad64960a9f7499e231f194c.glb',
    colors: [['10', '#C11515'], ['12', '#E15C09']] },
  three: { id: 16, label: '喜悦 · 三小盒', board: [280, 205], indices: [3, 2],
    url: 'https://img.513sjbz.com/product_models/20261219/0e27872ddd804482869740ac5414ec27.glb',
    colors: [['653', '#266F76'], ['651', '#F94D00']] },
};
const WEEK = 7 * 86400000;
const PREFIX = 'sj-design-sample-v1-';
export const designStatuses = { all: '全部', live: '分享中', draft: '未分享', expired: '已失效' };

export function demoBuild() {
  try {
    return ['develop', 'trial'].includes(wx.getAccountInfoSync().miniProgram.envVersion);
  } catch { return false; }
}

export function canManageDesignDemo(loggedIn, role) {
  return demoBuild() && !!loggedIn && role === 'admin';
}

export function sampleProof(key, version) {
  const item = samples.find(s => s.key === key);
  if (!item || ![1, 2].includes(version)) return null;
  const spec = models[item.kind];
  const [skuKey, color] = spec.colors[item.key === 'mist' ? 2 - version : version - 1];
  // Both versions share the same print plates; V2 changes the stock colour.
  const edition = key + '1';
  const faces = { front: edition, back: item.kind + '-back' };
  const boards = [];
  function add(id, name, size) {
    boards.push({ id, name, size, src: '/static/proof/' + faces[id] + '-' + skuKey + '.jpg' });
  }
  add('front', '正面', spec.board);
  add('back', '背面', spec.board);
  if (item.kind === 'three') {
    for (let i = 1; i <= 3; i++) {
      const id = 'inner' + i;
      faces[id] = item.separate ? id : 'inner1';
      if (item.separate || i === 1) add(id, item.separate ? '小盒 ' + i : '小盒共用', [64, 150]);
    }
  }
  return { title: item.title, version, label: spec.label, skuKey, color, boards,
    productCode: item.kind === 'half' ? 'SJ1045' : 'SJ1336',
    colorName: { 10: '红色', 12: '橙色', 653: '青色', 651: '橙色' }[skuKey],
    model: { id: spec.id, url: spec.url, colors: [{ skuKey, hex: color }],
      config: { version: 2, asset_id: spec.id, material_indices: spec.indices,
        default_pose: 'closed', sku_colors: { [skuKey]: color }, proof: { faces, board: spec.board } } } };
}

export function filterDesigns(orders, query, status) {
  const term = query.trim().toLowerCase();
  return orders.filter(o => (status === 'all' || status === o.status) &&
    [o.number, o.title, o.client, o.label, o.productCode].some(v => v.toLowerCase().includes(term)));
}

function link(key, version, until) {
  return 'demo-' + key + '-' + version + '-' + until;
}

export function previewPath(token) {
  return '/pages/design/preview?s=' + encodeURIComponent(token);
}

// The device that issues a link follows local changes. Other devices only have
// the public snapshot in the card. Replace this adapter when the site is ready.
export function createDesignDemo(storage, now = Date.now) {
  function read(item) {
    const data = storage.getStorageSync(PREFIX + item.key);
    if ([1, 2].includes(data?.version)) return data;
    const until = item.initial === 'live' ? now() + WEEK : 0;
    const initial = { version: 1, until, token: item.initial === 'draft' ? '' : link(item.key, 1, until) };
    storage.setStorageSync(PREFIX + item.key, initial);
    return initial;
  }
  function order(item) {
    const data = read(item);
    const proof = sampleProof(item.key, data.version);
    const status = !data.token ? 'draft' : data.until > now() ? 'live' : 'expired';
    return { ...item, ...data, label: proof.label, productCode: proof.productCode, color: proof.color,
      cover: proof.boards[0].src, status, shareToken: status === 'live' ? link(item.key, data.version, data.until) : '' };
  }
  return {
    list: () => samples.map(order),
    update(key, action, days = 7) {
      const item = samples.find(s => s.key === key);
      if (!item) throw Error('未知演示单');
      const data = { ...read(item) };
      if (action === 'publish') data.version = data.version === 1 ? 2 : 1;
      else if (action === 'issue') {
        if (![1, 7, 30].includes(days) || data.until > now()) throw Error('分享有效期无效');
        data.until = now() + days * 86400000;
        while (data.revoked?.includes(data.until)) data.until++;
        data.token = link(key, data.version, data.until);
      } else if (action === 'revoke' && data.token) {
        data.revoked = [...(data.revoked || []), data.until];
        data.until = 0;
      } else throw Error('未知操作');
      storage.setStorageSync(PREFIX + key, data);
      return order(item);
    },
    resolve(token) {
      const match = /^demo-([a-z]+)-([12])-(\d{1,13})$/.exec(token);
      if (!match || Number(match[3]) <= now()) return null;
      const [, key, version] = match;
      if (!samples.some(s => s.key === key)) return null;
      const local = storage.getStorageSync(PREFIX + key);
      if (local?.revoked?.includes(Number(match[3]))) return null;
      if (local?.until === Number(match[3])) return sampleProof(key, local.version);
      return sampleProof(key, Number(version));
    },
  };
}
