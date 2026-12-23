<template>
  <view class="model-loading" :class="{ 'model-loading--center-symbol': centerSymbol }" role="status" aria-live="polite">
    <view class="model-loading__symbol">
      <view class="model-loading__ring"></view>
      <image class="model-loading__cube" src="/static/icons/lucide/model-box.svg" />
    </view>
    <text class="model-loading__text">{{ text }}</text>
  </view>
</template>

<script>
export default {
  name: 'SjModelLoading',
  props: { text: { type: String, default: '模型加载中' }, centerSymbol: { type: Boolean, default: false } },
};
</script>

<style scoped>
.model-loading { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 24rpx; padding: 28rpx; color: #71717a; }
.model-loading__symbol { position: relative; display: flex; align-items: center; justify-content: center; width: 88rpx; height: 88rpx; flex-shrink: 0; }
.model-loading__ring { position: absolute; inset: 0; box-sizing: border-box; border: 3rpx solid #d6dcde; border-top-color: #465a56; border-radius: 50%; animation: model-loading-spin 1.1s linear infinite; }
.model-loading__cube { width: 38rpx; height: 38rpx; opacity: .68; }
.model-loading__text { max-width: 100%; font-size: 24rpx; line-height: 1.5; text-align: center; overflow-wrap: anywhere; }
.model-loading--center-symbol { position: relative; padding: 0; gap: 0; }
.model-loading--center-symbol .model-loading__text { position: absolute; top: calc(100% + 24rpx); left: 50%; transform: translateX(-50%); width: max-content; max-width: 280rpx; }
@keyframes model-loading-spin { to { transform: rotate(360deg); } }
</style>
