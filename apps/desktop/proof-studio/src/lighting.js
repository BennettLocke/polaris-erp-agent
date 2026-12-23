export const DEFAULT_LIGHTING = Object.freeze({
  azimuth: -27, elevation: 14, intensity: 1.45, color: '#ffffff', environment: .8, fill: .5,
});

export const LIGHTING_PRESETS = Object.freeze({
  miniapp: DEFAULT_LIGHTING,
  studio: Object.freeze({ ...DEFAULT_LIGHTING, azimuth: -135, elevation: 49, intensity: 1.6, environment: 1 }),
  side: Object.freeze({ azimuth: 115, elevation: 25, intensity: 2.6, color: '#ffffff', environment: .35, fill: .2 }),
  rim: Object.freeze({ azimuth: 35, elevation: 40, intensity: 3.4, color: '#fff1dc', environment: .3, fill: .3 }),
});

const STORAGE_KEY = 'glb-preview:lighting:v1';

export function normalizeLighting(value) {
  const input = value && typeof value === 'object' ? value : {};
  const bounded = (key, min, max) => Number.isFinite(input[key]) ? Math.min(max, Math.max(min, input[key])) : DEFAULT_LIGHTING[key];
  return {
    azimuth: bounded('azimuth', -180, 180),
    elevation: bounded('elevation', 5, 90),
    intensity: bounded('intensity', 0, 5),
    color: typeof input.color === 'string' && /^#[\da-f]{6}$/i.test(input.color) ? input.color.toLowerCase() : DEFAULT_LIGHTING.color,
    environment: bounded('environment', 0, 2),
    fill: bounded('fill', 0, 2),
  };
}

// Miniapp profiles store the angle before a half-turn; the slider shows world azimuth.
export function oppositeAzimuth(degrees) {
  return degrees < 0 ? degrees + 180 : degrees - 180;
}

export function lightPosition(azimuth, elevation, distance = 10.7) {
  const horizontal = azimuth * Math.PI / 180;
  const vertical = elevation * Math.PI / 180;
  return {
    x: distance * Math.cos(vertical) * Math.sin(horizontal),
    y: distance * Math.sin(vertical),
    z: distance * Math.cos(vertical) * Math.cos(horizontal),
  };
}

export function applyLighting(scene, keyLight, fillLight, values) {
  const state = normalizeLighting(values);
  const position = lightPosition(state.azimuth, state.elevation);
  keyLight.position.set(position.x, position.y, position.z);
  keyLight.intensity = state.intensity;
  keyLight.color.set(state.color);
  scene.environmentIntensity = state.environment;
  fillLight.intensity = state.fill;
  return state;
}

export function readLighting(storage) {
  try {
    const stored = JSON.parse(storage?.getItem(STORAGE_KEY) ?? 'null');
    return stored?.version === 1 ? normalizeLighting(stored.settings) : { ...DEFAULT_LIGHTING };
  } catch {
    return { ...DEFAULT_LIGHTING };
  }
}

export function writeLighting(storage, values) {
  try {
    if (!storage) return false;
    storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, settings: normalizeLighting(values) }));
    return true;
  } catch {
    return false;
  }
}
