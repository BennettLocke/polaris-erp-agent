import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { parse } from '@vue/compiler-dom';
import postcss from 'postcss';
import { nextTick, reactive, watch } from 'vue';

const gallerySource = readFileSync(new URL('../src/components/SjProductGallery.vue', import.meta.url), 'utf8');
const modelRenderProfile = JSON.parse(readFileSync(new URL('../src/config/model-render-profile.json', import.meta.url), 'utf8'));
const template = parse(gallerySource.match(/<template>([\s\S]*?)<\/template>/)[1]);
const plain = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

// Run the real Options API script, replacing only the platform preview boundary.
function loadGallery(props = {}, reactiveWatchers = false) {
  const events = [];
  const previews = [];
  let now = 0;
  let timerId = 0;
  const timers = new Map();
  const callbacks = [];
  const context = {
    modelRenderProfile,
    uni: { previewImage: (value) => previews.push(plain(value)) },
    setTimeout(callback, delay) {
      callbacks.push(callback);
      timers.set(++timerId, { callback, at: now + delay });
      return timerId;
    },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(gallerySource.match(/<script>([\s\S]*?)<\/script>/)[1]
    .replace(/^import .*;\s*$/gm, '')
    .replace('export default', 'globalThis.options ='), context);
  const options = context.options;
  let instance = { $emit: (name, payload) => events.push({ name, ...plain(payload) }) };
  for (const [key, prop] of Object.entries(options.props)) {
    instance[key] = typeof prop.default === 'function' ? prop.default() : prop.default;
  }
  Object.assign(instance, props);
  Object.assign(instance, options.data.call(instance));
  if (reactiveWatchers) instance = reactive(instance);
  for (const [key, method] of Object.entries(options.methods)) instance[key] = method.bind(instance);
  for (const [key, getter] of Object.entries(options.computed)) {
    Object.defineProperty(instance, key, { get: () => getter.call(instance) });
  }
  const stopWatchers = reactiveWatchers ? Object.entries(options.watch).map(([key, watcher]) =>
    watch(() => instance[key], (watcher.handler || watcher).bind(instance))) : [];
  function setProp(key, value) {
    const previous = instance[key];
    const previousMedia = instance.mediaState;
    instance[key] = value;
    const watcher = options.watch[key];
    if (watcher) (watcher.handler || watcher).call(instance, value, previous);
    if (['images', 'active', 'hasModel'].includes(key) && options.watch.mediaState) {
      const mediaWatcher = options.watch.mediaState;
      (mediaWatcher.handler || mediaWatcher).call(instance, instance.mediaState, previousMedia);
    }
  }
  function advance(ms) {
    now += ms;
    for (const [id, timer] of timers) {
      if (timer.at <= now) {
        timers.delete(id);
        timer.callback();
      }
    }
  }
  return {
    instance, options, events, previews, setProp, advance, callbacks, timers,
    mount: () => options.mounted?.call(instance),
    unmount: () => options.beforeUnmount?.call(instance),
    setProps: async values => { Object.assign(instance, values); await nextTick(); },
    stop: () => stopWatchers.forEach(stop => stop()),
  };
}

function nodes(node = template) {
  return [node, ...(node.children || []).flatMap((child) => nodes(child))];
}
function attribute(node, name) {
  return node.props?.find((prop) => prop.type === 6 && prop.name === name)?.value?.content;
}
function directive(node, name, argument) {
  return node.props?.find((prop) => prop.type === 7 && prop.name === name
    && (argument === undefined || prop.arg?.content === argument))?.exp?.content;
}
function byClass(name) {
  return nodes().find((node) => attribute(node, 'class')?.split(' ').includes(name));
}
function condition(node, instance) {
  assert.ok(node, 'expected template node');
  const expression = directive(node, 'if');
  return expression ? Boolean(vm.runInNewContext(expression, instance)) : true;
}
function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return gallerySource.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`))?.[1] || '';
}

// Simulate native start-edge alignment using the actual base tile width and spacing.
// IDs/order/binding come from the template; this is not browser or device visual QA.
function simulateThumbScroll(instance, previousScrollLeft = 0) {
  const ids = byClass('sj-product-gallery__thumb-track').children.flatMap(node => {
    if (!node.tag || !condition(node, instance)) return [];
    if (directive(node, 'for')) {
      assert.equal(directive(node, 'for'), '(item, index) in imageItems');
      return instance.imageItems.map((item, index) => vm.runInNewContext(
        directive(node, 'bind', 'id'), { ...instance, item, index }));
    }
    return [attribute(node, 'id')];
  });
  const anchor = vm.runInNewContext(
    directive(byClass('sj-product-gallery__thumbs'), 'bind', 'scroll-into-view'), instance);
  const targetIndex = ids.indexOf(anchor);
  if (anchor) assert.notEqual(targetIndex, -1, 'scroll anchor must identify a rendered photo');
  const size = Number(rule('.sj-product-gallery__thumb').match(/width:\s*calc\((\d+)px/)[1]);
  const gap = Number(rule('.sj-product-gallery__thumb').match(/margin-right:\s*calc\((\d+)px/)[1]);
  const stride = size + gap;
  const viewport = 320 - 24 - (instance.hasModel ? size + 12 : 0);
  const scrollLeft = anchor
    ? Math.min(targetIndex * stride, Math.max(0, ids.length * stride - gap - viewport))
    : previousScrollLeft;
  return {
    ids, scrollLeft, viewport,
    bounds(id) {
      const index = ids.indexOf(id);
      assert.notEqual(index, -1);
      return { left: index * stride - scrollLeft, right: index * stride + size - scrollLeft };
    },
  };
}

describe('product gallery component', () => {
  it('rounds only the top photo corners and insets the larger thumbnail strip on all sides', () => {
    const radius = 'calc(var(--sj-product-gallery-radius, 14px) * var(--sj-product-gallery-scale, 1))';
    const css = postcss.parse(gallerySource.match(/<style[^>]*>([\s\S]*?)<\/style>/)[1]);
    const values = selector => { const out = {}; css.walkRules(r => { if(r.selector===selector)r.walkDecls(d=>{out[d.prop]=d.value;}); });return out; };
    assert.equal(values('.sj-product-gallery__frame')['border-radius'], `${radius} ${radius} 0 0`);
    assert.equal(values('.sj-product-gallery').gap, '0');
    assert.equal(values('.sj-product-gallery__thumb-row').padding, '12px');
    assert.equal(values('.sj-product-gallery__thumbs').padding, '0');
    assert.equal(values('.sj-product-gallery__thumbs').height, 'calc(56px * var(--sj-product-gallery-scale, 1))');
    for (const suffix of ['thumb','model-button']) {
      assert.equal(values('.sj-product-gallery__'+suffix).width, 'calc(56px * var(--sj-product-gallery-scale, 1))');
      assert.equal(values('.sj-product-gallery__'+suffix).height, 'calc(56px * var(--sj-product-gallery-scale, 1))');
    }
    assert.equal(values('.sj-product-gallery__model-icon').width, 'calc(22px * var(--sj-product-gallery-scale, 1))');
    assert.equal(values('.sj-product-gallery__model-button')['font-size'], 'calc(12px * var(--sj-product-gallery-scale, 1))');
  });
  it('names the model thumbnail clearly without wrapping its label', () => {
    const button = byClass('sj-product-gallery__model-button');
    assert.equal(attribute(button, 'aria-label'), '3D模型');
    assert.equal(button.children.find(node => node.tag === 'text').children[0].content, '3D模型');
    assert.match(rule('.sj-product-gallery__model-button'), /white-space:\s*nowrap/);
  });

  it('shows the right-swipe model hint only on the first photo of model products', () => {
    const hint = byClass('sj-product-gallery__model-hint');
    for (const [hasModel, images, active, expected] of [
      [true, ['a.jpg', 'b.jpg'], 1, true], [true, ['a.jpg', 'b.jpg'], 2, false],
      [true, ['a.jpg'], 0, false], [true, [], 0, false], [false, ['a.jpg'], 0, false],
    ]) {
      const { instance } = loadGallery({ hasModel, images, active });
      assert.equal(condition(hint, instance), expected);
    }
    assert.equal(attribute(hint, 'aria-hidden'), 'true');
    assert.equal(hint.children.find(node => node.tag === 'text').children[0].content, '右滑查看模型');
    const arrows = hint.children.filter(node => node.tag === 'image');
    assert.equal(arrows.length, 2);
    for (const arrow of arrows) {
      assert.equal(attribute(arrow, 'src'), '/static/icons/lucide/model-circle-arrow-right.svg');
    }
    assert.match(rule('.sj-product-gallery__model-hint'), /pointer-events:\s*none/);
    const style = rule('.sj-product-gallery__model-hint');
    assert.match(style, /top:\s*50%/);
    assert.match(style, /transform:\s*translateY\(-50%\)/);
    assert.match(style, /left:\s*20px/);
    assert.match(style, /width:\s*24px/);
    assert.match(style, /background:\s*transparent/);
    assert.match(style, /color:\s*#fff/);
    assert.match(style, /opacity:\s*\.65/);
    assert.doesNotMatch(style, /gradient|border:|box-shadow:/);
    assert.doesNotMatch(gallerySource, /model-swipe-right\.svg/);
    const icon = readFileSync(new URL('../src/static/icons/lucide/model-circle-arrow-right.svg', import.meta.url), 'utf8');
    assert.match(icon, /stroke="#fff"/);
    assert.match(icon, /<circle cx="12" cy="12" r="10"/);
    assert.match(icon, /m12 16 4-4-4-4/);
  });

  it('uses a swiper for the main image area so dragging changes the active image', () => {
    assert.match(gallerySource, /<swiper\b/);
    assert.match(gallerySource, /:current="activeIndex"/);
    assert.match(gallerySource, /@change="handleSwiperChange"/);
    assert.match(gallerySource, /handleSwiperChange\(/);
  });

  it('previews the active main image with the full gallery image list when tapped', () => {
    assert.match(gallerySource, /@tap="previewImage\(index\)"/);
    assert.match(gallerySource, /previewImage\(index = this\.activeImageIndex\)/);
    assert.match(gallerySource, /uni\.previewImage\(\{\s*urls,\s*current/);
    assert.match(gallerySource, /const current = urls\[safeIndex\]/);
    assert.match(gallerySource, /const urls = this\.imageItems/);
  });

  it('does not stretch a color swatch while the main image is active', () => {
    const { instance } = loadGallery({ images: ['cover.jpg', 'red.jpg'], colors: ['red'] });
    assert.equal(instance.activeSwatchIndex, -1);
    instance.selectImage(1);
    assert.equal(instance.activeSwatchIndex, 0);
  });

  it('keeps all carousel images mounted while loading them through a queue', () => {
    assert.match(gallerySource, /queuedImageSources\(/);
    assert.match(gallerySource, /loadedImageIndexes/);
    assert.match(gallerySource, /queueNextImage\(/);
    assert.match(gallerySource, /@load="handleImageLoad\(index, \$event\)"/);
    assert.match(gallerySource, /:src="queuedImageSources\[index\]"/);
  });

  it('keeps every detail gallery color visible instead of replacing extras with a gradient', () => {
    assert.doesNotMatch(gallerySource, /MORE_SWATCH_GRADIENT/);
    assert.doesNotMatch(gallerySource, /buildVisibleSwatches\(/);
    assert.doesNotMatch(gallerySource, /isMore:\s*true/);
    assert.match(gallerySource, /return this\.colors\s*\.map\(normalizeSwatch\)\s*\.filter\(Boolean\);/);
  });
});

describe('product gallery model slide', () => {
  it('animates photo thumbnail following without putting the fixed model entry into the scroller', () => {
    const scroller=byClass('sj-product-gallery__thumbs');
    assert.equal(directive(scroller,'bind','scroll-with-animation'),'true');
    assert.equal(directive(scroller,'bind','scroll-into-view'),'selectedThumbId');
    assert.ok(!nodes(scroller).includes(byClass('sj-product-gallery__model-button')));
  });
  it('defaults to a photo-only gallery with no explicit model height', () => {
    const { instance, options } = loadGallery({ images: ['a.jpg'] });
    assert.equal(options.props.hasModel?.type.name, 'Boolean');
    assert.equal(options.props.modelHeight?.type.name, 'Number');
    assert.equal(instance.hasModel, false);
    assert.equal(instance.modelHeight, 0);
    assert.equal(instance.isModelActive, false);
    assert.deepEqual(plain(instance.imageItems), ['a.jpg']);
  });

  it('declares controlled expansion and poster props and both new events', () => {
    const { instance, options } = loadGallery();
    assert.equal(options.props.modelExpanded?.type.name, 'Boolean');
    assert.equal(options.props.modelExpanded?.default, false);
    assert.equal(options.props.modelPoster?.type.name, 'String');
    assert.equal(options.props.modelPoster?.default, '');
    assert.equal(instance.modelExpanded, false);
    assert.equal(instance.modelPoster, '');
    for (const event of ['change', 'settled', 'expand-model', 'poster-ready']) {
      assert.ok(options.emits.includes(event), event);
    }
  });

  it('expands on a user swipe onto the model and on explicit entry clicks, always after media selection', () => {
    const { instance, mount, events, setProp } = loadGallery({ images: ['a.jpg', 'b.jpg'], hasModel: true, active: 1 });
    mount();
    instance.handleSwiperChange({ detail: { current: 0, source: 'touch' } });
    setProp('active', 2);
    assert.equal(events.filter(event => event.name === 'expand-model').length, 1);
    instance.selectModel();
    assert.deepEqual(events.slice(-2), [
      { name: 'change', index: 0, imageIndex: -1, image: '', type: 'model' },
      { name: 'expand-model' },
    ]);
    assert.equal(instance.modelExpanded, false);
    assert.equal(typeof instance.expandModel, 'function');
    instance.expandModel();
    assert.equal(events.at(-1).name, 'expand-model');
    assert.equal(events.filter(event => event.name === 'expand-model').length, 3);
    instance.selectImage(0);
    instance.expandModel();
    assert.equal(events.filter(event => event.name === 'expand-model').length, 3);
    setProp('hasModel', false);
    instance.selectModel();
    instance.expandModel();
    assert.equal(events.filter(event => event.name === 'expand-model').length, 3);
  });

  it('requests expanded swipe entry but leaves a manually collapsed model square until another actual entry', () => {
    const { instance, setProp, events } = loadGallery({ images: ['a.jpg', 'b.jpg'], hasModel: true, active: 1, modelHeight: 500 });
    instance.handleSwiperChange({ detail: { current: 0, source: 'touch' } });
    assert.equal(instance.isModelActive, true);
    assert.deepEqual(plain(instance.frameStyle), {});
    instance.handleSwiperChange({ detail: { current: 2, source: 'touch' } });
    assert.equal(instance.activeImage, 'b.jpg');
    instance.handleSwiperChange({ detail: { current: 0, source: 'touch' } });
    setProp('modelExpanded', true);
    instance.handleSwiperChange({ detail: { current: 1, source: 'touch' } });
    assert.equal(instance.activeIndex, 0);
    setProp('modelExpanded', false);
    instance.handleSwiperChange({ detail: { current: 1, source: 'touch' } });
    assert.equal(instance.activeImage, 'a.jpg');
    assert.equal(events.filter(event => event.name === 'expand-model').length, 2);
    instance.handleSwiperChange({ detail: { current: 0, source: '' } });
    assert.equal(events.filter(event => event.name === 'expand-model').length, 2, 'programmatic echoes never expand');
  });

  it('renders a compact poster and two downward circle icons on a centered bottom expand entry', () => {
    const slide = byClass('sj-product-gallery__swiper').children.find(node => node.tag === 'swiper-item');
    const surface = byClass('sj-product-gallery__model-entry');
    const poster = byClass('sj-product-gallery__model-poster');
    const button = byClass('sj-product-gallery__expand-button');
    assert.ok(nodes(slide).includes(surface));
    assert.equal(directive(surface, 'bind', 'style'), 'modelBackgroundStyle');
    assert.equal(loadGallery().instance.modelBackgroundStyle.backgroundColor, modelRenderProfile.settings.background);
    assert.ok(nodes(surface).includes(poster));
    assert.ok(byClass('sj-product-gallery__frame').children.includes(button));
    assert.equal(directive(surface, 'on', 'tap'), 'expandModel');
    assert.equal(directive(button, 'on', 'tap'), 'expandModel');
    const tap = button.props.find(prop => prop.type === 7 && prop.name === 'on' && prop.arg?.content === 'tap');
    assert.ok(tap.modifiers.some(modifier => (modifier.content || modifier) === 'stop'), 'button tap must emit once');
    assert.equal(condition(button, loadGallery({ hasModel: true }).instance), true);
    assert.equal(condition(button, loadGallery({ hasModel: true, modelExpanded: true }).instance), false);
    assert.equal(condition(button, loadGallery({ hasModel: true, images: ['a.jpg'], active: 1 }).instance), false);
    assert.equal(condition(button, loadGallery().instance), false);
    assert.equal(attribute(poster, 'mode'), 'aspectFit');
    assert.equal(directive(poster, 'bind', 'src'), 'modelPoster');
    assert.equal(directive(poster, 'bind', 'key'), 'modelPoster');
    assert.equal(directive(poster, 'bind', 'data-poster-source'), 'modelPoster');
    assert.equal(directive(poster, 'on', 'load'), 'handlePosterLoad');
    assert.equal(directive(poster, 'on', 'error'), 'handlePosterError');
    assert.equal(condition(poster, loadGallery().instance), false);
    assert.equal(condition(poster, loadGallery({ modelPoster: 'poster.png' }).instance), true);
    assert.equal(nodes(button).find(node => node.tag === 'text').children[0].content, '展开模型');
    const arrows = nodes(button).filter(node => node.tag === 'image');
    assert.equal(arrows.length, 2);
    for (const arrow of arrows) assert.equal(attribute(arrow, 'src'), '/static/icons/lucide/model-circle-arrow-down.svg');
    const style = rule('.sj-product-gallery__expand-button');
    assert.match(style, /bottom:/);
    assert.match(style, /left:\s*50%/);
    assert.match(style, /transform:\s*translateX\(-50%\)/);
    assert.match(style, /z-index:\s*2/);
    assert.ok(nodes(slide).some(node => attribute(node, 'class') === 'sj-product-gallery__placeholder'));
  });

  it('keeps the canvas visible until the current poster decodes and interactive only when expanded', () => {
    const { instance, setProp } = loadGallery({ images: ['a.jpg'], hasModel: true });
    const overlay = byClass('sj-product-gallery__model-overlay');
    const classes = () => plain(vm.runInNewContext(`(${directive(overlay, 'bind', 'class')})`, instance));
    const active = 'sj-product-gallery__model-overlay--active';
    const interactive = 'sj-product-gallery__model-overlay--interactive';
    assert.equal(Boolean(classes()[active]), true);
    assert.equal(Boolean(classes()[interactive]), false);
    setProp('modelPoster', 'poster.png');
    assert.equal(Boolean(classes()[active]), true, 'a path is not proof that the bitmap decoded');
    assert.equal(typeof instance.handlePosterLoad, 'function');
    instance.handlePosterLoad({ currentTarget: { dataset: { posterSource: 'poster.png' } } });
    assert.equal(Boolean(classes()[active]), false);
    assert.equal(Boolean(classes()[interactive]), false);
    setProp('modelExpanded', true);
    assert.equal(Boolean(classes()[active]), true);
    assert.equal(Boolean(classes()[interactive]), true);
    instance.selectImage(0);
    assert.equal(Boolean(classes()[active]), false);
    assert.equal(Boolean(classes()[interactive]), false);
    setProp('modelExpanded', false);
    setProp('modelPoster', 'replacement.png');
    instance.selectModel();
    assert.equal(Boolean(classes()[active]), true);
    assert.equal(Boolean(classes()[interactive]), false);
    setProp('modelPoster', '');
    assert.equal(Boolean(classes()[active]), true);
  });

  it('acknowledges only current poster loads, preserves same-path readiness and excludes posters from photo queues and zoom', () => {
    const { instance, setProp, events, previews } = loadGallery({ images: ['a.jpg', 'b.jpg'], hasModel: true, modelPoster: 'old.png' });
    assert.equal(instance.loadedPosterPath, '');
    const load = path => instance.handlePosterLoad({ currentTarget: { dataset: { posterSource: path } } });
    setProp('modelPoster', 'new.png');
    load('old.png');
    instance.handlePosterLoad({ detail: {} });
    assert.equal(instance.loadedPosterPath, '');
    assert.equal(events.filter(event => event.name === 'poster-ready').length, 0);
    load('new.png');
    assert.equal(instance.loadedPosterPath, 'new.png');
    assert.deepEqual(events.filter(event => event.name === 'poster-ready'), [{ name: 'poster-ready', path: 'new.png' }]);
    setProp('modelPoster', 'new.png');
    assert.equal(instance.loadedPosterPath, 'new.png');
    load('new.png');
    assert.equal(events.filter(event => event.name === 'poster-ready').length, 1);
    assert.deepEqual(plain(instance.imageItems), ['a.jpg', 'b.jpg']);
    assert.deepEqual(plain(instance.queuedImageSources), ['a.jpg', '']);
    instance.previewImage();
    assert.deepEqual(previews, []);
    instance.selectImage(1);
    instance.previewImage();
    assert.deepEqual(previews, [{ urls: ['a.jpg', 'b.jpg'], current: 'b.jpg' }]);
    setProp('modelPoster', '');
    load('new.png');
    load('');
    assert.equal(instance.loadedPosterPath, '');
    assert.equal(events.filter(event => event.name === 'poster-ready').length, 1);
    setProp('modelPoster', 'old.png');
    load('old.png');
    assert.deepEqual(events.filter(event => event.name === 'poster-ready').at(-1), { name: 'poster-ready', path: 'old.png' });
  });

  it('restarts 220ms settling on controlled expansion changes and rejects already-dispatched stale callbacks', () => {
    const { instance, mount, advance, callbacks, setProp, events } = loadGallery({ hasModel: true, modelHeight: 500 });
    mount();
    advance(220);
    assert.equal(instance.modelSettled, true);
    setProp('modelExpanded', true);
    assert.equal(instance.modelSettled, false);
    const expanding = callbacks.at(-1);
    advance(100);
    setProp('modelExpanded', false);
    expanding();
    assert.equal(instance.modelSettled, false);
    advance(219);
    assert.equal(instance.modelSettled, false);
    advance(1);
    assert.equal(instance.modelSettled, true);
    assert.deepEqual(events.filter(event => event.name === 'settled').map(event => event.settled), [false, true, false, false, true]);
    assert.equal(events.filter(event => event.name === 'expand-model').length, 0);
  });

  for (const images of [[], ['a.jpg'], Array.from({ length: 6 }, (_, index) => `photo-${index}.jpg`), Array.from({ length: 20 }, (_, index) => `photo-${index}.jpg`)]) {
    it(`selects the first model media and offsets every original photo with ${images.length} photos`, () => {
      const { instance, events } = loadGallery({ images, hasModel: true });
      assert.equal(typeof instance.selectModel, 'function');
      instance.selectModel();
      assert.equal(instance.activeIndex, 0);
      assert.equal(instance.isModelActive, true);
      assert.equal(instance.activeImage, '');
      assert.deepEqual(plain(instance.imageItems), images);
      assert.deepEqual(events.filter(event => event.name === 'change').at(-1), { name: 'change', index: 0, imageIndex: -1, image: '', type: 'model' });
      instance.handleSwiperChange({ detail: { current: images.length, source: 'touch' } });
      assert.equal(instance.activeIndex, images.length, 'the collapsed model allows swiping to photos');
      for (const [imageIndex, image] of images.entries()) {
        instance.selectImage(imageIndex);
        assert.equal(instance.isModelActive, false);
        assert.equal(instance.activeIndex, imageIndex + 1);
        assert.equal(instance.activeImageIndex, imageIndex);
        assert.equal(instance.activeImage, image);
        assert.deepEqual(events.filter(event => event.name === 'change').at(-1), { name: 'change', index: imageIndex + 1, imageIndex, image, type: 'image' });
        assert.equal(instance.selectedThumbId, `sj-gallery-photo-${imageIndex}`);
      }
    });
  }

  for (const count of [0, 1, 6, 20]) {
    it(`keeps default photo 1 and only photo scroll anchors with ${count} photos`, () => {
      const images = Array.from({ length: count }, (_, index) => `photo-${index}.jpg`);
      const { instance, mount, events } = loadGallery({ images, hasModel: true, active: count ? 1 : 0 });
      mount();
      assert.equal(instance.activeIndex, count ? 1 : 0);
      assert.equal(instance.activeImageIndex, count ? 0 : -1);
      assert.equal(instance.isModelActive, !count);
      assert.equal(instance.selectedThumbId, count ? 'sj-gallery-photo-0' : '');
      const scroll = simulateThumbScroll(instance);
      assert.equal(scroll.scrollLeft, 0);
      assert.deepEqual(scroll.ids, images.map((_, index) => `sj-gallery-photo-${index}`));
      assert.deepEqual(plain(instance.imageItems), images);
      assert.deepEqual(plain(instance.queuedImageSources), images.map((image, index) => index ? '' : image));
      assert.deepEqual(events.find(event => event.name === 'change'), {
        name: 'change', index: count ? 1 : 0, imageIndex: count ? 0 : -1,
        image: images[0] || '', type: count ? 'image' : 'model',
      });
    });
  }

  for (const count of [1, 6, 20]) {
    it(`preserves all ${count} photos and queue state through model/photo anchor transitions`, () => {
      const images = Array.from({ length: count }, (_, index) => `photo-${index}.jpg`);
      const { instance, previews } = loadGallery({ images, hasModel: true, active: 1 });
      instance.handleImageLoad(0);
      const queue = () => plain({
        sources: instance.queuedImageSources, loaded: instance.loadedImageIndexes,
        failed: instance.failedImageIndexes, generation: instance.imageGeneration,
      });
      const before = queue();
      instance.selectModel();
      assert.equal(instance.selectedThumbId, '');
      assert.equal(instance.isModelActive, true);
      instance.selectImage(0);
      assert.equal(instance.selectedThumbId, 'sj-gallery-photo-0');
      assert.equal(instance.isModelActive, false);
      for (let index = 1; index < count; index += 1) {
        instance.selectImage(index);
        assert.equal(instance.selectedThumbId, `sj-gallery-photo-${index}`);
        assert.equal(instance.activeIndex, index + 1);
        assert.equal(instance.activeImageIndex, index);
        assert.equal(instance.activeImage, images[index]);
      }
      instance.previewImage();
      assert.deepEqual(previews, [{ urls: images, current: images.at(-1) }]);
      instance.selectModel();
      assert.equal(instance.selectedThumbId, '');
      instance.selectImage(0);
      assert.equal(instance.selectedThumbId, 'sj-gallery-photo-0');
      assert.equal(instance.activeIndex, 1);
      assert.equal(instance.activeImage, images[0]);
      assert.deepEqual(plain(instance.imageItems), images);
      assert.deepEqual(queue(), before);
    });
  }

  for (const count of [6, 20]) {
    it(`scrolls ${count} photos independently and retains position while the fixed model is selected`, () => {
      const images = Array.from({ length: count }, (_, index) => `photo-${index}.jpg`);
      const { instance } = loadGallery({ images, hasModel: true, active: 1 });
      instance.selectImage(count - 1);
      const later = simulateThumbScroll(instance);
      assert.ok(later.scrollLeft > 0);
      assert.ok(!later.ids.includes('sj-gallery-model'), 'the model tile is outside the scrolling track');
      const photo = later.bounds(`sj-gallery-photo-${count - 1}`);
      assert.ok(photo.left >= 0 && photo.right <= later.viewport, 'selected later photo remains visible');
      instance.selectModel();
      assert.equal(instance.selectedThumbId, '');
      assert.equal(simulateThumbScroll(instance, later.scrollLeft).scrollLeft, later.scrollLeft);
      instance.selectImage(0);
      const first = simulateThumbScroll(instance);
      assert.equal(first.scrollLeft, 0);
      assert.deepEqual(first.bounds('sj-gallery-photo-0'), { left: 0, right: 56 });
      assert.deepEqual(first.ids, images.map((_, index) => `sj-gallery-photo-${index}`));
    });
  }

  it('starts on the model when there are no photos', () => {
    const { instance } = loadGallery({ hasModel: true, active: 12 });
    assert.equal(instance.activeIndex, 0);
    assert.equal(instance.isModelActive, true);
  });

  it('normalizes real photos without injecting a fake model URL', () => {
    const { instance } = loadGallery({ images: [null, { url: 'a.jpg' }, '', { src: 'b.jpg' }], hasModel: true });
    assert.deepEqual(plain(instance.imageItems), ['a.jpg', 'b.jpg']);
    instance.selectModel();
    assert.equal(instance.activeIndex, 0);
    assert.deepEqual(plain(instance.queuedImageSources), ['a.jpg', '']);
  });

  it('preserves the selected model through photo growth, shrinkage and an empty list', () => {
    const { instance, setProp } = loadGallery({ images: ['a.jpg', 'b.jpg'], hasModel: true });
    assert.equal(typeof instance.selectModel, 'function');
    instance.selectModel();
    for (const images of [['x.jpg', 'y.jpg', 'z.jpg'], ['only.jpg'], [], ['back.jpg']]) {
      setProp('images', images);
      assert.equal(instance.activeIndex, 0);
      assert.equal(instance.isModelActive, true);
      assert.equal(instance.queuedImageCount, images.length ? 1 : 0);
    }
  });

  it('clamps to a real photo when the model is removed and honors external active changes', () => {
    const { instance, setProp } = loadGallery({ images: ['a.jpg', 'b.jpg'], hasModel: true, active: 0 });
    setProp('hasModel', false);
    assert.equal(instance.activeIndex, 0);
    assert.equal(instance.isModelActive, false);
    setProp('active', 99);
    assert.equal(instance.activeIndex, 1);
    setProp('active', -5);
    assert.equal(instance.activeIndex, 0);
    setProp('hasModel', true);
    setProp('active', 0);
    assert.equal(instance.isModelActive, true);
    setProp('images', []);
    setProp('hasModel', false);
    assert.equal(instance.activeIndex, 0);
    assert.equal(instance.isModelActive, false);
  });

  it('keeps photo selection valid on photo-only list replacement and ignores a missing model button', () => {
    const { instance, events, setProp } = loadGallery({ images: ['a.jpg', 'b.jpg', 'c.jpg'], active: 2 });
    setProp('images', ['replacement.jpg']);
    assert.equal(instance.activeIndex, 0);
    assert.equal(instance.isModelActive, false);
    assert.equal(typeof instance.selectModel, 'function');
    const count = events.length;
    instance.selectModel();
    assert.equal(instance.activeIndex, 0);
    assert.equal(events.length, count);
  });

  it('uses the requested pixel height only while the active model is controlled expanded', () => {
    const { instance, setProp } = loadGallery({ images: ['a.jpg'], hasModel: true, active: 1, modelHeight: 360, ratio: 1.5 });
    assert.deepEqual(plain(instance.frameStyle), {});
    assert.equal(typeof instance.selectModel, 'function');
    instance.selectModel();
    assert.equal(instance.modelExpanded, false, 'entry requests cannot change the controlled prop');
    assert.deepEqual(plain(instance.frameStyle), {});
    setProp('modelExpanded', true);
    assert.deepEqual(plain(instance.frameStyle), { '--sj-product-gallery-model-height': '360px' });
    assert.equal(instance.galleryStyle['--sj-product-gallery-ratio'], 1.5);
    instance.selectImage(0);
    assert.deepEqual(plain(instance.frameStyle), {});
    instance.selectModel();
    setProp('modelExpanded', false);
    assert.deepEqual(plain(instance.frameStyle), {});
    setProp('modelExpanded', true);
    setProp('modelHeight', 0);
    assert.deepEqual(plain(instance.frameStyle), {});
    setProp('modelHeight', -1);
    assert.deepEqual(plain(instance.frameStyle), {});
    const frame = byClass('sj-product-gallery__frame');
    const classes = directive(frame, 'bind', 'class');
    assert.equal(Boolean(vm.runInNewContext(`(${classes})`, instance)['sj-product-gallery__frame--model']), false);
    setProp('modelHeight', 360);
    assert.equal(Boolean(vm.runInNewContext(`(${classes})`, instance)['sj-product-gallery__frame--model']), true);
    setProp('modelExpanded', false);
    assert.equal(Boolean(vm.runInNewContext(`(${classes})`, instance)['sj-product-gallery__frame--model']), false);
  });

  it('previews original photo indexes and never previews the selected model', () => {
    const { instance, previews } = loadGallery({ images: ['a.jpg', 'b.jpg'], hasModel: true });
    assert.equal(typeof instance.selectModel, 'function');
    instance.selectModel();
    instance.previewImage();
    assert.equal(previews.length, 0);
    instance.selectImage(1);
    instance.previewImage();
    assert.deepEqual(previews, [{ urls: ['a.jpg', 'b.jpg'], current: 'b.jpg' }]);
    const empty = loadGallery({ hasModel: true });
    empty.instance.previewImage();
    assert.equal(empty.previews.length, 0);
  });

  it('keeps all original photo color swatches, but no active swatch on the model', () => {
    const colors = Array.from({ length: 10 }, (_, index) => `#00000${index}`);
    const { instance } = loadGallery({ images: ['a.jpg', 'b.jpg'], hasModel: true, active: 1, colors });
    assert.equal(instance.colorSwatches.length, 10);
    assert.equal(instance.activeSwatchIndex, -1);
    instance.selectImage(1);
    assert.equal(instance.activeSwatchIndex, 0);
    assert.equal(typeof instance.selectModel, 'function');
    instance.selectModel();
    assert.equal(instance.activeSwatchIndex, -1);
    assert.equal(instance.colorSwatches.length, 10);
  });

  it('advances the sequential photo queue after failures without removing the selected model', () => {
    const { instance, setProp } = loadGallery({ images: ['a.jpg', 'b.jpg', 'c.jpg'], hasModel: true });
    assert.deepEqual(plain(instance.queuedImageSources), ['a.jpg', '', '']);
    instance.handleImageError(0);
    assert.equal(instance.failedImageIndexes?.[0], true);
    assert.deepEqual(plain(instance.queuedImageSources), ['a.jpg', 'b.jpg', '']);
    instance.handleImageError(0);
    assert.equal(instance.queuedImageCount, 2);
    assert.equal(typeof instance.selectModel, 'function');
    instance.selectModel();
    instance.handleImageError(1);
    instance.handleImageLoad(2);
    assert.deepEqual(plain(instance.queuedImageSources), ['a.jpg', 'b.jpg', 'c.jpg']);
    assert.equal(instance.isModelActive, true);
    setProp('images', ['replacement.jpg']);
    assert.deepEqual(plain(instance.failedImageIndexes), {});
    assert.equal(instance.isModelActive, true);
  });

  it('does not release queued sources from errors on not-yet-started image nodes', () => {
    const { instance } = loadGallery({ images: ['a.jpg', 'b.jpg', 'c.jpg'], hasModel: true });
    instance.handleImageError(2);
    assert.equal(instance.queuedImageCount, 1);
    assert.deepEqual(plain(instance.failedImageIndexes), {});
    instance.handleImageLoad(0);
    assert.deepEqual(plain(instance.queuedImageSources), ['a.jpg', 'b.jpg', '']);
  });

  it('clears a current photo failure on successful load and ignores previous source events', () => {
    const { instance, setProp } = loadGallery({ images: ['old.jpg'], hasModel: true });
    const oldGeneration = instance.imageGeneration;
    setProp('images', ['new.jpg']);
    const event = (source, generation) => ({ currentTarget: { dataset: { imageSource: source, imageGeneration: generation } } });
    instance.handleImageError(0, event('old.jpg', oldGeneration));
    assert.deepEqual(plain(instance.failedImageIndexes), {});
    instance.handleImageError(0, event('new.jpg', instance.imageGeneration));
    assert.equal(instance.failedImageIndexes[0], true);
    instance.handleImageLoad(0, event('new.jpg', instance.imageGeneration));
    assert.deepEqual(plain(instance.failedImageIndexes), {});
    instance.handleImageError(0, event('new.jpg', oldGeneration));
    assert.deepEqual(plain(instance.failedImageIndexes), {});
  });

  it('keeps a neutral first swiper placeholder and mounts the model in a definite-height sibling overlay', () => {
    const swiper = byClass('sj-product-gallery__swiper');
    const slides = swiper.children.filter((node) => node.tag === 'swiper-item');
    assert.equal(slides.length, 2);
    assert.equal(directive(slides[0], 'if'), 'hasModel');
    assert.equal(directive(slides[1], 'for'), '(item, index) in imageItems');
    assert.ok(!nodes(swiper).some(node => node.tag === 'slot' && attribute(node, 'name') === 'model'));
    const overlay = byClass('sj-product-gallery__model-overlay');
    const frame = byClass('sj-product-gallery__frame');
    assert.ok(frame.children.includes(overlay));
    assert.ok(frame.children.includes(swiper));
    const slot = nodes(overlay).find((node) => node.tag === 'slot' && attribute(node, 'name') === 'model');
    assert.ok(slot);
    assert.equal(directive(slot, 'bind', 'active'), 'modelSettled');
    assert.equal(directive(slot, 'bind', 'settled'), 'modelSettled');
    assert.equal(directive(slot, 'if'), undefined);
    assert.ok(!nodes(slides[0]).some((node) => directive(node, 'on', 'tap')?.includes('previewImage')));
    assert.match(rule('.sj-product-gallery__model-overlay'), /height:\s*100%/);
    assert.match(rule('.sj-product-gallery__model-overlay'), /pointer-events:\s*none/);
    assert.doesNotMatch(rule('.sj-product-gallery__model-overlay--active'), /pointer-events:\s*auto/);
    assert.match(rule('.sj-product-gallery__model-overlay--interactive'), /pointer-events:\s*auto/);
    assert.doesNotMatch(gallerySource, /disable-touch/);
    const onlyModel = loadGallery({ hasModel: true }).instance;
    assert.equal(condition(swiper, onlyModel), true);
    const failedPhoto = loadGallery({ images: ['a.jpg'], hasModel: true }).instance;
    failedPhoto.handleImageError(0);
    assert.equal(condition(swiper, failedPhoto), true);
    const media = byClass('sj-product-gallery__media');
    assert.equal(directive(media, 'if'), undefined);
    const fallback = nodes(slides[1]).find((node) => directive(node, 'if')?.includes('failedImageIndexes[index]'));
    assert.ok(fallback, 'photo failures get a per-slide fallback beside the mounted image');
  });

  it('shows the thumbnail row for model-only and single-photo model galleries', () => {
    const row = byClass('sj-product-gallery__thumb-row');
    for (const count of [0, 1, 6, 20]) {
      const images = Array.from({ length: count }, (_, index) => `photo-${index}.jpg`);
      assert.equal(condition(row, loadGallery({ images, hasModel: true }).instance), true);
      assert.equal(condition(row, loadGallery({ images, hasModel: true, showThumbs: false }).instance), false);
    }
    assert.equal(condition(row, loadGallery({ images: ['a.jpg'] }).instance), false);
    assert.equal(condition(row, loadGallery({ images: ['a.jpg', 'b.jpg'] }).instance), true);
  });

  it('reserves a full button height even when the thumbnail track has no photos', () => {
    assert.match(rule('.sj-product-gallery__thumb-row'),
      /min-height:\s*calc\(56px \* var\(--sj-product-gallery-scale, 1\) \+ 24px\)/);
    assert.match(rule('.sj-product-gallery--compact .sj-product-gallery__thumb-row'),
      /min-height:\s*calc\(44px \* var\(--sj-product-gallery-scale, 1\) \+ 24px\)/);
  });

  it('hides photo decorations and global loading on the model but retains them on photos', () => {
    const { instance } = loadGallery({ images: ['a.jpg', 'b.jpg'], hasModel: true, active: 1, loading: true, colors: ['red'] });
    const decorations = ['loading', 'swatches', 'counter'].map((name) => byClass(`sj-product-gallery__${name}`));
    for (const node of decorations) assert.equal(Boolean(condition(node, instance)), true);
    assert.equal(typeof instance.selectModel, 'function');
    instance.selectModel();
    for (const node of decorations) assert.equal(Boolean(condition(node, instance)), false);
  });

  it('fixes a borderless pastel 56px cube to the left outside the photo scroll-view', () => {
    const row = byClass('sj-product-gallery__thumb-row');
    const scroll = byClass('sj-product-gallery__thumbs');
    const button = byClass('sj-product-gallery__model-button');
    assert.ok(row?.children.includes(scroll));
    const track = byClass('sj-product-gallery__thumb-track');
    assert.ok(row.children.includes(button));
    assert.ok(row.children.indexOf(button) < row.children.indexOf(scroll));
    assert.ok(!nodes(scroll).includes(button));
    assert.equal(track.children.filter(node => node.tag).length, 1);
    assert.equal(directive(track.children.find(node => node.tag), 'for'), '(item, index) in imageItems');
    assert.match(rule('.sj-product-gallery__thumb-row'), /display:\s*flex/);
    assert.match(rule('.sj-product-gallery__thumb-row'), /gap:\s*12px/);
    assert.match(rule('.sj-product-gallery__thumbs'), /flex:\s*1/);
    assert.match(rule('.sj-product-gallery__thumbs'), /min-width:\s*0/);
    assert.equal(directive(button, 'on', 'tap'), 'selectModel');
    assert.equal(directive(button, 'if'), 'hasModel');
    assert.ok(nodes(button).some((node) => node.tag === 'image'
      && attribute(node, 'src') === '/static/icons/lucide/model-box.svg'));
    assert.ok(nodes(button).some((node) => node.type === 2 && node.content.trim() === '3D模型'));
    const buttonStyle = rule('.sj-product-gallery__model-button');
    assert.doesNotMatch(buttonStyle, /position:\s*absolute|right:/);
    assert.match(buttonStyle, /display:\s*inline-flex/);
    assert.match(buttonStyle, /flex-shrink:\s*0/);
    assert.match(buttonStyle, /margin:\s*0;/);
    assert.match(buttonStyle, /width:\s*calc\(56px \* var\(--sj-product-gallery-scale, 1\)\)/);
    assert.match(buttonStyle, /height:\s*calc\(56px \* var\(--sj-product-gallery-scale, 1\)\)/);
    assert.match(buttonStyle, /box-shadow:\s*none/);
    assert.match(buttonStyle, /background:\s*linear-gradient\(135deg,\s*#e0f7fa 0%,\s*#fce7f3 50%,\s*#ede9fe 100%\);/);
    assert.match(buttonStyle, /border:\s*0;/);
    assert.match(buttonStyle, /outline:\s*none;/);
    assert.match(buttonStyle, /color:\s*#18181b;/);
    assert.match(rule('.sj-product-gallery__model-button.is-active'), /font-weight:\s*700;/);
    assert.match(rule('.sj-product-gallery__model-button.is-active .sj-product-gallery__model-icon'), /opacity:\s*1;/);
    assert.match(rule('.sj-product-gallery__model-icon'), /opacity:\s*0\.7;/);
    const css = postcss.parse(gallerySource.match(/<style[^>]*>([\s\S]*?)<\/style>/)[1]);
    for (const selector of ['.sj-product-gallery__model-button', '.sj-product-gallery__model-button::after', '.sj-product-gallery__model-button.is-active']) {
      const declarations = {};
      css.walkRules(rule => {
        if (rule.selectors.includes(selector)) rule.walkDecls(decl => { declarations[decl.prop] = decl.value; });
      });
      assert.equal(declarations.border, '0', selector);
      assert.equal(declarations.outline, 'none', selector);
      assert.equal(declarations['box-shadow'], 'none', selector);
    }
    css.walkRules(rule => {
      if (!rule.selector.includes('sj-product-gallery__model-button')) return;
      rule.walkDecls(decl => {
        if (decl.prop === 'border-color') assert.fail('model selection must not add a border color');
        if (decl.prop === 'background') assert.ok(!/url\(|radial-gradient/.test(decl.value));
      });
    });
    assert.doesNotMatch(rule('.sj-product-gallery__model-icon'), /invert\(1\)/);
    assert.doesNotMatch(gallerySource, /sj-product-gallery__thumb-track--model/);
    assert.equal(directive(scroll, 'bind', 'scroll-into-view'), 'selectedThumbId');
    assert.ok(byClass('sj-product-gallery__thumb-track'));
    assert.equal(directive(byClass('sj-product-gallery__frame'), 'bind', 'style'), 'frameStyle');
    assert.match(rule('.sj-product-gallery__frame--model::before'), /padding-bottom:\s*var\(--sj-product-gallery-model-height\)/);
    assert.match(rule('.sj-product-gallery__frame::before'), /transition:\s*padding-bottom 220ms/);
  });

  it('preserves the logical photo across reordered arrays and model availability changes', () => {
    const { instance, setProp } = loadGallery({ images: ['a.jpg', 'b.jpg', 'c.jpg'], hasModel: true, active: 2 });
    setProp('images', ['b.jpg', 'a.jpg', 'c.jpg']);
    assert.equal(instance.activeIndex, 1);
    assert.equal(instance.activeImage, 'b.jpg');
    setProp('hasModel', false);
    assert.equal(instance.activeIndex, 0);
    assert.equal(instance.activeImage, 'b.jpg');
    setProp('hasModel', true);
    assert.equal(instance.activeIndex, 1);
    assert.equal(instance.activeImage, 'b.jpg');
    setProp('images', ['replacement.jpg']);
    assert.equal(instance.activeIndex, 1, 'removing a photo must not accidentally select the model');
    assert.equal(instance.activeImage, 'replacement.jpg');
  });

  for (const count of [0, 1, 6, 20]) {
    it(`leaves photo-only indexing, preview and swipe navigation unchanged for ${count} images`, () => {
      const images = Array.from({ length: count }, (_, index) => `photo-${index}.jpg`);
      const { instance, previews, events } = loadGallery({ images });
      assert.equal(instance.activeIndex, 0);
      assert.equal(instance.isModelActive, false);
      assert.equal(instance.selectedThumbId, count ? 'sj-gallery-photo-0' : '');
      if (!count) {
        instance.previewImage();
        assert.deepEqual(previews, []);
        return;
      }
      instance.handleSwiperChange({ detail: { current: count - 1, source: 'touch' } });
      assert.equal(instance.activeIndex, count - 1);
      assert.equal(instance.activeImageIndex, count - 1);
      assert.equal(instance.selectedThumbId, `sj-gallery-photo-${count - 1}`);
      instance.previewImage();
      assert.deepEqual(previews, [{ urls: images, current: images.at(-1) }]);
      assert.deepEqual(events.filter(event => event.name === 'change').at(-1), {
        name: 'change', index: count - 1, imageIndex: count - 1, image: images.at(-1), type: 'image',
      });
    });
  }

  it('settles the initial model only after the complete 220ms height/swiper transition', () => {
    const { instance, mount, advance, events } = loadGallery({ hasModel: true, modelHeight: 360 });
    mount();
    assert.equal(instance.modelSettled, false);
    advance(219);
    assert.equal(instance.modelSettled, false);
    advance(1);
    assert.equal(instance.modelSettled, true);
    assert.deepEqual(events.filter(event => event.name === 'settled').map(event => event.settled), [false, true]);
  });

  it('cancels stale readiness during quick selections and ignores stale programmatic swiper changes', () => {
    const { instance, mount, advance, callbacks } = loadGallery({ images: ['a.jpg', 'b.jpg'], hasModel: true, active: 1 });
    mount();
    instance.selectModel();
    const stale = callbacks.at(-1);
    advance(100);
    instance.selectImage(1);
    instance.handleSwiperChange({ detail: { current: 1, source: '' } });
    assert.equal(instance.activeIndex, 2);
    assert.equal(instance.modelSettled, false);
    instance.selectModel();
    stale();
    assert.equal(instance.modelSettled, false, 'even an already dispatched stale callback cannot activate the slot');
    advance(219);
    assert.equal(instance.modelSettled, false);
    advance(1);
    assert.equal(instance.modelSettled, true);
    assert.equal(instance.modelExpanded, false);
    instance.handleSwiperChange({ detail: { current: 2, source: 'touch' } });
    assert.equal(instance.activeIndex, 2);
    assert.equal(instance.modelSettled, false);
  });

  it('restarts readiness on height changes, cancels on hide/unmount and settles again on show', () => {
    const { instance, mount, setProp, advance, callbacks, unmount, timers } = loadGallery({ hasModel: true, modelHeight: 360 });
    mount();
    advance(220);
    assert.equal(instance.modelSettled, true);
    setProp('modelHeight', 420);
    assert.equal(instance.modelSettled, false);
    const stale = callbacks.at(-1);
    setProp('pageActive', false);
    advance(220);
    stale();
    assert.equal(instance.modelSettled, false);
    assert.equal(timers.size, 0);
    setProp('pageActive', true);
    advance(220);
    assert.equal(instance.modelSettled, true);
    unmount();
    callbacks.at(-1)();
    assert.equal(instance.modelSettled, false);
    assert.equal(timers.size, 0);
  });

  it('does not restart model readiness for a repeated current selection or its swiper echo', () => {
    const { instance, mount, advance, callbacks } = loadGallery({ hasModel: true });
    mount();
    advance(220);
    const count = callbacks.length;
    instance.selectModel();
    instance.handleSwiperChange({ detail: { current: 0, source: '' } });
    assert.equal(instance.modelSettled, true);
    assert.equal(callbacks.length, count);
  });

  it('preserves the same photo when model availability and photos change in one Vue update', async () => {
    const gallery = loadGallery({ images: ['a.jpg', 'b.jpg', 'c.jpg'], active: 1 }, true);
    try {
      await gallery.setProps({ images: ['b.jpg', 'a.jpg', 'c.jpg'], hasModel: true });
      assert.equal(gallery.instance.activeImage, 'b.jpg');
      assert.equal(gallery.instance.activeIndex, 1);
      await gallery.setProps({ images: ['a.jpg', 'c.jpg', 'b.jpg'], hasModel: false });
      assert.equal(gallery.instance.activeImage, 'b.jpg');
      assert.equal(gallery.instance.activeIndex, 2);
    } finally { gallery.stop(); }
  });

  it('honors an explicit media active prop when all gallery inputs update together', async () => {
    const gallery = loadGallery({ images: ['a.jpg', 'b.jpg', 'c.jpg'] }, true);
    try {
      await gallery.setProps({ active: 2, images: ['c.jpg', 'b.jpg', 'a.jpg'], hasModel: true });
      assert.equal(gallery.instance.activeIndex, 2);
      assert.equal(gallery.instance.activeImage, 'b.jpg');
    } finally { gallery.stop(); }
  });
});

describe('gallery-first detail integration', () => {
  const detailSource = readFileSync(new URL('../src/pages/product/detail.vue', import.meta.url), 'utf8');
  const context = {
    SjBottomActionBar: {}, SjProductGallery: {}, SjProductParamList: {}, SjProductModelPreview: {},
    getAuthState: () => ({}),
    buildProductDetailPayload: product => ({ galleryImages: product.images || [] }),
  };
  vm.runInNewContext(detailSource.match(/<script>([\s\S]*?)<\/script>/)[1]
    .replace(/^import .*;\r?$/gm, '').replace('export default', 'globalThis.options ='), context);
  const options = context.options;
  function detail(images, hasModel, modelEntryPending = false) {
    const instance = { ...options.data(), product: { id: '42', images, modelData: hasModel ? {} : null }, modelEntryPending };
    for (const [key, getter] of Object.entries(options.computed)) {
      Object.defineProperty(instance, key, { get: () => getter.call(instance) });
    }
    return instance;
  }

  for (const count of [0, 1, 6, 20]) {
    it(`opens photo media 1 normally and model media 0 from a share with ${count} photos`, () => {
      const images = Array.from({ length: count }, (_, index) => `photo-${index}.jpg`);
      assert.equal(detail(images, true).galleryActiveIndex, count ? 1 : 0);
      assert.equal(detail(images, true, true).galleryActiveIndex, 0);
      assert.equal(detail(images, false).galleryActiveIndex, 0);
      assert.equal(detail(images, false, true).galleryActiveIndex, 0);
      const instance = detail(images, true);
      options.methods.onGalleryChange.call(instance, { type: 'model', index: 0, imageIndex: -1 });
      assert.equal(instance.galleryActiveIndex, 0);
      assert.equal(instance.modelPreviewSelected, true);
      if (count) {
        options.methods.onGalleryChange.call(instance, { type: 'image', index: 1, imageIndex: 0 });
        assert.equal(instance.galleryActiveIndex, 1);
        assert.equal(instance.modelPreviewSelected, false);
      }
    });
  }

  it('passes readiness by event without a scoped-slot wrapper or changing logical selection', () => {
    assert.match(detailSource, /#model>/);
    assert.match(detailSource, /@settled="onGallerySettled"/);
    assert.match(detailSource, /:transition-ready="galleryModelSettled"/);
    assert.match(detailSource, /:selected="modelPreviewSelected"/);
    assert.match(detailSource, /:page-active="modelPageActive"/);
    assert.match(detailSource, /class="gallery-model-slot" style="display:block;height:100%"/);
  });
});
