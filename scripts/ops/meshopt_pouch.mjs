// Offline trial for the archived side-seal GLB only. Install meshoptimizer@0.25.0
// beside a copy of this script. No quantization, welding, node or material reordering.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const [, , input, output] = process.argv;
if (!input || !output) throw Error('Usage: node meshopt_pouch.mjs input.glb new-output.glb');
const source = readFileSync(input);
assert.equal(createHash('sha256').update(source).digest('hex'),
  '89ea153b49ce6a9df76cb3d0b3bab2c14def6826b139e7b43ff3448b11e4498f');
const end = 20 + source.readUInt32LE(12);
const json = JSON.parse(source.subarray(20, end));
const binary = source.subarray(end + 8);
const extension = 'EXT_meshopt_compression';
json.extensionsUsed = [extension];
json.extensionsRequired = [extension];
json.buffers.push({ byteLength: binary.length, extensions: { [extension]: { fallback: true } } });
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
const blocks = [];
let offset = 0;
for (const [index, view] of json.bufferViews.entries()) {
  const accessor = json.accessors.find(a => a.bufferView === index);
  let bytes = binary.subarray(view.byteOffset, view.byteOffset + view.byteLength);
  if (accessor) {
    const count = accessor.count;
    const byteStride = bytes.length / count;
    const mode = accessor.type === 'SCALAR' ? 'INDICES' : 'ATTRIBUTES';
    const encoded = MeshoptEncoder.encodeGltfBuffer(bytes, count, byteStride, mode);
    const decoded = Buffer.alloc(bytes.length);
    MeshoptDecoder.decodeGltfBuffer(decoded, count, byteStride, encoded, mode);
    assert.ok(decoded.equals(bytes), 'Byte mismatch at view ' + index);
    view.buffer = 1;
    view.extensions = { [extension]: {
      buffer: 0, byteOffset: offset, byteLength: encoded.length, byteStride, count, mode,
    } };
    bytes = encoded;
  } else view.byteOffset = offset;
  const padding = Buffer.alloc((4 - bytes.length % 4) % 4);
  blocks.push(bytes, padding);
  offset += bytes.length + padding.length;
}
json.buffers[0].byteLength = offset;
const text = Buffer.from(JSON.stringify(json));
const padded = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)]);
const header = Buffer.from(source.subarray(0, 20));
header.writeUInt32LE(28 + padded.length + offset, 8);
header.writeUInt32LE(padded.length, 12);
const chunk = Buffer.from(source.subarray(end, end + 8));
chunk.writeUInt32LE(offset);
const glb = Buffer.concat([header, padded, chunk, ...blocks]);
writeFileSync(output, glb, { flag: 'wx' });
console.log({ before: source.length, after: glb.length, accessors: json.accessors.length });
