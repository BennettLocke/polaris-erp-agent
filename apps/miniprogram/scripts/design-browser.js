import { createApp, h } from 'vue';
import index from '../src/pages/design/index.vue';
import preview from '../src/pages/design/preview.vue';
import { openManagedPreview } from '../src/utils/design-preview-entry.js';
import meta from '../src/package-model/three/room-environment.json';
import profile from '../src/config/model-render-profile.json';

const params = Object.fromEntries(new URLSearchParams(location.search));
const offline = __OFFLINE_PROOF__;
const listing = !offline && !location.pathname.endsWith('/preview');
const page = listing ? index : preview;
const read = async url => {
  const response = await fetch(url);
  if (!response.ok) throw Error('资源读取失败：' + url);
  return response;
};
const bytes = async url => (await read(url)).arrayBuffer();
const models = new Map();
if (offline) {
  // The loopback harness has no share tokens, product lookup or model cache.
  preview.methods.resolveProof = function () {
    if (!('s' in this.params)) this.proof = offline.proof;
  };
  preview.methods.getModelResource = async ({ url }) => {
    models.set(url, await bytes(url));
    return { path: url };
  };
}
window.wx = window.uni = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  hideShareMenu() {},
  getStorageSync: key => JSON.parse(localStorage.getItem(key)),
  setStorageSync: (key, data) => localStorage.setItem(key, JSON.stringify(data)),
  navigateTo: ({ url }) => {
    sessionStorage.setItem('design-preview-entry', url);
    location.assign(url);
  },
  reLaunch: ({ url }) => location.replace(url),
  exitMiniProgram: () => location.replace('about:blank'),
  navigateBack: () => history.back(),
  getMenuButtonBoundingClientRect: () => ({ top:6, height:32 }),
  getWindowInfo: () => ({ pixelRatio: window.devicePixelRatio }),
  showModal: ({ content, success }) => success({ confirm: confirm(content) }),
  showToast: ({ title }) => alert(title),
  createSelectorQuery() {
    return { in() { return this; }, select(sel) { this.sel = sel; return this; }, boundingClientRect() { return this; },
      exec(fn) { fn([document.querySelector(this.sel)?.getBoundingClientRect()]); } };
  },
  downloadFile({ url, success, fail }) {
    const tempFilePath = url.includes('20261216') ? '/models/15' : '/models/16';
    bytes(tempFilePath).then(data => {
      models.set(tempFilePath, data);
      success({ statusCode: 200, tempFilePath });
    }).catch(fail);
  },
  getFileSystemManager: () => ({
    readFile({ filePath, success, fail }) {
      if (offline && filePath.startsWith('proof-plates/')) bytes(offline.prefix + filePath.slice('proof-plates/'.length)).then(data => success({ data })).catch(fail);
      else if (filePath.startsWith('static/proof/')) bytes('/' + filePath).then(data => success({ data })).catch(fail);
      else if (models.has(filePath)) success({ data: models.get(filePath) });
      else fail();
    },
    saveFile({ tempFilePath, success }) { success({ savedFilePath: tempFilePath }); },
    unlink({ success }) { success(); },
  }),
};
// A shared link has its own stack; unrelated browser history is not a miniapp page.
const manager = { route: 'pages/design/index' };
const stack = listing ? [manager] : [{ route: 'pages/design/preview' }];
if (!listing && sessionStorage.getItem('design-preview-entry') === location.pathname + location.search) {
  stack.unshift(manager);
  openManagedPreview({ navigateTo() {} }, params);
}
sessionStorage.removeItem('design-preview-entry');
window.getCurrentPages = () => stack;
document.getElementById('bar').hidden = !listing;
document.getElementById('app').className = listing ? 'orders' : '';
document.head.appendChild(document.createElement('style')).textContent = page.css + (listing ? '' : preview.components.SjModelLoading.css.replace(/\b(\d+)rpx/g, (_, n) => n / 2 + 'px'));
const app = createApp(page);
app.component('sj-three-scene', {
  props: ['src', 'width', 'height', 'displayWidth', 'displayHeight', 'antialias', 'config', 'skuKey', 'active', 'command', 'postprocessing'],
  emits: ['ready','state','loaderror'],
  render() { return h('canvas', { style: { visibility: this.active ? 'visible' : 'hidden' } }); },
  async mounted() {
    const canvas = this.$el, signal = this.signal = { aborted: false };
    const context = canvas.getContext('webgl2', { antialias: this.antialias, preserveDrawingBuffer: true });
    const notify = (name, detail) => this.$emit(name, { currentTarget: canvas, detail });
    try {
      const [{ createBoxScene }, { decodeEnvironment }, environment, lighting] = await Promise.all([
        import('../src/package-model/three/box-scene.js'),
        import('../src/package-model/three/environment.js'),
        bytes(offline?.environment ?? '/environment'),
        offline ? read(offline.profile).then(r => r.json()) : profile,
      ]);
      if (signal.aborted) return;
      const scene = await createBoxScene({ ...this.$props, api: window.wx, canvas, context, profile: lighting, signal, openness: 0,
        buffer: models.get(this.src).slice(0), environmentData: decodeEnvironment(environment, offline?.meta ?? meta),
        onState: state => notify('state', state) });
      if (signal.aborted) return scene.dispose();
      window.scene = this.runtime = scene;
      notify('ready');
      let previous = 0;
      const tick = time => {
        if (signal.aborted) return;
        if (this.active && time-previous >= 30) { scene.render(time); previous = time; }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch (error) { console.error(error, error.cause); notify('loaderror', error); }
  },
  beforeUnmount() { this.signal.aborted = true; this.runtime?.dispose(); },
  watch: {
    command(val) { this.runtime?.command(val); },
    width() { this.runtime?.resize(this.$props); },
    height() { this.runtime?.resize(this.$props); },
    active(val) { this.runtime?.setActive(val); },
  },
});
const vm = app.mount('#app');
page.onLoad.call(vm, { demo:'1', ...params });
page.onShow.call(vm);
page.onReady?.call(vm);
window.onresize = () => page.onResize?.call(vm);
let drag = false;
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('.paper') || event.pointerType !== 'mouse') return;
  drag = true;
  vm.start({ touches: [event] });
});
document.addEventListener('pointermove', event => { if (drag) vm.move({ touches: [event] }); });
document.addEventListener('pointerup', () => { if (drag) vm.end(); drag = false; });
document.addEventListener('wheel', event => {
  if (event.target.closest('.paper')) vm.zoom(-Math.sign(event.deltaY) * .25);
});
window.addEventListener('pageshow', e => { if (e.persisted) page.onShow.call(vm); });
document.addEventListener('click', event => {
  const target = event.target.closest('[open-type="share"]');
  if (target) location.replace(page.onShareAppMessage.call(vm, { target }).path);
}, true);
