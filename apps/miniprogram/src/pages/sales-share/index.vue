<template>
  <view class="receipt">
    <template v-if="order">
      <text class="headline">{{ order.customer || '销售订单' }}</text>
      <view class="line meta"><text>订单编号</text><text>{{ order.number }}</text></view>
      <view class="line meta"><text>开单日期</text><text>{{ order.date }}</text></view>
      <view class="line meta"><text>订单状态</text><text>{{ order.status }}</text></view>
      <view class="line heading"><text>商品明细</text><text class="meta">共 {{ order.items.length }} 项</text></view>
      <view v-for="(item, index) in order.items" :key="index" class="product">
        <view class="line">
          <text class="name">{{ item.title }}</text>
          <text class="amount">¥{{ money(item.subtotal) }}</text>
        </view>
        <view class="line meta">
          <text>{{ item.spec }}</text>
          <text class="amount">{{ Number(item.quantity) }} × ¥{{ money(item.price) }}</text>
        </view>
      </view>
      <view class="line total"><text>订单总额</text><text class="headline">¥{{ money(order.total) }}</text></view>
      <view class="hint">请核对商品、数量和金额，如有疑问请联系销售人员。</view>
    </template>
    <view v-else class="notice">
      <text class="headline">{{ error ? '暂时无法查看订单' : '正在读取订单…' }}</text>
      <view v-if="error" class="hint">{{ error }}</view>
    </view>
  </view>
</template>

<script setup>
import { ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import { API_BASE_URL } from '../../config.js';

const order = ref(null);
const error = ref('');
const money = value => Number(value).toFixed(2);
onLoad(({ s }) => {
  // #ifdef MP-WEIXIN
  uni.hideShareMenu();
  // #endif
  if (!/^[A-Za-z0-9_-]{43}$/.test(s || '')) {
    error.value = '分享无效，请联系销售人员重新发送';
    return;
  }
  uni.request({
    url: API_BASE_URL + '/api/mini/sales-share/resolve',
    method: 'POST',
    data: { token: s },
    success({ data }) {
      if (data?.code === 0) order.value = data.data;
      else error.value = data?.msg || '分享已失效，请联系销售人员重新发送';
    },
    fail() { error.value = '网络连接失败，请稍后重新打开卡片'; },
  });
});
</script>

<style scoped>
.receipt {
  min-height: calc(100vh - var(--window-top, 0px));
  padding: 48rpx 40rpx;
  font-variant-numeric: tabular-nums;
  background: var(--sj-surface);
  color: var(--sj-foreground);
  overflow-wrap: anywhere;
}
.headline { display: block; font-size: 44rpx; font-weight: 600; }
.line { display: flex; justify-content: space-between; align-items: baseline; gap: 24rpx; }
.meta, .hint { font-size: 26rpx; color: var(--sj-muted); font-weight: 400; line-height: 1.6; }
.meta { margin-top: 12rpx; }
.headline + .meta { margin-top: 32rpx; }
.heading, .total { font-size: 32rpx; font-weight: 600; }
.heading { margin-top: 48rpx; padding: 32rpx 0 8rpx; border-top: 2rpx solid var(--sj-border); }
.product { padding: 28rpx 0; border-bottom: 2rpx solid var(--sj-border); }
.name, .amount { font-weight: 500; }
.amount { flex-shrink: 0; }
.total { padding-top: 32rpx; }
.hint { margin-top: 32rpx; }
.notice { padding-top: 25vh; text-align: center; }
</style>
