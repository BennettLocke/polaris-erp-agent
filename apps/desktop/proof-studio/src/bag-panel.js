import { Box3, Sphere, Vector3 } from 'three';
import { field } from './panels.js';
import { BAG_ALLOWANCE, bagDimensions, createPaperBag } from './paper-bag.js';
import { STRAP } from './bag-handles.js';

const $ = id => document.getElementById(id);
const modes = ['box', 'bag', 'both'];

export function bindBagPanel({ scene, cameraRig, shot, profile, disposeModel, onLayout }) {
  let source, bag, boxView;
  let mode = 'box';
  let extra = { ...BAG_ALLOWANCE };
  const fields = {};
  const buttons = document.querySelectorAll('[data-bag]');
  const finish = $('bag-finish'), paper = $('bag-paper'), rope = $('bag-rope'), metal = $('bag-metal');
  const handles = document.querySelectorAll('[data-handle]');
  let strap = { ...STRAP };
  const surface = { roughness: .79, metalness: 0 };

  function repaint() {
    const cover = source?.closed?.cover;
    const linked = finish.value !== 'custom' && cover;
    if (linked) paper.value = '#' + cover.color.getHexString();
    $('bag-paper-hex').textContent = paper.value.toUpperCase();
    $('bag-rope-hex').textContent = rope.value.toUpperCase();
    $('bag-metal-hex').textContent = metal.value.toUpperCase();
    bag?.color(linked ? cover.color : paper.value, rope.value, metal.value);
  }
  rope.oninput = metal.oninput = repaint;
  finish.onchange = () => refresh(true, true);
  paper.oninput = () => {
    if (finish.value === 'custom') return repaint();
    finish.value = 'custom';
    refresh(true, true);
  };
  for (const btn of handles) btn.onclick = () => {
    if (strap.type === btn.dataset.handle) return;
    strap.type = btn.dataset.handle;
    refresh(true, true);
  };
  for (const [key, label, min, max] of [['width','织带宽度',12,45], ['length','单条全长',360,720]]) {
    fields['strap-' + key] = field('bag-band', 'bag-strap-' + key, label, min, max, 1, 'mm', value => {
      strap[key] = Math.round(value);
      refresh(true, true);
    });
  }
  for (const [key, label] of [['roughness','粗糙度'], ['metalness','金属度']]) {
    fields[key] = field('bag-custom', 'bag-' + key, label, 0, 1, .01, '', value => {
      surface[key] = value;
      fields[key](value);
      if (bag) bag.paper[key] = bag.fold[key] = value;
    });
  }

  function release() {
    if (!bag) return;
    scene.remove(bag.group);
    disposeModel(bag.group, bag.borrowed);
    bag = null;
  }
  function layout(keepView = false) {
    const { model, bounds, radius, closed } = source;
    const onlyBag = mode === 'bag';
    const boxOnly = mode === 'box';
    for (const btn of buttons) btn.setAttribute('aria-pressed', String(btn.dataset.bag === mode));
    $('viewer').dataset.bag = mode;
    model.visible = !onlyBag;
    model.position.set(0, 0, 0);
    if (bag) bag.group.visible = !boxOnly;
    if (boxOnly) {
      if (boxView) cameraRig.setView(boxView, radius, bounds);
      boxView = null;
      onLayout(bounds);
      return;
    }
    boxView ??= { ...profile().view, ...shot() };
    const scale = model.scale.x / 1000;
    const { group } = bag;
    group.scale.setScalar(scale);
    group.rotation.y = onlyBag ? 0 : Math.PI / 10;
    group.position.set(0, bounds.min.y, 0);
    if (!onlyBag) {
      // Offset the bag behind the box and keep clear of the lid throughout its travel.
      const { width, depth } = bagDimensions(closed.size, extra);
      const span = width * Math.cos(group.rotation.y) + depth * Math.sin(group.rotation.y);
      group.position.x = bounds.max.x + (span / 2 + closed.size.length * .16) * scale;
      group.position.z = bounds.max.z * .78;
    }
    const bagBounds = new Box3().setFromObject(group);
    const total = bagBounds.clone();
    if (!onlyBag) total.union(bounds);
    const center = total.getCenter(new Vector3());
    group.position.sub(center);
    model.position.sub(center);
    total.translate(center.negate());
    const view = keepView ? { ...profile().view, ...shot() } : {
      front: 180, yaw: onlyBag ? -31 : -19, pitch: onlyBag ? 13 : 18, zoom: 1, offset: [0, 0, 0],
    };
    const parts = [bagBounds.translate(center)];
    if (!onlyBag) parts.push(bounds.clone().translate(center));
    cameraRig.setView(view, total.getBoundingSphere(new Sphere()).radius, total, parts);
    onLayout(total);
  }
  function refresh(rebuild = false, keepView = false) {
    if (!source?.closed) return;
    const dims = bagDimensions(source.closed.size, extra);
    const inside = strap.type === 'inside';
    for (const btn of handles) btn.setAttribute('aria-pressed', String(btn.dataset.handle === strap.type));
    $('bag-band').hidden = !inside;
    $('bag-handle-name').textContent = inside ? '织带' : '提绳';
    $('bag-metal-name').textContent = inside ? '铆钉' : '扣眼';
    $('bag-custom').hidden = finish.value !== 'custom';
    fields['strap-width'](strap.width);
    fields['strap-length'](strap.length);
    fields.roughness(surface.roughness);
    fields.metalness(surface.metalness);
    for (const [name, value] of Object.entries(dims)) {
      $('bag-' + name).textContent = +value.toFixed(1);
      fields[name](extra[name]);
    }
    if (rebuild) release();
    if (mode !== 'box' && !bag) {
      bag = createPaperBag(dims, extra, { source: source.closed, strap, finish: { mode: finish.value, ...surface } });
      scene.add(bag.group);
    }
    repaint();
    layout(keepView);
  }
  function select(next) {
    if (!source?.closed || mode === next || !modes.includes(next)) return;
    mode = next;
    refresh();
  }
  for (const btn of buttons) btn.onclick = () => select(btn.dataset.bag);
  for (const [key, label, max] of [['width','袋宽增加',60], ['height','袋高增加',100], ['depth','侧宽增加',60]]) {
    fields[key] = field('bag-extra', 'bag-extra-' + key, label, 2, max, 1, 'mm', value => {
      extra[key] = Math.round(value);
      refresh(true, true);
    });
  }
  function defaults() {
    extra = { ...BAG_ALLOWANCE };
    strap = { ...STRAP };
    rope.value = strap.color;
    metal.value = strap.metal;
    surface.roughness = .79;
    surface.metalness = 0;
    const linked = !!source.closed?.cover;
    for (const option of finish.options) option.disabled = option.value !== 'custom' && !linked;
    finish.value = linked ? 'cover' : 'custom';
    if (!linked) paper.value = '#b61528';
  }
  $('bag-reset').onclick = () => { defaults(); refresh(true); };

  return {
    get active() { return mode !== 'box'; },
    get onlyBag() { return mode === 'bag'; },
    get originalView() { return boxView; },
    attach(next) {
      release();
      source = next;
      boxView = null;
      const { closed } = source;
      $('bag-toggle').disabled = false;
      $('bag-error').hidden = !!closed;
      $('bag-options').hidden = !closed;
      $('bag-reset').disabled = !closed;
      for (const btn of buttons) btn.disabled = !closed;
      defaults();
      if (source.fitBox && closed) {
        cameraRig.setView({ ...profile().view, zoom: 1, offset: [0, 0, 0] }, source.radius, source.bounds);
      }
      if (!closed) {
        mode = 'box';
        layout();
        return;
      }
      const { length, width, height } = closed.size;
      $('bag-source').textContent = [length, width, height].join(' × ') + ' mm';
      refresh();
    },
    enter(key) {
      if (key === 'art') select('box');
      if (key === 'bag' && mode === 'box') select('both');
    },
    resetView: () => layout(),
    repaint,
    dispose: release,
  };
}
