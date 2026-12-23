<template>
  <view class="model-preview" :class="{ 'model-preview--fill': fill, 'model-preview--static': !expanded }" :style="backgroundStyle">
    <view class="model-preview__frame" :style="backgroundStyle">
      <!-- #ifndef MP-WEIXIN -->
      <view class="model-preview__top" :class="{ 'model-preview__controls--hidden': !controlsReady }">
        <scroll-view v-if="colors.length" class="model-preview__colors" scroll-x :show-scrollbar="false">
          <view class="model-preview__color-track">
            <button v-for="color in colors" :key="color.skuKey" class="model-color"
              :class="{ 'model-color--selected': skuKey === color.skuKey }" :disabled="!controlsReady"
              :aria-label="color.label" :aria-pressed="skuKey === color.skuKey" @tap.stop="selectColor(color.skuKey)">
              <view class="model-color__swatch" :style="{ background: color.hex }" /><text>{{ color.label }}</text>
            </button>
          </view>
        </scroll-view>
      </view>
      <!-- #endif -->
      <view class="model-preview__surface">
      <!-- #ifdef MP-WEIXIN -->
      <sj-three-scene
        v-if="scenePath && pageActive && selected && visible && sceneMeasured"
        :key="sceneToken"
        :data-generation="sceneToken"
        class="model-preview__scene"
        :width="renderWidth"
        :height="renderHeight"
        :display-width="sceneWidth"
        :display-height="sceneHeight"
        :antialias="renderAntialias"
        :postprocessing="renderPostprocessing"
        :view-state="sceneViewState"
        :style="sceneStyle"
        :src="scenePath"
        :render-profile="model.renderProfile" :config="model.config"
        :sku-key="skuKey"
        mode="viewer"
        :disable-scroll="expanded"
        :active="pageActive && selected && visible && expanded && transitionReady && !capturingPoster"
        :scene-hidden="sceneHidden"
        :openness="sceneOpenness"
        :command="sceneCommand"
        :colors="colors"
        :controls-visible="controlsReady"
        :open-action="openAction"
        :ar-available="arAvailable"
        :ar-config="model.arConfig"
        @interaction="onManualInput"
        @ready="onSceneReady"
        @state="onSceneState"
        @loaderror="onLoadError"
        @colorerror="onColorError"
        @poster="onPoster"
        @postererror="onPosterError"
        @control="onNativeControl"
      />
      <!-- #endif -->
      </view>
      <image v-if="sceneReady && !transitionReady && posterPath" class="model-preview__transition-poster" :src="posterPath" mode="aspectFit" />
      <!-- #ifndef MP-WEIXIN -->
      <view class="model-preview__actions" :class="{ 'model-preview__controls--hidden': !controlsReady }">
        <button v-if="hasAnimation" class="model-preview__box model-tool" :disabled="!controlsReady"
          :aria-label="openAction === 'close' ? '合上' : '打开'"
          @tap.stop="openAction === 'close' ? closeModel() : openModel()">
          <image class="model-tool__icon" :src="openAction === 'close' ? '/static/icons/lucide/model-box.svg' : '/static/icons/lucide/model-box-open.svg'" />
          <text>{{ openAction === 'close' ? '合上' : '打开' }}</text>
        </button>
        <button class="model-preview__collapse model-tool" :disabled="!controlsReady" aria-label="收起模型" @tap.stop="collapseModel">
          <image class="model-tool__icon" src="/static/icons/lucide/model-circle-arrow-up.svg" />
          <text>收起模型</text>
          <image class="model-tool__icon" src="/static/icons/lucide/model-circle-arrow-up.svg" />
        </button>
        <button class="model-preview__reset model-tool" :disabled="!controlsReady" aria-label="重置" title="重置" @tap.stop="resetScene">
          <image class="model-tool__icon" src="/static/icons/lucide/model-reset.svg" /><text>重置</text>
        </button>
      </view>
      <!-- #endif -->
      <view v-if="coverVisible" class="model-preview__cover" :class="{ 'model-preview__cover--leaving': coverRevealing }" :style="backgroundStyle" @touchstart.stop @touchmove.stop>
        <sj-model-loading v-if="!errorText" :text="loadingText" :center-symbol="true" />
        <view v-else class="model-preview__error">
          <text>{{ errorText }}</text>
          <button v-if="!unsupported" class="model-preview__retry" @tap.stop="startScene">重试</button>
        </view>
      </view>
    </view>
  </view>
</template>

<script>
import { acquireModelScene, getModelResource, invalidateModelResource } from '../utils/model-resource.js';
import { buildModelRenderConfig, buildModelRenderRetry } from '../utils/model-render.js';
import modelRenderProfile from '../config/model-render-profile.json';
import SjModelLoading from './SjModelLoading.vue';
import { buildModelArUrl, buildModelArDiagnosticUrl } from '../utils/route.js';
import { productArMode, stageDetailArState, consumeArReturn, clearArHandoff } from '../utils/model-ar.js';

export default {
  name: 'SjProductModelPreview',
  options: { virtualHost: true },
  components: { SjModelLoading },
  emits: ['sku-change', 'poster-change', 'collapse'],
  props: {
    model: { type: Object, default: null },
    productId: { type: [String, Number], default: '' },
    cover: { type: String, default: '' },
    pageActive: { type: Boolean, default: false },
    selected: { type: Boolean, default: false },
    transitionReady: { type: Boolean, default: true },
    requestedSku: { type: String, default: '' },
    fill: { type: Boolean, default: false },
    expanded: { type: Boolean, default: true },
    posterReady: { type: Boolean, default: false },
    posterError: { type: String, default: '' },
  },
  data() {
    return {
      visible: false, scenePath: '', sceneReady: false,
      loading: false, progress: null, errorText: '', unsupported: false, loadGeneration: 0,
      observer: null, releaseScene: null, disposed: false,
      skuKey: '', skuInitialized: false, colorUnavailable: false,
      animationAvailable: null, openness: 0, animationTarget: null,
      sceneCommand: { id: 0 }, autoOpenPending: true, autoOpenTimer: null,
      renderWidth: 1, renderHeight: 1, sceneWidth: 0, sceneHeight: 0, sceneMeasured: false,
      measureTimer: null, measureResume: null, resizeListener: null,
      measureRevision: 0,
      renderAntialias: true, renderCompatibility: false, renderRevision: 0,
      renderPostprocessing: true, renderRetried: false,
      coverVisible: true, coverRevealing: false, coverTimer: null,
      viewState: null, sceneViewState: {}, sceneOpenness: 0,
      cacheInvalidation: null,
      posterPath: '', ownedPosters: [], capturingPoster: false, captureRequest: null, captureTimer: null,
      issuedCaptures: [],
      navigatingAr: false,
    };
  },
  computed: {
    arAvailable() { return true; },
    backgroundStyle() { return { backgroundColor: modelRenderProfile.settings.background }; },
    sceneToken() { return `${this.loadGeneration}-viewer-${this.renderRevision}`; },
    colors() { return this.colorUnavailable ? [] : this.model?.colors || []; },
    controlsReady() { return this.expanded && this.transitionReady && !this.capturingPoster && this.sceneReady && !this.coverVisible && this.selected && this.pageActive && this.visible; },
    sceneHidden() { return !this.transitionReady || (!this.expanded && this.sceneReady && !this.capturingPoster); },
    hasAnimation() { return this.sceneReady && this.animationAvailable === true; },
    openAction() { return (this.animationTarget ?? this.openness) >= 0.5 ? 'close' : 'open'; },
    sceneStyle() { return { width: `${this.sceneWidth}px`, height: `${this.sceneHeight}px`, display: 'block' }; },
    loadingText() { return this.progress === null ? '模型加载中' : `模型加载中 ${this.progress}%`; },
  },
  watch: {
    expanded(expanded) {
      if (this.scenePath && this.sceneReady) {
        this.cancelCapture(true);
        this.cancelAutoOpen();
        this.clearReadyCover();
        if (expanded) {
          if (this.transitionReady) return this.resumeRetainedScene();
        }
        return;
      }
      this.stopScene();
      if (expanded) this.invalidatePoster();
      if (expanded || !this.posterPath) this.$nextTick(() => this.startScene());
    },
    posterError(path) {
      if (!path || path !== this.posterPath) return;
      this.invalidatePoster();
      if (!this.sceneReady) this.stopScene();
      this.coverVisible = true;
      this.errorText = '静态模型暂不可用，请点击展开模型';
    },
    posterReady(ready) {
      if (ready && !this.expanded && this.sceneReady) this.clearReadyCover();
    },
    transitionReady(ready) {
      if (!ready) {
        if (this.scenePath && this.sceneReady) { this.cancelAutoOpen(); this.clearReadyCover(); }
        else this.stopScene();
      } else if (this.selected && this.visible && this.pageActive) {
        if (this.scenePath && this.sceneReady) {
          if (this.expanded) return this.resumeRetainedScene();
        } else return this.startScene();
      }
    },
    pageActive(active) {
      this.disconnectObserver();
      this.visible = false;
      this.stopScene();
      if (active) {
        this.restoreArReturn();
        this.$nextTick(() => this.observeVisibility());
      }
    },
    selected(selected) {
      this.stopScene();
      if (selected && this.visible && this.pageActive) this.$nextTick(() => this.startScene());
    },
    model() {
      this.stopScene();
      this.clearPosters();
      this.viewState = null;
      this.skuInitialized = false;
      this.colorUnavailable = false;
      this.beginSelection();
      this.restoreArReturn();
      this.renderCompatibility = false;
      this.renderPostprocessing = true;
      this.renderRetried = false;
      this.unsupported = false;
      if (this.visible && this.pageActive && this.selected) this.startScene();
    },
  },
  mounted() {
    this.restoreArReturn();
    if (typeof uni !== 'undefined' && typeof uni.onWindowResize === 'function') {
      this.resizeListener = () => this.resizeScene();
      uni.onWindowResize(this.resizeListener);
    }
    this.observeVisibility();
  },
  beforeUnmount() {
    this.disposed = true;
    if (this.resizeListener && typeof uni !== 'undefined' && typeof uni.offWindowResize === 'function') {
      uni.offWindowResize(this.resizeListener);
    }
    this.disconnectObserver();
    this.stopScene();
    this.clearPosters();
  },
  methods: {
    async resumeRetainedScene() {
      const generation = this.loadGeneration;
      if (!this.expanded || !this.transitionReady || !this.sceneReady || !this.scenePath) return;
      if (!await this.measureScene(generation)) return;
      if (generation !== this.loadGeneration || !this.expanded || !this.transitionReady || !this.sceneReady) return;
      this.clearReadyCover();
      this.invalidatePoster();
      if (this.hasAnimation && this.animationTarget !== null) this.command(this.animationTarget === 1 ? 'open' : 'close');
      else this.scheduleAutoOpen();
    },
    clearReadyCover() {
      if (this.coverTimer !== null) clearTimeout(this.coverTimer);
      this.coverTimer = null;
      this.coverVisible = false;
      this.coverRevealing = false;
      this.errorText = '';
    },
    onNativeControl(event) {
      if (!this.isCurrentScene(event) || !this.controlsReady) return;
      const action = event?.detail || {};
      if (action.type === 'color') this.selectColor(action.skuKey);
      else if (action.type === 'open') this.openModel();
      else if (action.type === 'close') this.closeModel();
      else if (action.type === 'reset') this.resetScene();
      else if (action.type === 'collapse') this.collapseModel();
      else if (action.type === 'ar') this.enterAR();
    },
    async enterAR() {
      if (!this.controlsReady || this.navigatingAr) return;
      if (!productArMode(typeof wx !== 'undefined' ? wx : null)) {
        const fail = () => uni.showToast?.({ title: '设备自检暂时无法打开，请重试', icon: 'none' });
        const diagnose = () => {
          try { uni.navigateTo({ url: buildModelArDiagnosticUrl(this.productId), fail }); } catch (_) { fail(); }
        };
        if (!uni.showModal) return diagnose();
        const token = this.sceneToken;
        uni.showModal({ title: '暂时无法使用 AR', content: '未检测到可用的实景定位，仍可在 3D 中查看模型尺寸。',
          confirmText: '继续看3D', cancelText: '设备自检', success: result => {
            if (result.cancel && this.controlsReady && token === this.sceneToken) diagnose();
          } });
        return;
      }
      const url = buildModelArUrl(this.productId, this.skuKey);
      if (!url || !stageDetailArState({ productId: this.productId, modelId: this.model?.id, skuKey: this.skuKey, openness: this.openness })) return;
      this.navigatingAr = true;
      this.onManualInput();
      this.stopScene();
      await this.$nextTick();
      if (this.disposed || !this.pageActive) { clearArHandoff(); this.navigatingAr = false; return; }
      const failed = () => {
        clearArHandoff(); this.navigatingAr = false;
        if (!this.disposed && this.pageActive && this.selected && this.visible) this.startScene();
        uni.showToast?.({ title: 'AR 页面暂时无法打开，请重试', icon: 'none' });
      };
      try { uni.navigateTo({ url, success: () => { this.navigatingAr = false; }, fail: failed }); }
      catch (_) { failed(); }
    },
    restoreArReturn() {
      const state = consumeArReturn(this.productId, this.model?.id);
      if (!state) return;
      this.cancelAutoOpen(); this.autoOpenPending = false; this.animationTarget = null;
      this.openness = state.openness;
      this.viewState = { ...this.viewState, openness: state.openness };
      this.skuKey = this.colors.some(color => color.skuKey === state.skuKey) ? state.skuKey : '';
      this.skuInitialized = true;
      this.$emit('sku-change', this.skuKey);
      this.snapshotScene(); this.invalidatePoster();
    },
    cancelMeasurement() {
      ++this.measureRevision;
      if (this.measureTimer !== null) clearTimeout(this.measureTimer);
      this.measureTimer = null;
      const resume = this.measureResume;
      this.measureResume = null;
      if (resume) resume();
    },
    async measureScene(generation) {
      this.cancelMeasurement();
      const measurement = this.measureRevision;
      const current = () => measurement === this.measureRevision && generation === this.loadGeneration
        && this.pageActive && this.selected && this.transitionReady && this.visible && !this.disposed;
      for (let attempt = 0; attempt < 10; attempt++) {
        await this.$nextTick();
        if (!current()) return false;
        const rect = await new Promise((resolve) => {
          uni.createSelectorQuery().in(this).select('.model-preview__surface').boundingClientRect(resolve).exec();
        });
        if (!current()) return false;
        if (Number.isFinite(rect?.width) && rect.width > 0 && Number.isFinite(rect?.height) && rect.height > 0) {
          const info = typeof uni.getWindowInfo === 'function' ? uni.getWindowInfo() : uni.getSystemInfoSync?.();
          const render = buildModelRenderConfig({ ...rect, pixelRatio: info?.pixelRatio,
            mode: 'viewer', compatibility: this.renderCompatibility });
          this.sceneWidth = rect.width;
          this.sceneHeight = rect.height;
          this.renderWidth = render.width;
          this.renderHeight = render.height;
          this.renderAntialias = render.antialias;
          this.sceneMeasured = true;
          return true;
        }
        await new Promise((resolve) => {
          this.measureResume = resolve;
          const timer = setTimeout(() => {
            if (this.measureTimer === timer) { this.measureTimer = null; this.measureResume = null; }
            resolve();
          }, 80);
          this.measureTimer = timer;
        });
      }
      if (current()) throw new Error('Model preview has no visible dimensions');
      return false;
    },
    async resizeScene() {
      if (!this.pageActive || !this.selected || !this.transitionReady || !this.visible || this.disposed) return;
      this.stopScene();
      const generation = this.loadGeneration;
      await this.$nextTick();
      if (generation === this.loadGeneration) return this.startScene();
    },
    observeVisibility() {
      if (this.disposed || !this.pageActive || this.observer) return;
      if (typeof uni === 'undefined' || typeof uni.createIntersectionObserver !== 'function') return;
      this.observer = uni.createIntersectionObserver(this, { thresholds: [0, 0.01] });
      const observer = this.observer;
      observer.relativeToViewport().observe('.model-preview__frame', (entry) => {
        if (this.observer !== observer || this.disposed || !this.pageActive) return;
        const visible = entry.intersectionRatio > 0;
        if (visible === this.visible) return;
        this.visible = visible;
        if (visible) return this.startScene();
        this.stopScene();
      });
    },
    disconnectObserver() {
      if (this.observer) this.observer.disconnect();
      this.observer = null;
    },
    async startScene() {
      if (this.cacheInvalidation) {
        const generation = this.loadGeneration;
        await this.cacheInvalidation;
        if (generation !== this.loadGeneration) return;
      }
      if (!this.model || !this.selected || !this.transitionReady || !this.visible || !this.pageActive || this.disposed || this.loading || this.scenePath || this.unsupported || (!this.expanded && this.posterPath)) return;
      if (!this.skuInitialized) {
        const candidate = this.requestedSku || this.model.defaultSkuKey || '';
        this.skuKey = this.colors.some(color => color.skuKey === candidate) ? candidate : '';
        this.skuInitialized = true;
        this.$emit('sku-change', this.skuKey);
      }
      const generation = ++this.loadGeneration;
      this.loading = true;
      this.errorText = '';
      this.progress = null;
      try {
        this.releaseScene = acquireModelScene(`product-model:${this.productId}`, () => this.stopScene());
        const result = await getModelResource(this.model, { onProgress: (value) => {
          if (generation !== this.loadGeneration) return;
          const total = value?.totalBytesExpectedToWrite;
          const written = value?.totalBytesWritten;
          this.progress = Number.isFinite(total) && total > 0 && Number.isFinite(written) && written >= 0
            ? Math.max(0, Math.min(100, Math.round(written / total * 100))) : null;
        } });
        if (generation !== this.loadGeneration || !this.visible || !this.selected || !this.pageActive || this.disposed) return;
        if (!await this.measureScene(generation)) return;
        if (generation !== this.loadGeneration || !this.visible || !this.selected || !this.transitionReady || !this.pageActive || this.disposed) return;
        this.snapshotScene();
        this.scenePath = result.path;
        this.progress = null;
      } catch (error) {
        if (generation !== this.loadGeneration) return;
        this.onLoadError();
      }
    },
    stopScene() {
      this.cancelCapture();
      this.snapshotScene();
      this.cancelAutoOpen();
      this.resetCover();
      ++this.loadGeneration;
      this.cancelMeasurement();
      this.sceneMeasured = false;
      this.scenePath = '';
      this.sceneReady = false;
      this.animationAvailable = null;
      this.loading = false;
      const release = this.releaseScene;
      this.releaseScene = null;
      if (release) release();
    },
    isCurrentScene(event) {
      const token = event?.currentTarget?.dataset?.generation;
      return token === undefined || String(token) === this.sceneToken;
    },
    onSceneReady(event) {
      if (!this.isCurrentScene(event) || !this.scenePath || !this.pageActive || !this.selected || !this.transitionReady || !this.visible || this.disposed || this.sceneReady) return;
      this.animationAvailable = event?.detail?.hasAnimation === true;
      this.sceneReady = true;
      this.loading = false;
      this.revealScene();
      if (!this.expanded) {
        this.capturePoster('static');
        return;
      }
      if (!this.hasAnimation) {
        this.autoOpenPending = false;
        this.animationTarget = null;
      } else if (this.animationTarget !== null) {
        this.command(this.animationTarget === 1 ? 'open' : 'close');
      } else {
        this.scheduleAutoOpen();
      }
    },
    async onLoadError(event) {
      if (!this.isCurrentScene(event)) return;
      const retry = buildModelRenderRetry(event?.detail, this.renderRetried);
      if (this.scenePath && this.pageActive && this.selected && this.transitionReady && this.visible && !this.disposed && retry) {
        this.renderRetried = true;
        this.renderCompatibility = retry.compatibility;
        this.renderPostprocessing = retry.postprocessing;
        this.snapshotScene();
        this.cancelAutoOpen();
        this.resetCover();
        this.sceneMeasured = false;
        this.sceneReady = false;
        this.loading = true;
        this.animationAvailable = null;
        ++this.renderRevision;
        const generation = this.loadGeneration;
        try {
          await this.$nextTick();
          await this.measureScene(generation);
        } catch (_) {
          if (generation === this.loadGeneration) {
            this.stopScene();
            this.errorText = '3D 暂不可用';
          }
        }
        return;
      }
      this.stopScene();
      this.unsupported = /WebGL\s*2/i.test(`${event?.detail?.code || ''} ${event?.detail?.message || event?.detail?.errMsg || ''}`);
      this.errorText = this.unsupported ? '当前设备不支持 WebGL2，请点击下方商品图片' : '3D 暂不可用';
      if (event?.detail?.stage === 'asset' && event.detail.code === 'MODEL_PARSE_FAILED' && this.model) {
        const model = this.model;
        const generation = this.loadGeneration;
        const pending = Promise.resolve().then(() => invalidateModelResource(model)).catch(() => {
          if (generation === this.loadGeneration) this.errorText = '模型缓存清理失败，请重试';
        });
        this.cacheInvalidation = pending;
        await pending;
        if (this.cacheInvalidation === pending) this.cacheInvalidation = null;
      }
    },
    onSceneState(event) {
      if (!this.isCurrentScene(event) || !this.scenePath || !this.pageActive || !this.selected || !this.visible || this.disposed) return;
      const state = event?.detail || {};
      if ([state.yaw, state.pitch, state.zoom].every(Number.isFinite)) {
        this.viewState = { ...this.viewState, yaw: state.yaw, pitch: state.pitch, zoom: state.zoom };
        if (state.pan) this.viewState.pan = state.pan.slice();
        else delete this.viewState.pan;
      }
      if (Number.isFinite(state.openness)) {
        this.openness = Math.max(0, Math.min(1, state.openness));
        this.viewState = { ...this.viewState, openness: this.openness };
        if (this.animationTarget !== null && Math.abs(this.openness - this.animationTarget) < 0.001) this.animationTarget = null;
      }
    },
    onColorError(event) {
      if (!this.isCurrentScene(event) || !this.scenePath || !this.pageActive || !this.selected || this.colorUnavailable) return;
      this.colorUnavailable = true;
      this.skuKey = '';
      this.$emit('sku-change', '');
      if (typeof uni !== 'undefined' && typeof uni.showToast === 'function') {
        uni.showToast({ title: '此模型暂不支持换色，已恢复模型原色', icon: 'none' });
      }
    },
    snapshotScene() {
      this.sceneViewState = { ...this.viewState };
      this.sceneOpenness = this.viewState?.openness ?? this.openness;
      // Do not replay an old native command while mounting. Ready resumes its explicit target.
      this.sceneCommand = { id: this.sceneCommand.id + 1 };
    },
    beginSelection() {
      this.cancelAutoOpen();
      this.openness = 0;
      this.viewState = this.viewState ? { ...this.viewState, openness: 0 } : null;
      this.snapshotScene();
      this.animationTarget = null;
      this.autoOpenPending = true;
    },
    cancelAutoOpen() {
      if (this.autoOpenTimer !== null) clearTimeout(this.autoOpenTimer);
      this.autoOpenTimer = null;
    },
    scheduleAutoOpen() {
      if (!this.expanded || !this.autoOpenPending || this.autoOpenTimer !== null || !this.hasAnimation) return;
      const token = this.sceneToken;
      const timer = setTimeout(() => {
        if (this.autoOpenTimer !== timer) return;
        this.autoOpenTimer = null;
        if (token !== this.sceneToken || !this.expanded || !this.autoOpenPending || !this.hasAnimation || !this.selected
          || !this.pageActive || !this.visible || this.disposed) return;
        this.autoOpenPending = false;
        this.animationTarget = 1;
        this.command('open');
      }, 1000);
      this.autoOpenTimer = timer;
    },
    onManualInput(event) {
      if (!this.isCurrentScene(event)) return;
      this.cancelAutoOpen();
      this.autoOpenPending = false;
      this.animationTarget = null;
    },
    command(type) {
      this.sceneCommand = { id: this.sceneCommand.id + 1, type };
    },
    openModel() {
      if (!this.hasAnimation) return;
      this.onManualInput();
      this.animationTarget = 1;
      this.command('open');
    },
    closeModel() {
      if (!this.hasAnimation) return;
      this.onManualInput();
      this.animationTarget = 0;
      this.command('close');
    },
    resetScene() {
      if (!this.sceneReady) return;
      this.onManualInput();
      this.command('reset');
    },
    selectColor(skuKey) {
      if (!this.sceneReady || !this.colors.some(color => color.skuKey === skuKey)) return;
      this.onManualInput();
      this.skuKey = skuKey;
      this.$emit('sku-change', skuKey);
    },
    collapseModel() {
      if (!this.controlsReady) return;
      this.onManualInput();
      this.capturePoster('collapse');
    },
    capturePoster(reason) {
      if (!this.sceneReady || this.capturingPoster) return;
      this.cancelAutoOpen();
      this.capturingPoster = true;
      const request = { id: this.sceneCommand.id + 1, token: this.sceneToken, reason };
      this.captureRequest = request;
      this.issuedCaptures.push(request);
      if (this.issuedCaptures.length > 32) this.issuedCaptures.shift();
      this.captureTimer = setTimeout(() => {
        if (this.captureRequest?.id === request.id && this.captureRequest.token === request.token) {
          this.onPosterError({ detail: { requestId: request.id } });
        }
      }, 1200);
      this.sceneCommand = { id: request.id, type: 'capture' };
    },
    cancelCapture(cancelNative = false) {
      if (cancelNative && this.captureRequest) {
        this.sceneCommand = { id: this.sceneCommand.id + 1, type: 'cancel-capture', requestId: this.captureRequest.id };
      }
      if (this.captureTimer !== null) clearTimeout(this.captureTimer);
      this.captureTimer = null;
      this.captureRequest = null;
      this.capturingPoster = false;
    },
    onPoster(event) {
      const request = this.captureRequest;
      const detail = event?.detail || {};
      if (!request || detail.requestId !== request.id || request.token !== this.sceneToken || !this.isCurrentScene(event)) {
        const token = event?.currentTarget?.dataset?.generation;
        const issued = this.issuedCaptures.find(item => item.id === detail.requestId && item.token === String(token));
        const temporaryPng = /^(?:wxfile:\/\/tmp[^?#]*|https?:\/\/tmp\/[^?#]*)\.png$/i.test(detail.path || '');
        if (issued && temporaryPng && !this.ownedPosters.includes(detail.path)) {
          this.deletePoster(detail.path);
          this.issuedCaptures = this.issuedCaptures.filter(item => item !== issued);
        }
        return;
      }
      if (!detail.path) return this.onPosterError(event);
      this.onSceneState({ detail: detail.state });
      this.posterPath = detail.path;
      this.ownedPosters.push(detail.path);
      this.issuedCaptures = this.issuedCaptures.filter(item => item !== request);
      // Keep the preceding bitmap alive until the gallery has decoded its replacement.
      while (this.ownedPosters.length > 2) this.deletePoster(this.ownedPosters.shift());
      this.cancelCapture();
      this.$emit('poster-change', { path: detail.path });
      if (request.reason === 'collapse') this.$emit('collapse');
      else if (this.posterReady) this.clearReadyCover();
    },
    onPosterError(event) {
      const request = this.captureRequest;
      if (!request || event?.detail?.requestId !== request.id || request.token !== this.sceneToken) return;
      this.cancelCapture(true);
      if (request.reason === 'collapse') this.$emit('collapse');
      else {
        this.stopScene();
        this.errorText = '静态模型暂不可用，请点击展开模型';
      }
    },
    deletePoster(path) {
      try {
        const fs = typeof uni !== 'undefined' ? uni.getFileSystemManager?.() : null;
        if (fs?.unlink && path) fs.unlink({ filePath: path, fail() {} });
      } catch (_) { /* Only best-effort cleanup of renderer-owned temporary files. */ }
    },
    clearPosters() {
      for (const path of this.ownedPosters) this.deletePoster(path);
      this.ownedPosters = [];
      this.invalidatePoster();
    },
    invalidatePoster() {
      this.posterPath = '';
      this.$emit('poster-change', { path: '' });
    },
    resetCover() {
      if (this.coverTimer !== null) clearTimeout(this.coverTimer);
      this.coverTimer = null;
      this.coverRevealing = false;
      this.coverVisible = true;
    },
    revealScene() {
      if (!this.sceneReady || !this.transitionReady || !this.selected || !this.pageActive || !this.visible || this.disposed) return;
      this.coverRevealing = true;
      const token = this.sceneToken;
      const timer = setTimeout(() => {
        if (this.coverTimer !== timer) return;
        this.coverTimer = null;
        if (token === this.sceneToken && this.sceneReady && this.transitionReady && this.selected && this.pageActive && this.visible && !this.disposed) this.coverVisible = false;
      }, 180);
      this.coverTimer = timer;
    },
  },
};
</script>

<style scoped>
.model-preview { width: 100%; min-width: 0; background: #ededee; border: 0; border-radius: 0; box-shadow: none; }
.model-preview__frame { position: relative; box-sizing: border-box; width: 100%; aspect-ratio: 4 / 3; padding: 0; overflow: hidden; border-radius: calc(var(--sj-product-gallery-radius, 14px) * var(--sj-product-gallery-scale, 1)) calc(var(--sj-product-gallery-radius, 14px) * var(--sj-product-gallery-scale, 1)) 0 0; background: #ededee; }
.model-preview__surface { position: absolute; inset: 0; z-index: 0; min-width: 0; min-height: 0; width: 100%; height: 100%; }
.model-preview__scene, .model-preview__cover { position: absolute; inset: 0; width: 100%; height: 100%; }
.model-preview__scene { pointer-events: auto; }
.model-preview__transition-poster { position: absolute; inset: 0; z-index: 1; width: 100%; height: 100%; pointer-events: none; }
.model-preview--static .model-preview__scene, .model-preview--static .model-preview__cover { pointer-events: none; }
.model-preview__cover { z-index: 3; display: flex; align-items: center; justify-content: center; background: #ededee; opacity: 1; transition: opacity 180ms ease; }
.model-preview__cover--leaving { opacity: 0; pointer-events: none; }
.model-preview--fill { height: 100%; display: flex; flex-direction: column; }
.model-preview--fill .model-preview__frame { flex: 1; height: 100%; min-height: 0; aspect-ratio: auto; }
.model-tool::after, .model-color::after { border: 0; }
.model-preview__top { position: absolute; top: 8px; left: 8px; right: 8px; z-index: 2; pointer-events: none; min-width: 0; min-height: 0; display: flex; align-items: center; background: transparent; }
.model-preview__actions { position: absolute; bottom: 8px; left: 8px; right: 8px; z-index: 2; pointer-events: none; display: grid; grid-template-columns: 64px minmax(0, 1fr) 64px; align-items: center; gap: 4px; min-width: 0; padding: 0 4px; background: transparent; }
.model-preview__controls--hidden { visibility: hidden; pointer-events: none; }
.model-tool { pointer-events: auto; display: flex; box-sizing: border-box; flex-shrink: 0; align-items: center; justify-content: center; gap: 6px; min-width: 64px; min-height: 44px; margin: 0; padding: 6px 8px; border: 0; border-radius: 0; background: transparent; color: #52525b; font-size: 12px; line-height: 18px; }
.model-preview__box { margin-right: auto; }
.model-preview__collapse { grid-column: 2; grid-row: 1; justify-self: center; padding: 6px 0; gap: 4px; white-space: nowrap; }
.model-preview__collapse .model-tool__icon { width: 16px; height: 16px; }
.model-preview__reset { grid-column: 3; grid-row: 1; margin-left: auto; }
.model-tool[disabled], .model-color[disabled] { background: transparent; opacity: .45; }
.model-tool__icon { width: 18px; height: 18px; flex-shrink: 0; }
.model-preview__colors { pointer-events: auto; min-width: 0; width: 100%; height: 52px; }
.model-preview__color-track { display: flex; align-items: center; justify-content: center; gap: 4px; width: max-content; min-width: 100%; box-sizing: border-box; height: 52px; padding: 2px 6px; }
.model-color { pointer-events: auto; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0; flex: 0 0 auto; min-width: 44px; min-height: 44px; height: 52px; margin: 0; padding: 4px 6px; box-sizing: border-box; border: 0; border-radius: 0; background: transparent; color: #52525b; font-size: 10px; line-height: 13px; white-space: nowrap; }
.model-color text { display: block; margin-top: 8px; color: rgba(113,113,122,.72); }
.model-color__swatch { position: relative; width: 20px; height: 20px; flex-shrink: 0; box-sizing: border-box; border-radius: 50%; border: 1px solid rgba(24,24,27,.15); }
.model-color--selected .model-color__swatch::after { content: ''; position: absolute; inset: -5px; border: 2px solid #111; border-radius: 50%; pointer-events: none; }
.model-preview__error { display: flex; flex-direction: column; align-items: center; gap: 20rpx; max-width: 85%; padding: 24rpx; color: #71717a; font-size: 24rpx; line-height: 1.5; text-align: center; }
.model-preview__retry { display: flex; align-items: center; justify-content: center; min-height: 72rpx; margin: 0; padding: 8rpx 16rpx; border: 0; border-radius: 4px; background: #fff; color: #18181b; font-size: 24rpx; line-height: 1.5; }
.model-preview__retry::after { border: 0; }
</style>
