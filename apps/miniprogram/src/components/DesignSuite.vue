<template>
  <view class="suite">
    <scroll-view scroll-y class="body" :key="filter">
      <view class="body-inner" :class="{ 'is-internal': internal }">
        <view class="heading">
          <view class="title">{{ bannerTitle }}</view>
          <view v-if="internal" class="actions">
            <picker v-if="internal && versions.length > 1" :range="versions" :value="versionIndex" @change="$emit('pick-version', $event)">
              <view class="pill whitespace-nowrap shrink-0">切换版本 ▾</view>
            </picker>
            <slot />
          </view>
        </view>
        <slot name="binding" />
        <button v-if="active.models.length" class="model-entry" @tap="choose('model')">
          <image class="icon" src="/static/icons/suite-cube.svg" />
          <text>3D 立体实物预览</text><text class="hint"> · 点击旋转开盒体验 →</text>
        </button>
        <view v-if="styles.length > 1" class="segments">
          <button v-for="(s,i) in styles" :key="i" :class="{ on: i === index }" @tap="select(i)">{{ s.name || ('款式 ' + (i+1)) }}</button>
        </view>
        <view v-for="card in visibleCards" :key="card.id" class="product" :class="{ pouch: card.pouch, merged: card.merged }">
          <view v-if="card.showTitle" class="head">{{ card.displayTitle }}</view>
          <view v-for="group in card.groups" :key="group.kind">
            <view v-if="group.title" class="head">{{ group.title }}</view>
            <view class="grid" :class="[group.kind, { stacked: group.stacked }]" :style="group.layout">
              <view v-for="(face,j) in group.faces" :key="j" class="sheet-face" :class="face.role" :style="{ maxWidth: face.maxWidth }" @tap="zoom(face.images)">
                <view class="picture" :style="{ aspectRatio: face.ratio, maxWidth: card.pouch ? 'calc(var(--cap) * ' + face.ratio + ')' : group.kind === 'extras' ? (420 * face.ratio) + 'px' : '100%' }">
                  <image v-for="(f,k) in face.images" :key="k" class="part" :style="{ flex: face.fractions[k] }"
                    :src="f.src" :mode="face.images.length > 1 ? 'scaleToFill' : 'aspectFit'"
                    @error="imageError(f)" @tap.stop="zoom(face.images,k)" />
                </view>
                <view>{{ face.name }}</view>
              </view>
            </view>
          </view>
        </view>
        <view v-if="filter === 'all' && !active.models.length">
          <button v-for="r in active.renders" :key="r.version" class="render" @tap="$emit('render', r.version)">查看效果图 · {{ r.title }}</button>
        </view>
        <view class="details">
          <view v-for="(row,i) in details" :key="i" class="detail">
            <text class="label">{{ row[0] }}</text><text>{{ row[1] }}</text>
          </view>
        </view>
        <DesignTerms :has-pouch="active.hasPouch" :has-custom-box="active.hasCustomBox" />
        <view v-if="error" class="retry" @tap="$emit('retry')">图片读取失败，点击重试</view>
      </view>
    </scroll-view>
    <view class="dock">
      <view class="row">
        <button v-for="tab in flatTabs" :key="tab.id" class="tab whitespace-nowrap shrink-0" :disabled="tab.disabled" :class="{ on: filter === tab.id }" @tap="choose(tab.id)">
          <image class="icon" :src="'/static/icons/suite-' + tab.id + (filter === tab.id ? '-on' : '') + '.svg'" />
          <text class="whitespace-nowrap shrink-0">{{ tab.name }}</text>
        </button>
        <button v-if="active.models.length" class="tab model-entry whitespace-nowrap shrink-0" @tap="choose('model')">
          <image class="icon" src="/static/icons/suite-cube.svg" />
          <text class="whitespace-nowrap shrink-0">3D</text>
        </button>
      </view>
      <view v-if="!internal" class="row">
        <button class="on" :disabled="confirmed || busy || !loaded" @tap="$emit('confirm')">{{ confirmed ? '已确认定稿' : '确认定稿' }}</button>
      </view>
    </view>
  </view>
</template>
<script>
import { sheetTabs } from '../utils/design-suite.js';
import { sheetCards, sheetDetails, sheetHeading } from '../utils/design-sheet.js';
import DesignTerms from './DesignTerms.vue';
export default {
  components: { DesignTerms },
  options: { virtualHost: true },
  props: {
    styles: { type: Array, required: true },
    customerName: { type: String, default: '' },
    title: { type: String, default: '' },
    note: { type: String, default: '' },
    confirmed: { type: Boolean, default: false },
    busy: { type: Boolean, default: false },
    error: { type: String, default: '' },
    loaded: { type: Boolean, default: false },
    internal: { type: Boolean, default: false },
    versions: { type: Array, default: () => [] },
    versionIndex: { type: Number, default: 0 },
    activeTab: { type: String, default: 'all' },
    activeStyle: { type: Number, default: 0 },
  },
  emits: ['flat-error', 'model', 'confirm', 'retry', 'select', 'render', 'pick-version', 'tab-change'],
  data() {
    return {
      index: this.validStyleIndex(this.activeStyle),
      filter: this.styles[this.validStyleIndex(this.activeStyle)]?.tabs.some(t => t.id === this.activeTab)
        ? this.activeTab : 'all',
    };
  },
  watch: {
    styles() {
      this.index = this.validStyleIndex(this.activeStyle);
      this.filter = this.validFilter(this.activeTab);
    },
    activeStyle(val) {
      const next = this.validStyleIndex(val);
      if (next !== this.index) {
        this.index = next;
        this.$emit('select', next);
      }
    },
    activeTab(val) {
      this.filter = this.validFilter(val);
    },
  },
  computed: {
    active() { return this.styles[this.index] || this.styles[0]; },
    bannerTitle() { return sheetHeading(this.customerName, this.active.styleName, this.active.name || this.title); },
    details() { return sheetDetails(this.active, this.customerName, this.note); },
    flatTabs() { return sheetTabs(this.active); },
    visibleCards() {
      const cards = sheetCards(this.active, this.filter, false);
      return cards.map(card => ({
        id: card.id, displayTitle: card.displayTitle,
        pouch: card.kind === 'pouch', merged: card.pouches[0]?.role === 'pouch-flat',
        showTitle: cards.length > 1 || !this.bannerTitle.includes(card.displayTitle),
        groups: [
          { kind: 'main', faces: card.main, stacked: card.stacked, layout: 'grid-template-columns:' + card.layout },
          { kind: 'pouches', faces: card.pouches },
          { kind: 'inner', faces: card.inner, title: card.innerTitle, layout: 'grid-template-columns:' + card.innerLayout },
          { kind: 'extras', faces: card.extras },
        ].filter(g => g.faces.length),
      }));
    },
  },
  methods: {
    validStyleIndex(i) {
      return Number.isInteger(i) && i >= 0 && i < this.styles.length ? i : 0;
    },
    validFilter(id) {
      return this.active?.tabs?.some(t => t.id === id && id !== 'model') ? id : 'all';
    },
    select(i) {
      this.index = i;
      this.filter = 'all';
      this.$emit('select', i);
      this.$emit('tab-change', 'all');
    },
    choose(id) {
      if (id === 'model') this.$emit('model', this.index);
      else {
        this.filter = id;
        this.$emit('tab-change', id);
      }
    },
    imageError(image) {
      if (image.src && image.id === 'pouch_flat') this.$emit('flat-error', this.index, image.version);
    },
    zoom(images, i = 0) {
      const image = images[i];
      if (image?.src) uni.previewImage({
        current: image.original || image.src,
        urls: images.map(f => f.original || f.src).filter(Boolean),
        fail: () => this.imageError(image),
      });
    }
  }
};
</script>
<style lang="scss" scoped>
.suite{flex:1;min-height:0;width:100%;height:100%;display:flex;flex-direction:column;background:$sj-surface;color:$sj-foreground;overflow:hidden}
.body{flex:1;height:0;min-height:0;width:100%}
.body-inner{box-sizing:border-box;padding:12px 16px calc(134px + constant(safe-area-inset-bottom));padding:12px 16px calc(134px + env(safe-area-inset-bottom))}
.body-inner.is-internal{padding-bottom:calc(82px + constant(safe-area-inset-bottom));padding-bottom:calc(82px + env(safe-area-inset-bottom))}
$gold: mix($sj-warning-soft, $sj-warning, 78%);
.heading,.actions,.segments,.row{display:flex;align-items:center;gap:6px}
.heading,.actions,.segments{flex-wrap:wrap}
.title{font-size:20px;line-height:28px;font-weight:600;word-break:break-all}
.model-entry{display:flex;align-items:center;justify-content:center;gap:5px;margin:12px 0 0;padding:0 4px;line-height:48px;background:$sj-foreground;color:$gold;border-radius:12px;font-size:clamp(12px,3.7vw,15px);font-weight:600;white-space:nowrap;overflow:hidden}
.model-entry .hint{color:$sj-surface;font-weight:400;font-size:.9em}
.model-entry::after{border:0}
@media (prefers-reduced-motion:no-preference){
  .model-entry::before{content:"";position:absolute;inset:0;background:linear-gradient(110deg,transparent 40%,rgba($gold,.18),transparent 60%);animation:glint 6s ease-in-out infinite}
}
@keyframes glint{0%{transform:translateX(-100%)}35%,100%{transform:translateX(100%)}}
.actions{max-width:100%;margin-left:auto;justify-content:flex-end}
.pill{flex-shrink:0;white-space:nowrap;margin:0;padding:0 12px;font-size:13px;line-height:44px;background:$sj-surface-subtle;color:$sj-foreground;border-radius:999px}
.pill::after,.dock button::after,.segments button::after,.render::after{border:0}
.head{font-size:14px;line-height:22px;color:$sj-foreground;font-weight:500;word-break:break-all}
.segments{margin-top:10px}
.dock button,.segments button,.render{margin:0;padding:0 10px;white-space:nowrap;font-weight:500;line-height:44px;background:$sj-surface-subtle;border-radius:999px;color:$sj-text-secondary;font-size:13px}
.dock button{flex:1;min-width:0}
.segments button,.render{max-width:100%;overflow:hidden;text-overflow:ellipsis}
.dock .on,.segments .on{background:$sj-primary;color:$sj-surface}
.product+.product,.details{border-top:1px solid $sj-border;margin-top:16px;padding-top:12px}
.product+.product>.head{margin-top:0}
.head,.grid{margin-top:12px}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 10px}
.sheet-face{min-width:0;font-size:12px;line-height:18px;color:$sj-text-secondary;word-break:break-all}
.front{grid-column:1/-1}
.stacked{grid-auto-flow:dense}
.stacked .bag{grid-column:1}
.main .inner{grid-column:2;width:100%;place-self:center;text-align:center}
.stacked .inner{grid-row:span 2}
.grid.inner .sheet-face:only-child{grid-column:1/-1;width:60%;max-width:240px;justify-self:center}
.pouch{--cap:240px}
.pouch .grid{width:70%;max-width:440px;margin-left:auto;margin-right:auto}
.pouch .sheet-face,.pouch .picture{width:100%;justify-self:center;margin-left:auto;margin-right:auto;text-align:center}
.pouch .picture{max-height:var(--cap)}
@media (min-width:768px){.pouch{--cap:380px}}
.pouch .sheet-face:only-child{grid-column:1/-1;width:50%}
.pouch.merged{--cap:560px}
.pouch.merged .grid.pouches,.pouch.merged .sheet-face:only-child{width:100%;max-width:none}
.picture{position:relative;display:flex;width:100%;margin-bottom:4px}
.picture::after{content:"";position:absolute;inset:0;box-shadow:inset 0 0 0 1px $sj-border-strong;pointer-events:none}
.part{min-width:0;width:0;height:100%}
.details{border-bottom:1px solid $sj-border;padding-bottom:12px}
.detail{display:grid;grid-template-columns:6em minmax(0,1fr);gap:12px;line-height:23px;font-size:13px;word-break:break-all;font-variant-numeric:tabular-nums}
.label{color:$sj-text-secondary}
.dock{position:fixed;left:0;right:0;bottom:0;z-index:20;box-sizing:border-box;background:$sj-surface;border-top:1px solid $sj-border;padding:9px 10px calc(9px + constant(safe-area-inset-bottom));padding:9px 10px calc(9px + env(safe-area-inset-bottom))}
.row+.row{margin-top:9px}
.suite .tab{height:48px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;flex:1 0 0;line-height:16px;font-size:12px;padding:0;white-space:nowrap}
.suite .tab text{white-space:nowrap;flex-shrink:0}
.suite .tab[disabled]{opacity:.45}
.suite .tab.model-entry{background:$sj-foreground;color:$gold;font-weight:600}
.icon{width:22px;height:22px}
.suite .render{margin:12px auto 0}
.retry{text-align:center;padding:10px;color:$sj-danger-foreground}
</style>
