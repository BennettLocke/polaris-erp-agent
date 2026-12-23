import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
const api = await import('../src/package-model/three/environment.js').catch(error => { if (error.code === 'ERR_MODULE_NOT_FOUND') return {}; throw error; });

function fixture() {
  const width = 336, height = 64;
  const raw = new Uint16Array(width * height * 4); raw.fill(0x3c00);
  const metadata = { version: 1, three: '0.186.1', environment: 'RoomEnvironment', sigma: .04, size: 16, width, height, rawBytes: raw.byteLength };
  return { raw, metadata, compressed: deflateSync(new Uint8Array(raw.buffer)) };
}

test('precomputed environment decodes original half-float values without lossy image conversion', () => {
  assert.equal(typeof api.decodeEnvironment, 'function');
  const { raw, metadata, compressed } = fixture();
  const data = api.decodeEnvironment(compressed, metadata);
  assert.deepEqual(data.pixels, raw); assert.notEqual(data.pixels.buffer, raw.buffer);
  const texture = api.createEnvironmentTexture(data);
  assert.equal(texture.mapping, THREE.CubeUVReflectionMapping);
  assert.equal(texture.type, THREE.HalfFloatType); assert.equal(texture.colorSpace, THREE.LinearSRGBColorSpace);
  assert.equal(texture.minFilter, THREE.LinearFilter); assert.equal(texture.generateMipmaps, false);
  assert.equal(texture.flipY, false); assert.equal(texture.image.width, metadata.width);
  texture.dispose(); assert.deepEqual(data.pixels, raw);
});

test('environment rejects wrong engine/layout, truncated data, corrupt compression and oversized output', () => {
  assert.equal(typeof api.decodeEnvironment, 'function');
  const { metadata, compressed } = fixture();
  for (const change of [{ three: '0.150.0' }, { sigma: 0 }, { width: 337 }, { rawBytes: 1 }, { size: 4096 }]) {
    assert.throws(() => api.decodeEnvironment(compressed, { ...metadata, ...change }), /environment/i);
  }
  assert.throws(() => api.decodeEnvironment(compressed.subarray(0, -8), metadata), /environment/i);
  assert.throws(() => api.decodeEnvironment(new Uint8Array([1, 2, 3]), metadata), /environment/i);
  assert.throws(() => api.decodeEnvironment(deflateSync(new Uint8Array(metadata.rawBytes + 65536)), metadata), /environment/i);
});

test('native environment asset is loaded once from its fixed subpackage path without network or caller URLs', async () => {
  assert.equal(typeof api.createEnvironmentLoader, 'function');
  const { metadata, compressed } = fixture(); let reads = 0;
  const load = api.createEnvironmentLoader(metadata);
  const wx = { getFileSystemManager: () => ({ readFile: ({ filePath, success }) => { reads++;
    assert.equal(filePath, 'package-model/wxcomponents/three-scene/room-environment.bin');
    success({ data: compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength) }); } }) };
  const [a, b] = await Promise.all([load(wx), load(wx)]);
  assert.equal(reads, 1); assert.equal(a, b); assert.equal(await load(wx), a);
});

test('failed environment loading remains a lighting error and allows an explicit retry', async () => {
  assert.equal(typeof api.createEnvironmentLoader, 'function');
  const { metadata, compressed } = fixture(); let reads = 0;
  const load = api.createEnvironmentLoader(metadata);
  const wx = { getFileSystemManager: () => ({ readFile: ({ success, fail }) => { reads++;
    if (reads === 1) fail({ errMsg: 'missing package file' });
    else success({ data: compressed }); } }) };
  await assert.rejects(load(wx), error => error.stage === 'lighting' && error.code === 'ENVIRONMENT_ASSET_FAILED');
  assert.ok((await load(wx)).pixels.length); assert.equal(reads, 2);
});

test('shipped SoftStudio retains the verified full-resolution half-float data', async () => {
  const metadata = JSON.parse(await readFile(new URL('../src/package-model/three/room-environment.json', import.meta.url)));
  const compressed = await readFile(new URL('../src/package-model/wxcomponents/three-scene/room-environment.bin', import.meta.url));
  const data = api.decodeEnvironment(compressed, metadata);
  assert.equal(data.width, 768); assert.equal(data.height, 1024);
  assert.equal(compressed.byteLength, metadata.compressedBytes);
  assert.equal(createHash('sha256').update(new Uint8Array(data.pixels.buffer)).digest('hex'), metadata.sha256);
  const profile = JSON.parse(await readFile(new URL('../src/config/model-render-profile.json', import.meta.url)));
  assert.equal(profile.settings.shadows.enabled, false);
  assert.equal(metadata.environment, 'SoftStudio');
  assert.equal(metadata.environment, profile.settings.environment.type);
  assert.equal(profile.settings.reflection.enabled, true);
});
