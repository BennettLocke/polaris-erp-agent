import { designError as failure, isDesignPng, validId } from '../api/design-api.js';
import { isPrintedFace } from '../../../shared/packaging-v4.js';
import { legacyItem } from './design-sheet.js';

const size = a => Array.isArray(a) && a.length === 2 && a.every(n => Number.isFinite(n) && n > 0);
const sameSize = (a,b) => size(a) && size(b) && a.every((n,i) => n === b[i]);
const LEGACY_PIXELS = 4096 * 2048, STUDIO_PIXELS = 24000000;
const image = (r, max = LEGACY_PIXELS) => r?.mime === 'image/png' && Number.isInteger(r.width) && Number.isInteger(r.height)
  && r.width > 0 && r.height > 0 && r.width * r.height <= max;

export function checkPng(buffer, r, max) {
  if (!image(r, max) || buffer.byteLength < 33) throw failure();
  const view = new DataView(buffer);
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(16) !== r.width || view.getUint32(20) !== r.height) throw failure();
}

// Signed API URLs stay private. Public archive URLs can be used by native images.
let next = 0;
export function temporaryFiles(api = typeof wx !== 'undefined' ? wx : null) {
  if (typeof api?.getFileSystemManager !== 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const local = new Map();
    const urls = [];
    let disposed = false;
    return {
      async save(id, getBytes, suffix = '.png') {
        if (disposed || !validId(id)) throw failure();
        if (!local.has(id)) {
          local.set(id, getBytes().then(data => {
            if (disposed) throw failure();
            const type = suffix === '.png' ? 'image/png' : suffix === '.json' ? 'application/json' : 'application/octet-stream';
            const url = URL.createObjectURL(new Blob([data], { type }));
            urls.push(url);
            return url;
          }).catch(err => { local.delete(id); throw err; }));
        }
        return local.get(id);
      },
      dispose() {
        disposed = true;
        local.clear();
        for (const url of urls.splice(0)) {
          try { URL.revokeObjectURL(url); } catch { /* Ignore cleanup failure. */ }
        }
      },
    };
  }
  const fs = api.getFileSystemManager();
  const parent = api.env.USER_DATA_PATH + '/design-staff';
  const root = parent + '/' + Date.now() + '-' + (++next);
  try { fs.mkdirSync(root, true); } catch { throw failure('STORAGE'); }
  const local = new Map();
  let disposed = false;
  return {
    async save(id, getBytes, suffix = '.png') {
      if (disposed || !validId(id)) throw failure();
      if (!local.has(id)) {
        const path = root + '/' + id + suffix;
        local.set(id, getBytes().then(data => {
          if (disposed) throw failure();
          try { fs.writeFileSync(path, data); } catch { throw failure('STORAGE'); }
          return path;
        }).catch(err => { local.delete(id); throw err; }));
      }
      return local.get(id);
    },
    dispose() {
      disposed = true;
      local.clear();
      try { fs.rmdirSync(root, true); } catch { /* Already removed by the sandbox. */ }
    },
  };
}

const FACE_NAMES = { front: '正面', back: '背面', left: '左侧', right: '右侧', top: '顶面', bottom: '底面',
  bagFront: '提袋', bagBack: '提袋背面', bagSide: '提袋侧面', bag: '提袋',
  lid: '盒盖', inside: '内部', inner: '内衬', smallBox: '小盒', side: '侧面' };
const FACE_ORDER = ['front', 'back', 'bagFront', 'bag', 'bagBack', 'bagSide'];
const plate = /[-_](art|artwork|grain|uv|gold|mask|multiply|foil|roughness|normal)$/i;
const rank = key => FACE_ORDER.includes(key) ? FACE_ORDER.indexOf(key) : FACE_ORDER.length;
export function faceName(key) {
  if (FACE_NAMES[key]) return FACE_NAMES[key];
  const [, base, n] = /^(.*?)(\d+)$/.exec(key) || [];
  return base && FACE_NAMES[base] ? FACE_NAMES[base] + ' ' + n : '';
}

// Studio orders archive an optional rendered image and one PNG per face, but no model (docs/mini-design-share.md).
function studioSnapshot(client, manifest, api) {
  const { versionId, resources, faces } = manifest;
  const product = manifest.productPreview || {};
  const rendered = product.hasModel !== false && manifest.render3d != null;
  if ((rendered && manifest.render3d !== 'render3d') || !validId(versionId) || !Number.isInteger(manifest.versionNo) || !manifest.title ||
      !faces || typeof faces !== 'object' || !resources || (rendered && !image(resources.render3d, STUDIO_PIXELS))) throw failure();
  const card = (key, resource, name) => {
    const r = resources[resource];
    if (!validId(resource) || !image(r, STUDIO_PIXELS)) throw failure();
    return { id: key, resource, name, size: [r.width, r.height], src: '' };
  };
  const surfaces = product.schemaVersion === 4 ? product.modelLayout?.surfaces : null;
  const order = new Map(surfaces?.map((s, i) => [s.regionKey, i]));
  const previews = new Map(product.modelLayout?.compositeCanvases
    ?.filter(c => product.compositePreviews?.includes(c.flatPreviewKey)).map(c => [c.flatPreviewKey, c.label]));
  const boards = Object.entries(faces)
    .filter(([key, id]) => surfaces
      ? previews.has(key) || (order.has(key) ? isPrintedFace(product, surfaces[order.get(key)]) : key === 'bagFront' || key === 'bagBack')
      : !plate.test(key) && !plate.test(id))
    .sort(([a], [b]) => surfaces ? (order.get(a) ?? 64) - (order.get(b) ?? 64) : rank(a) - rank(b))
    .map(([key, id], i) => {
      if (previews.has(key)) return card(key, id, previews.get(key));
      const label = product.names?.[key];
      if (surfaces && order.has(key)) return card(key, id, surfaces[order.get(key)].label);
      const name = typeof label === 'string' && /[\u3400-\u9fff]/.test(label) ? label : faceName(key);
      return card(key, id, name || '设计面 ' + (i + 1));
    });
  const proof = { studio: true, title: manifest.title, displayTitle: manifest.displayTitle || manifest.title, version: manifest.versionNo, label: manifest.boxLabel || '',
    colorName: manifest.color?.label || '', boards, missingFlat: !boards.length,
    render: rendered ? card('render3d', 'render3d', '效果图') : null,
    product: { title: product.title || manifest.title, image: product.image || '',
      dimensions: Array.isArray(product.dimensions) ? product.dimensions.join(' × ') + ' mm' : '' }, model: null };
  const files = temporaryFiles(api);
  const save = id => files.save(id, async () => {
    if (!client.active) throw failure('LOGIN_REQUIRED');
    const data = await client.download(versionId, id, resources[id]);
    checkPng(data, resources[id], STUDIO_PIXELS);
    return data;
  });
  const original = async id => {
    if (!client.active) throw failure('LOGIN_REQUIRED');
    const r = resources[id];
    if (!image(r, STUDIO_PIXELS)) throw failure();
    return isDesignPng(r.url) && r.url.endsWith('/' + r.sha256 + '.png') ? r.url : save(id);
  };
  return {
    proof,
    dispose: files.dispose,
    flat: i => original(boards[i].resource),
    pouchFlat: () => original(manifest.pouchFlat),
    render: () => save('render3d'),
    scene: () => Promise.reject(failure()),
  };
}

export function designSnapshot(client, manifest, api) {
  if (manifest?.schema === 'studio-v1') return studioSnapshot(client, manifest, api);
  const { versionId, boards, color, faceToBoard, model, layout, resources, render, finish } = manifest;
  const v4 = model?.schemaVersion === 4 && layout?.version === 3;
  if (v4 && (!Array.isArray(layout.surfaces) || !layout.surfaces.length || layout.surfaces.length > 64 ||
      !model.modelSha256 || resources?.[model.glb]?.sha256 !== model.modelSha256)) throw failure();
  if (manifest.schemaVersion !== 1 || !validId(versionId) || !Number.isInteger(manifest.versionNo) ||
      !manifest.title || !manifest.boxLabel || !v4 && (layout?.version !== 2 || layout.surfaces?.length !== 2) ||
      !validId(color?.skuKey) || !/^#[a-f0-9]{6}$/i.test(color.hex) || !Number.isInteger(model?.assetId)) throw failure();
  const sides = v4 ? layout.surfaces.filter(s => {
    const board = boards[faceToBoard[s.regionKey]];
    if (s.required && (!board || board.blank)) throw failure();
    return isPrintedFace(model, s) && board && !board.blank;
  }).map(s => s.regionKey) : ['front','back'];
  if (v4 && (!sides.length || new Set(sides).size !== sides.length ||
      sides.some(k => !/^[a-z][a-zA-Z0-9_-]{0,47}$/.test(k)))) throw failure();
  const entries = sides.map(id => {
    const sheet = faceToBoard[id], b = boards[sheet];
    if (!validId(sheet) || !validId(b?.flat) || !image(resources[b.flat]) || !size(b.sizeMm)) throw failure();
    return { id, name:v4 ? layout.surfaces.find(s => s.id === id)?.label : id === 'front' ? '正面' : '背面', size:b.sizeMm, src:'' };
  });
  const { faces } = legacyItem(manifest);
  for (const [id, rid] of Object.entries(faces)) {
    if (sides.includes(id) || v4 && (id in boards || layout.surfaces.some(s => s.id === id))) continue;
    if (!validId(rid) || !image(resources[rid])) throw failure();
    entries.push({ id, name: faceName(id) || id, size: [resources[rid].width, resources[rid].height], src: '' });
  }
  const proof = { studio: false, title:manifest.title, displayTitle: manifest.displayTitle || manifest.title, version:manifest.versionNo, label:manifest.boxLabel, colorName:color.label,
    skuKey:color.skuKey, boards:entries, model:{ id:model.assetId, config:{} } };
  const files = temporaryFiles(api);
  const save = (id, suffix) => files.save(id, async () => {
    if (!client.active) throw failure('LOGIN_REQUIRED');
    const data = await client.download(versionId, id, resources[id]);
    if (suffix === '.png') checkPng(data, resources[id]);
    return data;
  }, suffix);
  return {
    proof,
    dispose:files.dispose,
    flat: i => {
      const id = faces[entries[i].id], r = resources[id];
      return client.active && isDesignPng(r.url) && r.url.endsWith('/' + r.sha256 + '.png') ? r.url : save(id, '.png');
    },
    async scene() {
      if (model.closedAt !== 'end' || model.defaultPose !== 'closed' || render.engine !== 'three@0.186.1' ||
          !Number.isInteger(render.renderRevision) || !finish.manualStrengthBaked || !finish.multiplyOpacityBaked ||
          ![finish.uvHeightMm, finish.uvGlossPct, finish.grainContrast].every(n => Number.isFinite(n) && n >= 0) ||
          finish.uvHeightMm > 5 || finish.uvGlossPct > 100 || finish.grainContrast > 1 ||
          !Array.isArray(color.indices) || !color.indices.length || !color.indices.every(n => Number.isInteger(n) && n >= 0) ||
          typeof (color.overrides ?? {}) !== 'object' || Array.isArray(color.overrides) ||
          Object.entries(color.overrides ?? {}).some(([index, value]) =>
            !color.indices.some(i => String(i) === index) || typeof value !== 'string' || !/^#[a-f0-9]{6}$/i.test(value))) throw failure();
      const plates = {};
      const surfaces = sides.map(id => {
        const surface = layout.surfaces.find(f => f.id === id);
        const placement = layout.placements.find(p => p.face === id);
        const sheet = faceToBoard[id], b = boards[sheet];
        if (!sameSize(surface?.board, b.sizeMm) || (!v4 && surface.holes?.length !== 0) ||
            placement?.sheet !== sheet || JSON.stringify(placement.matrix) !== '[1,0,0,1,0,0]' || (!v4 && !surface.binding)) throw failure();
        if (v4) return surface;
        return { id, board:surface.board, binding:surface.binding };
      });
      const [path, profile, environment] = await Promise.all([
        save(model.glb, '.glb'), save(render.profile, '.json'), save(render.environment, '.bin'),
      ]);
      for (const sheet of new Set(sides.map(id => faceToBoard[id]))) {
        const { art, mask, multiply } = boards[sheet];
        const { width, height } = resources[mask] || {};
        const files = {};
        for (const key of multiply === null ? [art, mask] : [art, mask, multiply]) {
          const r = resources[key];
          if (!validId(key) || !image(r) || width !== r.width || height !== r.height) throw failure();
          files[key] = await save(key, '.png');
        }
        plates[sheet] = { art, mask, multiply, width, height, files };
      }
      return { path, config:{ version:2, asset_id:model.assetId, material_indices:color.indices,
        default_pose:'closed', sku_colors:{ [color.skuKey]:color.hex },
        material_colors:{ [color.skuKey]:color.overrides ?? {} },
        proof:{ surfaces, faces:v4 ? Object.fromEntries(sides.map(id => [id, faceToBoard[id]])) : faceToBoard,
          board:entries[0].size, plates, finish,
          lighting:{ profile, environment, meta:render.environmentMeta } } } };
    },
  };
}
