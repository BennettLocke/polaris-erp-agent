import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import * as resourceApi from '../src/utils/model-resource.js';
import { createModelResourceManager, createWxModelResourceAdapter, parseGlbMetadata, acquireModelScene, MODEL_CACHE_KEY } from '../src/utils/model-resource.js';

const url = 'https://img.513sjbz.com/models/box.glb';
const model = (id = 7) => ({ id, url: url.replace('box', `box${id}`) });

function glb(patch = {}, binaryValues = [0, 0, 0, 2, 1, 1, 0, 2, 0, 0, 0, 4, 0, 0]) {
  const bin = Buffer.alloc(Math.max(56, binaryValues.length * 4));
  binaryValues.forEach((v, i) => bin.writeFloatLE(v, i * 4));
  const json = { asset: { version: '2.0' }, buffers: [{ byteLength: 56 }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 24 }, { buffer: 0, byteOffset: 24, byteLength: 8 }, { buffer: 0, byteOffset: 32, byteLength: 24 }], accessors: [{ bufferView: 0, componentType: 5126, type: 'VEC3', count: 2, min: [0, 0, 0], max: [2, 1, 1] }, { bufferView: 1, componentType: 5126, type: 'SCALAR', count: 2 }, { bufferView: 2, componentType: 5126, type: 'VEC3', count: 2 }], meshes: [{ name: 'BoxMesh', primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }], nodes: [{ name: 'Box', mesh: 0, translation: [10, 0, 0] }], scenes: [{ nodes: [0] }], scene: 0, materials: [{ name: 'Paper', pbrMetallicRoughness: { baseColorFactor: [1, 0.5, 0.2, 0.4] } }], animations: [{ name: 'Fold', samplers: [{ input: 1, output: 2 }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }], ...patch };
  const encoded = Buffer.from(JSON.stringify(json));
  const padded = Buffer.concat([encoded, Buffer.alloc((4 - encoded.length % 4) % 4, 32)]);
  const data = Buffer.alloc(28 + padded.length + bin.length);
  data.writeUInt32LE(0x46546c67, 0); data.writeUInt32LE(2, 4); data.writeUInt32LE(data.length, 8);
  data.writeUInt32LE(padded.length, 12); data.writeUInt32LE(0x4e4f534a, 16); padded.copy(data, 20);
  data.writeUInt32LE(bin.length, 20 + padded.length); data.writeUInt32LE(0x004e4942, 24 + padded.length); bin.copy(data, 28 + padded.length);
  return data;
}

function adapter(options = {}) {
  const files = new Map();
  const storage = new Map();
  const deleted = [];
  let downloads = 0;
  let saves = 0;
  return { files, storage, deleted, get downloads() { return downloads; },
    async download(url, { onProgress }) {
      downloads++;
      await Promise.resolve();
      onProgress({ totalBytesWritten: 100, totalBytesExpectedToWrite: 0 });
      onProgress({ totalBytesWritten: 100, totalBytesExpectedToWrite: 200 });
      const path = `/tmp/${downloads}.glb`;
      files.set(path, options.binary || glb());
      if (options.fail) throw Object.assign(new Error('network failed'), { tempFilePath: path });
      return { path, statusCode: options.statusCode || 200 };
    },
    async readFile(path) { if (!files.has(path)) throw new Error('missing'); return files.get(path); },
    async saveFile(path) { if (options.saveFail) throw new Error('quota'); const saved = `/saved/${++saves}.glb`; files.set(saved, files.get(path)); files.delete(path); return saved; },
    async removeFile(path) { deleted.push(path); files.delete(path); },
    getStorage(key) { return storage.get(key); }, setStorage(key, value) { storage.set(key, structuredClone(value)); },
  };
}

test('metadata contains only asset information and material/clip counts, not XR parsing results', () => {
  const meta = parseGlbMetadata(glb());
  assert.deepEqual(meta, { asset: { version: '2.0' }, materialCount: 1, clipCount: 1 });
});

test('GLB accepts genuine cross-realm ArrayBuffers returned by the WeChat FS bridge without copying', () => {
  const source = glb();
  const foreign = vm.runInNewContext(`new ArrayBuffer(${source.byteLength})`);
  new Uint8Array(foreign).set(source);
  assert.equal(foreign instanceof ArrayBuffer, false);
  assert.equal(ArrayBuffer.isView(foreign), false);
  assert.equal(Object.prototype.toString.call(foreign), '[object ArrayBuffer]');
  const original = globalThis.Uint8Array;
  const views = [];
  try {
    globalThis.Uint8Array = new Proxy(original, { construct(Target, args) {
      const result = Reflect.construct(Target, args);
      if (args[0] === foreign) views.push(result);
      return result;
    } });
    assert.equal(parseGlbMetadata(foreign).clipCount, 1);
  } finally { globalThis.Uint8Array = original; }
  assert.ok(views.length > 0);
  assert.ok(views.every(view => view.buffer === foreign), 'foreign buffer must be viewed, not copied');
});

test('resource download and persisted cache reads accept cross-realm FS buffers', async () => {
  const io = adapter();
  const read = io.readFile;
  io.readFile = async path => {
    const bytes = await read(path);
    const foreign = vm.runInNewContext(`new ArrayBuffer(${bytes.byteLength})`);
    new Uint8Array(foreign).set(bytes);
    return foreign;
  };
  const first = await createModelResourceManager(io).getModelResource(model());
  const cached = await createModelResourceManager(io).getModelResource(model());
  assert.equal(cached.path, first.path);
  assert.equal(io.downloads, 1);
  assert.deepEqual(cached.metadata, first.metadata);
});

test('ArrayBuffer tag and byteLength spoofing cannot bypass native binary validation', () => {
  const fake = { byteLength: glb().byteLength, [Symbol.toStringTag]: 'ArrayBuffer' };
  assert.throws(() => parseGlbMetadata(fake), /expected binary file/);
  assert.throws(() => parseGlbMetadata(Object.create(ArrayBuffer.prototype)), /expected binary file/);
});

test('GLB rejects bad headers/length, invalid JSON, external resources and incomplete buffers', () => {
  for (const offset of [0, 4, 8]) { const bad = glb(); bad.writeUInt32LE(0, offset); assert.throws(() => parseGlbMetadata(bad)); }
  const badJson = glb(); badJson[20] = 0; assert.throws(() => parseGlbMetadata(badJson));
  for (const patch of [{ buffers: [{ byteLength: 9999 }] }, { buffers: [{ uri: 'https://evil.test/b.bin', byteLength: 56 }] }, { images: [{ uri: 'texture.png' }] }, { images: [{ bufferView: 99, mimeType: 'image/png' }] }]) assert.throws(() => parseGlbMetadata(glb(patch)));
});

test('GLB rejects malformed chunks, embedded ranges and non-array resource declarations', () => {
  for (const patch of [
    { asset: { version: '1.0' } }, { buffers: {} }, { bufferViews: {} }, { images: {} }, { materials: {} }, { animations: {} },
    { buffers: [null] }, { buffers: [{ byteLength: -1 }] }, { buffers: [{ byteLength: 52 }] },
    { buffers: [{ byteLength: 56 }, { byteLength: 0 }] },
    { bufferViews: [null] }, { bufferViews: [{ buffer: 0, byteOffset: -1, byteLength: 4 }] },
    { bufferViews: [{ buffer: 0, byteOffset: 54, byteLength: 4 }] },
    { bufferViews: [{ buffer: 1, byteLength: 4 }] }, { bufferViews: [{ buffer: 0, byteLength: 1.5 }] },
  ]) assert.throws(() => parseGlbMetadata(glb(patch)));
  for (const [offset, value] of [[12, 3], [12, 0xffffffff], [16, 0x004e4942]]) {
    const bad = glb(); bad.writeUInt32LE(value, offset);
    assert.throws(() => parseGlbMetadata(bad));
  }
  const duplicateJson = glb();
  duplicateJson.writeUInt32LE(0x4e4f534a, 24 + duplicateJson.readUInt32LE(12));
  assert.throws(() => parseGlbMetadata(duplicateJson));
  const truncatedHeader = Buffer.concat([glb(), Buffer.alloc(4)]);
  truncatedHeader.writeUInt32LE(truncatedHeader.length, 8);
  assert.throws(() => parseGlbMetadata(truncatedHeader));
  const duplicateBin = Buffer.concat([glb(), Buffer.alloc(8)]);
  duplicateBin.writeUInt32LE(duplicateBin.length, 8);
  duplicateBin.writeUInt32LE(0x004e4942, duplicateBin.length - 4);
  assert.throws(() => parseGlbMetadata(duplicateBin));
});

test('GLB URI security also checks nested extensions and permits valid embedded images', () => {
  for (const uri of ['https://evil.test/x.png', '//evil.test/x.png', '../x.png', 'blob:untrusted', 'file:///x', 'data:text/html;base64,AAAA', 'data:image/png;base64,%%%']) {
    assert.throws(() => parseGlbMetadata(glb({ extensions: { custom: { nested: { uri } } } })), /external resource/);
  }
  assert.equal(parseGlbMetadata(glb({ images: [{ uri: 'data:image/png;base64,AAAA' }, { bufferView: 0, mimeType: 'image/png' }] })).materialCount, 1);
});

test('GLB accepts JSON-only assets, unknown chunks and up to three bytes of BIN padding', () => {
  const source = glb({ buffers: [], bufferViews: [], accessors: [], nodes: [], meshes: [], materials: [], animations: [] });
  const jsonOnly = source.subarray(0, 20 + source.readUInt32LE(12));
  jsonOnly.writeUInt32LE(jsonOnly.length, 8);
  assert.deepEqual(parseGlbMetadata(jsonOnly), { asset: { version: '2.0' }, materialCount: 0, clipCount: 0 });
  const unknown = Buffer.concat([jsonOnly, Buffer.alloc(8)]);
  unknown.writeUInt32LE(unknown.length, 8);
  unknown.writeUInt32LE(0x12345678, unknown.length - 4);
  assert.equal(parseGlbMetadata(unknown).clipCount, 0);
  for (const byteLength of [53, 54, 55, 56]) {
    assert.equal(parseGlbMetadata(glb({ buffers: [{ byteLength }], bufferViews: [] })).clipCount, 1);
  }
});

test('binary views honor offsets and reject invalid UTF-8 with or without TextDecoder', () => {
  const source = glb();
  const wrapped = Buffer.concat([Buffer.alloc(7), source, Buffer.alloc(5)]);
  assert.equal(parseGlbMetadata(new DataView(wrapped.buffer, wrapped.byteOffset + 7, source.length)).clipCount, 1);
  const original = globalThis.TextDecoder;
  try {
    for (const decoder of [original, undefined]) {
      globalThis.TextDecoder = decoder;
      for (const sequence of [[0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xe2, 0x28, 0xa1]]) {
        const bad = glb({ asset: { version: '2.0', generator: 'XXXX' } });
        bad.set(sequence, bad.indexOf('XXXX'));
        assert.throws(() => parseGlbMetadata(bad));
      }
    }
  } finally { globalThis.TextDecoder = original; }
});

test('wx adapter sets a model-specific two-minute download timeout and reports the real task progress', async () => {
  let options; let observer;
  const io = createWxModelResourceAdapter({
    getFileSystemManager: () => ({}),
    downloadFile: value => { options = value; return { onProgressUpdate: callback => { observer = callback; } }; },
  });
  const received = [];
  const pending = io.download(url, { onProgress: e => received.push(e) });
  assert.equal(options.timeout, 120000);
  observer({ totalBytesWritten: 19, totalBytesExpectedToWrite: 38 });
  options.success({ tempFilePath: '/tmp/real.glb', statusCode: 200 });
  assert.deepEqual(await pending, { path: '/tmp/real.glb', statusCode: 200 });
  assert.equal(received[0].totalBytesExpectedToWrite, 38);
});

test('container validation leaves sparse/quantized positions, skins and morphs to GLTFLoader without decoding', () => {
  const original = DataView.prototype.getFloat32;
  try {
    DataView.prototype.getFloat32 = () => { throw new Error('geometry must not be decoded'); };
    const meta = parseGlbMetadata(glb({
      accessors: [{ componentType: 5123, type: 'VEC3', count: 2, normalized: true, sparse: { count: 1, indices: { bufferView: 0, componentType: 5121 }, values: { bufferView: 2 } } }],
      nodes: [{ mesh: 0, skin: 0 }], skins: [{ joints: [0] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, targets: [{ POSITION: 0 }] }] }],
      animations: [],
    }, [NaN]));
    assert.equal(meta.materialCount, 1);
    assert.equal(meta.clipCount, 0);
    assert.equal(meta.bounds, undefined);
  } finally { DataView.prototype.getFloat32 = original; }
});

test('UTF-8 JSON parses without a browser TextDecoder', () => {
  const original = globalThis.TextDecoder;
  try {
    globalThis.TextDecoder = undefined;
    const meta = parseGlbMetadata(glb({ asset: { version: '2.0', generator: '\u7eb8\ud83d\udce6' } }));
    assert.equal(meta.asset.generator, '\u7eb8\ud83d\udce6');
  } finally { globalThis.TextDecoder = original; }
});

test('merges concurrent downloads, fans real progress out, persists and reuses validated cache', async () => {
  const io = adapter(); const manager = createModelResourceManager(io); const progress = [[], []];
  const [a, b] = await Promise.all([manager.getModelResource(model(), { onProgress: e => progress[0].push(e) }), manager.getModelResource(model(), { onProgress: e => progress[1].push(e) })]);
  assert.equal(io.downloads, 1); assert.equal(a.path, b.path);
  assert.equal(progress[0].length, 1); assert.deepEqual(progress[0], progress[1]);
  assert.equal(progress[0][0].totalBytesExpectedToWrite, 200);
  assert.equal(io.storage.get(MODEL_CACHE_KEY).entries.length, 1);
  await createModelResourceManager(io).getModelResource(model()); assert.equal(io.downloads, 1);
});

test('corrupt and missing persisted entries are reconciled, evicted and downloaded once', async () => {
  const io = adapter(); const manager = createModelResourceManager(io); const first = await manager.getModelResource(model());
  io.files.set(first.path, Buffer.from('corrupt'));
  const next = await manager.getModelResource(model());
  assert.notEqual(next.path, first.path); assert.ok(io.deleted.includes(first.path)); assert.equal(io.downloads, 2);
  io.files.delete(next.path);
  await createModelResourceManager(io).getModelResource(model()); assert.equal(io.downloads, 3);
});

test('bounded LRU holds two files and evicts least recently used, including after restart', async () => {
  const io = adapter(); const manager = createModelResourceManager(io);
  const a = await manager.getModelResource(model(1)); await manager.getModelResource(model(2)); await manager.getModelResource(model(1));
  await createModelResourceManager(io).getModelResource(model(3));
  const entries = io.storage.get(MODEL_CACHE_KEY).entries;
  assert.equal(entries.length, 2); assert.ok(entries.some(e => e.path === a.path));
  assert.ok(!entries.some(e => e.key.startsWith('2:')));
});

test('total byte budget is enforced across files and concurrent different models', async () => {
  const io = adapter(); const manager = createModelResourceManager(io, { maxBytes: glb().byteLength * 2 - 1 });
  await Promise.all([manager.getModelResource(model(1)), manager.getModelResource(model(2)), manager.getModelResource(model(3))]);
  const entries = io.storage.get(MODEL_CACHE_KEY).entries;
  assert.equal(entries.length, 1);
  assert.equal(io.files.size, 1);
  assert.equal(io.downloads, 3);
});

test('resource identity and configured colors are validated even when callers bypass normalization', async () => {
  const io = adapter(); const manager = createModelResourceManager(io);
  await assert.rejects(manager.getModelResource({ ...model(), id: true }));
  const result = await manager.getModelResource({ ...model(), colors: [{ skuKey: '10', hex: '#ffffff' }] });
  assert.deepEqual(result.metadata.colors, []);
});

test('saves that fail after eviction leave a reconciled persisted index', async () => {
  const io = adapter(); const manager = createModelResourceManager(io, { maxFiles: 1 });
  await manager.getModelResource(model(1));
  io.saveFile = async () => { throw new Error('quota'); };
  await assert.rejects(manager.getModelResource(model(2)));
  assert.deepEqual(io.storage.get(MODEL_CACHE_KEY).entries, []);
  assert.equal(io.files.size, 0);
});

test('invalid downloads and save errors release temporary files and clear in-flight retries', async () => {
  for (const options of [{ binary: Buffer.from('bad') }, { statusCode: 404 }, { saveFail: true }, { fail: true }]) {
    const io = adapter(options); const manager = createModelResourceManager(io);
    await assert.rejects(manager.getModelResource(model())); await assert.rejects(manager.getModelResource(model()));
    assert.equal(io.downloads, 2); assert.equal(io.files.size, 0);
  }
});

test('byte budget rejects oversize files and still removes temporary download', async () => {
  const io = adapter(); const manager = createModelResourceManager(io, { maxBytes: 100 });
  await assert.rejects(manager.getModelResource(model()), /large|budget|size/i); assert.equal(io.files.size, 0);
});

test('scene leases revoke synchronously and stale releases cannot release successor', () => {
  const events = []; const old = acquireModelScene('old', () => events.push('old'));
  const current = acquireModelScene('current', () => events.push('current'));
  assert.deepEqual(events, ['old']); old();
  const last = acquireModelScene('last', () => events.push('last'));
  assert.deepEqual(events, ['old', 'current']); current(); last();
});

test('main-package normalization and resource modules have no Three dependencies or geometry parser', () => {
  for (const path of ['../src/utils/model-resource.js', '../src/utils/product-model.js']) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /(?:from\s*|import\s*\()['"]three(?:\/|['"])/);
    assert.doesNotMatch(source, /\b(?:Box3|Vector3|Quaternion|Matrix4|createAccessorReader|createAnimationTrack|positionBounds)\b/);
  }
});

test('explicit invalidation evicts only the matching immutable URL and preserves unrelated storage', async () => {
  const io = adapter(); const manager = createModelResourceManager(io);
  io.storage.set('account', { token: 'preserved' });
  const target = model();
  const other = { ...target, url: `${target.url}?version=2` };
  const a = await manager.getModelResource(target);
  const b = await manager.getModelResource(other);
  assert.equal(typeof manager.invalidateModelResource, 'function');
  await manager.invalidateModelResource({ ...target, id: String(target.id) });
  assert.equal(io.files.has(a.path), false);
  assert.equal(io.files.has(b.path), true);
  assert.deepEqual(io.storage.get('account'), { token: 'preserved' });
  assert.equal(io.storage.get(MODEL_CACHE_KEY).entries.length, 1);
  await manager.invalidateModelResource(target);
  const fresh = await createModelResourceManager(io).getModelResource(target);
  assert.notEqual(fresh.path, a.path);
  assert.equal(io.downloads, 3);
});

test('invalidation waits for an in-flight download and retry callers share one fresh request', async () => {
  const io = adapter(); const manager = createModelResourceManager(io);
  assert.equal(typeof manager.invalidateModelResource, 'function');
  const download = io.download;
  let release; let started;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  io.download = async (...args) => { started(); await gate; return download(...args); };
  const pending = manager.getModelResource(model());
  await entered;
  const invalidated = manager.invalidateModelResource(model());
  const duplicate = manager.invalidateModelResource(model());
  const retries = [manager.getModelResource(model()), manager.getModelResource(model())];
  release();
  const old = await pending;
  await Promise.all([invalidated, duplicate]);
  const [first, second] = await Promise.all(retries);
  assert.equal(io.files.has(old.path), false);
  assert.notEqual(first.path, old.path);
  assert.equal(first.path, second.path);
  assert.equal(io.downloads, 2);
  assert.deepEqual(io.storage.get(MODEL_CACHE_KEY).entries.map(e => e.path), [first.path]);
});

test('invalidation cannot be undone by an in-flight cache touch', async () => {
  const io = adapter(); const manager = createModelResourceManager(io);
  const cached = await manager.getModelResource(model());
  assert.equal(typeof manager.invalidateModelResource, 'function');
  const read = io.readFile;
  let release; let started;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  io.readFile = async path => { if (path === cached.path) { started(); await gate; } return read(path); };
  const pending = manager.getModelResource(model());
  await entered;
  const invalidated = manager.invalidateModelResource(model());
  release();
  await pending; await invalidated;
  assert.equal(io.files.has(cached.path), false);
  assert.deepEqual(io.storage.get(MODEL_CACHE_KEY).entries, []);
  await manager.getModelResource(model());
  assert.equal(io.downloads, 2);
});

test('invalidation survives rejected downloads and rejects untrusted identities without deleting data', async () => {
  const io = adapter({ fail: true }); const manager = createModelResourceManager(io);
  assert.equal(typeof manager.invalidateModelResource, 'function');
  const pending = manager.getModelResource(model());
  const invalidated = manager.invalidateModelResource(model());
  await assert.rejects(pending, /network failed/);
  await invalidated;
  assert.equal(io.files.size, 0);
  const stable = adapter(); const stableManager = createModelResourceManager(stable);
  const cached = await stableManager.getModelResource(model());
  for (const bad of [{ ...model(), id: true }, { ...model(), url: 'https://evil.test/a.glb' }]) {
    await assert.rejects(stableManager.invalidateModelResource(bad), /Invalid model resource/);
  }
  assert.equal(stable.files.has(cached.path), true);
});

test('production invalidation shares the same manager as production downloads', async () => {
  assert.equal(typeof resourceApi.invalidateModelResource, 'function');
  await assert.rejects(resourceApi.invalidateModelResource(model()), /unavailable in this runtime/);
  const io = adapter();
  const original = globalThis.wx;
  globalThis.wx = {
    getFileSystemManager: () => ({
      readFile: ({ filePath, success, fail }) => io.readFile(filePath).then(data => success({ data }), fail),
      saveFile: ({ tempFilePath, success, fail }) => io.saveFile(tempFilePath).then(savedFilePath => success({ savedFilePath }), fail),
      unlink: ({ filePath, success, fail }) => io.removeFile(filePath).then(success, fail),
    }),
    downloadFile: ({ url, success, fail }) => { io.download(url, { onProgress: () => {} }).then(result => success({ tempFilePath: result.path, statusCode: result.statusCode }), fail); },
    getStorageSync: key => io.getStorage(key),
    setStorageSync: (key, value) => io.setStorage(key, value),
  };
  try {
    const first = await resourceApi.getModelResource(model());
    await resourceApi.invalidateModelResource(model());
    assert.equal(io.files.has(first.path), false);
    const second = await resourceApi.getModelResource(model());
    assert.notEqual(second.path, first.path);
    assert.equal(io.downloads, 2);
  } finally { if (original === undefined) delete globalThis.wx; else globalThis.wx = original; }
});

test('coalesced progress observers are isolated and each caller receives only its configured colors', async () => {
  const io = adapter(); const manager = createModelResourceManager(io);
  const events = [];
  const colorModel = hex => ({ ...model(), config: { version: 1, asset_id: 7, material_index: 0, sku_colors: { 10: hex } }, colors: [{ skuKey: '10', label: 'Paper', hex }] });
  const [a, b] = await Promise.all([
    manager.getModelResource(colorModel('#ff0000'), { onProgress: () => { throw new Error('observer failure'); } }),
    manager.getModelResource(colorModel('#00ff00'), { onProgress: event => events.push(event) }),
  ]);
  assert.equal(io.downloads, 1); assert.equal(events.length, 1);
  assert.equal(a.metadata.colors[0].hex, '#ff0000'); assert.equal(b.metadata.colors[0].hex, '#00ff00');
});

test('one progress observer cannot mutate the event received by other callers', async () => {
  const io = adapter(); const manager = createModelResourceManager(io);
  const received = [];
  await Promise.all([
    manager.getModelResource(model(), { onProgress: event => { event.progress = -1; event.totalBytesExpectedToWrite = 0; } }),
    manager.getModelResource(model(), { onProgress: event => received.push(event) }),
  ]);
  assert.deepEqual(received, [{ totalBytesWritten: 100, totalBytesExpectedToWrite: 200, progress: 50 }]);
});

const coloredModel = (version, hex, selection = version === 1 ? 0 : [0, 2]) => ({
  ...model(),
  config: { version, asset_id: 7, ...(version === 1 ? { material_index: selection } : { material_indices: selection }), sku_colors: { 10: hex } },
  colors: [{ skuKey: '10', label: 'Paper', hex }],
});

test('warm and restarted caches use current v1 and v2 SKU configs without redownloading', async () => {
  const io = adapter({ binary: glb({ materials: [{}, {}, {}] }) });
  let manager = createModelResourceManager(io);
  const first = await manager.getModelResource(coloredModel(1, '#ff0000'));
  for (const config of [coloredModel(2, '#00ff00', [0, 2, 0]), coloredModel(2, '#0000ff', [1, 2]), coloredModel(1, '#ffffff', 2)]) {
    const current = await manager.getModelResource(config);
    assert.equal(current.path, first.path);
    assert.deepEqual(current.metadata.colors, config.colors);
    assert.equal(current.metadata.materialCount, 3);
    assert.equal(io.downloads, 1);
    manager = createModelResourceManager(io);
  }
  const plain = await manager.getModelResource(model());
  assert.deepEqual(plain.metadata.colors, []);
  const [entry] = io.storage.get(MODEL_CACHE_KEY).entries;
  assert.deepEqual(Object.keys(entry).sort(), ['byteSize', 'key', 'lastUsed', 'path']);
  assert.equal(io.downloads, 1);
});

test('coalesced cold and warm callers receive their own multi-material colors across versions', async () => {
  const io = adapter({ binary: glb({ materials: [{}, {}, {}] }) });
  const manager = createModelResourceManager(io);
  for (let pass = 0; pass < 2; pass++) {
    const configs = [coloredModel(2, '#ff0000', [0, 2]), coloredModel(2, '#00ff00', [1, 2]), coloredModel(1, '#0000ff', 1)];
    const results = await Promise.all(configs.map(config => manager.getModelResource(config)));
    results.forEach((result, i) => {
      assert.equal(result.path, results[0].path);
      assert.deepEqual(result.metadata.colors, configs[i].colors);
    });
    results[0].metadata.colors[0].hex = '#111111';
    assert.equal(results[1].metadata.colors[0].hex, '#00ff00');
    assert.equal(io.downloads, 1);
  }
  assert.deepEqual((await manager.getModelResource(model())).metadata.colors, []);
});

test('cache v2 validation rejects malformed whole lists and never falls back to scalar', async () => {
  const io = adapter();
  const manager = createModelResourceManager(io);
  await manager.getModelResource(model());
  for (const material_indices of [undefined, [], null, 0, [0, '1'], [0, -1], [0, 1.5], [0, null], [0, Infinity], [0, , 2]]) {
    const value = coloredModel(2, '#ffffff', material_indices);
    value.config.material_indices = material_indices;
    value.config.material_index = 0;
    assert.deepEqual((await manager.getModelResource(value)).metadata.colors, []);
  }
  for (const patch of [{ version: undefined }, { version: 3 }, { version: '2' }, { asset_id: 8 }, { sku_colors: { 10: '#000000' } }]) {
    const value = coloredModel(2, '#ffffff');
    Object.assign(value.config, patch);
    assert.deepEqual((await manager.getModelResource(value)).metadata.colors, []);
  }
  const value = coloredModel(2, '#abcdef', [0, 2]);
  assert.deepEqual((await manager.getModelResource(value)).metadata.colors, value.colors);
  assert.equal(io.downloads, 1);
});

test('invalidation initializes a persisted cache and clears its barrier after a storage failure', async () => {
  const io = adapter();
  const first = await createModelResourceManager(io).getModelResource(model());
  const manager = createModelResourceManager(io);
  await manager.invalidateModelResource(model());
  assert.equal(io.files.has(first.path), false);
  const second = await manager.getModelResource(model());
  const persist = io.setStorage;
  let fail = true;
  io.setStorage = (...args) => { if (fail) { fail = false; throw new Error('storage unavailable'); } return persist(...args); };
  await assert.rejects(manager.invalidateModelResource(model()), /storage unavailable/);
  assert.equal(io.files.has(second.path), false);
  await manager.invalidateModelResource(model());
  const third = await manager.getModelResource(model());
  assert.notEqual(third.path, second.path);
  assert.equal(io.downloads, 3);
});

test('cache reconciliation and hard two-file quota never clear unrelated files or storage', async () => {
  const io = adapter();
  io.files.set('/other/image.png', Buffer.from('image'));
  io.storage.set('product-footprints', { favorites: [1, 2] });
  io.storage.set(MODEL_CACHE_KEY, { version: 1, entries: [null, { key: 'bad', path: '/missing.glb' }] });
  const manager = createModelResourceManager(io, { maxFiles: 99 });
  for (const id of [1, 2, 3]) await manager.getModelResource(model(id));
  assert.equal(io.storage.get(MODEL_CACHE_KEY).entries.length, 2);
  assert.equal(io.files.has('/other/image.png'), true);
  assert.deepEqual(io.storage.get('product-footprints'), { favorites: [1, 2] });
});
