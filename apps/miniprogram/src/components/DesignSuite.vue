<template>
  <view class="suite">
    <scroll-view scroll-y class="body">
      <view class="banner">{{ title }}<view class="sub">{{ styles.length }} 款设计 · 点击图片放大核对</view></view>
      <scroll-view v-if="styles.length > 1" scroll-x class="selector">
        <view class="segments">
          <button v-for="(s,i) in styles" :key="i" :class="{ on: i === index }" @tap="select(i)">{{ s.name }}</button>
        </view>
      </scroll-view>
      <view v-if="tiles.length" class="card">
        <view class="head">{{ filter === 'bag' ? '提袋' : '礼盒与配套设计' }}<text class="badge">平面稿</text></view>
        <view class="grid">
          <view v-for="(f,i) in tiles" :key="i" class="tile" @tap="zoom([f])">
            <image class="art" :src="f.src" mode="aspectFit" />
            <view>{{ f.name }}</view>
          </view>
        </view>
      </view>
      <template v-if="filter === 'all' || filter === 'pouch'">
        <view v-for="(p,i) in active.pouches" :key="i" class="card">
          <view class="head">{{ p.title }} · 全貌<text class="badge">展开图</text></view>
          <view class="spread">
            <view v-for="(c,j) in p.columns" :key="j" class="column" @tap="zoom(c.images)">
              <view class="seam" :style="{ aspectRatio: c.ratio }">
                <image v-for="(f,k) in c.images" :key="k" :class="{ join: k === 1 }" class="strip" :style="{ flex: f.ratio / c.ratio }" :src="f.src" mode="scaleToFill" @tap.stop="zoom(c.images,k)" />
              </view>
              <view>{{ c.name }}</view>
            </view>
          </view>
        </view>
      </template>
      <view v-if="filter === 'all' && !active.models.length">
        <button v-for="r in active.renders" :key="r.version" class="render" @tap="$emit('render', r.version)">查看效果图 · {{ r.title }}</button>
      </view>
      <view v-if="error" class="retry" @tap="$emit('retry')">图片读取失败，点击重试</view>
    </scroll-view>
    <view class="dock">
      <view v-if="!loaded && !confirmed && styles.length > 1" class="hint">请查看所有款式后确认整套定稿</view>
      <view class="row">
        <button v-for="tab in active.tabs" :key="tab.id" class="tab" :class="{ on: filter === tab.id }" @tap="choose(tab.id)">
          <image class="icon" :src="'/static/icons/suite-' + tab.id + (filter === tab.id ? '-on' : '') + '.svg'" />
          <text>{{ tab.name }}</text>
        </button>
      </view>
      <view class="row">
        <button open-type="contact">提出修改意见</button>
        <button class="on" :disabled="confirmed || busy || !loaded" @tap="$emit('confirm')">{{ confirmed ? '已确认定稿' : '确认定稿' }}</button>
      </view>
    </view>
  </view>
</template>
<script>
export default {
  props: ['styles', 'title', 'confirmed', 'busy', 'error', 'loaded'],
  emits: ['model', 'confirm', 'retry', 'select', 'render'],
  data: () => ({ index: 0, filter: 'all' }),
  computed: {
    active() { return this.styles[this.index]; },
    tiles() { return this.active.tiles.filter(f => this.filter === 'all' || this.filter === f.type); }
  },
  methods: {
    select(i) { this.index = i; this.filter = 'all'; this.$emit('select', i); },
    choose(id) { if (id === 'model') this.$emit('model', this.index); else this.filter = id; },
    zoom(images, i = 0) {
      if (images[i]?.src) uni.previewImage({ current: images[i].src, urls: images.map(f => f.src).filter(Boolean) });
    }
  }
};
</script>
<style scoped>
.suite{height:100%;min-height:0;display:flex;flex-direction:column;background:#f4f4f5;color:#18181b;overflow:hidden}
.body{flex:1;height:0;min-height:0}
.banner,.card,.selector{margin:9px 10px;border-radius:13px;box-sizing:border-box}
.banner{padding:12px 14px;background:#18181b;color:white;font-weight:700;font-size:16px}
.sub{font-size:11px;color:#d4d4d8;font-weight:400;margin-top:5px}
.selector{width:calc(100% - 20px);background:white;white-space:nowrap}
.segments,.row,.spread,.head{display:flex;align-items:center;gap:5px}
.segments{padding:4px}
.suite button{flex:1;margin:0;background:#f4f4f5;border-radius:9px;font-size:14px;padding:0 7px;white-space:nowrap;font-weight:600;color:#3f3f46;line-height:42px}
.suite button:after{border:none}
.segments button{flex-shrink:0;flex-basis:auto;font-size:12px;line-height:32px;background:white}
.suite .on{background:#18181b;color:white}
.card{padding:11px;background:white;border:1px solid #e4e4e7}
.head{justify-content:space-between;font-size:14px;font-weight:700;margin-bottom:9px}
.badge{background:#f4f4f5;color:#52525b;font-size:10px;padding:3px 8px;border-radius:12px;white-space:nowrap}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.tile,.column{text-align:center;font-size:11px;color:#52525b;font-weight:600}
.tile{background:#fafafa;padding:8px 3px;border-radius:9px}
.art{display:block;width:100%;height:15vh;margin-bottom:6px}
.spread{justify-content:space-evenly;flex-wrap:wrap;background:#fafafa;padding:12px 2px;border-radius:9px}
.column{white-space:nowrap;min-width:20%}
.seam{display:flex;height:min(21vh,44vw);max-width:25vw;margin:0 auto 7px}
.strip{flex:1;min-width:0;width:0;height:100%}
.join{border-left:1px dashed #d4b989}
.hint{text-align:center;color:#71717a;font-size:11px;margin-bottom:6px}
.dock{flex:none;background:white;border-top:1px solid #ddd;padding:9px 10px}
.row+.row{margin-top:9px}
.suite .tab{height:48px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;line-height:14px;font-size:11px;padding:0}
.icon{width:22px;height:22px}
.suite .render{margin:8px 10px;background:white;overflow:hidden;text-overflow:ellipsis}
.retry{text-align:center;padding:10px;color:#b91c1c}
</style>
