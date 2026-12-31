import fallback from '../../config/model-render-profile.json' with { type: 'json' };

const range = (n, min = -180, max = 180) => Number.isFinite(n) && n >= min && n <= max;
const color = s => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s);
const strength = item => typeof item?.enabled === 'boolean' && range(item.intensity, 0, 2);
const validLight = l => (l?.enabled === undefined || typeof l.enabled === 'boolean') && ['directional', 'point', 'spot'].includes(l?.type)
  && ['fixed', 'horizontal', 'full'].includes(l.follow) && range(l.anchorYaw) && range(l.anchorPitch, -75, 90)
  && range(l.azimuth) && range(l.elevation, -90, 90) && range(l.distance, 3, 18)
  && range(l.cone, 5, 85) && range(l.intensity, 0, 5) && color(l.color)
  && (l.kelvin === 0 || range(l.kelvin, 1000, 12000));

export function resolveProfile(raw) {
  if (raw?.version !== 2 || raw.engine?.name !== 'three' || raw.engine?.version !== fallback.engine.version) return fallback;
  const { lights, reflection, fill, view, exposure, fillSky, fillGround } = raw.settings || {};
  if (!Array.isArray(lights) || lights.length > 6 || !lights.every(validLight)
      || !range(view?.front) || !range(view.yaw) || !range(view.pitch, -75, 90)
      || !color(fillSky) || !color(fillGround) || !range(exposure, .1, 3) || !strength(fill) || !strength(reflection)
      || !['studio', 'soft', 'follow'].includes(reflection.mode) || !range(reflection.yaw) || !range(reflection.anchorYaw)
      || !(lights.some(l => l.enabled !== false && l.intensity) || [fill, reflection].some(v => v.enabled && v.intensity))) return fallback;
  const environment = { type: reflection.mode === 'soft' ? 'SoftStudio' : 'RoomEnvironment', sigma: .04 };
  return { ...fallback, settings: { ...fallback.settings, lights, reflection, fill, view, exposure, fillSky, fillGround, environment } };
}

// The mall also sends the former built-in preset as a complete v2 profile.
// Match its rendered values only: fixed directional lights ignore anchors, distance and cone.
const previousLights = [
  [154.5005, 38, 1.35, '#ffffff'],
  [-118, -40, .65, '#e6efff'],
  [-30, 42, 1.15, '#fff0dc'],
];

export function resolveProductProfile(raw) {
  const profile = resolveProfile(raw);
  const { lights, fill, fillSky, fillGround, exposure, reflection, view } = profile.settings;
  const previous = exposure === .7 && fillSky === '#ffffff' && fillGround === '#d4dce0'
    && fill.enabled && fill.intensity === .32 && reflection.enabled && reflection.mode === 'soft'
    && reflection.intensity === .8 && reflection.yaw === 180 && lights.length === previousLights.length
    && previousLights.every(([yaw, pitch, power, hex], i) => {
      const light = lights[i];
      return light.enabled !== false && light.type === 'directional' && light.follow === 'fixed' && light.kelvin === 0
        && light.azimuth === yaw && light.elevation === pitch && light.intensity === power && light.color === hex;
    });
  return previous ? { ...fallback, settings: { ...fallback.settings, view } } : profile;
}
