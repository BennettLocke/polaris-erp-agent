import { previewPath } from '../api/design-share.js';

// Only an explicit, one-shot navigation from the manager has a return path.
// A card (even with a management page still in the stack) is always standalone.
let pending = null;

function managementUrl(params) {
  for (const mode of ['staff', 'admin', 'customer']) {
    if (params[mode] === '1' && !('s' in params)) {
      return '/pages/design/preview?' + mode + '=1&orderId=' + encodeURIComponent(params.orderId)
        + (params.versionId ? '&versionId=' + encodeURIComponent(params.versionId) : '');
    }
  }
  return 's' in params ? previewPath(params.s)
    : '/pages/design/preview?sample=' + encodeURIComponent(params.sample) + '&v=' + params.v;
}

export function openManagedPreview(api, params) {
  const url = managementUrl(params);
  const entry = pending = { url, members: params.members, grants: params.grants, until: Date.now() + 15000 };
  api.navigateTo({ url, fail() { if (pending === entry) pending = null; } });
}

export function followsDesignManager(pages) {
  const prev = pages[pages.length - 2]?.route;
  return prev === 'pages/design/index' || prev === 'pages/design/customer-list';
}

// 'staff' (design-test build), 'admin', and 'customer' need a one-shot managed entry; anything else
// is the anonymous read-only share view, whatever other parameters a forwarded card carries.
export function previewMode(params, managed, staff) {
  if (managed && !('s' in params)) {
    if (params.staff === '1' && staff) return 'staff';
    if (params.admin === '1') return 'admin';
    if (params.customer === '1') return 'customer';
  }
  return 'share';
}

export function previewEntry(params, pages) {
  const entry = pending;
  pending = null;
  if (entry && entry.until > Date.now() && entry.url === managementUrl(params) && followsDesignManager(pages)) {
    if (entry.grants) return { managed: true, members: entry.members, grants: entry.grants };
    return entry.members ? { managed: true, members: entry.members } : { managed: true };
  }
  if (pages.length <= 1) return {};
  return { restart: previewPath(typeof params.s === 'string' && params.s ? params.s : 'invalid') };
}
