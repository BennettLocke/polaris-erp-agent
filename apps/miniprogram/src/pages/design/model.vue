<template><web-view v-if="url" :src="url" /></template>
<script>
import { buildApiUrl } from '../../api/request.js';
import { validPreviewToken } from '../../api/design-admin.js';
import { validShareToken } from '../../api/design-share.js';
export default {
  data: () => ({ url: '' }),
  onLoad({ s, p, style }) {
    if (typeof uni.hideShareMenu === 'function') uni.hideShareMenu();
    if (validShareToken(s) && /^\d+$/.test(style))
      this.url = buildApiUrl('/api/mini/design-share/3d') + '#' + s + '/' + style;
    else if (validPreviewToken(p) && /^\d+$/.test(style))
      this.url = buildApiUrl('/api/mini/design-share/3d') + '#p:' + p + '/' + style;
    else uni.navigateBack();
  }
};
</script>
