import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { createEnvironmentLoader, decodeEnvironment } from './environment.js';
import { resolveProductProfile, resolveProfile } from './global-profile.js';
import soft from './room-environment.json' with { type: 'json' };
import studio from './studio-map.json' with { type: 'json' };

const studioUrl = 'https://img.513sjbz.com/model_environments/' + studio.compressedSha256 + '.bin';

async function readStudio(fs, filePath) {
  const data = await new Promise((resolve, reject) => fs.readFile({
    filePath, success: result => resolve(result.data), fail: reject,
  }));
  if (data.byteLength !== studio.compressedBytes || bytesToHex(sha256(new Uint8Array(data))) !== studio.compressedSha256) {
    throw new Error('Invalid studio environment checksum');
  }
  return { data, environment: decodeEnvironment(data, studio) };
}

async function loadStudio(api) {
  const fs = api.getFileSystemManager();
  // A single verified slot avoids accumulating files across app upgrades.
  const path = api.env?.USER_DATA_PATH && api.env.USER_DATA_PATH + '/sj-studio-map.bin';
  if (path) {
    try { return (await readStudio(fs, path)).environment; }
    catch { /* Missing, stale or incomplete cache. */ }
  }
  const result = await new Promise((resolve, reject) => api.downloadFile({
    url: studioUrl, timeout: 8000, success: resolve, fail: reject,
  }));
  if (result.statusCode !== 200 || !result.tempFilePath) throw new Error('Studio map download failed');
  const { data, environment } = await readStudio(fs, result.tempFilePath);
  if (path) {
    try {
      await new Promise((resolve, reject) => fs.writeFile({ filePath: path, data, success: resolve, fail: reject }));
    } catch { /* The verified texture is usable even when storage is full. */ }
  }
  return environment;
}

export function createLightingLoader() {
  const loadSoft = createEnvironmentLoader(soft);
  let room;
  return async function withLighting(params, api) {
    const frozen = params.config?.proof?.lighting;
    if (frozen) {
      const read = filePath => new Promise((resolve, reject) => api.getFileSystemManager().readFile({
        filePath, success: res => resolve(res.data), fail: reject,
      }));
      const profile = JSON.parse(new TextDecoder().decode(new Uint8Array(await read(frozen.profile))));
      const settings = profile.settings;
      if (resolveProfile(profile).settings.lights !== settings?.lights || !settings.shadows ||
          settings.environment.type !== frozen.meta.environment || settings.environment.sigma !== frozen.meta.sigma)
        throw new Error('设计单灯光方案无效');
      const environmentData = decodeEnvironment(await read(frozen.environment), frozen.meta);
      if (bytesToHex(sha256(new Uint8Array(environmentData.pixels.buffer))) !== frozen.meta.sha256)
        throw new Error('设计单环境校验失败');
      return { profile, environmentData };
    }
    const profile = resolveProductProfile(params.renderProfile);
    if (profile.settings.environment.type === 'RoomEnvironment') {
      room ??= loadStudio(api).catch(error => { room = null; throw error; });
      try { return { profile, environmentData: await room }; }
      catch {
        // Keep the selected lamps, exposure and view even on an offline first launch.
        const settings = { ...profile.settings, environment: { type: soft.environment, sigma: soft.sigma } };
        return { profile: { ...profile, settings }, environmentData: await loadSoft(api) };
      }
    }
    return { profile, environmentData: await loadSoft(api) };
  };
}
