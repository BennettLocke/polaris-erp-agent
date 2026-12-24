export const wrap = angle => ((angle + 180) % 360 + 360) % 360 - 180;
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export function reflectionYaw(reflection, cameraYaw) {
  if (reflection.mode !== 'follow') return reflection.yaw;
  const delta = wrap(cameraYaw - reflection.anchorYaw);
  return Math.abs(delta) < 1e-8 ? reflection.yaw : wrap(reflection.yaw + delta);
}

export function kelvinColor(k) {
  const t = k / 100;
  const rgb = [t <= 66 ? 255 : 329.7 * (t - 60) ** -.1332,
    t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -.0755,
    t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04];
  return '#' + rgb.map(n => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('');
}
