<template>
  <view class="terms">
    <view v-for="section in sections" :key="section.title" class="section">
      <view class="heading">{{ section.title }}</view>
      <view v-for="(line,i) in section.lines" :key="i" class="line">
        <text class="number">{{ numbers[i] }}</text><text>{{ line }}</text>
      </view>
    </view>
  </view>
</template>
<script>
import { designTerms } from '../utils/design-terms.js';
export default {
  props: { hasPouch: Boolean, hasCustomBox: Boolean },
  data: () => ({ numbers: ['①', '②', '③'] }),
  computed: { sections() { return designTerms(this.hasPouch, this.hasCustomBox); } },
};
</script>
<style lang="scss" scoped>
.terms{padding:13px 14px;border-radius:13px;background:$sj-surface;color:$sj-text-secondary;font-size:13px;line-height:20px}
.section+.section{border-top:1px solid $sj-border;margin-top:12px;padding-top:12px}
.heading{font-weight:600;font-size:14px;color:$sj-foreground}
.line{display:flex;gap:7px;margin-top:6px}
.number{flex:none;color:$sj-muted}
</style>
