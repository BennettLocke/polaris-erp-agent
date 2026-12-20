import { parseProfile as parseLegacy, THREE_VERSION, DEFAULT_PROFILE } from './render-profile.js';
import { LIGHTING_PRESETS, oppositeAzimuth } from './lighting.js';

export const MAX_LIGHTS = 6;
export const wrap = angle => ((angle + 180) % 360 + 360) % 360 - 180;
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
// The standard GLB has its OPEN mark on -Z. Keep light positions in world coordinates.
export const DEFAULT_VIEW = { front: 180, yaw: 25, pitch: 32, zoom: 1, offset: [0, 0, 0], locked: true };
export const DEFAULT_MOTION = { spin: false, speed: 4.8, reverse: false, autoOpen: false, delay: 1, rate: 1 };
export function followSettings(mode, view) {
  return { follow: mode, anchorYaw: wrap(view.front + view.yaw), anchorPitch: view.pitch };
}
export function lamp(name, azimuth, elevation, intensity, color = '#ffffff') {
  return { name, type: 'directional', enabled: true, azimuth, elevation, intensity, color, kelvin: 0, distance: 7, cone: 30, ...followSettings('fixed', DEFAULT_VIEW) };
}
const studioMode = { mode: 'studio', anchorYaw: 0 };
export function reflectionYaw(reflection, cameraYaw) {
  if (reflection.mode !== 'follow') return reflection.yaw;
  const delta = wrap(cameraYaw - reflection.anchorYaw);
  return Math.abs(delta) < 1e-8 ? reflection.yaw : wrap(reflection.yaw + delta);
}
function migrate(old) {
  const { lighting, enabled, ...rest } = old;
  return { ...rest, view: structuredClone(DEFAULT_VIEW), motion: { ...DEFAULT_MOTION },
    lights: [{ ...lamp('主光', oppositeAzimuth(lighting.azimuth), lighting.elevation, lighting.intensity, lighting.color), enabled: enabled.key, follow: 'horizontal' }],
    reflection: { enabled: enabled.environment, intensity: lighting.environment, yaw: 180, ...studioMode },
    fill: { enabled: enabled.fill, intensity: lighting.fill } };
}
export const DEFAULT_STUDIO = migrate(DEFAULT_PROFILE);
export function preset(name, front = DEFAULT_VIEW.front, view = DEFAULT_VIEW) {
  if (Object.hasOwn(LIGHTING_PRESETS, name)) {
    const { lights, reflection, fill } = migrate({ ...DEFAULT_PROFILE, lighting: LIGHTING_PRESETS[name] });
    Object.assign(lights[0],followSettings('horizontal',view));
    return { lights, reflection, fill };
  }
  const relative = (title, angle, ...args) => lamp(title, wrap(front + angle), ...args);
  const lights = [relative('主光', -35, 38, 1.35), relative('辅光', 55, 24, .65, '#e6efff')];
  Object.assign(lights[0],followSettings('horizontal',view));
  if (name === 'trio') lights.push(relative('轮廓光', 150, 42, 1.15, '#fff0dc'));
  return { lights, reflection: { ...DEFAULT_STUDIO.reflection }, fill: { enabled: true, intensity: .32 } };
}

export function kelvinColor(k) {
  const t = k / 100;
  const rgb = [t <= 66 ? 255 : 329.7 * (t - 60) ** -.1332,
    t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -.0755,
    t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04];
  return '#' + rgb.map(n => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('');
}

const range = (min, max) => n => Number.isFinite(n) && n >= min && n <= max;
const angle = range(-180, 180);
const color = v => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const bool = v => typeof v === 'boolean';
const lightRules = { name: s => typeof s === 'string' && s.trim() && s.length <= 24,
  type: t => ['directional', 'point', 'spot'].includes(t), enabled: bool, azimuth: angle,
  elevation: range(-90, 90), intensity: range(0, 5), color, kelvin: k => k === 0 || range(1000, 12000),
  follow: mode => ['fixed','horizontal','full'].includes(mode), anchorYaw: angle, anchorPitch: range(-75,90),
  distance: range(3, 18), cone: range(5, 85) };
function valid(value, rules) {
  if (typeof rules === 'function') return rules(value);
  if (typeof rules !== 'object') return value === rules;
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === Object.keys(rules).length
    && Object.entries(rules).every(([key, rule]) => Object.hasOwn(value, key) && valid(value[key], rule));
}
const rules = { ...DEFAULT_STUDIO, exposure: range(.1, 3), background: color, fillSky: color, fillGround: color,
  shadows: { ...DEFAULT_STUDIO.shadows, enabled: bool, opacity: range(0, 1) },
  view: { front: angle, yaw: angle, pitch: range(-75, 90), zoom: range(.125, 8), locked: bool,
    offset: a => Array.isArray(a) && a.length === 3 && a.every(range(-20, 20)) },
  motion: { spin: bool, speed: range(.5, 30), reverse: bool, autoOpen: bool, delay: range(0, 10), rate: range(.25, 3) },
  lights: a => Array.isArray(a) && a.length <= MAX_LIGHTS && a.every(l => valid(l, lightRules)),
  reflection: { enabled: bool, intensity: range(0, 2), yaw: angle,
    mode: v => ['studio','soft','follow'].includes(v), anchorYaw: angle }, fill: { enabled: bool, intensity: range(0, 2) } };

export function parseStudio(text) {
  if (typeof text !== 'string' || text.length > 65536) throw Error('方案文件过大或格式无效');
  const data = JSON.parse(text);
  if (data?.version === 1) return migrate(parseLegacy(text));
  const settings = data?.settings;
  if (data?.version === 2 && Array.isArray(settings?.lights) && valid(settings.view, rules.view)) {
    const reflection = settings.reflection;
    if (reflection && typeof reflection === 'object' && !('mode' in reflection || 'anchorYaw' in reflection)) {
      Object.assign(reflection, studioMode);
    }
    // Anchor legacy lamps at their saved camera, preserving the initial image.
    if (!data.frontAxis && settings.view.front === 0) settings.view.front = DEFAULT_VIEW.front;
    settings.lights.forEach((light, i) => {
      if (light && typeof light === 'object' && !('follow' in light || 'anchorYaw' in light || 'anchorPitch' in light)) {
        Object.assign(light, followSettings(i === 0 ? 'horizontal' : 'fixed', settings.view));
      }
    });
  }
  if (data?.version !== 2 || data.engine?.name !== 'three' || data.engine?.version !== THREE_VERSION
    || !valid(data.settings, rules)) throw Error('方案版本或参数无效');
  return data.settings;
}

export function serializeStudio(settings) {
  return JSON.stringify({ version: 2, frontAxis: '-Z', engine: { name: 'three', version: THREE_VERSION }, settings }, null, 2) + '\n';
}
