<template>
  <view class="proof">
    <view v-if="navHeight" class="proof-nav" :style="{ height: navHeight + 'px', paddingTop: navTop + 'px' }">
      <button v-if="managed && (proof || staff)" class="proof-back" aria-label="返回设计单管理" @tap="leave">
        <image class="back-icon" src="/static/icons/lucide/model-back.svg" />
      </button>
      <text>礼盒设计预览</text>
    </view>
    <view v-if="isolating" class="proof-stage"></view>
    <view v-else-if="staff && !proof" class="proof-stage">
      <view class="notice">
        <text class="muted">{{ staffError || '正在读取设计单' }}</text>
        <button v-if="staffError" class="action" @tap="resolveStaff">重新读取</button>
      </view>
    </view>
    <view v-else-if="!proof" class="proof-stage">
      <view class="notice">
        <text class="title">这份分享已失效</text>
        <text class="muted">请联系分享人获取新的设计预览</text>
        <button class="action" @tap="leave">{{ managed ? '返回设计单管理' : '关闭预览' }}</button>
      </view>
    </view>
    <template v-else>
      <view class="heading">
        <view>
          <view class="title">{{ proof.title }}</view>
          <view class="muted">{{ proof.label }} · {{ proof.colorName }} · V{{ proof.version }} · {{ staff ? '员工测试' : '演示' }}</view>
        </view>
        <view class="switch">
          <button class="mode" :class="{ chosen: flat }" @tap="switchView(true)">设计稿</button>
          <button class="mode" :class="{ chosen: !flat }" @tap="switchView(false)">3D 预览</button>
        </view>
      </view>
      <view class="proof-stage">
        <sj-three-scene v-if="scenePath && size.width" :key="generation" :data-generation="generation"
          class="surface" :src="scenePath" :config="proof.model.config" :sku-key="proof.skuKey"
          :width="size.width" :height="size.height" :display-width="size.displayWidth" :display-height="size.displayHeight"
          :antialias="size.antialias" :postprocessing="postprocessing" :scene-hidden="flat || !visible"
          :active="visible && !flat" :controls-visible="false" :command="command" :openness="0"
          @ready="loaded" @state="state" @loaderror="failed" @colorerror="failed" />
        <view v-if="flat" class="paper" @touchstart="start" @touchmove.stop.prevent="move" @touchend="end" @touchcancel="cancel">
          <image v-if="board.src && !paperError" class="print" :style="paperStyle" :src="board.src" mode="aspectFit" :show-menu-by-longpress="false" @error="paperError = '设计稿显示失败'" />
          <view v-else class="notice"><text class="muted">{{ paperError || '正在读取设计稿' }}</text>
            <button v-if="paperError" class="action" @tap="choose(index)">重新加载</button>
          </view>
        </view>
        <view v-else-if="error" class="notice">
          <text class="muted">{{ error }}</text>
          <button class="action" @tap="retry">重新加载</button>
          <button class="action" @tap="switchView(true)">查看设计稿</button>
        </view>
        <view v-else-if="!ready" class="notice">
          <image class="loading-art" :src="proof.boards[0].src" mode="aspectFit" />
          <SjModelLoading :text="progress" />
        </view>
      </view>
      <view v-if="flat" class="toolbar">
        <view class="choices">
          <button v-for="(item,i) in proof.boards" :key="item.id" class="choice"
            :class="{ selected: i === index }" @tap="choose(i)">{{ item.name }}</button>
        </view>
        <view class="dimensions muted">{{ board.size[0] }} × {{ board.size[1] }} mm</view>
      </view>
      <view v-else class="toolbar">
        <view class="views">
          <button v-for="item in views" :key="item.id" class="preset"
            :class="{ current: preset === item.id }" :disabled="!ready"
            :aria-label="item.name + '视角'" @tap="send('proof-view', item.id)">
            <image class="cube" :src="item.icon" />
            <text>{{ item.name }}</text>
          </button>
        </view>
        <view class="commands">
          <button class="action main" :disabled="!ready" @tap="send(open ? 'close' : 'open')">
            <image class="icon" :src="open ? '/static/icons/lucide/model-box.svg' : '/static/icons/lucide/model-box-open.svg'" />
            {{ open ? '合上礼盒' : '打开礼盒' }}
          </button>
          <button class="action" :disabled="!ready" @tap="send('reset')">
            <image class="icon" src="/static/icons/lucide/model-reset.svg" />重置视角
          </button>
        </view>
        <view class="caption">效果仅供参考，颜色与工艺以实物为准</view>
      </view>
    </template>
  </view>
</template>

<script>
import SjModelLoading from '../../components/SjModelLoading.vue';
import { createDesignDemo, demoBuild, sampleProof } from '../../api/design-demo.js';
import { followsDesignManager, previewEntry } from '../../utils/design-preview-entry.js';
import { staffBuild, staffSession, staffMessage } from '../../api/design-staff.js';
import { designSnapshot } from '../../utils/design-snapshot.js';
import { acquireModelScene, getModelResource, invalidateModelResource } from '../../utils/model-resource.js';
import { buildModelRenderConfig, buildModelRenderRetry } from '../../utils/model-render.js';

const clamp = (x, max) => Math.max(-max, Math.min(x, max));
function gesture(points) {
  const [a, b = a] = points;
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
    distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), count: points.length };
}

export default {
  components: { SjModelLoading },
  data() {
    return { proof: null, flat: true, visible: false, scenePath: '', size: {}, progress: '正在准备礼盒',
      managed: false, isolating: false, navTop: 0, navHeight: 0,
      staff: false, staffError:'', paperError:'',
      command: {}, open: false, ready: false, error: '', generation: 0, postprocessing: true, compatibility: false,
      index: 0, scale: 1, x: 0, y: 0, preset: '',
      views: [['front', '正面'], ['back', '背面'], ['left', '左前'], ['right', '右前'], ['top', '俯视'], ['inside', '内部']]
        .map(([id, name]) => ({ id, name, icon: '/static/icons/lucide/' + (id === 'inside' ? 'model-box-open' : 'proof-' + id) + '.svg' })) };
  },
  computed: {
    board() { return this.proof?.boards[this.index]; },
    paperStyle() { return { transform: 'translate(' + this.x + 'px,' + this.y + 'px) scale(' + this.scale + ')' }; },
  },
  onLoad(params) {
    this.params = params;
    this.measureNav();
    const entry = previewEntry(params, getCurrentPages());
    this.managed = !!entry.managed;
    this.staff = staffBuild() && this.managed && params.staff === '1' && !('s' in params);
    if (entry.restart) {
      this.isolating = true;
      // Drop any underlying shop routes before resolving the shared proof.
      uni.reLaunch({ url: entry.restart, fail: () => {
        this.isolating = false;
        this.params = { s: 'invalid' };
        this.leave();
      } });
    }
  },
  onReady() { this.mountedPage = true; if (this.proof) this.measure(); },
  onShow() {
    uni.hideShareMenu();
    if (typeof wx !== 'undefined' && typeof wx.hideHomeButton === 'function') wx.hideHomeButton({ fail() {} });
    if (this.isolating) return;
    this.visible = true;
    if (this.staff) {
      if (!this.proof || !staffSession()) this.resolveStaff();
    } else if (!staffBuild()) this.resolveProof();
  },
  onHide() { this.visible = false; this.cancel(); clearTimeout(this.expiryTimer); },
  onUnload() { this.stop(); this.snapshot?.dispose(); this.snapshot = null; clearTimeout(this.expiryTimer); },
  onResize() { this.measureNav(); this.resetPaper(); this.measure(); },
  methods: {
    getModelResource,
    async resolveStaff() {
      if (!this.staff) return;
      this.stop();
      const id = this.generation;
      this.snapshot?.dispose();
      this.snapshot = null;
      this.proof = null;
      this.flat = true;
      this.staffError = this.error = this.paperError = '';
      const client = staffSession();
      if (!client) { this.staffError = '请返回设计单管理重新连接测试站'; return; }
      try {
        const { manifest } = await client.detail(this.params);
        if (this.generation !== id) return;
        this.snapshot = designSnapshot(client, manifest);
        const proof = this.snapshot.proof;
        proof.boards[0].src = await this.snapshot.flat(0);
        if (this.generation !== id) return;
        this.proof = proof;
        this.choose(0);
        this.measure();
      } catch (e) { if (this.generation === id) this.staffError = staffMessage(e); }
    },
    measureNav() {
      if (typeof uni.getMenuButtonBoundingClientRect !== 'function') return;
      const info = uni.getWindowInfo ? uni.getWindowInfo() : uni.getSystemInfoSync();
      const status = info.statusBarHeight || 0;
      let menu;
      try { menu = uni.getMenuButtonBoundingClientRect(); } catch { /* Use the status bar inset. */ }
      this.navTop = menu?.height ? Math.max(status, menu.top + menu.height / 2 - 22) : status;
      this.navHeight = this.navTop + 44;
    },
    resolveProof() {
      clearTimeout(this.expiryTimer);
      const token = this.params.s;
      let next = null;
      if (demoBuild()) {
        try {
          if ('s' in this.params) next = createDesignDemo(uni).resolve(token);
          else if (this.managed || wx.getAccountInfoSync().miniProgram.envVersion === 'develop') {
            next = sampleProof(this.params.sample, Number(this.params.v));
          }
        } catch { next = null; }
      }
      if (next && token) {
        const delay = Number(token.split('-').pop()) - Date.now();
        this.expiryTimer = setTimeout(() => this.resolveProof(), Math.min(86400000, Math.max(delay, 1)));
      }
      if (!next || this.proof?.version !== next.version) {
        this.stop();
        this.proof = next;
        this.flat = true;
        this.error = '';
        this.badFile = false;
        this.choose(0);
        if (next && this.mountedPage) this.measure();
      }
    },
    switchView(flat) {
      if (!this.proof || this.flat === flat) return;
      this.cancel();
      this.flat = flat;
      // A lease covers both the in-flight download and the mounted scene.
      if (!flat && !this.releaseScene && !this.error) this.load();
      else this.measure();
    },
    leave() {
      if (this.managed && followsDesignManager(getCurrentPages())) {
        uni.navigateBack({ delta: 1 });
        return;
      }
      const stay = () => uni.showToast({ title: '请从右上角关闭预览', icon: 'none' });
      if (typeof wx !== 'undefined' && typeof wx.exitMiniProgram === 'function') wx.exitMiniProgram({ fail: stay });
      else stay();
    },
    measure() {
      const generation = this.generation;
      this.$nextTick(() => {
        uni.createSelectorQuery().in(this).select('.proof-stage').boundingClientRect().exec(([rect]) => {
          if (!rect || generation !== this.generation) return;
          this.center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          const info = uni.getWindowInfo ? uni.getWindowInfo() : uni.getSystemInfoSync();
          const render = buildModelRenderConfig({ width: rect.width, height: rect.height, pixelRatio: info.pixelRatio, compatibility: this.compatibility });
          if (render) this.size = { ...render, displayWidth: rect.width, displayHeight: rect.height };
        });
      });
    },
    stop() {
      this.generation++;
      clearTimeout(this.timer);
      this.releaseScene?.();
      this.releaseScene = null;
      this.scenePath = '';
      this.ready = false;
      this.command = {};
      this.open = false;
      this.preset = '';
    },
    async load(fallback) {
      this.stop();
      const generation = this.generation;
      this.error = '';
      this.progress = '正在准备礼盒';
      this.compatibility = !!fallback?.compatibility;
      this.postprocessing = !fallback;
      this.measure();
      this.releaseScene = acquireModelScene('design-preview', () => this.fail('预览已暂停'));
      this.timer = setTimeout(() => this.fail('加载超时，请重试'), 60000);
      try {
        const asset = this.staff ? await this.snapshot.scene() : await this.getModelResource(this.proof.model, { onProgress: event => {
          if (generation === this.generation) this.progress = '模型下载中 ' + Math.floor(event.progress) + '%';
        } });
        if (generation !== this.generation) return;
        if (this.staff) this.proof.model.config = asset.config;
        this.progress = '正在渲染设计稿';
        this.scenePath = asset.path;
      } catch (e) {
        if (generation !== this.generation) return;
        if (this.staff && !staffSession()) return this.resolveStaff();
        this.fail(this.staff ? staffMessage(e) : '模型下载失败，请检查网络');
      }
    },
    valid(event) {
      return this.scenePath && Number(event.currentTarget.dataset.generation) === this.generation;
    },
    loaded(event) {
      if (!this.valid(event)) return;
      clearTimeout(this.timer);
      this.ready = true;
    },
    failed(event) {
      if (!this.valid(event)) return;
      const fallback = buildModelRenderRetry(event.detail, !this.postprocessing);
      if (fallback) return this.load(fallback);
      this.badFile = ['asset', 'resource'].includes(event.detail?.stage);
      this.fail(event.detail?.stage === 'proof' ? '设计分版加载失败' : '3D 预览暂不可用');
    },
    fail(message) { this.stop(); this.error = message; },
    async retry() {
      const id = this.generation;
      this.error = '';
      if (this.badFile && !this.staff) {
        this.badFile = false;
        await invalidateModelResource(this.proof.model).catch(() => {});
      }
      if (this.generation === id) this.load();
    },
    state(event) {
      if (!this.valid(event)) return;
      this.open = event.detail.openness >= .5;
      this.preset = event.detail.preset || '';
    },
    send(type, value = '') { this.command = { id: (this.command.id || 0) + 1, type, value }; },
    async choose(i) {
      this.index = i;
      this.paperError = '';
      this.resetPaper();
      if (!this.staff || !this.board || this.board.src) return;
      const proof = this.proof;
      try {
        const src = await this.snapshot.flat(i);
        if (this.proof === proof) proof.boards[i].src = src;
      } catch (e) {
        if (this.proof !== proof) return;
        if (!staffSession()) return this.resolveStaff();
        if (this.index === i) this.paperError = staffMessage(e);
      }
    },
    resetPaper() { this.scale = 1; this.x = 0; this.y = 0; this.cancel(); },
    zoom(step, prev = this.center, now = prev) {
      if (!this.center || !this.board) return;
      const scale = Math.max(1, Math.min(4, this.scale + step));
      const ratio = scale / this.scale;
      // Keep the point under the pinch midpoint, clamping to the fitted artwork, not its letterbox.
      const [w, h] = this.board.size;
      const { displayWidth: width, displayHeight: height } = this.size;
      const fit = .94 * Math.min(width / w, height / h) * scale;
      this.x = clamp(now.x - this.center.x - (prev.x - this.center.x - this.x) * ratio, Math.max(0, (w * fit - width) / 2));
      this.y = clamp(now.y - this.center.y - (prev.y - this.center.y - this.y) * ratio, Math.max(0, (h * fit - height) / 2));
      this.scale = scale;
    },
    start(e) {
      this.last = gesture(e.touches);
      this.origin = this.last.count === 1 ? this.last : null;
      this.tapStart = this.origin ? Date.now() : 0;
      if (!this.origin) this.lastTap = null;
    },
    move(e) {
      if (!e.touches.length || !this.last) return;
      const now = gesture(e.touches), prev = this.last;
      if (now.count !== prev.count) return this.start(e);
      if (this.origin && Math.hypot(now.x - this.origin.x, now.y - this.origin.y) > 10) this.tapStart = 0;
      this.zoom(prev.distance ? this.scale * (now.distance / prev.distance - 1) : 0, prev, now);
      this.last = now;
    },
    end(e) {
      // A remaining finger can pan, but must not turn the pinch into a swipe or tap.
      if (e?.touches?.length) {
        this.cancel();
        this.last = gesture(e.touches);
        return;
      }
      const start = this.origin, last = this.last, tap = this.lastTap;
      const time = Date.now(), elapsed = time - this.tapStart;
      this.cancel();
      if (start && last) {
        const dx = last.x - start.x, dy = last.y - start.y;
        if (elapsed < 260 && Math.hypot(dx, dy) <= 10) {
          if (tap && time - tap.time < 330 && Math.hypot(last.x - tap.x, last.y - tap.y) < 30) this.resetPaper();
          else this.lastTap = { x: last.x, y: last.y, time };
        } else if (this.scale === 1 && Math.abs(dx) > Math.max(40, Math.abs(dy))) {
          const next = this.index - Math.sign(dx);
          if (this.proof.boards[next]) this.choose(next);
        }
      }
    },
    cancel() { this.origin = this.last = this.lastTap = null; this.tapStart = 0; },
  },
};
</script>

<style scoped>
.proof{height:100vh;box-sizing:border-box;display:flex;flex-direction:column;background:#fff;color:#18181b;padding-bottom:env(safe-area-inset-bottom)}
.proof-nav{position:relative;flex:none;box-sizing:border-box;text-align:center;font-size:16px;font-weight:600;line-height:44px}
.proof-back{position:absolute;bottom:0;left:6px;display:flex;align-items:center;justify-content:center;width:44px;height:44px;padding:0;margin:0;background:transparent}
.proof-back::after{border:0}
.back-icon{width:24px;height:24px}
.heading,.commands,.choices,.views,.switch,.action,.preset{display:flex;align-items:center}
.heading{padding:15px 16px;justify-content:space-between;gap:8px;flex-wrap:wrap}
.loading-art{width:75%;height:45%;max-width:440px}
.title{font-size:19px;font-weight:600;line-height:28px}
.muted,.caption{font-size:12px;color:#71717a;line-height:20px}
.switch{background:#f1f1f2;padding:3px;border-radius:7px}
.mode,.action,.choice,.preset{background:transparent;margin:0;padding:0;color:inherit;font-size:14px;line-height:44px;border-radius:5px}
.mode::after,.action::after,.choice::after,.preset::after{border:0}
.mode{padding:0 12px;line-height:38px;color:#60606a;font-size:13px}
.chosen{background:#fff;color:#161619;box-shadow:0 1px 3px rgba(0,0,0,.09);font-weight:600}
.proof-stage{position:relative;flex:1;min-height:0;overflow:hidden;background:#edf0f2}
.surface,.paper,.notice{position:absolute;inset:0;width:100%;height:100%;display:block}
.notice{display:flex;flex-direction:column;justify-content:center;gap:14px;align-items:center;background:#edf0f2}
.paper{display:flex;align-items:center;justify-content:center;touch-action:none}
.print{width:94%;height:94%;display:block;pointer-events:none}
.toolbar{width:100%;max-width:580px;margin:0 auto;box-sizing:border-box;padding:12px 16px 8px}
.commands{gap:12px}
.action{height:46px;padding:0 18px;gap:7px;justify-content:center;border-radius:7px;box-shadow:inset 0 0 0 1px #dedee2;background:white;white-space:nowrap}
.commands .action{flex:1;padding:0}
.icon{width:19px;height:19px}
.main{background:#19191c;color:white;box-shadow:none}
.main .icon{filter:brightness(0) invert(1)}
.caption{text-align:center;padding:8px 0 3px}
.choices{gap:4px}
.choice{flex:1;font-size:13px;white-space:nowrap}
.selected{background:#18181b;color:#fff}
.dimensions{padding-top:5px;text-align:center}
.views{gap:3px;margin-bottom:10px}
.preset{flex:1;min-width:44px;height:54px;justify-content:center;flex-direction:column;gap:4px;font-size:12px;line-height:17px;color:#46464e;white-space:nowrap}
.cube{width:21px;height:21px;opacity:.78}
.current{background:#edf0f2;color:#18181b;font-weight:600}
.current .cube{opacity:1}
@media (max-width:355px){
  .heading,.toolbar{padding:10px;gap:4px}
  .mode{padding:0 8px}
  .heading .muted{font-size:11px}
}
@media (max-height:480px){
  .heading,.toolbar{padding:4px 12px}
  .caption,.heading .muted,.dimensions{display:none}
  .preset{height:44px;gap:1px}
  .views{margin-bottom:4px}
}
@media (max-height:480px) and (min-width:600px){
  .toolbar{display:flex;justify-content:center;gap:12px;max-width:none;align-items:center}
  .choices,.views{flex:1;margin-bottom:0}
  .commands{width:46%;max-width:360px}
}
</style>
