<template>
  <view />
</template>

<script>
import { PAGE_ROUTES, buildModelViewerUrl } from '../../utils/route.js';

export default {
  name: 'LegacyModelRedirectPage',
  onLoad(query = {}) {
    const goHome = () => uni.switchTab({ url: PAGE_ROUTES.home });
    const url = buildModelViewerUrl(query.id, query.sku_id);
    if (!url) return goHome();
    uni.redirectTo({ url, fail: goHome });
  },
};
</script>
