<template>
  <view v-if="order.tracks" class="work-card" @tap="$emit('tap', order)">
    <view class="work-row">
      <text v-if="order.lineLabel" class="work-tag">{{ order.lineLabel }}</text>
      <text class="work-code">{{ orderNo }}</text>
      <text v-if="priorityText" class="work-urgent">{{ priorityText }}</text>
      <text class="work-status" :class="order.overall_status || order.phase">{{ order.overall_status === 'done' ? '✓ ' : '' }}{{ order.overall_label || order.state }}</text>
    </view>
    <view class="work-info">
      <text class="work-title">{{ productName }}</text>
      <text class="work-meta">{{ workMeta }}</text>
    </view>
    <view v-if="designImageUrl" class="work-art" @tap.stop="previewDesign">
      <image class="work-art-image" :src="designThumbnail" mode="aspectFit" lazy-load />
      <text class="work-art-label">设计稿</text>
    </view>
    <view v-for="track in order.tracks" :key="track.key" class="work-row work-track">
      <view class="work-info">
        <text v-if="order.tracks.length > 1 || track.line === 'uv'" class="work-name">{{ track.title }}</text>
        <view class="work-steps">
          <text v-for="step in track.steps" :key="step.label" class="work-step"
            :class="{ reached: step.reached, current: step.current }">{{ step.label }}</text>
        </view>
      </view>
      <template v-if="role === 'employee' && canEdit">
        <button v-if="track.rollback" class="work-button" @tap.stop="$emit('rollback', track)">撤回</button>
        <button v-if="track.action" class="work-button work-next" @tap.stop="$emit('advance', track)">{{ track.action }}</button>
      </template>
    </view>
    <text v-if="remarkText" class="work-note">{{ remarkText }}</text>
    <view v-if="order.overall_summary || role === 'customer'" class="work-row">
      <text class="work-hint">{{ order.overall_summary }}</text>
      <template v-if="role === 'customer'">
        <button class="work-button" @tap.stop="$emit('detail', order)">看设计图</button>
        <button class="work-button work-next" @tap.stop="$emit('contact')">联系客服</button>
      </template>
    </view>
  </view>
  <view v-else class="sj-order-card" :style="cardStyle" @tap="$emit('tap', order)">
    <view class="sj-order-card__top">
      <view class="sj-order-card__badges">
        <text v-if="order.lineLabel" class="sj-order-card__badge sj-order-card__line">{{ order.lineLabel }}</text>
        <text v-if="orderNo" class="sj-order-card__badge sj-order-card__badge--code">{{ orderNo }}</text>
        <text class="sj-order-card__status" :class="statusClass">{{ statusText }}</text>
        <text v-if="priorityText" class="sj-order-card__priority">{{ priorityText }}</text>
      </view>
      <text v-if="headerTime" class="sj-order-card__time">{{ headerTime }}</text>
    </view>

    <view class="sj-order-card__design">
      <image v-if="designImageUrl" class="sj-order-card__design-image" :src="designImageUrl" mode="aspectFit" />
      <view v-else class="sj-order-card__design-placeholder">暂无设计稿</view>
      <text class="sj-order-card__design-caption">设计稿</text>
    </view>

    <view class="sj-order-card__field-grid">
      <view v-for="row in displayRows" :key="row.label" class="sj-order-card__field">
        <text class="sj-order-card__label">{{ row.label }}</text>
        <text class="sj-order-card__value">{{ row.value }}</text>
      </view>
    </view>

    <view class="sj-order-card__flow" :class="{compact: order.steps, 'bag-flow': order.line === 'bag'}">
      <view
        v-for="step in flowSteps"
        :key="step.key"
        class="sj-order-card__flow-step"
        :class="{ 'is-active': step.active, 'is-current': step.current }"
      >
        <view class="sj-order-card__flow-line"></view>
        <text class="sj-order-card__flow-label">{{ step.label }}</text>
      </view>
    </view>

    <text v-if="remarkText" class="sj-order-card__remark">{{ remarkText }}</text>

    <view class="sj-order-card__actions">
      <button
        v-for="item in actionItems"
        :key="item.event"
        :class="['sj-order-card__action', item.primary ? 'sj-order-card__action--primary' : '', item.ghost ? 'sj-order-card__action--ghost' : '', item.disabled ? 'is-disabled' : '']"
        :disabled="item.disabled"
        hover-class="sj-order-card__action--pressed"
        hover-stay-time="80"
        @tap.stop="handleAction(item)"
      >
        {{ item.label }}
      </button>
    </view>
  </view>
</template>

<script>
import { buildOssImageUrl } from "../../utils/image.js";

function cleanText(value) {
  return String(value || "").trim();
}

function firstText(...values) {
  for (const value of values) {
    const text = cleanText(value);
    if (text) return text;
  }
  return "";
}

// Batch workflow numbers may contain a digest or UUID. Never shorten those
// into a plausible business number. Only the legacy numeric id is a fallback.
function shortOrderNo(value) {
  const text = cleanText(value);
  if (/^\d+$/.test(text)) return text.length <= 12 ? text : "";
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,22}$/.test(text) ? text : "";
}

function boolText(value) {
  if (value === true || value === 1 || value === "1" || value === "true" || value === "yes") return "是";
  if (value === false || value === 0 || value === "0" || value === "false" || value === "no") return "否";
  return firstText(value) || "否";
}

function isTruthy(value) {
  return value === true || value === 1 || value === "1" || value === "true" || value === "yes";
}

function normalizeCardStatusKey(value) {
  const key = cleanText(value).toLowerCase();
  if (!key) return "";
  if (["待制作", "未制作", "待生产"].includes(key)) return "pending_make";
  if (["制作完成", "待配送"].includes(key)) return "pending_delivery";
  if (["配送完成", "已配送", "已完成", "完成", "完工"].includes(key)) return "done";
  if (STATUS_MAP[key]) return key;
  return "";
}

function inferCardStatusKeyFromText(value) {
  const text = cleanText(value).toLowerCase();
  if (!text) return "";
  if (/待完成|未完成|未制作|待制作|待生产|生产中|制作中|making|processing|waiting/.test(text)) return "pending_make";
  if (/待配送|制作完成|待发货|待送|delivery/.test(text)) return "pending_delivery";
  if (/已完成|配送完成|已配送|送达|完工|delivered|completed|done/.test(text) || text === "完成") return "done";
  if (/已下单|新订单|下单|ordered|placed|created|pending/.test(text)) return "ordered";
  return "";
}

const STATUS_MAP = {
  ordered: { label: "已下单", className: "is-warning", level: 1 },
  placed: { label: "已下单", className: "is-warning", level: 1 },
  created: { label: "已下单", className: "is-warning", level: 1 },
  pending: { label: "已下单", className: "is-warning", level: 1 },
  pending_make: { label: "待制作", className: "is-warning", level: 2 },
  make_pending: { label: "待制作", className: "is-warning", level: 2 },
  waiting: { label: "待制作", className: "is-warning", level: 2 },
  processing: { label: "待制作", className: "is-warning", level: 2 },
  making: { label: "待制作", className: "is-warning", level: 2 },
  make_done: { label: "待配送", className: "is-warning", level: 4 },
  made: { label: "待配送", className: "is-warning", level: 4 },
  pending_delivery: { label: "待配送", className: "is-warning", level: 4 },
  delivery_pending: { label: "待配送", className: "is-warning", level: 4 },
  delivery: { label: "待配送", className: "is-warning", level: 4 },
  delivered: { label: "已完成", className: "is-done", level: 5 },
  done: { label: "已完成", className: "is-done", level: 5 },
  completed: { label: "已完成", className: "is-done", level: 5 },
};

const DEFAULT_FLOW = [
  { key: "ordered", label: "已下单" },
  { key: "pending_make", label: "待制作" },
  { key: "make_done", label: "制作完成" },
  { key: "pending_delivery", label: "待配送" },
  { key: "done", label: "已完成" },
];

export default {
  name: "SjOrderCard",
  emits: ["rollback", "advance", "contact", "tap", "detail", "make-done", "delivery-done", "cancel-make", "cancel-delivery", "edit"],
  props: {
    order: {
      type: Object,
      default: () => ({}),
    },
    role: {
      type: String,
      default: "guest",
    },
    canEdit: {
      type: Boolean,
      default: false,
    },
    scale: {
      type: Number,
      default: 1,
    },
  },
  computed: {
    workMeta() {
      const row = this.order;
      const fields = [this.role === 'customer' ? '' : row.customer_name, row.goods_color, row.bag_size, this.orderQuantity, row.craft, row.plate_no];
      if (row.line === 'tea') fields.push('泡袋 ' + row.bag_name, '礼盒 ' + row.box_name);
      return [...fields, this.headerTime].filter(Boolean).join(' · ');
    },
    cardStyle() {
      return { "--sj-order-card-scale": this.scale };
    },
    orderNo() {
      const candidates = [
        this.order.order_no,
        this.order.orderNo,
        this.order.orderNumber,
        this.order.workflow_no,
        this.order.workflowOrderNo,
        this.order.workflow_order_no,
        this.order.no,
        this.order.code,
      ];
      const id = cleanText(this.order.id);
      return candidates.map(shortOrderNo).find(Boolean) || (/^\d{1,12}$/.test(id) ? id : "");
    },
    rawStatusKey() {
      return normalizeCardStatusKey(this.order.status_key || this.order.status?.key || this.order.status || this.order.stage || this.order.flow_status);
    },
    inferredStatusKey() {
      const textKey = inferCardStatusKeyFromText(firstText(this.order.status_text, this.order.statusText, this.order.status_name, this.order.state_text));
      if (textKey === "done") return "done";
      if (isTruthy(this.order.order_type) || isTruthy(this.order.is_completed) || isTruthy(this.order.completed)) return "done";
      if (isTruthy(this.order.is_delivered) || isTruthy(this.order.delivery_done) || isTruthy(this.order.delivered)) return "done";
      if (isTruthy(this.order.is_made) || isTruthy(this.order.make_done) || isTruthy(this.order.production_done)) return "pending_delivery";
      return textKey || "ordered";
    },
    statusData() {
      const key = this.rawStatusKey || this.inferredStatusKey;
      return STATUS_MAP[key] || STATUS_MAP[this.inferredStatusKey];
    },
    currentStatusKey() {
      return this.rawStatusKey || this.inferredStatusKey;
    },
    statusText() {
      return firstText(this.order.state, this.statusData.label, this.order.status_text, this.order.statusText);
    },
    statusClass() {
      return this.statusData.className;
    },
    flowLevel() {
      const explicit = Number(this.order.progress_level || this.order.progressLevel);
      if (Number.isFinite(explicit) && explicit > 0) return Math.min(explicit, DEFAULT_FLOW.length);
      return this.statusData.level;
    },
    flowSteps() {
      return (this.order.steps || DEFAULT_FLOW).map((item, index) => {
        const level = index + 1;
        return {
          ...item,
          active: level <= this.flowLevel,
          current: level === this.flowLevel,
        };
      });
    },
    customerName() {
      return firstText(this.order.customer_name, this.order.customerName, this.order.customer, this.order.party_name, "未知客户");
    },
    productName() {
      return firstText(this.order.goods_name, this.order.product_name, this.order.productName, this.order.product_summary, this.order.title, "产品信息待确认");
    },
    productColor() {
      return firstText(this.order.goods_color, this.order.color, this.order.color_text, "待确认");
    },
    orderQuantity() {
      const { order_quantity, quantity_text, quantityText, quantity, qty } = this.order;
      const value = [order_quantity, quantity_text, quantityText, quantity, qty]
        .find(item => item != null && String(item).trim());
      if (value == null) return "待确认";
      return String(value).trim().replace(/^(\d+)\.(\d*?)0+$/, (_, whole, fraction) =>
        fraction ? whole + "." + fraction : whole);
    },
    headerTime() {
      return this.createdTime.replace(/^\d{4}-(\d\d-\d\d)[ T](\d\d:\d\d).*$/, "$1 $2");
    },
    screenPrintText() {
      return boolText(this.order.is_screen_print ?? this.order.screen_print ?? this.order.screenPrint);
    },
    createdTime() {
      return firstText(this.order.order_time_text, this.order.created_at, this.order.createdAt, this.order.date_text, this.order.updated_at);
    },
    designThumbnail() {
      const url = this.designImageUrl;
      if (!/^https?:\/\/img\.513sjbz\.com\//i.test(url) || /[?&](?:signature|x-oss-signature)=/i.test(url)) return url;
      return buildOssImageUrl(url, { width: 800, format: "webp" });
    },
    designImageUrl() {
      return firstText(this.order.design_image, this.order.designImage, this.order.design_draft_url, this.order.draft_image, this.order.artwork_url, this.order.cover, this.order.image);
    },
    priorityText() {
      if (this.role === "customer") return "";
      return firstText(this.order.priority_text, this.order.priorityText);
    },
    displayRows() {
      if (this.order.fields) return this.order.fields;
      return [
        { label: "客户名称", value: this.customerName },
        { label: "商品名称", value: this.productName },
        { label: "商品颜色", value: this.productColor },
        { label: "订单数量", value: this.orderQuantity },
        { label: "是否丝印", value: this.screenPrintText },
        { label: "下单时间", value: this.createdTime || "未记录" },
      ];
    },
    remarkText() {
      if (this.role === "customer") return "";
      return firstText(this.order.remark, this.order.note, this.order.requirement, this.order.memo);
    },
    canMakeDone() {
      return this.canEdit && this.flowLevel < 4;
    },
    canDeliveryDone() {
      return this.canEdit && this.flowLevel === 4;
    },
    canCancelMake() {
      return this.canEdit && this.flowLevel === 4;
    },
    canCancelDelivery() {
      return this.canEdit && this.flowLevel >= 5;
    },
    actionItems() {
      if (this.role === "customer") return [
        { label: "查看设计稿", event: "detail", disabled: !this.designImageUrl },
        { label: "联系客服", event: "contact", primary: true },
      ];
      if (this.order.line) {
        if (!this.canEdit) return [];
        const buttons = [];
        if (this.order.rollback) buttons.push({ label: this.order.rollback, event: "rollback" });
        if (this.order.action) buttons.push({ label: this.order.action, event: "advance", primary: true });
        return buttons;
      }
      const items = [];

      if (this.canEdit) {
        if (this.canMakeDone) items.push({ label: "制作完成", event: "make-done", primary: true });
        if (this.canCancelDelivery) items.push({ label: "取消完成", event: "cancel-delivery" });
        if (this.canCancelMake) items.push({ label: "取消制作完成", event: "cancel-make" });
        if (this.canDeliveryDone) items.push({ label: "配送完成", event: "delivery-done", primary: !this.canMakeDone });
        items.push({ label: "编辑", event: "edit", ghost: true });
      }

      return items;
    },
  },
  methods: {
    previewDesign() {
      const url = this.designImageUrl;
      if (url) uni.previewImage({ urls: [url], current: url });
    },
    handleAction(item) {
      if (item.disabled) return;
      if (item.event === "contact") this.$emit("contact");
      if (item.event === "rollback") this.$emit("rollback", this.order);
      if (item.event === "advance") this.$emit("advance", this.order);
      if (item.event === "detail") this.$emit("detail", this.order);
      if (item.event === "make-done") this.$emit("make-done", this.order);
      if (item.event === "delivery-done") this.$emit("delivery-done", this.order);
      if (item.event === "cancel-make") this.$emit("cancel-make", this.order);
      if (item.event === "cancel-delivery") this.$emit("cancel-delivery", this.order);
      if (item.event === "edit") this.$emit("edit", this.order);
    },
  },
};
</script>

<style scoped>
.work-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 5px;
  padding: 9px var(--sj-space-md-px);
  background: var(--sj-surface);
  color: var(--sj-foreground);
  border: 1px solid var(--sj-border);
  border-radius: var(--sj-radius-lg-px);
  font-size: var(--sj-font-xs-px);
  line-height: 18px;
}
.work-row, .work-steps {
  display: flex;
  align-items: center;
  gap: var(--sj-space-sm-px);
  white-space: nowrap;
}
.work-code, .work-info, .work-hint {
  min-width: 0;
  flex: 1;
}
.work-code, .work-title, .work-meta, .work-hint {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.work-code { font-family: var(--sj-font-mono); color: var(--sj-text-secondary); }
.work-title { font-weight: 700; font-size: var(--sj-font-lg-px); line-height: 23px; }
.work-meta, .work-note, .work-hint { color: var(--sj-muted); }
.work-note { overflow-wrap: anywhere; }
.work-art {
  position: relative;
  width: 100%;
  height: 320rpx;
  min-height: 156px;
  max-height: 168px;
  overflow: hidden;
  border-radius: var(--sj-radius-md-px);
  background: var(--sj-surface-subtle);
}
.work-art-image { display: block; width: 100%; height: 100%; }
.work-art-label {
  position: absolute;
  top: var(--sj-space-sm-px);
  left: var(--sj-space-sm-px);
  padding: 2px 6px;
  border-radius: var(--sj-radius-sm-px);
  background: var(--sj-surface);
  color: var(--sj-text-secondary);
  opacity: 0.9;
}
.work-tag, .work-status {
  font-weight: 600;
  padding: 2px 7px;
  border-radius: var(--sj-radius-sm-px);
  background: var(--sj-surface-subtle);
}
.work-urgent, .work-status.partial { color: var(--sj-warning-foreground); background: var(--sj-warning-soft); }
.work-status.done { color: var(--sj-success-foreground); background: var(--sj-success-soft); }
.work-track {
  padding: 6px 10px;
  background: var(--sj-surface-subtle);
  border-radius: var(--sj-radius-md-px);
}
.work-name { font-weight: 700; font-size: var(--sj-font-sm-px); }
.work-steps { margin-top: 2px; gap: 4px; }
.work-step {
  flex: 1;
  font-size: 11px;
  padding-top: 2px;
  border-top: 3px solid var(--sj-border-strong);
  color: var(--sj-muted);
}
.work-step.reached { border-color: var(--sj-foreground); }
.work-step.current { color: var(--sj-foreground); font-weight: 700; }
.work-button {
  flex: none;
  margin: 0;
  padding: 0 10px;
  line-height: 32px;
  font-size: var(--sj-font-xs-px);
  font-weight: 600;
  border-radius: var(--sj-radius-md-px);
  background: var(--sj-surface);
  color: var(--sj-foreground);
  border: 1px solid var(--sj-border);
}
.work-next { background: var(--sj-primary); color: var(--sj-primary-foreground); border-color: var(--sj-primary); }


.sj-order-card {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  display: grid;
  gap: calc(12px * var(--sj-order-card-scale, 1));
  overflow: hidden;
  padding: calc(14px * var(--sj-order-card-scale, 1));
  border: 0;
  border-radius: 14px;
  background: #ffffff;
  color: #18181b;
  box-shadow: 0 0 0 1px rgba(24, 24, 27, 0.1);
  font-family: "PingFang SC", "PingFang TC", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  letter-spacing: 0;
}

.sj-order-card__top {
  flex-wrap: nowrap;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: calc(10px * var(--sj-order-card-scale, 1));
}

.sj-order-card__badges {
  flex: 1 1 auto;
  flex-wrap: nowrap;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: calc(6px * var(--sj-order-card-scale, 1));
  overflow: hidden;
}

.sj-order-card__badge,
.sj-order-card__status,
.sj-order-card__priority {
  box-sizing: border-box;
  max-width: 100%;
  height: calc(20px * var(--sj-order-card-scale, 1));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: calc(2px * var(--sj-order-card-scale, 1)) calc(8px * var(--sj-order-card-scale, 1));
  border-radius: 999px;
  font-size: calc(11px * var(--sj-order-card-scale, 1));
  line-height: calc(16px * var(--sj-order-card-scale, 1));
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sj-order-card__line,
.sj-order-card__status {
  flex: none;
}

.sj-order-card__badge--code {
  display: block;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 38vw;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: #18181b;
  color: #fafafa;
}

.sj-order-card__status {
  background: #f4f4f5;
  color: #3f3f46;
}

.sj-order-card__status.is-warning {
  background: #f4f4f5;
  color: #52525b;
}

.sj-order-card__status.is-done {
  background: #e4e4e7;
  color: #18181b;
}

.sj-order-card__priority {
  flex: 0 0 auto;
  background: #18181b;
  color: #ffffff;
}

.sj-order-card__time {
  flex: 0 0 auto;
  max-width: 30%;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #71717a;
  font-size: calc(11px * var(--sj-order-card-scale, 1));
  line-height: calc(16px * var(--sj-order-card-scale, 1));
  font-weight: 500;
  white-space: nowrap;
}

@media (max-width: 374px) {
  .sj-order-card__top,
  .sj-order-card__badges { gap: 4px; }
  .sj-order-card__badge,
  .sj-order-card__status,
  .sj-order-card__priority { padding: 2px 5px; }
}

.sj-order-card__design {
  box-sizing: border-box;
  position: relative;
  width: 100%;
  height: 168px;
  overflow: hidden;
  border-radius: 12px;
  background: #f4f4f5;
  box-shadow: inset 0 0 0 1px rgba(24, 24, 27, 0.08);
}

.sj-order-card__design-image,
.sj-order-card__design-placeholder {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.sj-order-card__design-image {
  display: block;
}

.sj-order-card__design-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #71717a;
  font-size: calc(13px * var(--sj-order-card-scale, 1));
  line-height: calc(19px * var(--sj-order-card-scale, 1));
  font-weight: 600;
}

.sj-order-card__design-caption {
  position: absolute;
  left: calc(8px * var(--sj-order-card-scale, 1));
  top: calc(8px * var(--sj-order-card-scale, 1));
  height: calc(22px * var(--sj-order-card-scale, 1));
  display: inline-flex;
  align-items: center;
  padding: 0 calc(8px * var(--sj-order-card-scale, 1));
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.82);
  color: #18181b;
  font-size: calc(11px * var(--sj-order-card-scale, 1));
  line-height: calc(16px * var(--sj-order-card-scale, 1));
  font-weight: 700;
}

.sj-order-card__field-grid {
  min-width: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: calc(9px * var(--sj-order-card-scale, 1)) calc(12px * var(--sj-order-card-scale, 1));
  padding: calc(10px * var(--sj-order-card-scale, 1));
  border-radius: 12px;
  background: #f4f4f5;
}

.sj-order-card__field {
  min-width: 0;
  display: grid;
  gap: calc(2px * var(--sj-order-card-scale, 1));
}

.sj-order-card__label {
  color: #71717a;
  font-size: calc(11px * var(--sj-order-card-scale, 1));
  line-height: calc(16px * var(--sj-order-card-scale, 1));
  font-weight: 500;
}

.sj-order-card__value {
  min-width: 0;
  overflow-wrap: anywhere;
  color: #18181b;
  font-size: calc(12px * var(--sj-order-card-scale, 1));
  line-height: calc(18px * var(--sj-order-card-scale, 1));
  font-weight: 650;
}

.sj-order-card__flow {
  min-width: 0;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: calc(4px * var(--sj-order-card-scale, 1));
}

.sj-order-card__flow.compact.bag-flow { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.sj-order-card__flow.compact { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.sj-order-card__flow-step {
  min-width: 0;
  display: grid;
  justify-items: center;
  gap: calc(5px * var(--sj-order-card-scale, 1));
  color: #71717a;
}

.sj-order-card__flow-line {
  width: 100%;
  height: calc(4px * var(--sj-order-card-scale, 1));
  border-radius: 999px;
  background: #e4e4e7;
}

.sj-order-card__flow-step.is-active .sj-order-card__flow-line {
  background: #18181b;
}

.sj-order-card__flow-step.is-current .sj-order-card__flow-line {
  height: calc(6px * var(--sj-order-card-scale, 1));
}

.sj-order-card__flow-label {
  max-width: 100%;
  overflow: hidden;
  font-size: calc(10px * var(--sj-order-card-scale, 1));
  line-height: calc(14px * var(--sj-order-card-scale, 1));
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sj-order-card__flow-step.is-active .sj-order-card__flow-label {
  color: #18181b;
}

.sj-order-card__remark {
  min-width: 0;
  overflow: hidden;
  color: #71717a;
  font-size: calc(12px * var(--sj-order-card-scale, 1));
  line-height: calc(18px * var(--sj-order-card-scale, 1));
  font-weight: 500;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sj-order-card__actions {
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: calc(8px * var(--sj-order-card-scale, 1));
  padding-top: calc(2px * var(--sj-order-card-scale, 1));
}

.sj-order-card__action {
  box-sizing: border-box;
  min-width: 86px;
  height: calc(32px * var(--sj-order-card-scale, 1));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  border: 1px solid #e4e4e7;
  border-radius: 999px;
  padding: 0 calc(12px * var(--sj-order-card-scale, 1));
  background: #ffffff;
  color: #18181b;
  font-family: inherit;
  font-size: calc(12px * var(--sj-order-card-scale, 1));
  line-height: calc(18px * var(--sj-order-card-scale, 1));
  font-weight: 600;
}

.sj-order-card__action::after {
  border: 0;
}

.sj-order-card__action--primary {
  border-color: #18181b;
  background: #18181b;
  color: #fafafa;
}

.sj-order-card__action--ghost {
  border-color: transparent;
  background: transparent;
  color: #71717a;
}

.sj-order-card__action--pressed {
  opacity: 0.88;
  transform: scale(0.98);
}

.sj-order-card__action.is-disabled,
.sj-order-card__action[disabled] {
  opacity: 0.55;
}
</style>
