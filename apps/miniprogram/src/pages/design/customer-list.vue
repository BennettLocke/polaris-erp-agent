<template>
  <view class="desk">
    <view v-if="!allowed" class="empty">请先完成客户身份授权后再查看历史设计稿</view>
    <template v-else>
      <view class="filters">
        <view class="search">
          <view class="lens"></view>
          <input v-model="query" class="keyword" placeholder="搜索款式、礼盒或设计单号" confirm-type="search" @confirm="search" />
          <button v-if="query" class="clear" aria-label="清空搜索" @tap="query = ''">×</button>
        </view>
      </view>
      <view class="summary">
        <text>{{ total }} 张历史设计稿</text>
        <text>仅展示已发布设计稿 · 只读预览</text>
      </view>
      <view v-if="error" class="empty">{{ error }}<button class="manage more" @tap="search">重新加载</button></view>
      <view v-else-if="!busy && !orders.length" class="empty">暂无已发布的历史设计稿</view>
      <view v-for="order in orders" :key="order.key" class="order" @tap="open(order)">
        <view class="row">
          <image v-if="order.cover" class="cover" :src="order.cover" mode="aspectFit" @error="order.cover = ''" />
          <view v-else class="cover pending">设计稿</view>
          <view class="info">
            <view class="line">
              <text class="name truncate">{{ order.title }}</text>
              <text class="version">V{{ order.version }}</text>
            </view>
            <view v-if="order.spec" class="detail">{{ order.spec }}</view>
            <view class="codes">
              <text v-if="order.code" class="code truncate">{{ order.code }}</text>
              <text v-if="order.code">·</text>
              <text class="truncate">{{ order.number }}</text>
            </view>
            <view class="meta-row">
              <text class="detail">{{ order.publishedAt }}</text>
              <text v-if="order.confirmedAt" class="confirmed">已定稿</text>
            </view>
          </view>
        </view>
        <view class="actions footer">
          <text class="owner truncate">{{ order.has3dModel ? '支持 2D / 3D 立体预览' : '高清平面设计稿' }}</text>
          <button class="preview" @tap.stop="open(order)">查看设计稿</button>
        </view>
      </view>
      <view v-if="busy" class="summary">加载中…</view>
      <button v-else-if="orders.length < total && !error" class="manage more" @tap="more">加载更多</button>
    </template>
  </view>
</template>

<script>
import { getAuthState } from '../../stores/auth.js';
import { getAuthToken } from '../../api/request.js';
import { formatTime } from '../../api/design-admin.js';
import { designMessage, validId } from '../../api/design-api.js';
import { canViewCustomerDesigns, createCustomerDesigns } from '../../api/design-customer.js';
import { setDesignMenu } from '../../api/design-share.js';
import { openManagedPreview } from '../../utils/design-preview-entry.js';

function formatSpec(item) {
  const parts = [];
  if (item.boxLabel) parts.push(item.boxLabel);
  if (item.color) parts.push(item.color);
  if (Array.isArray(item.dimensions) && item.dimensions.length) {
    parts.push(item.dimensions.join(' × ') + ' mm');
  }
  return parts.join(' · ');
}

export default {
  data() {
    return {
      allowed: false,
      orders: [],
      query: '',
      busy: false,
      error: '',
      page: 0,
      total: 0,
    };
  },
  watch: {
    query() {
      this.deferSearch(350);
    },
  },
  onLoad() {
    setDesignMenu(false);
  },
  onShow() {
    setDesignMenu(false);
    const state = getAuthState();
    const token = state.token || getAuthToken();
    const user = state.user;
    this.allowed = canViewCustomerDesigns(token, user);
    if (!this.allowed) {
      this.reset();
      return;
    }
    if (!this.client) {
      this.client = createCustomerDesigns();
    }
    this.search();
  },
  onUnload() {
    clearTimeout(this.debounce);
    this.client?.close();
    this.client = null;
  },
  onReachBottom() {
    if (!this.error) this.more();
  },
  methods: {
    reset() {
      clearTimeout(this.debounce);
      this.requestId = null;
      this.client?.close();
      this.client = null;
      this.orders = [];
      this.total = 0;
      this.page = 0;
      this.error = '';
      this.busy = false;
    },
    deferSearch(delay) {
      if (!this.allowed || !this.client) return;
      clearTimeout(this.debounce);
      this.debounce = setTimeout(() => this.search(), delay);
    },
    search() {
      if (!this.allowed || !this.client) return;
      clearTimeout(this.debounce);
      this.fetchPage(1);
    },
    more() {
      if (this.allowed && this.client && !this.busy && this.orders.length < this.total) {
        this.fetchPage(this.page + 1);
      }
    },
    async fetchPage(page) {
      const client = this.client;
      const id = this.requestId = {};
      this.busy = true;
      this.error = '';
      try {
        if (page === 1) {
          this.orders = [];
          this.total = 0;
        }
        const data = await client.list({ keyword: this.query, page });
        if (this.requestId !== id) return;
        const items = Array.isArray(data?.items) ? data.items : [];
        if (!items.every(o => validId(o.orderId) && validId(o.versionId))) throw new Error();
        this.page = page;
        this.total = Number(data?.total || items.length);
        this.orders.push(...items.map(o => ({
          key: o.orderId,
          versionId: o.versionId,
          number: o.orderNo,
          title: o.title,
          version: o.versionNo,
          code: o.productCode || o.boxLabel || '',
          spec: formatSpec(o),
          cover: o.coverUrl || '',
          publishedAt: formatTime(o.publishedAt || o.updatedAt),
          confirmedAt: o.confirmedAt ? formatTime(o.confirmedAt) : '',
          has3dModel: Boolean(o.has3dModel),
        })));
      } catch (e) {
        if (this.requestId === id) this.error = designMessage(e);
      } finally {
        if (this.requestId === id) this.busy = false;
      }
    },
    open(order) {
      if (!this.allowed || !order?.key) return;
      openManagedPreview(
        { navigateTo: options => uni.navigateTo(options) },
        { customer: '1', orderId: order.key, versionId: order.versionId },
      );
    },
  },
};
</script>

<style scoped>
.desk { background: var(--sj-surface); min-height: 100vh; color: var(--sj-foreground); padding-bottom: env(safe-area-inset-bottom); }
.filters { background: var(--sj-surface); position: sticky; top: 0; padding: 12px 16px 8px; z-index: 1; }
.search, .summary, .row, .line, .actions, .codes, .meta-row { display: flex; align-items: center; }
.search { background: var(--sj-surface-subtle); border-radius: 7px; height: 42px; padding: 0 0 0 15px; gap: 12px; }
.lens { width: 12px; height: 12px; border: 1.5px solid var(--sj-muted); border-radius: 50%; position: relative; }
.lens::after { content: ""; position: absolute; width: 6px; height: 1.5px; background: var(--sj-muted); bottom: -2px; right: -4px; transform: rotate(45deg); }
.keyword { flex: 1; font-size: 14px; }
.clear, .manage, .preview { margin: 0; background: transparent; border: 0; padding: 0; line-height: 40px; font-size: 14px; color: inherit; white-space: nowrap; flex-shrink: 0; }
.clear::after, .manage::after, .preview::after { border: 0; }
.clear { width: 44px; color: var(--sj-text-secondary); font-size: 24px; }
.summary, .line, .meta-row { justify-content: space-between; }
.summary { font-size: 12px; color: var(--sj-muted); padding: 10px 16px; }
.order { background: var(--sj-surface); margin: 0 12px 12px; padding: 14px 14px 10px; border-radius: 8px; border: 1px solid var(--sj-border); }
.row { gap: 14px; }
.cover { width: 30%; max-width: 120px; height: 84px; border-radius: 6px; background: var(--sj-surface-subtle); flex: none; }
.pending { display: flex; align-items: center; justify-content: center; font-size: 12px; color: var(--sj-muted); }
.info { flex: 1; min-width: 0; }
.name { font-size: 17px; line-height: 24px; color: var(--sj-heading); font-weight: 700; }
.version { flex: none; margin-left: 8px; color: var(--sj-text-secondary); background: var(--sj-surface-subtle); border-radius: 6px; line-height: 22px; padding: 0 8px; font-size: 12px; font-weight: 600; }
.detail { margin-top: 4px; font-size: 12px; line-height: 18px; color: var(--sj-muted); }
.codes { margin-top: 4px; gap: 6px; font-size: 12px; color: var(--sj-muted); }
.code { max-width: 45%; flex-shrink: 0; }
.meta-row { margin-top: 4px; gap: 8px; }
.confirmed { flex: none; padding: 1px 8px; border-radius: 999px; background: var(--sj-success-soft); color: var(--sj-success-foreground); font-size: 11px; font-weight: 600; }
.truncate { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.actions { gap: 8px; margin-top: 10px; border-top: 1px solid var(--sj-border); padding-top: 8px; }
.footer { justify-content: space-between; }
.owner { flex: 1; color: var(--sj-muted); font-size: 12px; }
.preview { flex: none; padding: 0 14px; line-height: 36px; border-radius: 6px; box-shadow: inset 0 0 0 1px var(--sj-border); font-size: 13px; font-weight: 500; white-space: nowrap; }
.empty { text-align: center; color: var(--sj-muted); padding: 88px 20px; font-size: 14px; }
.manage { color: var(--sj-text-secondary); font-size: 13px; }
.more { margin: 12px auto; display: block; }
</style>
