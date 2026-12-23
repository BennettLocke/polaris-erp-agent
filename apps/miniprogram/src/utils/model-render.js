const PROFILES = {
  preview: { ratio: 4, pixels: 3000000 },
  viewer: { ratio: 4, pixels: 3000000 },
  ar: { ratio: 2, pixels: 2000000 },
};

export function buildModelRenderConfig({ width, height, pixelRatio, mode = 'viewer', compatibility = false } = {}) {
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) return null;
  const profile = PROFILES[mode] || PROFILES.viewer;
  const density = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
  const ratio = Math.min(density, compatibility ? 1.5 : profile.ratio,
    Math.sqrt(profile.pixels) / Math.sqrt(width) / Math.sqrt(height), 4096 / Math.max(width, height));
  return {
    width: Math.max(1, Math.floor(width * ratio)),
    height: Math.max(1, Math.floor(height * ratio)),
    pixelRatio: ratio,
    antialias: !compatibility,
  };
}

export function shouldRetryModelRender(detail, compatibility) {
  if (compatibility || !detail) return false;
  if (detail.stage !== 'renderer') return false;
  const text = `${detail.code || ''} ${detail.message || detail.errMsg || ''}`;
  return /\b(?:GL_)?OUT_OF_MEMORY\b|\b(?:fail\w*|unable)\s+to\s+(?:allocate|create)\s+(?:a\s+)?(?:framebuffer|render\s*target|renderbuffer|texture|(?:GPU\s+)?buffer)\b|\b(?:framebuffer|render\s*target|renderbuffer|texture|(?:GPU\s+)?buffer)\s+(?:allocation|creation)\s+fail/i.test(text);
}

export function buildModelRenderRetry(detail, attempted = false) {
  if (attempted || !detail) return null;
  const allocation = shouldRetryModelRender({ ...detail, stage: 'renderer' }, false);
  if (detail.stage !== 'renderer' && detail.stage !== 'postprocess') return null;
  if (allocation) return { postprocessing: false, compatibility: true };
  if (detail.stage === 'postprocess' && detail.phase !== 'render') return { postprocessing: false, compatibility: false };
  return null;
}
