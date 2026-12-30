<template>
  <view class="suite">
    <scroll-view scroll-y class="body">
      <view class="body-inner" :class="{ 'is-internal': internal }">
      <view class="banner">
        <text class="banner-title">{{ title }}</text>
        <picker v-if="internal && versions.length > 1" :range="versions" :value="versionIndex" @change="$emit('pick-version', $event)">
          <view class="ver-btn">切换版本 ▾</view>
        </picker>
      </view>
      <view v-if="active.specs.length" class="specs">
        <text v-for="(spec,i) in active.specs" :key="i">{{ spec }}</text>
      </view>
      <scroll-view v-if="styles.length > 1" scroll-x class="selector">
        <view class="segments">
          <button v-for="(s,i) in styles" :key="i" :class="{ on: i === index }" @tap="select(i)">{{ s.name }}</button>
        </view>
      </scroll-view>
      <view v-if="tiles.length" class="card">
        <view class="head">{{ filter === 'bag' ? '提袋' : '礼盒与配套设计' }}</view>
        <view class="grid">
          <view v-for="f in tiles" :key="f.version + f.key" class="tile" @tap="zoom([f])">
            <image class="art" :src="f.src" mode="aspectFit" />
            <view>{{ f.name }}</view>
          </view>
        </view>
      </view>
      <template v-if="filter === 'all' || filter === 'pouch'">
        <view v-for="(p,i) in active.pouches" :key="i" class="card">
          <view class="head">{{ p.title }}</view>
          <view class="spread">
            <view v-for="(c,j) in p.columns" :key="j" class="column" @tap="zoom(c.images)">
              <view class="seam" :style="{ aspectRatio: c.ratio }">
                <image v-for="(f,k) in c.images" :key="k" class="strip" :style="{ flex: f.ratio / c.ratio }" :src="f.src" mode="scaleToFill" @tap.stop="zoom(c.images,k)" />
              </view>
              <view>{{ c.name }}</view>
            </view>
          </view>
        </view>
      </template>
      <view v-if="filter === 'all' && !active.models.length">
        <button v-for="r in active.renders" :key="r.version" class="render" @tap="$emit('render', r.version)">查看效果图 · {{ r.title }}</button>
      </view>
      <view class="tips"><DesignTerms :has-pouch="hasPouch" :has-custom-box="hasCustomBox" /></view>
      <view v-if="error" class="retry" @tap="$emit('retry')">图片读取失败，点击重试</view>
      </view>
    </scroll-view>
    <view class="dock">
      <view class="row">
        <button v-for="tab in active.tabs" :key="tab.id" class="tab" :class="{ on: filter === tab.id }" @tap="choose(tab.id)">
          <image class="icon" :src="'/static/icons/suite-' + tab.id + (filter === tab.id ? '-on' : '') + '.svg'" />
          <text>{{ tab.name }}</text>
        </button>
      </view>
      <view v-if="!internal" class="row">
        <button open-type="contact">提出修改意见</button>
        <button class="on" :disabled="confirmed || busy || !loaded" @tap="$emit('confirm')">{{ confirmed ? '已确认定稿' : '确认定稿' }}</button>
      </view>
    </view>
  </view>
</template>
<script>
import DesignTerms from './DesignTerms.vue';
export default {
  components: { DesignTerms },
  options: { virtualHost: true },
  props: {
    styles: { type: Array, required: true },
    title: { type: String, default: '' },
    hasPouch: Boolean, hasCustomBox: Boolean,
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
  emits: ['model', 'confirm', 'retry', 'select', 'render', 'pick-version', 'tab-change'],
  data() {
    return {
      index: this.validStyleIndex(this.activeStyle),
      filter: this.activeTab || 'all',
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
    tiles() { return this.active.tiles.filter(f => this.filter === 'all' || this.filter === f.type); },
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
    zoom(images, i = 0) {
      if (images[i]?.src) uni.previewImage({ current: images[i].original || images[i].src, urls: images.map(f => f.original || f.src).filter(Boolean) });
    }
  }
};
</script>
<style lang="scss" scoped>
.suite{flex:1;min-height:0;width:100%;height:100%;display:flex;flex-direction:column;background:$sj-surface-subtle;color:$sj-foreground;overflow:hidden}
.body{flex:1;height:0;min-height:0;width:100%}
.body-inner{box-sizing:border-box;padding:1px 0 calc(134px + constant(safe-area-inset-bottom));padding:1px 0 calc(134px + env(safe-area-inset-bottom))}
.body-inner.is-internal{padding-bottom:calc(82px + constant(safe-area-inset-bottom));padding-bottom:calc(82px + env(safe-area-inset-bottom))}
.tips{margin:9px 10px}
.specs{display:flex;flex-wrap:wrap;gap:6px;margin:0 12px;font-size:12px;line-height:18px;color:$sj-text-secondary}
.specs text{padding:4px 10px;background:$sj-surface;border-radius:9px;word-break:break-all}
.banner,.card,.selector{margin:9px 10px;border-radius:13px;box-sizing:border-box}
.banner{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;border-radius:11px;background:$sj-primary;color:$sj-surface;font-weight:600;font-size:15px}
.banner-title{min-width:0;line-height:22px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1}
.ver-btn{flex:none;white-space:nowrap;font-size:11px;font-weight:500;padding:2px 9px;border-radius:999px;background:$sj-primary-hover;color:$sj-surface-subtle;line-height:18px}
.selector{width:calc(100% - 20px);background:white;white-space:nowrap}
.segments,.row,.spread,.head{display:flex;align-items:center;gap:5px}
.segments{padding:4px}
.suite button{flex:1;min-width:0;margin:0;background:$sj-surface-subtle;border-radius:9px;font-size:14px;padding:0 7px;white-space:nowrap;font-weight:600;color:$sj-text-secondary;line-height:42px}
.suite button:after{border:none}
.segments button{flex-shrink:0;flex-basis:auto;font-size:12px;line-height:32px;background:white}
.suite .on{background:#18181b;color:white}
.card{padding:11px;background:white}
.head{justify-content:space-between;font-size:14px;font-weight:700;margin-bottom:9px}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.tile,.column{text-align:center;font-size:11px;color:#52525b;font-weight:600}
.tile{padding:8px 3px}
.art{display:block;width:100%;height:15vh;margin-bottom:6px}
.spread{justify-content:space-evenly;flex-wrap:wrap;padding:12px 2px}
.column{white-space:nowrap;min-width:20%}
.seam{display:flex;height:min(21vh,44vw);max-width:25vw;margin:0 auto 7px}
.strip{flex:1;min-width:0;width:0;height:100%}
.dock{position:fixed;left:0;right:0;bottom:0;z-index:20;box-sizing:border-box;background:$sj-surface;border-top:1px solid $sj-border;padding:9px 10px calc(9px + constant(safe-area-inset-bottom));padding:9px 10px calc(9px + env(safe-area-inset-bottom))}
.row+.row{margin-top:9px}
.suite .tab{height:48px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;line-height:14px;font-size:11px;padding:0;white-space:nowrap}
.suite .tab text{white-space:nowrap}
.icon{width:22px;height:22px}
.suite .render{margin:8px 10px;background:white;overflow:hidden;text-overflow:ellipsis}
.retry{text-align:center;padding:10px;color:#b91c1c}
</style>
