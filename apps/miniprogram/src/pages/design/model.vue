<template><web-view v-if="url" :src="url" @message="onMessage" /></template>
<script>
import { buildApiUrl } from '../../api/request.js';
import { validPreviewToken } from '../../api/design-admin.js';
import { setDesignMenu, validShareToken } from '../../api/design-share.js';
import { extractSuiteTabMessage, setPendingSuiteTab } from '../../utils/design-suite.js';
export default {
  data: () => ({ url: '' }),
  onLoad({ s, p, style }) {
    setDesignMenu(false);
    const index = /^\d+$/.test(style) ? Number(style) : NaN;
    const credential = validShareToken(s) ? s : s === undefined && validPreviewToken(p) ? 'p:' + p : '';
    if (!credential || !Number.isSafeInteger(index)) return uni.navigateBack();
    this.url = buildApiUrl('/api/mini/design-share/3d') + '#' + credential + '/' + index;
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
