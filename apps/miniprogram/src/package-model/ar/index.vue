<template>
  <view class="model-ar">
    <!-- #ifdef MP-WEIXIN -->
    <sj-three-scene v-if="scenePath && pageActive" :key="sceneToken" :data-generation="sceneToken"
      class="model-ar__scene" :style="sceneStyle" :src="scenePath" mode="ar"
      :render-profile="model.renderProfile" :config="model.config" :ar-config="model.arConfig" :force-v2="forceV2" :title="product.title || 'AR 实景'"
      :width="renderWidth" :height="renderHeight" :display-width="sceneWidth" :display-height="sceneHeight"
      :antialias="renderAntialias" :postprocessing="false" :active="pageActive" :disable-scroll="true"
      :top-inset="topInset" :bottom-inset="bottomInset" :sku-key="skuKey" :colors="colors"
      :openness="sceneOpenness" :open-action="openAction" :command="sceneCommand" :controls-visible="controlsReady"
      @ready="onSceneReady" @state="onSceneState" @loaderror="onLoadError"
      @colorerror="onColorError" @control="onNativeControl" />
    <view v-else class="model-ar__entry" :style="entryStyle">
      <button class="model-ar__back" aria-label="返回商品" @tap="goBack">返回商品</button>
      <view class="model-ar__content">
        <text class="model-ar__title">{{ product ? product.title : 'AR 实景' }}</text>
        <sj-model-loading v-if="loadingData || loading || permissionBusy" text="准备 AR 实景" />
        <template v-else>
          <text v-if="errorText" class="model-ar__error">{{ errorText }}</text>
          <text v-if="failure" class="model-ar__diagnostic">故障码：{{ failure.reference }}</text>
          <text v-if="failure" selectable class="model-ar__diagnostic">{{ failure.screenDetails }}</text>
          <button v-if="failure" class="model-ar__copy" @tap="copyFailure">复制故障信息</button>
          <button v-if="forceV2 && failure" class="model-ar__action" @tap="goBack">返回 3D 查看尺寸</button>
          <button v-if="failure || unsupported" class="model-ar__copy" @tap="openDiagnostics">AR 设备自检</button>
          <template v-if="!unsupported">
            <button v-if="cameraDenied" class="model-ar__action" @tap="openCameraSettings">前往设置</button>
            <button v-else-if="model" class="model-ar__action" @tap="beginAr()">开启AR实景</button>
            <button v-else-if="productId" class="model-ar__action" @tap="loadProduct">重试</button>
            <text v-if="model" class="model-ar__privacy">相机画面仅在本机处理，不保存或上传</text>
          </template>
        </template>
      </view>
    </view>
    <!-- #endif -->
    <!-- #ifndef MP-WEIXIN -->
    <view class="model-ar__entry">
      <button class="model-ar__back" @tap="goBack">返回商品</button>
      <text class="model-ar__error">请在微信小程序中使用 AR 实景</text>
    </view>
    <!-- #endif -->
  </view>
</template>

<script>
import { getProductDetail } from '../../api/products';
import { acquireModelScene, getModelResource, invalidateModelResource } from '../../utils/model-resource.js';
import { buildModelRenderConfig } from '../../utils/model-render.js';
import { productArMode, normalizeArId, consumeArEntry, saveArReturn, clearArHandoff } from '../../utils/model-ar.js';
import { PAGE_ROUTES, buildModelViewerUrl, buildModelArDiagnosticUrl } from '../../utils/route.js';
import SjModelLoading from '../../components/SjModelLoading.vue';
import { describeArFailure } from '../../utils/model-ar-errors.js';

export default {
  name: 'ProductArPage',
  components: { SjModelLoading },
  data() {
    return {
      productId: '', requestedSku: '', product: null, pageActive: false, disposed: false, leaving: false,
      loadingData: false, loading: false, permissionBusy: false, cancelPermission: null, allowed: false, cameraDenied: false,
      errorText: '', unsupported: false, loadGeneration: 0, releaseScene: null, cacheInvalidation: null,
      failure: null, forceV2: false,
      scenePath: '', sceneReady: false, sceneCommand: { id: 0 },
      skuKey: '', openness: 0, sceneOpenness: 0, animationTarget: null, colorUnavailable: false,
      phase: 'scanning', placed: false, scale: 1, calibrated: false,
      sceneWidth: 1, sceneHeight: 1, renderWidth: 1, renderHeight: 1,
      renderAntialias: true, topInset: 0, bottomInset: 0,
    };
  },
  computed: {
    model() { return this.product?.modelData || null; },
    colors() { return this.colorUnavailable ? [] : this.model?.colors || []; },
    sceneToken() { return `${this.loadGeneration}-ar`; },
    controlsReady() { return this.pageActive && this.sceneReady && Boolean(this.scenePath); },
    openAction() { return (this.animationTarget ?? this.openness) >= .5 ? 'close' : 'open'; },
    sceneStyle() { return { width: `${this.sceneWidth}px`, height: `${this.sceneHeight}px` }; },
    entryStyle() { return { paddingTop: `${this.topInset}px`, paddingBottom: `${this.bottomInset}px` }; },
  },
  onLoad(query = {}) {
    this.productId = normalizeArId(query.id);
    this.requestedSku = normalizeArId(query.sku_id);
    this.pageActive = true;
    try { this.measureScene(); } catch (_) { /* Native setup retries dimensions before mounting. */ }
    if (!this.productId) { clearArHandoff(); this.errorText = '商品信息无效'; return; }
    return this.loadProduct();
  },
  onShow() {
    if (this.disposed || this.leaving) return;
    const resumed = !this.pageActive;
    this.pageActive = true;
    this.hideArSharing();
    if (this.unsupported) return;
    if (!this.product && this.productId && !this.loadingData) return this.loadProduct();
    if (resumed && this.allowed) return this.beginAr(false);
  },
  onHide() { this.pageActive = false; this.stopScene(); },
  onUnload() {
    this.saveReturn();
    this.disposed = true;
    this.pageActive = false;
    this.stopScene();
  },
  onResize() {
    if (!this.pageActive || !this.allowed || this.permissionBusy) return;
    this.stopScene();
    return this.beginAr(false);
  },
  methods: {
    hideArSharing() {
      const host = typeof wx !== 'undefined' && typeof wx.hideShareMenu === 'function' ? wx
        : typeof uni !== 'undefined' && typeof uni.hideShareMenu === 'function' ? uni : null;
      try { host?.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'], fail() {} }); } catch (_) { /* Sharing is never enabled by this page. */ }
    },
    productEligible(product) {
      if (!product || typeof product !== 'object') return false;
      if (['is_delete', 'is_deleted', 'deleted', 'hidden', 'is_hidden'].some(key => [true, 1, '1'].includes(product[key]))) return false;
      if (product.deleted_at && product.deleted_at !== '0') return false;
      if (product.status !== undefined && ![0, '0', 1, '1', true, 'active', 'published', 'listed', 'enabled', 'on', 'available', 'normal', 'live'].includes(product.status)) return false;
      return !['is_shelves', 'is_listed', 'is_visible', 'visible', 'is_show', 'enabled'].some(key => [false, 0, '0'].includes(product[key]));
    },
    current(generation) {
      return generation === this.loadGeneration && this.pageActive && !this.disposed && !this.leaving;
    },
    previousIsDetail() {
      if (typeof getCurrentPages !== 'function') return false;
      const pages = getCurrentPages();
      const previous = pages[pages.length - 2];
      return `/${String(previous?.route || '').replace(/^\//, '')}` === PAGE_ROUTES.productDetail
        && normalizeArId(previous?.options?.id ?? previous?.$page?.options?.id) === this.productId;
    },
    async loadProduct() {
      if (!this.productId || !this.pageActive || this.disposed || this.leaving || this.loadingData || this.unsupported) return;
      const generation = ++this.loadGeneration;
      this.loadingData = true;
      this.errorText = '';
      try {
        const product = await getProductDetail(this.productId);
        if (!this.current(generation)) return;
        if (normalizeArId(product?.id) !== this.productId || !normalizeArId(product?.modelData?.id) || !this.productEligible(product)) {
          clearArHandoff();
          this.errorText = '该商品暂不支持 AR 实景';
          return;
        }
        this.product = product;
        const entry = consumeArEntry(this.productId, this.model.id);
        const candidate = entry?.skuKey || this.requestedSku || this.model.defaultSkuKey;
        this.skuKey = this.colors.some(color => color.skuKey === candidate) ? candidate : this.model.defaultSkuKey || '';
        this.openness = entry?.openness ?? 0;
        this.loadingData = false;
        if (entry?.enteredFromDetail && this.previousIsDetail()) return await this.beginAr();
      } catch (_) {
        if (this.current(generation)) this.errorText = '商品加载失败，请重试';
      } finally {
        if (generation === this.loadGeneration) this.loadingData = false;
      }
    },
    platformCall(type, extra = {}) {
      return new Promise((resolve, reject) => {
        if (typeof wx === 'undefined' || typeof wx[type] !== 'function') { reject(new Error('AR unavailable')); return; }
        let settled = false;
        const finish = (callback, result) => {
          if (settled) return;
          settled = true;
          if (this.cancelPermission === cancel) this.cancelPermission = null;
          callback(result);
        };
        const cancel = () => finish(reject, new Error('AR cancelled'));
        this.cancelPermission = cancel;
        try {
          wx[type]({ ...extra, success: result => finish(resolve, result), fail: error => finish(reject, error) });
        } catch (error) { finish(reject, error); }
      });
    },
    markUnsupported() {
      this.stopScene();
      this.unsupported = true;
      this.allowed = false;
      this.cameraDenied = false;
      this.errorText = '当前设备暂不支持 AR 实景，可返回查看 3D 模型';
    },
    async beginAr(explicit = true, openSettings = false) {
      if (!this.model || !this.productEligible(this.product) || !this.pageActive || this.disposed || this.leaving || this.permissionBusy || this.scenePath || this.unsupported) return;
      if (!explicit && !this.allowed) return;
      const mode = productArMode(typeof wx !== 'undefined' ? wx : null);
      if (!mode) { this.markUnsupported(); return; }
      this.forceV2 = mode === 'compatible';
      const generation = ++this.loadGeneration;
      this.permissionBusy = true;
      this.loading = true;
      this.errorText = '';
      let stage = 'privacy';
      this.failure = null;
      try {
        let settings;
        // Keep settings recovery inside its explicit tap, before asynchronous consent.
        if (openSettings) {
          stage = 'setting';
          settings = await this.platformCall('openSetting');
          if (!this.current(generation)) return;
        }
        if (this.cacheInvalidation) await this.cacheInvalidation;
        if (!this.current(generation)) return;
        stage = 'privacy';
        if (explicit && typeof wx !== 'undefined' && typeof wx.requirePrivacyAuthorize === 'function') {
          await this.platformCall('requirePrivacyAuthorize');
          if (!this.current(generation)) return;
        }
        stage = 'setting';
        if (!openSettings) settings = await this.platformCall('getSetting');
        if (!this.current(generation)) return;
        const camera = settings?.authSetting?.['scope.camera'];
        if (camera === false || (camera !== true && (!explicit || openSettings))) {
          this.allowed = false;
          this.cameraDenied = camera === false || openSettings;
          this.errorText = this.cameraDenied ? '相机权限未开启，请前往设置' : '请主动开启 AR 实景';
          return;
        }
        if (camera !== true) {
          stage = 'authorize';
          await this.platformCall('authorize', { scope: 'scope.camera' });
          if (!this.current(generation)) return;
        }
        this.allowed = true;
        this.cameraDenied = false;
        stage = 'scene';
        this.releaseScene = acquireModelScene(`product-ar:${this.productId}`, () => this.stopScene());
        const resource = await getModelResource(this.model);
        if (!this.current(generation)) return;
        this.measureScene();
        this.sceneOpenness = this.openness;
        this.scenePath = resource.path;
      } catch (error) {
        if (!this.current(generation)) return;
        this.stopScene();
        this.failure = describeArFailure({ stage: stage === 'scene' ? 'resource' : stage,
          code: stage === 'scene' ? 'AR_RESOURCE_FAILED' : stage === 'privacy' ? 'AR_PRIVACY_FAILED'
            : stage === 'authorize' ? 'AR_PERMISSION_FAILED' : 'AR_SETTINGS_FAILED',
          nativeCode: error?.errCode, message: error?.errMsg || error?.message || error });
        if (stage !== 'scene') this.allowed = false;
        if (stage === 'authorize') this.cameraDenied = true;
        this.errorText = stage === 'privacy' ? '隐私授权未完成，请重试'
          : stage === 'authorize' ? '相机权限未开启，请前往设置'
            : stage === 'setting' ? '相机设置暂不可用，请重试' : 'AR 实景暂不可用，请重试';
      } finally {
        if (generation === this.loadGeneration) { this.permissionBusy = false; this.loading = false; }
      }
    },
    openCameraSettings() { return this.beginAr(true, true); },
    measureScene() {
      const info = typeof uni.getWindowInfo === 'function' ? uni.getWindowInfo() : uni.getSystemInfoSync?.();
      const width = info?.windowWidth, height = info?.windowHeight;
      const render = buildModelRenderConfig({ width, height, pixelRatio: info?.pixelRatio, mode: 'ar' });
      if (!render) throw new Error('AR dimensions unavailable');
      this.sceneWidth = width;
      this.sceneHeight = height;
      this.renderWidth = render.width;
      this.renderHeight = render.height;
      this.renderAntialias = render.antialias;
      this.topInset = Math.max(0, info.safeArea?.top || info.statusBarHeight || 0);
      this.bottomInset = Math.max(0, info.safeAreaInsets?.bottom ?? (height - (info.safeArea?.bottom ?? height)));
    },
    stopScene() {
      ++this.loadGeneration;
      if (this.cancelPermission) this.cancelPermission();
      this.scenePath = '';
      this.sceneReady = false;
      this.loading = false;
      this.loadingData = false;
      this.permissionBusy = false;
      this.phase = 'scanning';
      this.placed = false;
      this.scale = 1;
      this.calibrated = false;
      this.sceneCommand = { id: this.sceneCommand.id + 1 };
      const release = this.releaseScene;
      this.releaseScene = null;
      if (release) release();
    },
    isCurrentScene(event) {
      const token = event?.currentTarget?.dataset?.generation;
      return this.pageActive && !this.disposed && !this.leaving && Boolean(this.scenePath)
        && (token === undefined || String(token) === this.sceneToken);
    },
    onSceneReady(event) {
      if (!this.isCurrentScene(event) || this.sceneReady) return;
      this.sceneReady = true;
      if (event?.detail?.hasAnimation === false) this.animationTarget = null;
      else if (this.animationTarget !== null) this.command(this.animationTarget === 1 ? 'open' : 'close');
    },
    onSceneState(event) {
      if (!this.isCurrentScene(event)) return;
      const state = event?.detail || {};
      if (Number.isFinite(state.openness)) {
        this.openness = Math.max(0, Math.min(1, state.openness));
        if (this.animationTarget !== null && Math.abs(this.openness - this.animationTarget) < .001) this.animationTarget = null;
      }
      if (Number.isFinite(state.scale) && state.scale > 0) this.scale = state.scale;
      if (typeof state.placed === 'boolean') this.placed = state.placed;
      if (typeof state.calibrated === 'boolean') this.calibrated = state.calibrated;
      if (['scanning', 'ready-to-place', 'placed', 'lost', 'scan-timeout'].includes(state.phase)) this.phase = state.phase;
    },
    onNativeControl(event) {
      if (!this.isCurrentScene(event)) return;
      const action = event?.detail || {};
      if (action.type === 'back') return this.goBack();
      if (action.type === 'retry') { this.stopScene(); return this.beginAr(); }
      if (!this.controlsReady) return;
      if (action.type === 'color') {
        if (this.colors.some(color => color.skuKey === action.skuKey)) this.skuKey = action.skuKey;
      } else if (['open', 'close', 're-place', 'scale-reset'].includes(action.type)) {
        if (action.type === 'open' || action.type === 'close') this.animationTarget = action.type === 'open' ? 1 : 0;
        this.command(action.type);
      }
    },
    command(type) { this.sceneCommand = { id: this.sceneCommand.id + 1, type }; },
    onColorError(event) {
      if (!this.isCurrentScene(event) || this.colorUnavailable) return;
      this.colorUnavailable = true;
      this.skuKey = '';
      uni.showToast?.({ title: '此模型暂不支持换色，已恢复模型原色', icon: 'none' });
    },
    async onLoadError(event) {
      if (!this.isCurrentScene(event)) return;
      const model = this.model, detail = event?.detail || {};
      this.failure = describeArFailure(detail);
      this.allowed = false;
      if (['AR_UNSUPPORTED', 'WEBGL2_UNSUPPORTED', 'AR_CAMERA_TEXTURE_UNSUPPORTED', 'AR_VERSION_MISMATCH'].includes(detail.code)) {
        this.markUnsupported();
        return;
      }
      this.stopScene();
      this.errorText = detail.code === 'AR_CAMERA_FRAME_TIMEOUT' ? '相机启动超时，请重试' : this.failure.title;
      if (detail.stage === 'asset' && detail.code === 'MODEL_PARSE_FAILED') {
        const pending = Promise.resolve().then(() => invalidateModelResource(model)).catch(() => {});
        this.cacheInvalidation = pending;
        await pending;
        if (this.cacheInvalidation === pending) this.cacheInvalidation = null;
      }
    },
    copyFailure() {
      if (!this.failure) return;
      const fallback = () => uni.showModal?.({ title: '故障详情', content: JSON.stringify(this.failure.details, null, 2), showCancel: false });
      if (typeof uni.setClipboardData !== 'function') { fallback(); return; }
      uni.setClipboardData({ data: JSON.stringify(this.failure.details, null, 2),
        success: () => uni.showToast?.({ title: '故障信息已复制', icon: 'none' }),
        fail: fallback });
    },
    openDiagnostics() {
      const fail = () => uni.showToast?.({ title: '设备自检暂时无法打开', icon: 'none' });
      try { uni.navigateTo({ url: buildModelArDiagnosticUrl(this.productId), fail }); } catch (_) { fail(); }
    },
    saveReturn() {
      if (this.leaving) return;
      this.leaving = true;
      if (this.model) saveArReturn({ productId: this.productId, modelId: this.model.id, skuKey: this.skuKey, openness: this.openness });
      else clearArHandoff();
    },
    goBack() {
      if (this.leaving) return;
      const previousIsDetail = this.previousIsDetail();
      this.saveReturn();
      this.pageActive = false;
      this.stopScene();
      const home = () => uni.switchTab({ url: PAGE_ROUTES.home });
      const fallback = () => {
        const url = buildModelViewerUrl(this.productId, this.skuKey);
        if (this.productId && url) uni.redirectTo({ url, fail: home });
        else home();
      };
      if (previousIsDetail) uni.navigateBack({ delta: 1, fail: fallback });
      else fallback();
    },
  },
};
</script>

<style scoped>
.model-ar { position: fixed; inset: 0; width: 100%; height: 100%; background: #f4f4f5; }
.model-ar__scene { display: block; }
.model-ar__entry { box-sizing: border-box; width: 100%; height: 100%; display: flex; flex-direction: column; }
.model-ar__back { align-self: flex-start; flex-shrink: 0; margin: 12px 16px; padding: 10px 12px; background: transparent; font-size: 14px; line-height: 22px; color: #3f3f46; }
.model-ar__back::after, .model-ar__action::after { border: 0; }
.model-ar__content { flex: 1; min-height: 0; display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 16px; text-align: center; overflow-y: auto; }
.model-ar__content::before, .model-ar__content::after { content: ""; margin: auto; }
.model-ar__content > .model-ar__action, .model-ar__content > .model-ar__copy { flex-shrink: 0; }
.model-ar__title { max-width: 100%; font-size: 20px; line-height: 28px; color: #18181b; overflow-wrap: anywhere; }
.model-ar__error, .model-ar__privacy { max-width: 100%; font-size: 14px; line-height: 22px; color: #71717a; overflow-wrap: anywhere; }
.model-ar__action { max-width: 100%; min-height: 44px; margin: 0; padding: 10px 24px; border-radius: 4px; background: #c9352b; color: #fff; font-size: 16px; line-height: 24px; }
.model-ar__diagnostic { max-width: 100%; color: #71717a; font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.model-ar__copy { min-height: 44px; max-width: 100%; margin: 0; padding: 10px 16px; background: transparent; color: #52525b; font-size: 13px; line-height: 22px; }
.model-ar__copy::after { border: 0; }
</style>
