module.exports = function definition(engine) {
  return {
    properties: {
      src: { type: String, value: '' }, width: { type: Number, value: 1 }, height: { type: Number, value: 1 },
      displayWidth: { type: Number, value: 1 }, displayHeight: { type: Number, value: 1 },
      renderProfile: { type: Object, value: null },
      antialias: { type: Boolean, value: true }, config: { type: Object, value: {} }, skuKey: { type: String, value: '' },
      colors: { type: Array, value: [] }, controlsVisible: { type: Boolean, value: false },
      openAction: { type: String, value: 'open' },
      postprocessing: { type: Boolean, value: true },
      mode: { type: String, value: 'viewer' }, active: { type: Boolean, value: true },
      probeForce: { type: Boolean, value: false },
      forceV2: { type: Boolean, value: false },
      arAvailable: { type: Boolean, value: false }, arConfig: { type: Object, value: null },
      title: { type: String, value: '' }, topInset: { type: Number, value: 0 }, bottomInset: { type: Number, value: 0 },
      sceneHidden: { type: Boolean, value: false },
      viewState: { type: Object, value: {} }, openness: { type: Number, value: -1 }, command: { type: Object, value: {} },
    },
    data: { runtimeInfo: null, arState: { calibrated: false }, arStatus: '缓慢移动手机，识别桌面', arScaleLabel: '尺寸暂不可用', probeStatus: '正在启动相机' },
    observers: {
      'src,mode,antialias,postprocessing': function () { if (this._attached) this.startScene(); },
      active: function (active) { this._controller?.setActive(!this.properties.sceneHidden && this._captureId === undefined && active); },
      sceneHidden: function (hidden) { this._controller?.setActive(!hidden && this._captureId === undefined && this.properties.active); },
      skuKey: function (key) { this._controller?.setSku(key); },
      openness: function (value) { if (value >= 0) this._controller?.setOpenness(value); },
      command: function (command) {
        if (command?.id !== undefined && command.id !== this._commandId) {
          this._commandId = command.id;
          if (command.type === 'capture') this.capturePoster(command);
          else if (command.type === 'cancel-capture') {
            if (this._captureId === command.requestId) {
              this._captureId = undefined;
              this._controller?.setActive(!this.properties.sceneHidden && this.properties.active);
            }
          }
          else this._controller?.command(command);
        }
      },
      'width,height,displayWidth,displayHeight': function () {
        if (this._controller) this._controller.resize({ width: this.properties.width, height: this.properties.height, displayWidth: this.properties.displayWidth, displayHeight: this.properties.displayHeight });
      },
    },
    lifetimes: {
      ready() { this._attached = true; this._generation = 0; this.startScene(); },
      detached() { this._attached = false; ++this._generation; this._captureId = undefined; this._canvas = null; this._controller?.dispose(); this._controller = null; },
    },
    pageLifetimes: {
      hide() { this._controller?.setActive(false); },
      show() { this._controller?.setActive(!this.properties.sceneHidden && this._captureId === undefined && this.properties.active); },
    },
    methods: {
      onControlTap(event) {
        if (!this._attached || this.properties.sceneHidden) return;
        const type = event?.currentTarget?.dataset?.action;
        if (this.properties.mode === 'probe' && type === 'probe-stop') {
          const state = this._controller?.state;
          if (state) this.triggerEvent('state', state);
          this._controller?.dispose();
          this.triggerEvent('control', { type }); return;
        }
        if (this.properties.mode === 'ar' && type === 'back') {
          this.cancelArTouches();
          const state = this._controller?.state;
          if (state) this.triggerEvent('state', state);
          this.triggerEvent('control', { type }); return;
        }
        if (!this.data.runtimeInfo || !this.properties.controlsVisible) return;
        const actions = this.properties.mode === 'ar' ? ['open', 'close', 're-place', 'scale-reset', 'retry'] : ['open', 'close', 'reset', 'collapse', ...(this.properties.arAvailable ? ['ar'] : [])];
        if (typeof type !== 'string' || !actions.includes(type)) return;
        if ((type === 'open' || type === 'close') && !this.data.runtimeInfo.hasAnimation) return;
        this.cancelArTouches();
        this.triggerEvent('control', { type });
      },
      onColorTap(event) {
        if (!this._attached || this.properties.sceneHidden || !this.data.runtimeInfo || !this.properties.controlsVisible) return;
        const skuKey = event?.currentTarget?.dataset?.sku;
        if (typeof skuKey !== 'string' || !skuKey || !Array.isArray(this.properties.colors)
          || !this.properties.colors.some(color => color?.skuKey === skuKey)) return;
        this.cancelArTouches();
        this.triggerEvent('control', { type: 'color', skuKey });
      },
      startScene() {
        const generation = ++this._generation;
        this._arTouches = new Set();
        this.setData({ runtimeInfo: null, arState: { calibrated: false }, arStatus: '缓慢移动手机，识别桌面', arScaleLabel: '尺寸暂不可用', probeStatus: '正在启动相机' });
        this._captureId = undefined; this._canvas = null;
        this._controller?.dispose(); this._controller = null;
        if (!this._attached || !this.properties.src && this.properties.mode !== 'probe') return;
        this.createSelectorQuery().select('#surface').fields({ node: true, size: true }).exec(([entry]) => {
          if (!this._attached || generation !== this._generation) return;
          if (!entry?.node) { this.triggerEvent('loaderror', { stage: 'capability', code: 'WEBGL2_UNSUPPORTED', message: 'No native WebGL2 canvas' }); return; }
          const current = () => this._attached && generation === this._generation;
          this._commandId = this.properties.command?.id;
          this._canvas = entry.node;
          const create = this.properties.mode === 'probe' ? engine.createARProbe : this.properties.mode === 'ar' ? engine.createARScene : engine.createScene;
          this._controller = create({ ...this.properties, active: !this.properties.sceneHidden && this.properties.active, mode: ['ar', 'probe'].includes(this.properties.mode) ? this.properties.mode : 'viewer', canvas: entry.node, api: wx,
            onReady: detail => {
              if (!current()) return;
              this.setData({ runtimeInfo: detail });
              this.triggerEvent('ready', detail);
            },
            onQualityChange: detail => {
              if (!current() || !this.data.runtimeInfo) return;
              this.setData({ runtimeInfo: { ...this.data.runtimeInfo, ...detail } });
            },
            onLoadError: detail => { if (current()) this.triggerEvent('loaderror', detail); },
            onColorError: detail => { if (current()) this.triggerEvent('colorerror', detail); },
            onState: detail => {
              if (!current()) return;
              if (this.properties.mode === 'probe') {
                const labels = { 'camera-start': '正在启动相机', 'camera-frame': '等待实时相机画面',
                  'camera-ready': '缓慢左右移动手机，识别桌面', 'plane-found': '已识别桌面，基础测试通过',
                  stale: '画面或定位暂时中断，请继续扫描', 'scan-timeout': '暂未识别桌面，可换位置重试' };
                this.setData({ probeStatus: labels[detail.phase] || '正在检测' });
              }
              if (this.properties.mode === 'ar') {
                const labels = { scanning: '缓慢移动手机，识别桌面', 'ready-to-place': '点击定位环摆放礼盒', placed: '',
                  lost: '定位暂时丢失，请继续扫描或重新摆放', 'scan-timeout': '暂未识别到桌面，请换个位置重试' };
                const dimensions = detail.dimensionsMm;
                const validSize = detail.metric === true && Number.isFinite(detail.scale) && detail.scale > 0
                  && Array.isArray(dimensions) && dimensions.length === 3
                  && dimensions.every(value => Number.isFinite(value) && value > 0 && Number.isFinite(value * detail.scale));
                const percent = Math.round(detail.scale * 100);
                const baseLabel = detail.scaleSource === 'calibration' && detail.calibrated ? '已校准尺寸' : '模型原尺寸';
                const compatible = detail.compatible === true;
                this.setData({ arState: detail, arStatus: labels[detail.phase] || '',
                  arScaleLabel: compatible ? (validSize ? `兼容模式 · ${percent}% · 比例仅供参考` : '兼容模式 · 正在确认桌面')
                    : validSize ? `${percent}% · ${Math.abs(detail.scale - 1) < 1e-6 ? baseLabel : '已缩放'}` : '尺寸暂不可用' });
              }
              this.triggerEvent('state', detail);
            },
          });
        });
      },
      capturePoster(command) {
        const requestId = command.id, generation = this._generation;
        const canvas = this._canvas, controller = this._controller;
        const { width, height } = this.properties;
        this._captureId = requestId;
        let settled = false;
        const current = () => this._attached && generation === this._generation && this._captureId === requestId
          && canvas === this._canvas && controller === this._controller;
        const finish = (event, detail) => {
          if (settled) return false;
          settled = true;
          if (!current()) return false;
          controller?.setActive(!this.properties.sceneHidden && this.properties.active);
          if (!current()) return false;
          this._captureId = undefined;
          this.triggerEvent(event, { requestId, ...detail });
          return true;
        };
        // Only undelivered files created by this capture belong to the native component.
        const unlink = path => {
          if (path) { try { wx.getFileSystemManager?.()?.unlink?.({ filePath: path, fail() {} }); } catch (_) {} }
        };
        const fail = error => finish('postererror', { code: 'MODEL_POSTER_FAILED', message: String(error?.errMsg || error?.message || error || 'Native model poster capture failed') });
        try {
          controller?.setActive(false);
          if (!current()) return;
          if (!canvas || !controller) throw new Error('Native model canvas is not ready');
          const state = controller.state;
          if (!state) throw new Error('Native model frame is not ready');
          const snapshot = { ...state };
          wx.canvasToTempFilePath({ canvas, width, height, destWidth: width, destHeight: height, fileType: 'png',
            success: result => {
              if (settled) return;
              const path = result?.tempFilePath;
              if (!current()) {
                settled = true;
                unlink(path);
                return;
              }
              if (!path) { fail(new Error('Native model poster capture returned no file')); return; }
              if (!finish('poster', { path, width, height, state: snapshot })) unlink(path);
            },
            fail,
          });
        } catch (error) { fail(error); }
      },
      onTouch(event) {
        if (event?.type === 'touchstart') this.triggerEvent('interaction', {});
        if (this.properties.mode === 'ar') {
          const known = this._arTouches || (this._arTouches = new Set());
          if (event.type === 'touchcancel') { this.cancelArTouches(); return; }
          const changed = Array.from(event.changedTouches || []);
          if (event.type === 'touchstart') for (const touch of changed) if (touch.identifier !== undefined) known.add(touch.identifier);
          const ownChanges = changed.filter(touch => known.has(touch.identifier));
          if (event.type === 'touchend') for (const touch of ownChanges) known.delete(touch.identifier);
          const touches = Array.from(event.touches || []).filter(touch => known.has(touch.identifier));
          if (!ownChanges.length && !touches.length) return;
          this._controller?.touch({ ...event, touches, changedTouches: ownChanges });
          return;
        }
        this._controller?.touch(event);
      },
      cancelArTouches() {
        if (this.properties.mode !== 'ar' || !this._arTouches?.size) return;
        this._arTouches.clear();
        this._controller?.touch({ type: 'touchcancel', touches: [], changedTouches: [] });
      },
      onCanvasError(event) { this.triggerEvent('loaderror', { stage: 'capability', code: 'WEBGL2_UNSUPPORTED', message: event?.detail?.errMsg || 'Native WebGL2 unavailable' }); },
      onOverlayTouch() {},
    },
  };
};
