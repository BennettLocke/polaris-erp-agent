<template>
  <view class="sj-order-page">
    <view class="sj-order-page__nav" :style="navShellStyle">
      <view class="sj-order-page__search" :style="navSearchStyle">
        <view class="sj-order-page__search-icon" @tap.stop="submit"></view>
        <input
          v-model="localKeyword"
          class="sj-order-page__input"
          :style="navInputStyle"
          confirm-type="search"
          :placeholder="placeholder"
          placeholder-class="sj-order-page__placeholder"
          @input="scheduleSearch"
          @confirm="submit"
        />
      </view>
    </view>

    <scroll-view class="sj-order-page__body" scroll-y :show-scrollbar="false" :style="bodyStyle">
      <view class="sj-order-page__content">
        <view v-if="showModeSwitch" class="sj-order-page__mode-switch" :style="modeSwitchStyle">
          <view
            v-for="item in modeOptions"
            :key="item.value"
            :class="['sj-order-page__mode-option', activeMode === item.value ? 'is-active' : '']"
            @tap="selectMode(item.value)"
          >
            <text class="sj-order-page__mode-label">{{ item.label }}</text>
          </view>
        </view>

        <view v-if="activeMode === 'orders' && lineOptions.length" class="production-pills line-tabs">
          <text v-for="item in lineOptions" :key="item.value" :class="{selected: item.value === activeLine}"
            @tap="$emit('line-change', item.value)">{{ item.label }}</text>
        </view>
        <view v-if="activeMode === 'orders' && (production || roleIsCustomer)" class="production-pills phase-tabs">
          <text v-for="item in statusOptions" :key="item.value" :class="{selected: item.value === activeStatus}"
            @tap="selectStatus(item.value)">{{ item.label }}</text>
        </view>
        <view v-else-if="activeMode === 'orders'" class="sj-order-page__tabs">
          <view
            v-for="item in statusOptions"
            :key="item.value"
            :class="['sj-order-page__tab', activeStatus === item.value ? 'is-active' : '']"
            @tap="selectStatus(item.value)"
          >
            <image class="sj-order-page__tab-icon" :src="statusIconSrc(item)" mode="aspectFit" />
            <text class="sj-order-page__tab-text">{{ item.label }}</text>
            <view v-if="activeStatus === item.value" class="sj-order-page__tab-indicator"></view>
          </view>
        </view>

        <view class="sj-order-page__panel">
          <template v-if="activeMode === 'orders'">
            <view v-if="shouldShowInitialEmpty" class="sj-order-page__empty">
              <view class="sj-order-page__empty-inner">
                <view class="sj-order-page__empty-mark">?</view>
                <text class="sj-order-page__empty-title">搜索生产订单</text>
                <text class="sj-order-page__empty-text">输入订单号、客户或产品名称</text>
              </view>
            </view>

            <view v-else-if="loading" class="sj-order-page__skeleton">
              <view class="sj-order-page__skeleton-card"></view>
              <view class="sj-order-page__skeleton-card"></view>
            </view>

            <view v-else-if="displayOrders.length" class="sj-order-page__panel">
              <view class="sj-order-page__summary">
                <text class="sj-order-page__title">{{ listTitle }}</text>
                <text class="sj-order-page__count">{{ resultText }}</text>
              </view>
              <view class="sj-order-page__list">
                <sj-order-card
                  v-for="item in displayOrders"
                  :key="item.key || item.id || item.order_no || item.orderNo"
                  :order="item"
                  :role="role"
                  :can-edit="canEditOrders"
                  @rollback="$emit('rollback', $event)"
                  @advance="$emit('advance', $event)"
                  @contact="$emit('contact')"
                  @tap="emitOrderTap(item)"
                  @detail="emitOrderTap(item)"
                  @make-done="emitMakeDone(item)"
                  @delivery-done="emitDeliveryDone(item)"
                  @cancel-make="emitCancelMake(item)"
                  @cancel-delivery="emitCancelDelivery(item)"
                  @edit="emitEdit(item)"
                />
              </view>
            </view>

            <view v-else class="sj-order-page__empty">
              <view class="sj-order-page__empty-inner">
                <view class="sj-order-page__empty-mark">0</view>
                <text class="sj-order-page__empty-title">未找到订单</text>
                <text class="sj-order-page__empty-text">换个关键词再试</text>
              </view>
            </view>
            <view v-if="more && !loading" class="load-more" @tap="$emit('more')">加载更多</view>
          </template>

          <view v-else-if="activeMode === 'inventory'" class="sj-order-page__inventory-slot">
            <slot name="inventory"></slot>
          </view>
        </view>
      </view>
    </scroll-view>
  </view>
</template>

<script>
import SjOrderCard from "../sj-order-card/sj-order-card.vue";

function cleanText(value) {
  return String(value || "").trim();
}

const STATUS_ICON_ASSETS = {
  all: {
    normal: "/static/icons/lucide/grid-2x2.svg",
    active: "/static/icons/lucide/grid-2x2-active.svg",
  },
  make: {
    normal: "/static/icons/lucide/pencil-ruler.svg",
    active: "/static/icons/lucide/pencil-ruler-active.svg",
  },
  delivery: {
    normal: "/static/icons/lucide/truck.svg",
    active: "/static/icons/lucide/truck-active.svg",
  },
  done: {
    normal: "/static/icons/lucide/circle-check.svg",
    active: "/static/icons/lucide/circle-check-active.svg",
  },
};

export default {
  name: "SjOrderPage",
  components: { SjOrderCard },
  emits: ["rollback", "advance", "contact", "line-change", "more", "search", "status-change", "mode-change", "order-tap", "make-done", "delivery-done", "cancel-make", "cancel-delivery", "edit", "refresh"],
  props: {
    production: Boolean,
    more: Boolean,
    lineOptions: { type: Array, default: () => [] },
    activeLine: String,
    keyword: { type: String, default: "" },
    placeholder: { type: String, default: "搜索订单号、客户名称、商品名称" },
    role: { type: String, default: "guest" },
    orders: { type: Array, default: () => [] },
    searched: { type: Boolean, default: false },
    loading: { type: Boolean, default: false },
    total: { type: Number, default: 0 },
    listTitle: { type: String, default: "订单" },
    activeStatus: { type: String, default: "all" },
    activeMode: { type: String, default: "orders" },
    modeOptions: {
      type: Array,
      default: () => [],
    },
    statusOptions: {
      type: Array,
      default: () => [
        { label: "全部", value: "all", icon: "all" },
        { label: "待制作", value: "pending_make", icon: "make" },
        { label: "待配送", value: "pending_delivery", icon: "delivery" },
        { label: "已完成", value: "done", icon: "done" },
      ],
    },
  },
  data() {
    return {
      localKeyword: this.keyword,
      navLayout: {
        left: 16,
        right: 112,
        top: 28,
        height: 32,
        navHeight: 105,
      },
    };
  },
  computed: {
    navShellStyle() {
      return {
        height: `${this.navLayout.navHeight}px`,
        '--sj-order-page-nav-height': `${this.navLayout.navHeight}px`,
      };
    },
    bodyStyle() {
      return {
        '--sj-order-page-nav-height': `${this.navLayout.navHeight}px`,
      };
    },
    navSearchStyle() {
      return {
        left: `${this.navLayout.left}px`,
        right: `${this.navLayout.right}px`,
        top: `${this.navLayout.top}px`,
        height: `${this.navLayout.height}px`,
      };
    },
    navInputStyle() {
      const height = `${this.navLayout.height}px`;
      return { height, lineHeight: height };
    },
    showModeSwitch() {
      return Array.isArray(this.modeOptions) && this.modeOptions.length > 1;
    },
    modeSwitchStyle() {
      const count = Math.max(2, Array.isArray(this.modeOptions) ? this.modeOptions.length : 2);
      return {
        gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
      };
    },
    isInternalUser() {
      return ["employee", "staff", "admin", "manager"].includes(cleanText(this.role));
    },
    roleIsCustomer() {
      return cleanText(this.role) === "customer";
    },
    canEditOrders() {
      return ["employee", "staff", "admin", "manager"].includes(cleanText(this.role));
    },
    shouldShowInitialEmpty() {
      return !this.isInternalUser && !this.roleIsCustomer && !this.searched && !this.loading;
    },
    displayOrders() {
      return this.orders || [];
    },
    resultText() {
      const total = Number(this.total || this.displayOrders.length || 0);
      return total ? `${total} 条订单` : "";
    },
  },
  watch: {
    keyword(nextValue) {
      this.localKeyword = nextValue;
    },
  },
  beforeUnmount() { clearTimeout(this.searchTimer); },
  mounted() {
    this.setupNavLayout();
  },
  methods: {
    setupNavLayout() {
      const fallbackWidth = 375;
      let systemInfo = {};
      if (typeof uni !== "undefined" && typeof uni.getSystemInfoSync === "function") {
        try {
          systemInfo = uni.getSystemInfoSync() || {};
        } catch (error) {
          systemInfo = {};
        }
      }

      const windowWidth = Number(systemInfo.windowWidth || fallbackWidth);
      const statusBarHeight = Number(systemInfo.statusBarHeight || 20);
      let capsule = null;
      if (typeof uni !== "undefined" && typeof uni.getMenuButtonBoundingClientRect === "function") {
        try {
          capsule = uni.getMenuButtonBoundingClientRect();
        } catch (error) {
          capsule = null;
        }
      }

      const fallbackHeight = 32;
      const fallbackTop = statusBarHeight + 7;
      const fallbackRight = windowWidth - 8;
      const fallbackLeft = Math.max(0, fallbackRight - 87);
      const menu = capsule && capsule.width && capsule.height
        ? capsule
        : {
            top: fallbackTop,
            bottom: fallbackTop + fallbackHeight,
            left: fallbackLeft,
            right: fallbackRight,
            height: fallbackHeight,
          };

      const left = 16;
      const gap = 10;
      const right = Math.max(12, Math.round(windowWidth - Number(menu.left || fallbackLeft) + gap));
      const top = Math.max(0, Math.round(Number(menu.top || fallbackTop)));
      const height = Math.max(28, Math.round(Number(menu.height || fallbackHeight)));
      const navHeight = Math.max(60, Math.round(Number(menu.bottom || top + height) + 10));
      this.navLayout = { left, right, top, height, navHeight };
    },
    scheduleSearch(event) {
      const keyword = event.detail.value;
      clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(() => this.$emit("search", keyword), 260);
    },
    submit() {
      clearTimeout(this.searchTimer);
      this.$emit("search", cleanText(this.localKeyword));
    },
    selectStatus(value) {
      this.$emit("status-change", value);
    },
    selectMode(value) {
      clearTimeout(this.searchTimer);
      const mode = cleanText(value) || "orders";
      if (mode && mode !== this.activeMode) {
        this.$emit("mode-change", mode);
      }
    },
    statusIconSrc(item = {}) {
      const key = item.icon || item.value || "all";
      const icon = STATUS_ICON_ASSETS[key] || STATUS_ICON_ASSETS.all;
      return icon[this.activeStatus === item.value ? "active" : "normal"];
    },
    emitOrderTap(item) {
      this.$emit("order-tap", item);
    },
    emitMakeDone(item) {
      this.$emit("make-done", item);
    },
    emitDeliveryDone(item) {
      this.$emit("delivery-done", item);
    },
    emitCancelMake(item) {
      this.$emit("cancel-make", item);
    },
    emitCancelDelivery(item) {
      this.$emit("cancel-delivery", item);
    },
    emitEdit(item) {
      this.$emit("edit", item);
    },
  },
};
</script>

<style scoped>
.line-tabs text { font-weight: 700; }
.production-pills {
  margin-bottom: 4px;
  display: flex;
  padding: 4px;
  border-radius: 24px;
  background: var(--sj-surface);
  gap: 2px;
}
.production-pills text, .load-more {
  flex: 1;
  text-align: center;
  font-size: 13px;
  line-height: 30px;
  white-space: nowrap;
  color: var(--sj-text-secondary);
  border-radius: 20px;
}
.production-pills .selected { background: var(--sj-foreground); color: var(--sj-surface); }

.production-pills.phase-tabs { background: transparent; }
.production-pills.phase-tabs .selected {
  background: var(--sj-border);
  color: var(--sj-heading);
  font-weight: 700;
}

.sj-order-page {
  box-sizing: border-box;
  width: 100%;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--sj-page);
  color: var(--sj-foreground);
  font-family: "PingFang SC", "PingFang TC", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  letter-spacing: 0;
}

.sj-order-page__nav {
  box-sizing: border-box;
  position: relative;
  width: 100%;
  flex: none;
  background: var(--sj-surface);
  border-bottom: 1px solid var(--sj-border);
}

.sj-order-page__search {
  box-sizing: border-box;
  position: absolute;
  height: 32px;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 14rpx;
  padding: 0 22rpx;
  border: 1rpx solid var(--sj-border-strong);
  border-radius: 20px;
  background: var(--sj-surface);
}

.sj-order-page__search-icon {
  position: relative;
  width: 24rpx;
  height: 24rpx;
  flex: 0 0 auto;
  border: 3rpx solid var(--sj-text-faint);
  border-radius: 999px;
}

.sj-order-page__search-icon::after {
  content: "";
  position: absolute;
  right: -8rpx;
  bottom: -6rpx;
  width: 11rpx;
  height: 3rpx;
  border-radius: 999px;
  background: var(--sj-text-faint);
  transform: rotate(45deg);
  transform-origin: center;
}

.sj-order-page__input {
  min-width: 0;
  flex: 1 1 auto;
  border: 0;
  outline: 0;
  padding: 0;
  background: transparent;
  color: var(--sj-foreground);
  font-size: 24rpx;
  font-weight: 500;
}

.sj-order-page__placeholder {
  color: var(--sj-text-faint);
  font-weight: 500;
}

.sj-order-page__mode-switch {
  box-sizing: border-box;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  margin-bottom: 4px;
  padding: 4px;
  border-radius: 999px;
  background: var(--sj-surface);
  box-shadow: 0 0 0 1px var(--sj-border);
}

.sj-order-page__mode-option {
  height: 30px;
  min-width: 0;
  padding: 0 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  color: var(--sj-muted);
  font-size: 13px;
  line-height: 20px;
  font-weight: 700;
  white-space: nowrap;
  flex-shrink: 0;
}

.sj-order-page__mode-label {
  white-space: nowrap;
  flex-shrink: 0;
}

.sj-order-page__mode-option.is-active {
  background: var(--sj-foreground);
  color: var(--sj-surface);
}

.sj-order-page__tabs {
  display: flex;
  align-items: center;
  gap: 18px;
  margin-bottom: 12px;
  padding: 2px 0 14px;
}

.sj-order-page__tab {
  position: relative;
  box-sizing: border-box;
  min-width: 66px;
  height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--sj-muted);
  font-family: inherit;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
}

.sj-order-page__tab.is-active {
  color: var(--sj-foreground);
  font-weight: 800;
}

.sj-order-page__tab-text {
  display: block;
}

.sj-order-page__tab-icon {
  width: 18px;
  height: 18px;
  flex: 0 0 auto;
  display: block;
}

.sj-order-page__tab-indicator {
  position: absolute;
  left: 50%;
  bottom: -7px;
  width: 18px;
  height: 3px;
  border-radius: 2px;
  background: var(--sj-foreground);
  transform: translateX(-50%);
}

.sj-order-page__body {
  box-sizing: border-box;
  height: calc(100vh - var(--sj-order-page-nav-height, 105px));
  min-height: 0;
  flex: 1 1 auto;
  overflow: auto;
}

.sj-order-page__content {
  box-sizing: border-box;
  padding: 24rpx 24rpx calc(260rpx + env(safe-area-inset-bottom));
}

.sj-order-page__panel,
.sj-order-page__list,
.sj-order-page__skeleton,
.sj-order-page__inventory-slot {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}

.sj-order-page__title,
.sj-order-page__empty-title {
  color: var(--sj-foreground);
  font-weight: 700;
}

.sj-order-page__empty-text,
.sj-order-page__count {
  color: var(--sj-muted);
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
}

.sj-order-page__summary {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 2px 0;
}

.sj-order-page__title {
  font-size: 17px;
  line-height: 24px;
}

.sj-order-page__empty {
  box-sizing: border-box;
  min-height: 360px;
  display: grid;
  place-items: center;
  padding: 48px 22px;
  border-radius: 14px;
  background: var(--sj-surface);
  box-shadow: 0 0 0 1px var(--sj-border);
}

.sj-order-page__empty-inner {
  display: grid;
  justify-items: center;
  gap: 8px;
  text-align: center;
}

.sj-order-page__empty-mark {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border-radius: 999px;
  background: var(--sj-surface-subtle);
  color: var(--sj-muted);
  font-size: 22px;
  line-height: 1;
  font-weight: 800;
}

.sj-order-page__skeleton-card {
  height: 236px;
  border-radius: 14px;
  background: linear-gradient(110deg, var(--sj-surface) 8%, var(--sj-surface-subtle) 18%, var(--sj-surface) 33%);
  background-size: 200% 100%;
  box-shadow: 0 0 0 1px var(--sj-border);
  animation: sj-order-page-skeleton 1.15s ease-in-out infinite;
}

@keyframes sj-order-page-skeleton {
  0% { background-position: 100% 0; }
  100% { background-position: -100% 0; }
}
</style>
