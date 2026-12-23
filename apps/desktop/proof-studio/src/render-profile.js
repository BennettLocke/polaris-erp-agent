import { ACESFilmicToneMapping, Color, SRGBColorSpace } from 'three';
import { DEFAULT_LIGHTING, applyLighting, normalizeLighting, oppositeAzimuth } from './lighting.js';

export const THREE_VERSION = '0.186.1';
const STORAGE_KEY = 'glb-preview:miniapp-profile:v1';
export const DEFAULT_PROFILE = Object.freeze({
  lighting: DEFAULT_LIGHTING,
  enabled: Object.freeze({ key: true, fill: true, environment: true }),
  environment: Object.freeze({ type: 'RoomEnvironment', sigma: .04 }),
  fillSky: '#ffffff', fillGround: '#d4dce0', exposure: .85,
  toneMapping: 'ACESFilmic', outputColorSpace: 'srgb', background: '#edf0f2',
  shadows: Object.freeze({ enabled: false, opacity: .14, type: 'PCF', mapSize: 2048, normalBias: .03, bias: -.0001, radius: 4 }),
});

const boolean = (value, fallback) => typeof value === 'boolean' ? value : fallback;
const color = (value, fallback) => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
const number = (value, min, max, fallback) => Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function normalizeProfile(value) {
  const input = value && typeof value === 'object' ? value : {};
  return {
    lighting: normalizeLighting(input.lighting),
    enabled: Object.fromEntries(['key', 'fill', 'environment'].map((key) => [key, boolean(input.enabled?.[key], true)])),
    environment: { ...DEFAULT_PROFILE.environment },
    fillSky: color(input.fillSky, DEFAULT_PROFILE.fillSky),
    fillGround: color(input.fillGround, DEFAULT_PROFILE.fillGround),
    exposure: number(input.exposure, .1, 3, .85),
    toneMapping: DEFAULT_PROFILE.toneMapping,
    outputColorSpace: DEFAULT_PROFILE.outputColorSpace,
    background: color(input.background, DEFAULT_PROFILE.background),
    shadows: { ...DEFAULT_PROFILE.shadows, enabled: boolean(input.shadows?.enabled, DEFAULT_PROFILE.shadows.enabled), opacity: number(input.shadows?.opacity, 0, 1, .14) },
  };
}

export function serializeProfile(settings) {
  return JSON.stringify({ version: 1, engine: { name: 'three', version: THREE_VERSION }, settings: normalizeProfile(settings) }, null, 2) + '\n';
}

function equalValues(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && equalValues(left[key], right[key]));
}

export function parseProfile(text) {
  if (typeof text !== 'string' || text.length > 65536) throw new Error('方案文件过大或格式无效。');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('不是有效的 JSON 方案。'); }
  if (data?.version !== 1 || data.engine?.name !== 'three' || data.engine?.version !== THREE_VERSION) {
    throw new Error(`请选择 Three.js ${THREE_VERSION} 的调光方案。`);
  }
  const settings = normalizeProfile(data.settings);
  if (!equalValues(settings, data.settings)) throw new Error('方案参数缺失、超出范围或包含不支持的设置。');
  return settings;
}

export function applyProfile({ scene, keyLight, fillLight, ground, renderer }, values) {
  const settings = normalizeProfile(values);
  applyLighting(scene, keyLight, fillLight, { ...settings.lighting, azimuth: oppositeAzimuth(settings.lighting.azimuth) });
  scene.environmentRotation.set(0, Math.PI, 0);
  if (!settings.enabled.key) keyLight.intensity = 0;
  if (!settings.enabled.fill) fillLight.intensity = 0;
  if (!settings.enabled.environment) scene.environmentIntensity = 0;
  fillLight.color.set(settings.fillSky);
  fillLight.groundColor.set(settings.fillGround);
  if (scene.background?.isColor) scene.background.set(settings.background);
  else scene.background = new Color(settings.background);
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMappingExposure = settings.exposure;
  renderer.shadowMap.enabled = settings.shadows.enabled;
  keyLight.castShadow = settings.shadows.enabled;
  ground.visible = settings.shadows.enabled;
  ground.material.opacity = settings.shadows.opacity;
  return settings;
}

export function readProfile(storage, fallback = DEFAULT_PROFILE) {
  try {
    const saved = storage?.getItem(STORAGE_KEY);
    if (saved) return parseProfile(saved);
  } catch { /* Ignore unreadable local drafts. */ }
  return fallback;
}

export function writeProfile(storage, settings) {
  try {
    if (!storage) return false;
    storage.setItem(STORAGE_KEY, serializeProfile(settings));
    return true;
  } catch { return false; }
}
