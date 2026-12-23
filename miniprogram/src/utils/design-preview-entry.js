import { previewPath } from '../api/design-demo.js';

// Only an explicit, one-shot navigation from the manager has a return path.
// A card (even with a management page still in the stack) is always standalone.
let pending = null;

function managementUrl(params) {
  if (params.staff === '1' && !('s' in params)) {
    return '/pages/design/preview?staff=1&orderId=' + encodeURIComponent(params.orderId)
      + (params.versionId ? '&versionId=' + encodeURIComponent(params.versionId) : '');
  }
  return 's' in params ? previewPath(params.s)
    : '/pages/design/preview?sample=' + encodeURIComponent(params.sample) + '&v=' + params.v;
}

export function openManagedPreview(api, params) {
  const url = managementUrl(params);
  const entry = pending = { url, until: Date.now() + 15000 };
  api.navigateTo({ url, fail() { if (pending === entry) pending = null; } });
}

export function followsDesignManager(pages) {
  return pages[pages.length - 2]?.route === 'pages/design/index';
}

export function previewEntry(params, pages) {
  const entry = pending;
  pending = null;
  if (entry && entry.until > Date.now() && entry.url === managementUrl(params) && followsDesignManager(pages)) {
    return { managed: true };
  }
  if (pages.length <= 1) return {};
  return { restart: previewPath(typeof params.s === 'string' && params.s ? params.s : 'invalid') };
}
