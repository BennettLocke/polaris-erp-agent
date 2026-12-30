// Messages follow docs/mini-design-share.md. Share errors use the documented copy verbatim.
export const SHARE_MESSAGES = {
  SHARE_NOT_FOUND: '分享不存在，请检查链接',
  SHARE_REVOKED: '分享已撤销，请联系分享人',
  SHARE_EXPIRED: '分享已过期，请联系分享人',
  SHARE_DISABLED: '设计稿已停用，请联系分享人',
};

export function isDesignPng(url) {
  return typeof url === 'string' && /^https:\/\/img\.513sjbz\.com\/design_archive\/[a-f0-9-]{32,36}\/[a-f0-9]{64}\.png$/.test(url);
}

export function designThumbnail(url) {
  return isDesignPng(url) ? url + '?x-oss-process=image/resize,w_800/format,webp' : url;
}
