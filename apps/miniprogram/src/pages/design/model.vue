<template><web-view v-if="url" :src="url" @message="onMessage" /></template>
<script>
import { buildApiUrl } from '../../api/request.js';
import { validPreviewToken } from '../../api/design-admin.js';
import { validShareToken } from '../../api/design-share.js';
import { extractSuiteTabMessage, setPendingSuiteTab } from '../../utils/design-suite.js';
export default {
  data: () => ({ url: '' }),
  onLoad({ s, p, style }) {
    if (typeof uni.hideShareMenu === 'function') uni.hideShareMenu();
    if (validShareToken(s) && /^\d+$/.test(style))
      this.url = buildApiUrl('/api/mini/design-share/3d') + '#' + s + '/' + style;
    else if (validPreviewToken(p) && /^\d+$/.test(style))
      this.url = buildApiUrl('/api/mini/design-share/3d') + '#p:' + p + '/' + style;
    else uni.navigateBack();
  },
  methods: {
    onMessage(event) {
      const payload = extractSuiteTabMessage(event?.detail?.data);
      if (!payload) return;
      setPendingSuiteTab(payload);
      if (typeof uni.$emit === 'function') uni.$emit('design-suite:tab', payload);
    },
  },
};
</script>
