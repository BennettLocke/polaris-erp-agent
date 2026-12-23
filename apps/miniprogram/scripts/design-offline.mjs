// Development only. Pin the handoff so a different version cannot silently
// reuse these resource IDs or supply arbitrary paths to the loopback server.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { PNG } from 'pngjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const manifestHash = '3f7e4751851ebd47056d0b90393c6ad652e009fe1b5ed401fb69a810f185c7a0';

export async function openOffline(folder = resolve(process.env.USERPROFILE, 'Documents/Codex/礼盒设计单/联调样稿/SJ1045-V1')) {
  const bytes = await readFile(resolve(folder, 'manifest.json'));
  assert.equal(digest(bytes), manifestHash, 'SJ1045-V1 清单版本不符');
  const manifest = JSON.parse(bytes);
  const { model, render, resources, color, layout, boards, faceToBoard, finish, versionId } = manifest;
  const prefix = '/snapshot/' + versionId + '/';
  const routes = new Map();

  async function resource(id) {
    const entry = resources[id];
    const data = await readFile(resolve(folder, entry.path));
    assert.equal(data.length, entry.bytes, id + ' 文件长度错误');
    assert.equal(digest(data), entry.sha256, id + ' 校验失败');
    if (id === render.environment) {
      const raw = inflateSync(data);
      assert.equal(raw.length, render.environmentMeta.rawBytes);
      assert.equal(digest(raw), render.environmentMeta.sha256);
    }
    return data;
  }

  async function pixels(id) {
    const image = PNG.sync.read(await resource(id), { skipRescale: true });
    assert.equal(image.width, resources[id].width);
    assert.equal(image.height, resources[id].height);
    assert.equal(image.depth, 8);
    return image;
  }

  function expose(id, plate = false) {
    const url = prefix + id + (plate ? '.rgba' : '');
    routes.set(url, async () => ({
      mime: plate ? 'application/octet-stream' : resources[id].mime,
      data: plate ? (await pixels(id)).data : await resource(id),
    }));
    return url;
  }

  const plates = {};
  const flat = layout.sheets.map(({ id, size }) => {
    const { art, mask, multiply, sizeMm, flat } = boards[id];
    const { width, height } = resources[art];
    assert.deepEqual(size, sizeMm);
    for (const key of [art, mask, multiply].filter(k => k !== null)) {
      assert.equal(resources[key].width, width);
      assert.equal(resources[key].height, height);
      expose(key, true);
    }
    plates[id] = { art, mask, multiply, width, height };
    return { id, name: id === 'front' ? '正面' : '背面', size, src: expose(flat) };
  });
  const surfaces = layout.surfaces.map(({ id, board, binding }) => ({ id, board, binding }));
  const proof = {
    title: manifest.title, label: manifest.boxLabel, versionId, version: manifest.versionNo,
    skuKey: color.skuKey, colorName: color.label, boards: flat,
    model: { id: model.assetId, url: expose(model.glb), config: {
      version: 2, asset_id: model.assetId, material_indices: color.indices, default_pose: model.defaultPose,
      sku_colors: { [color.skuKey]: color.hex },
      proof: { faces: faceToBoard, board: flat[0].size, surfaces, plates, finish },
    } },
  };
  const client = { prefix, proof, profile: expose(render.profile), environment: expose(render.environment),
    meta: render.environmentMeta, revision: render.renderRevision };
  // No references, manifest paths or credentials ever go to the preview page.
  return { client, manifest, routes, resource, pixels };
}
