import { failure, validId } from '../api/design-staff.js';

const size = a => Array.isArray(a) && a.length === 2 && a.every(n => Number.isFinite(n) && n > 0);
const sameSize = (a,b) => size(a) && size(b) && a.every((n,i) => n === b[i]);
const image = r => r?.mime === 'image/png' && Number.isInteger(r.width) && Number.isInteger(r.height)
  && r.width > 0 && r.height > 0 && r.width * r.height <= 4096 * 2048;

export function checkPng(buffer, r) {
  if (!image(r) || buffer.byteLength < 33) throw failure();
  const view = new DataView(buffer);
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(16) !== r.width || view.getUint32(20) !== r.height) throw failure();
}

// Each list or preview owns its own files. URLs and auth never enter page data.
let next = 0;
export function temporaryFiles(api = wx) {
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

export function designSnapshot(client, manifest, api) {
  const { versionId, boards, color, faceToBoard, model, layout, resources, render, finish } = manifest;
  if (manifest.schemaVersion !== 1 || !validId(versionId) || !Number.isInteger(manifest.versionNo) ||
      !manifest.title || !manifest.boxLabel || layout?.version !== 2 || layout.surfaces?.length !== 2 ||
      !validId(color?.skuKey) || !/^#[a-f0-9]{6}$/i.test(color.hex) || !Number.isInteger(model?.assetId)) throw failure();
  const sides = ['front','back'];
  const entries = sides.map(id => {
    const sheet = faceToBoard[id], b = boards[sheet];
    if (!validId(sheet) || !validId(b?.flat) || !image(resources[b.flat]) || !size(b.sizeMm)) throw failure();
    return { id, name:id === 'front' ? '正面' : '背面', size:b.sizeMm, src:'' };
  });
  const proof = { title:manifest.title, version:manifest.versionNo, label:manifest.boxLabel, colorName:color.label,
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
    flat: i => save(boards[faceToBoard[sides[i]]].flat, '.png'),
    async scene() {
      if (model.closedAt !== 'end' || model.defaultPose !== 'closed' || render.engine !== 'three@0.186.1' ||
          !Number.isInteger(render.renderRevision) || !finish.manualStrengthBaked || !finish.multiplyOpacityBaked ||
          ![finish.uvHeightMm, finish.uvGlossPct, finish.grainContrast].every(n => Number.isFinite(n) && n >= 0) ||
          finish.uvHeightMm > 5 || finish.uvGlossPct > 100 || finish.grainContrast > 1 ||
          !color.indices?.length || !color.indices.every(n => Number.isInteger(n) && n >= 0) ||
          Object.keys(color.overrides ?? {}).length) throw failure();
      const plates = {};
      const surfaces = sides.map(id => {
        const surface = layout.surfaces.find(f => f.id === id);
        const placement = layout.placements.find(p => p.face === id);
        const sheet = faceToBoard[id], b = boards[sheet];
        if (!sameSize(surface?.board, b.sizeMm) || surface.holes?.length !== 0 ||
            placement?.sheet !== sheet || JSON.stringify(placement.matrix) !== '[1,0,0,1,0,0]' || !surface.binding) throw failure();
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
        proof:{ surfaces, faces:faceToBoard, board:entries[0].size, plates, finish,
          lighting:{ profile, environment, meta:render.environmentMeta } } } };
    },
  };
}
