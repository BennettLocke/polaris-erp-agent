<template>
  <view class="cases">
    <view class="header">
      <view :style="navStyle">
        <sj-search-bar :height="barHeight" clearable placeholder="搜索当前分类案例" @search="search" />
      </view>
      <scroll-view scroll-x :show-scrollbar="false" class="filters" :scroll-into-view="'group-' + parent">
        <view class="primary">
        <view v-for="group in groups" :id="'group-' + group.id" :key="group.id"
          class="filter" :class="{ selected: group.id === parent }" @tap="selectParent(group.id)">
          <image class="category-icon" :src="group.icon" mode="aspectFit" />{{ group.name }}
        </view>
        <view class="indicator" :style="indicator"></view>
        </view>
      </scroll-view>
      <scroll-view v-if="children.length > 1" class="filters secondary" scroll-x :show-scrollbar="false"
        :scroll-into-view="'sub-' + active" scroll-with-animation>
        <view v-for="child in children" :id="'sub-' + child.id" :key="child.id"
          class="chip" :class="{ chosen: child.id === active }" @tap="select(child.id)">{{ child.name }}</view>
      </scroll-view>
    </view>
    <view class="wall" :style="wallStyle">
      <view v-for="(column, side) in columns" :key="side" class="column">
        <view v-for="item in column" :key="item.url" class="tile" hover-class="pressed" :hover-stay-time="90" :style="{ height: item.pixels + 'px' }"
          @tap="preview(item.url)">
          <image v-if="!item.failed && item.thumb" class="photo" :class="{ loaded: item.thumbReady }" @load="thumbLoaded(item.url)" :src="item.thumb" :show-menu-by-longpress="false"
            mode="aspectFit" @error="failed(item.url,item.thumb)" />
          <text v-else-if="item.failed">查看图片</text>
        </view>
      </view>
    </view>
    <view v-if="error" class="status" @tap="load(!items.length)">加载失败，点击重试</view>
    <view v-else-if="busy && !refreshing" class="status">加载中…</view>
    <view v-else-if="!items.length" class="status">{{ keyword ? '没有找到相关案例' : '暂无案例' }}</view>
    <view v-if="photo" class="shade" :style="{ paddingTop: previewTop + 'px' }" @tap="close" @touchmove.stop.prevent="noop">
      <view class="close" @tap.stop="close" aria-label="关闭">×</view>
      <view class="stage" :style="{ height: stageHeight + 'px' }" @tap.stop="doubleTap"
        @touchstart="start" @touchmove="move" @touchend="end" @touchcancel="cancel">
        <swiper class="slides"  :current="index" :duration="220" @change="slide">
          <swiper-item v-for="(pic, n) in items" :key="pic.token">
            <view v-if="Math.abs(n-index) <= 2" class="frame" :style="n === index ? transform : {}">
              <image v-if="!pic.failed && pic.thumb" class="large" :src="pic.thumb" @error="failed(pic.url,pic.thumb)"
                mode="aspectFit" :show-menu-by-longpress="false" />
              <image v-if="pic.local && !pic.broken" :key="pic.local" class="large detail" :class="{ current:pic.ready }"
                :src="pic.local" mode="aspectFit" :show-menu-by-longpress="false"
                @load="settle(pic.url,pic.local,true)" @error="settle(pic.url,pic.local,false)" />
            </view>
          </swiper-item>
        </swiper>
        <view v-if="pose.scale > 1 || gesture?.multi" class="drag" @touchmove.stop.prevent="move"></view>
        <view v-if="photo.broken" class="retry" @tap.stop="retry">加载失败，点击重试</view>
        <text v-else-if="!photo.ready" class="wait">加载中…</text>
        <view v-else-if="index === items.length-1 && cursor" class="retry" @tap.stop="more">
          {{ busy ? '下一页加载中…' : '继续加载' }}
        </view>
      </view>
      <view class="actions" @tap.stop="noop">
        <text class="photo-count">{{ index + 1 }} / {{ items.length }}</text>
        <button class="share" open-type="share"><image class="share-icon" src="/static/icons/lucide/model-share.svg"/>分享</button>
      </view>
    </view>
    <view v-if="recording" class="mask" @touchmove.stop.prevent="noop">录屏期间暂不展示案例</view>
  </view>
</template>

<script>
import { previewQueue, guardCases } from '../../utils/case-preview';
import SjSearchBar from '../../components/SjSearchBar.vue';
import { request, buildApiUrl } from '../../api/request';
import { buildShareOptions, buildTimelineShareOptions, enablePageShare } from '../../utils/share.js';
import { caseLayout, caseColumns, caseWindow, caseGroups, boundPhoto } from '../../utils/cases';
import { PAGE_ROUTES, syncCustomTabBar } from '../../utils/route';

function touch(touches) {
  const a = touches[0], b = touches[1] || a;
  return { x:(a.clientX+b.clientX)/2, y:(a.clientY+b.clientY)/2,
    distance: Math.hypot(a.clientX-b.clientX, a.clientY-b.clientY) };
}

export default {
  components: { SjSearchBar },
  data() {
    return {
      thumbs:null, scrollTimer:null, expiry:null, shown:false, windowHeight:700,
      version:'', filtersAt:0, refreshing:false,
      recording:false, releaseGuard:null, queue:null, timeout:null, direction:1, waiting:false,
      groups: [], parent: 0, positions: {}, scroll: 0, token: "", index: -1, previewTop: 60, stageHeight: 400,
      pose: {scale:1,x:0,y:0}, gesture:null, lastTap:0, active: 0, keyword: '', items: [], cursor: '', busy: false,
      error: false, revision: 0, width: 375, navStyle: {}, barHeight: 32,
    };
  },
  computed: {
    children() { return this.groups.find(g => g.id === this.parent)?.children || []; },
    photo() { return this.items[this.index]; },
    indicator() {
      const count = Math.max(this.groups.length, 1);
      const pos = Math.max(0, this.groups.findIndex(g => g.id === this.parent));
      return { width: (100/count)+'%', transform:'translateX(' + pos*100 + '%)' };
    },
    transform() {
      const { x, y, scale } = this.pose;
      return { transform: `translate(${x}px,${y}px) scale(${scale})` };
    },
    layout() {
      return caseLayout(this.groups.find(group => group.id === this.parent)?.name);
    },
    wallStyle() {
      const { padding, gap, rowGap, radius } = this.layout;
      return {
        padding: padding + 'px', gap: gap + 'px',
        '--tile-gap': rowGap + 'px', '--tile-radius': radius + 'px',
      };
    },
    columns() { return caseColumns(this.items, this.width, this.layout); },
  },
  onLoad(options) { this.token = options?.case || ''; },
  onPageScroll(event) {
    this.scroll = event.scrollTop;
    if (!this.scrollTimer && !this.photo) {
      this.scrollTimer = setTimeout(() => {
        this.scrollTimer = null;
        this.prioritize();
      }, 70);
    }
  },
  onShareAppMessage() {
    if (this.photo) return buildShareOptions({
      title: '肆计包装 · ' + (this.groups.find(g => g.id === this.parent)?.name || '设计案例'),
      path: PAGE_ROUTES.cases + '?case=' + this.photo.token, imageUrl: this.photo.cover_url,
    });
    return buildShareOptions({ title: '肆计包装案例', path: PAGE_ROUTES.cases });
  },
  onShareTimeline() {
    return buildTimelineShareOptions({ title: '肆计包装案例', path: PAGE_ROUTES.cases });
  },
  onShow() {
    clearTimeout(this.expiry);
    this.shown = true;
    this.releaseGuard?.();
    if (typeof wx !== 'undefined') {
      this.releaseGuard = guardCases(wx, value => { this.recording = value; });
      this.prepareQueues();
    }
    enablePageShare();
    syncCustomTabBar(PAGE_ROUTES.cases);
    this.measure();
    if (this.photo) this.preview(this.photo.url);
    if (!this.busy) this.load(true, this.items.length > 0);
  },
  onResize() { this.measure(); this.prioritize(); },
  onUnload() {
    this.revision++;
    clearTimeout(this.expiry);
    this.pause();
    this.clearQueues();
  },
  onHide() {
    this.pause();
    if (this.photo) this.tabVisible(true);
    this.expiry = setTimeout(() => this.clearQueues(), 5 * 60 * 1000);
  },
  onReachBottom() {
    if (this.cursor && !this.busy && !this.error) this.load(false);
  },
  onPullDownRefresh() { if (this.photo) return uni.stopPullDownRefresh(); this.load(true).finally(() => uni.stopPullDownRefresh()); },
  methods: {
    prepareQueues() {
      if (typeof wx === 'undefined' || !wx.downloadFile || this.queue) return;
      this.queue = previewQueue(wx, (url, path) => {
        const item = this.items.find(pic => pic.url === url);
        if (item && path !== item.local) {
          item.ready = false;
          item.broken = false;
          item.local = path;
        }
      });
      this.thumbs = previewQueue(wx, (url, path) => {
        const item = this.items.find(pic => pic.thumbnail_url === url);
        if (!item || path === item.thumb) return;
        item.thumbReady = false;
        item.failed = false;
        item.thumb = path;
      }, 16 * 1024 * 1024);
    },
    clearQueues() {
      this.queue?.dispose();
      this.thumbs?.dispose();
      this.queue = this.thumbs = null;
    },
    prioritize() {
      if (!this.thumbs || !this.shown) return;
      if (this.photo) {
        const urls = [0, this.direction, -this.direction]
          .map(n => this.items[this.index + n]?.thumbnail_url).filter(Boolean);
        this.thumbs.prioritize(urls, 2);
        return;
      }
      const header = this.previewTop + 44 + (this.children.length > 1 ? 44 : 0);
      const bottom = this.scroll + this.windowHeight - header;
      this.thumbs.prioritize(caseWindow(this.columns, this.scroll, bottom), 5);
    },
    pause() {
      this.shown = false;
      this.refreshing = false;
      clearTimeout(this.timeout);
      clearTimeout(this.scrollTimer);
      this.scrollTimer = null;
      this.queue?.focus([], -1);
      this.thumbs?.prioritize([]);
      if (this.busy) {
        this.revision++;
        this.busy = false;
      }
      this.releaseGuard?.();
      this.releaseGuard = null;
    },
    measure() {
      const info = uni.getWindowInfo ? uni.getWindowInfo() : uni.getSystemInfoSync();
      const menu = uni.getMenuButtonBoundingClientRect?.();
      this.previewTop = (menu?.bottom || 64) + 6;
      this.stageHeight = Math.max(60, Math.floor(Math.min(info.windowHeight * .75, info.windowHeight - this.previewTop - 126)));
      this.reset();
      this.windowHeight = info.windowHeight || 700;
      this.width = info.windowWidth || 375;
      this.barHeight = menu?.height || 32;
      this.navStyle = {
        paddingTop: (menu?.top || info.statusBarHeight + 7) + 'px',
        paddingRight: (menu?.left ? this.width - menu.left + 10 : 105) + 'px',
        paddingLeft: '16px',
      };
    },
    search(word) {
      this.active = 0;
      this.keyword = word;
      this.reload();
    },
    async selectParent(id) {
      if (id === this.parent) return;
      this.positions[this.parent] = { count:this.items.length, top:this.scroll, active:this.active, keyword:this.keyword };
      this.parent = id;
      const saved = this.positions[id];
      this.active = saved?.keyword === this.keyword ? saved.active : 0;
      const pending = this.reload();
      const rev = this.revision;
      if (saved?.keyword !== this.keyword || !saved?.top) return;
      await pending;
      if (rev !== this.revision) return;
      while (this.cursor && !this.error && this.items.length < saved.count) {
        const expected = this.revision + 1;
        await this.load(false);
        if (this.revision !== expected) return;
      }
      await this.$nextTick();
      if (id === this.parent) {
        this.scroll = saved.top;
        uni.pageScrollTo({scrollTop:saved.top, duration:0});
        this.prioritize();
      }
    },
    select(id) {
      if (id === this.active) return;
      this.active = id;
      this.reload();
    },
    reload() {
      this.scroll = 0;
      uni.pageScrollTo({ scrollTop: 0, duration: 0 });
      return this.load(true, false, true);
    },
    async load(reset, background = false, filterChange = false) {
      const revision = ++this.revision;
      this.busy = true;
      this.error = false;
      this.refreshing = background;
      if (reset && !background) {
        this.queue?.focus([], -1);
        this.thumbs?.prioritize([]);
        this.items = [];
        this.cursor = '';
        this.scroll = 0;
      }
      try {
        let shared, firstPage, nextVersion = this.version;
        const cachedFilters = filterChange && this.groups.length && Date.now() - this.filtersAt < 60000;
        if (reset && !cachedFilters) {
          const params = this.token ? {} : { first_page: 1, keyword: this.keyword };
          if (!this.token && this.parent) params.parent_id = this.parent;
          if (!this.token && this.active) params.category_id = this.active;
          if (background && this.version) params.version = this.version;
          const data = await request('/api/mini/cases/categories', { auth: false, data: params });
          if (revision !== this.revision) return;
          this.filtersAt = Date.now();
          if (data.unchanged && background) return;
          firstPage = data.page;
          nextVersion = data.version || '';
          this.groups = caseGroups(data.list).map(group => ({
            ...group, icon: group.name === '礼盒案例' ? '/static/icons/case-gift.svg'
              : group.name === '泡袋案例' ? '/static/icons/case-pouch.svg' : '/static/icons/lucide/model-box.svg',
          }));
          if (this.token) {
            const result = /^[a-f0-9]{32}$/.test(this.token)
              ? await request('/api/mini/cases/list', {auth:false, data:{token:this.token}}) : null;
            if (revision !== this.revision) return;
            shared = result?.list.find(row => row.token === this.token);
            const group = shared && this.groups.find(g => g.id === shared.category_id || g.children.some(c => c.id === shared.category_id));
            if (group) {
              this.parent = group.id;
              this.active = shared.category_id === group.id ? 0 : shared.category_id;
            } else {
              shared = null;
              uni.showToast({ title:'该案例暂不可查看', icon:'none' });
            }
          }
          const selected = this.groups.find(g => g.id === this.parent)
            || this.groups.find(g => g.name === '礼盒案例') || this.groups[0];
          this.parent = selected?.id || 0;
          if (!selected?.children.some(c => c.id === this.active)) this.active = 0;
        }
        // Keep shared cases in server order. The cursor contains both weight and ID.
        const rows = [];
        let cursor = reset ? '' : this.cursor;
        do {
          const page = firstPage || await request('/api/mini/cases/list', {
            auth: false,
            data: { category_id: this.active || this.parent || '', keyword: this.keyword, before_id: cursor },
          });
          if (revision !== this.revision) return;
          firstPage = null;
          rows.push(...page.list);
          if (!page.list.length || page.next_cursor === cursor) {
            cursor = '';
            break;
          }
          cursor = page.next_cursor;
        } while (cursor && ((shared && !rows.some(row => row.token === shared.token))
          || (background && rows.length < this.items.length)));
        const current = background && this.photo?.url;
        if (reset) {
          if (this.version && nextVersion !== this.version) {
            this.clearQueues();
            this.prepareQueues();
          }
          this.version = nextVersion;
          this.items = [];
        }
        const seen = new Set(this.items.map(item => item.url));
        for (const row of rows) {
          const url = buildApiUrl(row.url);
          if (seen.has(url)) continue;
          seen.add(url);
          this.items.push({
            ...row, url, cover_url: buildApiUrl(row.cover_url), thumbnail_url: buildApiUrl(row.thumbnail_url), failed: false,
            thumb: this.thumbs ? '' : buildApiUrl(row.thumbnail_url),
          });
        }
        if (reset) this.token = '';
        this.cursor = cursor;
        if (current) {
          const position = this.items.findIndex(item => item.url === current);
          if (position === -1) this.close();
          else {
            this.index = position;
            this.watchImage(this.items[position]);
          }
        }
        if (shared) {
          const target = this.items.find(item => item.token === shared.token);
          if (target) this.preview(target.url);
          else uni.showToast({ title:'该案例暂不可查看', icon:'none' });
        }
      } catch {
        if (revision === this.revision && !background) this.error = true;
      } finally {
        if (revision === this.revision) {
          this.busy = false;
          this.refreshing = false;
          this.prioritize();
          if (this.photo && !this.error && this.queue) {
            this.queue.focus(this.items, this.index, this.direction);
            if (this.waiting && this.items[this.index+1]) this.preview(this.items[this.index+1].url);
            else if (reset && this.cursor && this.index >= this.items.length-6) this.more();
          }
          this.waiting = false;
        }
      }
    },
    thumbLoaded(url) {
      const item = this.items.find(row => row.url === url);
      if (item) item.thumbReady = true;
    },
    failed(url, path) {
      const item = this.items.find(row => row.url === url);
      if (!item || path !== item.thumb) return;
      if (path !== item.thumbnail_url && !item.retried) {
        item.retried = true;
        this.thumbs?.retry(item.thumbnail_url);
      } else item.failed = true;
    },
    noop() {},
    tabVisible(visible) {
      const pages = getCurrentPages();
      pages[pages.length-1]?.getTabBar?.()?.setData({photoOpen: !visible});
    },
    reset() {
      this.pose = { scale:1, x:0, y:0 };
      this.lastTap = 0;
      this.cancel();
    },
    cancel() { this.gesture = null; },
    close() {
      clearTimeout(this.timeout);
      this.queue?.focus([], -1);
      this.waiting = false;
      this.items.forEach(item => { item.ready = false; });
      this.index = -1;
      this.prioritize();
      this.tabVisible(true);
      this.reset();
    },
    settle(url, path, ok) {
      const item = this.items.find(i => i.url === url);
      if (!item || item.local !== path) return;
      item.ready = ok;
      item.broken = !ok;
      if (this.photo === item) clearTimeout(this.timeout);
    },
    retry() {
      const item = this.photo;
      item.ready = item.broken = false;
      item.local = '';
      this.queue?.retry(item.url);
      this.watchImage(item);
    },
    watchImage(item) {
      clearTimeout(this.timeout);
      if (!item || item.ready || item.broken) return;
      this.timeout = setTimeout(() => {
        if (item === this.photo && !item.ready) item.broken = true;
      }, 22000);
    },
    doubleTap() {
      const now = Date.now();
      if (now - this.lastTap < 320) this.reset();
      else this.lastTap = now;
    },
    start(e) {
      this.gesture = { origin: touch(e.touches), initial:this.pose, multi:e.touches.length > 1 };
    },
    move(e) {
      const g = this.gesture;
      if (!g || !this.photo || !e.touches.length) return;
      if (!g.multi && e.touches.length > 1) return this.start(e);
      if (!g.multi && g.initial.scale === 1) return;
      const p = touch(e.touches);
      const a = g.initial;
      const scale = g.origin.distance ? Math.max(1, Math.min(4, a.scale*p.distance/g.origin.distance)) : a.scale;
      this.pose = boundPhoto(this.width*.92, this.stageHeight, this.photo, scale,
        a.x+p.x-g.origin.x, a.y+p.y-g.origin.y);
    },
    end(e) {
      const g = this.gesture;
      this.cancel();
      if (!g || g.multi || g.initial.scale > 1 || !e.changedTouches.length) return;
      const p = touch(e.changedTouches);
      const dx = p.x-g.origin.x;
      if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(p.y-g.origin.y)) return;
      if (dx < 0 && this.index === this.items.length-1 && this.cursor) {
        this.waiting = true;
        this.more();
      }
    },
    more() {
      if (this.cursor && !this.busy) this.load(false);
    },
    slide(event) {
      const next = event.detail.current;
      if (!this.photo || this.index === next || !this.items[next]) return;
      this.preview(this.items[next].url);
    },
    preview(current) {
      this.reset();
      const next = this.items.findIndex(i => i.url === current);
      if (next < 0) return;
      this.direction = next < this.index ? -1 : 1;
      this.index = next;
      this.prioritize();
      this.waiting = false;
      this.queue?.focus(this.items, next, this.direction);
      if (this.queue) {
        this.watchImage(this.items[next]);
        this.items.forEach((item, i) => {
          if (item.ready && Math.abs(i - next) > 2) item.ready = false;
        });
      }
      this.tabVisible(false);
      if (this.cursor && !this.busy && this.index >= this.items.length - 6) this.load(false);
    },
  },
};
</script>

<style scoped>
.cases { min-height: 100vh; background: #fff; padding-bottom: calc(100px + env(safe-area-inset-bottom)); }
.header { position: sticky; top: 0; background: #fff; z-index: 2; }
.filters { white-space: nowrap; width: 100%; }
.primary { display:flex; position:relative; width:max-content; min-width:100%; }
.filter { flex:1 0 108px; display:flex; align-items:center; justify-content:center; gap:5px; line-height:44px; color:#71717a; font-size:14px; }
.category-icon { width:18px; height:18px; opacity:.56; }
.selected { color:#18181b; font-weight:600; }
.selected .category-icon { opacity:1; }
.indicator { position:absolute; left:0; bottom:0; transition:transform .2s ease; }
.indicator::after { content:""; display:block; width:28px; height:2px; margin:auto; background:#18181b; }
.wall { display: flex; }
.column { flex: 1; min-width: 0; }
.tile {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: var(--tile-gap);
  background: #f4f4f5;
  border-radius: var(--tile-radius);
  overflow: hidden;
  color: #71717a;
  font-size: 13px;
  box-shadow: 0 2px 6px rgba(0,0,0,.04);
  transition: transform .12s ease-out;
}
.tile::after {
  content: "";
  position: absolute;
  top: 0; right: 0; bottom: 0; left: 0;
  border: 1px solid rgba(0,0,0,.05);
  border-radius: inherit;
  pointer-events: none;
}
.tile.pressed { transform: scale(.98); }
.photo { display: block; width: 100%; height: 100%; opacity: 0; transition: opacity .18s ease-out; }
.photo.loaded { opacity: 1; }
.status { text-align: center; padding: 36px 0; font-size: 14px; color: #71717a; }
.secondary { width:calc(100% - 24px); margin:0 12px; padding:8px 0 4px; }
.chip { display:inline-block; padding:0 13px; line-height:32px; font-size:13px; color:#52525b; background:#f4f4f5; border-radius:18px; }
.chip + .chip { margin-left:8px; }
.chosen { color:white; background:#18181b; }
.shade { position:fixed; top:0; bottom:0; left:0; right:0; z-index:100; background:rgba(0,0,0,.92);
  color:white; display:flex; flex-direction:column; align-items:center; justify-content:center; box-sizing:border-box; padding-bottom:20px; animation:fade .18s ease-out; }
.close, .actions .share {
  box-sizing:border-box; height:44px; flex-shrink:0; display:flex; align-items:center; justify-content:center;
  color:white; background:rgba(0,0,0,.4); border:1px solid rgba(255,255,255,.9); box-shadow:none;
}
.close { align-self:flex-end; margin:0 4% 6px 0; width:44px; line-height:1; font-size:28px; border-radius:50%; }
.stage { position:relative; overflow:hidden; width:92%; display:flex; align-items:center; justify-content:center; }
.slides,.frame { width:100%; height:100%; }
.large,.drag { position:absolute; width:100%; height:100%; left:0; top:0; }
.large { pointer-events:none; }
.detail { opacity:0; transition:opacity .15s ease; }
.current { opacity:1; }
.mask { position:fixed; left:0; right:0; top:0; bottom:0; z-index:200; background:#18181b; color:white; display:flex; align-items:center; justify-content:center; }
.actions { position:relative; width:92%; height:52px; display:flex; justify-content:center; align-items:center; }
.photo-count { position:absolute; right:0; color:rgba(255,255,255,.72); font-size:14px; line-height:52px; }
.actions .share { width:auto; margin:0; padding:0 20px; border-radius:22px; gap:6px; font-size:15px; line-height:20px; }
.share::after { border:none; }
.share-icon { width:19px; height:19px; filter:brightness(0) invert(1); }
.wait,.retry { position:absolute; bottom:8px; background:rgba(0,0,0,.6); border-radius:6px; font-size:13px; padding:10px; }
.wait { pointer-events:none; }
@keyframes fade { from {opacity:0} to {opacity:1} }

</style>
