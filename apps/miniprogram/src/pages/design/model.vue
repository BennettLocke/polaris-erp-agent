<template><web-view v-if="url" :src="url" /></template>
<script>
import { buildApiUrl } from '../../api/request.js';
import { validShareToken } from '../../api/design-share.js';
export default {
  data: () => ({ url: '' }),
  onLoad({ s, style }) {
    uni.hideShareMenu();
    if (validShareToken(s) && /^\d+$/.test(style))
      this.url = buildApiUrl('/api/mini/design-share/3d') + '#' + s + '/' + style;
    else uni.navigateBack();
  }
};
</script>
