import inflateModule from 'pako/lib/inflate.js';
import { DataTexture, HalfFloatType, RGBAFormat, LinearFilter, LinearSRGBColorSpace, CubeUVReflectionMapping } from 'three';

const ASSET_PATH = 'package-model/wxcomponents/three-scene/room-environment.bin';
function failure(error) {
  return Object.assign(new Error(`Environment asset failed: ${error?.message || error?.errMsg || error}`),
    { stage: 'lighting', code: 'ENVIRONMENT_ASSET_FAILED' });
}

export function decodeEnvironment(input, metadata) {
  try {
    const { size, width, height, rawBytes } = metadata || {};
    if (metadata?.version !== 1 || metadata.three !== '0.186.1' || !['RoomEnvironment', 'SoftStudio'].includes(metadata.environment)
      || metadata.sigma !== .04 || !Number.isInteger(size) || size < 16 || size > 256 || (size & (size - 1))
      || width !== 3 * Math.max(size, 112) || height !== 4 * size || rawBytes !== width * height * 8) {
      throw new Error('Environment metadata is incompatible');
    }
    const bytes = ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
    if (!bytes.byteLength || bytes.byteLength > 2 * 1024 * 1024) throw new Error('Environment compressed size is invalid');
    const chunks = []; let length = 0;
    const inflater = new inflateModule.Inflate({ chunkSize: 65536 });
    inflater.onData = chunk => {
      length += chunk.length;
      if (length > rawBytes) throw new Error('Environment output exceeds its budget');
      chunks.push(chunk);
    };
    inflater.push(bytes, true);
    if (inflater.err || !inflater.ended || length !== rawBytes) throw new Error('Environment data is corrupt or incomplete');
    const raw = new Uint8Array(rawBytes); let offset = 0;
    for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.length; }
    const pixels = new Uint16Array(rawBytes / 2);
    const view = new DataView(raw.buffer);
    for (let index = 0; index < pixels.length; index++) pixels[index] = view.getUint16(index * 2, true);
    return { width, height, pixels, metadata };
  } catch (error) { throw failure(error); }
}

export function createEnvironmentTexture(data) {
  const texture = new DataTexture(data.pixels, data.width, data.height, RGBAFormat, HalfFloatType);
  texture.name = `${data.metadata?.environment ?? 'Studio'}-186-precomputed`;
  texture.mapping = CubeUVReflectionMapping;
  texture.colorSpace = LinearSRGBColorSpace;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

export function createEnvironmentLoader(metadata, path = ASSET_PATH) {
  let pending = null;
  return api => {
    if (pending) return pending;
    pending = new Promise((resolve, reject) => api.getFileSystemManager().readFile({ filePath: path,
      success: result => { try { resolve(decodeEnvironment(result.data, metadata)); } catch (error) { reject(error); } },
      fail: error => reject(failure(error)),
    })).catch(error => { pending = null; throw error?.stage === 'lighting' ? error : failure(error); });
    return pending;
  };
}
