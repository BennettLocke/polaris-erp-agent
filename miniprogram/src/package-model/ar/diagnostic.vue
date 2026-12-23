<template>
  <view class="ar-diagnostic">
    <!-- #ifdef MP-WEIXIN -->
    <sj-three-scene v-if="probing && pageActive" :key="sceneToken" :data-generation="sceneToken"
      mode="probe" class="ar-diagnostic__scene" :style="sceneStyle" :probe-force="probeForce"
      :width="renderWidth" :height="renderHeight" :display-width="sceneWidth" :display-height="sceneHeight"
      :top-inset="topInset" :bottom-inset="bottomInset" :active="pageActive" :antialias="true" :postprocessing="false"
      @ready="onProbeReady" @state="onProbeState" @loaderror="onProbeError" @control="onProbeControl" />
    <view v-else class="ar-diagnostic__content" :style="contentStyle">
      <view class="ar-diagnostic__header">
        <button class="ar-diagnostic__back" aria-label="返回3D" @tap="goBack">
          <image class="ar-diagnostic__back-icon" src="/static/icons/lucide/model-back-cover.png" />
        </button>
        <text class="ar-diagnostic__heading">AR 设备自检</text>
      </view>
      <view class="ar-diagnostic__body">
        <text class="ar-diagnostic__summary">{{ summary }}</text>
        <view class="ar-diagnostic__rows">
          <view v-for="row in rows" :key="row.label" class="ar-diagnostic__row">
            <text class="ar-diagnostic__label">{{ row.label }}</text>
            <text class="ar-diagnostic__value" selectable>{{ row.value }}</text>
          </view>
        </view>
        <text v-if="errorText" class="ar-diagnostic__error">{{ errorText }}</text>
        <text v-if="failure" class="ar-diagnostic__code" selectable>{{ failure.reference }} · {{ failure.details.phase || failure.details.stage }}</text>
        <text v-if="device && !standardAvailable" class="ar-diagnostic__note">未报告 V2 支持，不等于已确认硬件不支持。</text>
        <view class="ar-diagnostic__actions">
          <button v-if="cameraDenied" class="ar-diagnostic__primary" :disabled="busy" @tap="openCameraSettings">前往相机设置</button>
          <button v-else class="ar-diagnostic__primary" :class="{ 'is-disabled': busy || !standardAvailable }" :disabled="busy || !standardAvailable" @tap="startProbe()">{{ busy && !checkingMotion ? '等待授权' : '标准 V2 测试' }}</button>
          <button v-if="forceAvailable" class="ar-diagnostic__secondary" :disabled="busy" @tap="startProbe(true)">兼容测试（实验）</button>
          <button class="ar-diagnostic__secondary" :disabled="busy" @tap="testMotion">{{ checkingMotion ? '检测中…' : '运动传感器检测（3 秒）' }}</button>
        </view>
        <text class="ar-diagnostic__note">运动检测只统计加速度计和陀螺仪的采样情况，不开相机，不记录轨迹。</text>
        <text v-if="motion" class="ar-diagnostic__note">{{ motionNote }}</text>
        <view class="ar-diagnostic__links">
          <button class="ar-diagnostic__link" :disabled="busy" @tap="refresh">重新检测</button>
          <button class="ar-diagnostic__link" @tap="copyReport">复制检测报告</button>
        </view>
        <text v-if="reportVisible" class="ar-diagnostic__report" selectable>{{ reportText }}</text>
        <text class="ar-diagnostic__note">不加载礼盒。相机画面仅在本机处理，不保存或上传。</text>
        <text v-if="result.cameraDisplayed" class="ar-diagnostic__note">基础测试不代表礼盒实际比例已经通过验收。</text>
      </view>
    </view>
    <!-- #endif -->
    <!-- #ifndef MP-WEIXIN -->
    <view class="ar-diagnostic__body"><text>请在微信小程序中进行设备自检</text></view>
    <!-- #endif -->
  </view>
</template>

<script>
import { inspectArDevice, canRunArProbe, arCapabilityLabel, buildArDiagnosticReport } from '../../utils/model-ar-diagnostic.js';
import { normalizeArId } from '../../utils/model-ar.js';
import { buildModelRenderConfig } from '../../utils/model-render.js';
import { describeArFailure } from '../../utils/model-ar-errors.js';
import { acquireModelScene } from '../../utils/model-resource.js';
import { PAGE_ROUTES, buildModelViewerUrl } from '../../utils/route.js';
import { checkMotionTiming } from './motion-check.js';

export default {
  name: 'ArDeviceDiagnostic',
  data() {
    return { productId: '', device: null, result: {}, failure: null, errorText: '', reportVisible: false,
      busy: false, probing: false, probeForce: false, cameraDenied: false, pageActive: true, disposed: false,
      generation: 0, releaseScene: null, cancelPermission: null, motion: null, checkingMotion: false, stopMotion: null,
      sceneWidth: 1, sceneHeight: 1, renderWidth: 1, renderHeight: 1, topInset: 0, bottomInset: 0 };
  },
  computed: {
    standardAvailable() { return canRunArProbe(this.device, false); },
    forceAvailable() { return canRunArProbe(this.device, true); },
    sceneToken() { return `${this.generation}-probe`; },
    sceneStyle() { return { width: `${this.sceneWidth}px`, height: `${this.sceneHeight}px` }; },
    contentStyle() { return { paddingTop: `${this.topInset}px`, paddingBottom: `${this.bottomInset}px` }; },
    reportText() {
      const report = buildArDiagnosticReport(this.device || {}, this.result, this.failure?.details);
      if (this.motion) report.motion = this.motion;
      return JSON.stringify(report, null, 2);
    },
    motionNote() {
      return Object.values(this.motion).every(s => s.timestamps && s.status === 'received')
        ? '检测到采样时间戳，尚未验证与相机同步。' : '未取得两路连续采样时间戳，无法确认与相机同步。';
    },
    summary() {
      if (this.checkingMotion) return '正在检测运动传感器';
      if (this.busy) return '正在请求相机授权';
      if (this.failure) return '测试未通过，查看下方故障信息';
      if (this.result.planeSeen) return '相机与桌面基础测试通过';
      if (this.result.cameraDisplayed) return '相机已显示，尚未完成桌面识别';
      return '尚未进行相机测试';
    },
    rows() {
      if (!this.device) return [];
      const d = this.device;
      return [
        { label: '设备', value: [d.brand, d.model].filter(Boolean).join(' ') || '未知' },
        { label: '系统', value: d.system || '未知' }, { label: '微信', value: d.version || '未知' },
        { label: '基础库', value: d.SDKVersion || '未知' },
        { label: 'V1 检测', value: arCapabilityLabel(d.v1) }, { label: 'V2 检测', value: arCapabilityLabel(d.v2) },
        { label: '会话接口', value: d.sessionApi ? '可用' : '不可用' },
        { label: '最近测试', value: this.result.phase ? this.result.forced ? '兼容模式（实验）' : '标准 V2' : '未运行' },
        { label: '实际算法', value: this.result.actualVersion === 'v2' ? 'V2' : this.result.actualVersion === 'v1' ? 'V1' : '尚未报告' },
        { label: '相机 / 桌面', value: `${this.result.cameraDisplayed ? '已显示' : '未确认'} / ${this.result.planeSeen ? '已识别' : '未确认'}` },
        ...(this.motion ? ['Accelerometer', 'Gyroscope'].map(name => {
          const data = this.motion[name];
          return { label: name === 'Accelerometer' ? '加速度计' : '陀螺仪',
            value: data.samples ? `${data.hz} Hz · ${data.timestamps ? '有时间戳' : '无连续时间戳'}` : '未取得数据' };
        }) : []),
      ];
    },
  },
  onLoad(query = {}) { this.productId = normalizeArId(query.id); this.refresh(); this.measureScene(); },
  onShow() {
    if (this.disposed) return; this.pageActive = true;
    try { wx.hideShareMenu?.({ menus: ['shareAppMessage', 'shareTimeline'], fail() {} }); } catch (_) {}
  },
  onHide() { this.pageActive = false; this.stopProbe(); },
  onUnload() { this.disposed = true; this.pageActive = false; this.stopProbe(); },
  onResize() { this.stopProbe(); this.measureScene(); },
  methods: {
    refresh() { if (!this.busy && !this.probing) this.device = inspectArDevice(typeof wx !== 'undefined' ? wx : null); },
    measureScene() {
      const info = uni.getWindowInfo ? uni.getWindowInfo() : uni.getSystemInfoSync();
      this.sceneWidth = Math.max(1, Number(info.windowWidth) || 1); this.sceneHeight = Math.max(1, Number(info.windowHeight) || 1);
      const render = buildModelRenderConfig({ width: this.sceneWidth, height: this.sceneHeight, pixelRatio: info.pixelRatio, mode: 'ar' });
      this.renderWidth = render.width; this.renderHeight = render.height;
      this.topInset = Math.max(0, Number(info.statusBarHeight) || 0);
      this.bottomInset = Math.max(0, this.sceneHeight - (Number(info.safeArea?.bottom) || this.sceneHeight));
    },
    current(generation) { return generation === this.generation && this.pageActive && !this.disposed; },
    platformCall(host, method, extra = {}) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (callback, value) => { if (settled) return; settled = true; if (this.cancelPermission === cancel) this.cancelPermission = null; callback(value); };
        const cancel = () => finish(reject, Object.assign(new Error('Test cancelled'), { name: 'AbortError' }));
        this.cancelPermission = cancel;
        try {
          if (typeof host?.[method] !== 'function') throw new Error('Required platform API unavailable');
          host[method]({ ...extra, success: value => finish(resolve, value), fail: value => finish(reject, value) });
        } catch (error) { finish(reject, error); }
      });
    },
    async testMotion() {
      if (this.busy || this.probing || !this.pageActive || this.disposed) return;
      const generation = ++this.generation;
      this.busy = true; this.checkingMotion = true; this.motion = null;
      try {
        if (typeof wx.requirePrivacyAuthorize === 'function') await this.platformCall(wx, 'requirePrivacyAuthorize');
        if (!this.current(generation)) return;
        const test = checkMotionTiming(wx);
        this.stopMotion = test.stop;
        const motion = await test.result;
        if (this.current(generation)) this.motion = motion;
      } catch (_) {
        if (this.current(generation)) uni.showToast?.({ title: '未完成运动检测', icon: 'none' });
      } finally {
        if (this.current(generation)) { this.busy = false; this.checkingMotion = false; this.stopMotion = null; }
      }
    },
    async startProbe(force = false, settings = false) {
      if (this.busy || this.probing || !this.pageActive || this.disposed) return;
      this.refresh(); force = force === true;
      if (!canRunArProbe(this.device, force)) {
        uni.showToast?.({ title: force ? '当前基础库不能进行兼容测试' : '未检测到 V2 支持，可查看检测报告', icon: 'none' }); return;
      }
      const generation = ++this.generation; this.busy = true; this.errorText = ''; this.failure = null;
      let stage = 'confirmation';
      try {
        let auth;
        if (settings) auth = await this.platformCall(wx, 'openSetting');
        else if (force) {
          const answer = await this.platformCall(uni, 'showModal', { title: '兼容测试（实验）', content: '尝试官方 V2 兼容模式，可能无法启动。测试不会加载礼盒，也不代表真实尺寸已验证。', confirmText: '开始测试' });
          if (!this.current(generation) || !answer.confirm) return;
        }
        if (!this.current(generation)) return;
        this.probeForce = force;
        stage = 'privacy';
        if (typeof wx.requirePrivacyAuthorize === 'function') await this.platformCall(wx, 'requirePrivacyAuthorize');
        if (!this.current(generation)) return;
        stage = 'camera';
        auth ||= await this.platformCall(wx, 'getSetting');
        if (!this.current(generation)) return;
        if (auth.authSetting?.['scope.camera'] === false || settings && auth.authSetting?.['scope.camera'] !== true) {
          this.cameraDenied = true; this.errorText = '相机权限未开启'; return;
        }
        if (auth.authSetting?.['scope.camera'] !== true) {
          try { await this.platformCall(wx, 'authorize', { scope: 'scope.camera' }); }
          catch (error) { this.cameraDenied = true; throw error; }
        }
        if (!this.current(generation)) return;
        this.cameraDenied = false; this.result = { phase: 'camera-start', forced: force }; this.reportVisible = false;
        this.measureScene(); await this.$nextTick(); if (!this.current(generation)) return;
        this.releaseScene = acquireModelScene('ar-diagnostic', () => this.stopProbe());
        this.probing = true;
      } catch (error) {
        if (this.current(generation)) this.errorText = stage === 'privacy' ? '隐私授权未完成，未启动相机' : stage === 'camera' ? '相机权限未开启或请求失败' : '测试准备失败，请重试';
      } finally { if (this.current(generation)) this.busy = false; }
    },
    openCameraSettings() { return this.startProbe(this.probeForce, true); },
    stopProbe() {
      ++this.generation; this.cancelPermission?.(); this.cancelPermission = null;
      this.stopMotion?.(); this.stopMotion = null; this.checkingMotion = false;
      this.busy = false; this.probing = false;
      this.result = { ...this.result, currentCamera: false };
      const release = this.releaseScene; this.releaseScene = null; release?.();
    },
    isCurrentProbe(event) { return this.probing && this.pageActive && !this.disposed && event?.currentTarget?.dataset?.generation === this.sceneToken; },
    onProbeState(event) {
      if (!this.isCurrentProbe(event)) return;
      this.result = buildArDiagnosticReport(this.device, { ...event.detail, forced: this.probeForce }).test;
    },
    onProbeReady(event) {
      if (!this.isCurrentProbe(event)) return;
      this.result = buildArDiagnosticReport(this.device, { ...this.result, width: event.detail?.width, height: event.detail?.height, actualVersion: event.detail?.actualVersion }).test;
    },
    onProbeError(event) {
      if (!this.isCurrentProbe(event)) return;
      this.failure = describeArFailure(event.detail); this.errorText = '本次启动或渲染未通过，不能据此断定手机硬件不支持。'; this.stopProbe();
    },
    onProbeControl(event) { if (this.isCurrentProbe(event) && event.detail?.type === 'probe-stop') this.stopProbe(); },
    copyReport() {
      const fallback = () => { this.reportVisible = true; uni.showToast?.({ title: '可长按下方检测报告复制', icon: 'none' }); };
      if (typeof uni.setClipboardData !== 'function') return fallback();
      try { uni.setClipboardData({ data: this.reportText, success: () => uni.showToast?.({ title: '检测报告已复制', icon: 'none' }), fail: fallback }); } catch (_) { fallback(); }
    },
    goBack() {
      this.stopProbe(); this.pageActive = false;
      const home = () => uni.switchTab({ url: PAGE_ROUTES.home });
      const fallback = () => this.productId ? uni.redirectTo({ url: buildModelViewerUrl(this.productId), fail: home }) : home();
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
      if (pages.length > 1 && pages[pages.length - 2].route !== 'package-model/ar/diagnostic') uni.navigateBack({ delta: 1, fail: fallback }); else fallback();
    },
  },
};
</script>

<style scoped>
.ar-diagnostic { min-height: 100vh; background: #f7f8f8; color: #27272a; }
.ar-diagnostic__scene { position: fixed; top: 0; left: 0; display: block; }
.ar-diagnostic__content { box-sizing: border-box; min-height: 100vh; }
.ar-diagnostic__header { display: flex; align-items: center; min-height: 52px; background: #fff; padding-right: 104px; }
.ar-diagnostic__back { display: flex; align-items: center; justify-content: center; width: 48px; height: 48px; padding: 12px; margin: 0; background: transparent; flex-shrink: 0; }
.ar-diagnostic__back-icon { width: 24px; height: 24px; }
.ar-diagnostic__heading { font-size: 17px; line-height: 24px; }
.ar-diagnostic__body { padding: 20px 20px 28px; max-width: 640px; margin: 0 auto; }
.ar-diagnostic__summary { display: block; margin-bottom: 20px; font-size: 17px; line-height: 26px; }
.ar-diagnostic__rows { border-top: 1px solid #e4e4e7; margin-bottom: 18px; }
.ar-diagnostic__row { display: flex; align-items: flex-start; gap: 16px; padding: 10px 0; border-bottom: 1px solid #e4e4e7; font-size: 13px; line-height: 20px; }
.ar-diagnostic__label { width: 74px; flex-shrink: 0; color: #71717a; }
.ar-diagnostic__value { flex: 1; min-width: 0; text-align: right; overflow-wrap: anywhere; }
.ar-diagnostic__actions { display: flex; flex-direction: column; gap: 10px; margin-top: 20px; }
.ar-diagnostic__primary, .ar-diagnostic__secondary { width: 100%; min-height: 46px; margin: 0; border-radius: 6px; font-size: 15px; line-height: 24px; padding: 11px 12px; }
.ar-diagnostic__primary { background: #18181b; color: #fff; }
.ar-diagnostic__secondary { background: #fff; color: #3f3f46; border: 1px solid #d4d4d8; }
.ar-diagnostic__primary.is-disabled { background: #e4e4e7; color: #a1a1aa; }
.ar-diagnostic__links { display: flex; justify-content: space-between; gap: 8px; margin: 8px 0 16px; }
.ar-diagnostic__link { min-height: 44px; background: transparent; margin: 0; padding: 10px 0; font-size: 13px; line-height: 24px; color: #52525b; }
.ar-diagnostic__back::after, .ar-diagnostic__primary::after, .ar-diagnostic__secondary::after, .ar-diagnostic__link::after { border: 0; }
.ar-diagnostic__error { display: block; margin: 12px 0 6px; color: #b42318; font-size: 13px; line-height: 22px; }
.ar-diagnostic__code, .ar-diagnostic__note { display: block; margin-top: 10px; color: #71717a; font-size: 12px; line-height: 20px; overflow-wrap: anywhere; }
.ar-diagnostic__report { display: block; margin-bottom: 16px; padding: 12px; background: #fff; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 11px; line-height: 18px; }
</style>
