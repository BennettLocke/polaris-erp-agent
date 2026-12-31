<template>
  <view class="mask">
    <view class="sheet" role="dialog" aria-label="确认定稿">
      <view class="headline">确认定稿<text class="version">V{{ version }} 版</text></view>
      <scroll-view scroll-y class="content">
        <view class="summary">款式：{{ summary }}</view>
        <view class="terms"><DesignTerms :has-pouch="hasPouch" :has-custom-box="hasCustomBox" /></view>
      </scroll-view>
      <view class="accept" role="checkbox" :aria-checked="checked" @tap="toggle">
        <text class="check" :class="{ selected: checked }">{{ checked ? '✓' : '' }}</text>
        <text>我已仔细核对图稿与规格，知晓以上说明并确认定稿</text>
      </view>
      <view class="actions">
        <button :disabled="busy" @tap="$emit('cancel')">再看看</button>
        <button class="submit" :disabled="!checked || busy" @tap="submit">{{ busy ? '提交中' : '确认定稿' }}</button>
      </view>
    </view>
  </view>
</template>
<script>
import DesignTerms from './DesignTerms.vue';
import { TERMS_VERSION } from '../utils/design-terms.js';
export default {
  components: { DesignTerms },
  props: { busy: Boolean, version: Number, summary: String, hasPouch: Boolean, hasCustomBox: Boolean },
  emits: ['cancel', 'submit'],
  data: () => ({ checked: false }),
  methods: {
    toggle() { if (!this.busy) this.checked = !this.checked; },
    submit() { if (this.checked && !this.busy) this.$emit('submit', TERMS_VERSION); },
  },
};
</script>
<style lang="scss" scoped>
.mask{position:fixed;inset:0;z-index:100;display:flex;align-items:flex-end;justify-content:center}
.mask::before{content:"";position:absolute;inset:0;background:$sj-heading;opacity:.48}
.sheet{position:relative;box-sizing:border-box;width:100%;max-width:520px;padding:20px 16px calc(16px + env(safe-area-inset-bottom));border-radius:22px 22px 0 0;background:$sj-surface;color:$sj-foreground}
.headline,.actions,.accept{display:flex;align-items:center;gap:10px}
.headline{justify-content:space-between;font-size:19px;font-weight:600;margin-bottom:14px}
.version{font-size:12px;background:$sj-surface-subtle;border-radius:12px;padding:4px 10px}
.content{max-height:max(90px,calc(94vh - 206px - env(safe-area-inset-bottom)));overflow:auto;border:1px solid $sj-border;box-sizing:border-box;border-radius:13px}
.terms{padding:0 14px}
.summary{font-size:13px;line-height:20px;background:$sj-surface-subtle;padding:10px 14px;word-break:break-all}
.accept{align-items:flex-start;padding:16px 0;font-size:14px;line-height:21px;font-weight:500}
.check{flex:none;width:18px;height:18px;line-height:18px;text-align:center;border:1px solid $sj-text-faint;border-radius:5px}
.selected,.actions .submit{background:$sj-heading;color:$sj-surface;border-color:$sj-heading}
.actions button{flex:1;margin:0;font-weight:600;line-height:46px;font-size:15px;border-radius:10px;background:$sj-surface-subtle;color:$sj-foreground}
.actions button::after{border:none}
.actions .submit[disabled]{background:$sj-border;color:$sj-muted}
</style>
