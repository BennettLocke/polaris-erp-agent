// Guide planes still carry the artwork. Never display their construction lines.
export { pouchMaps, printFilm } from './src/components/business/products/pouch-art.js';
export function hideGuide(node) {
  if (node.isLine || node.isPoints || (node.isMesh && /设计区.*框|安全区|出血线|guide[_ -]?(frame|outline)|wireframe/i.test(node.name))) {
    node.visible = false;
    return true;
  }
  return false;
}

export function solid(material) {
  if (!material.wireframe) return material;
  const copy = material.clone();
  copy.wireframe = false;
  return copy;
}

const protectedParts = /内衬|内里|内托|隔板|底衬|金卡|托盘|EVA|海绵|吸塑|植绒|五金|烫金|磁铁/i;

export function suiteMaterial(original, name, parser, item, guides) {
  // Associations belong to the loader's material, never a solid/painted clone.
  const indices = item.material_indices;
  const index = parser.associations.get(original)?.materials;
  const fixed = item.lining?.indices?.includes(index);
  const paint = fixed || (Array.isArray(indices)
    ? indices.includes(index)
    : guides && !protectedParts.test(name + original.name));
  if (!paint) return solid(original);
  const film = original.clone();
  film.wireframe = false;
  film.color.set(fixed ? item.lining.color : item.material_colors?.[index] || item.base_color_hex);
  return film;
}

const TAB_LABELS = { all: '全部', box: '礼盒', bag: '提袋', pouch: '泡袋', model: '3D立体' };
const cleanKey = key => String(key || '').replace(/[-_]/g, '').toLowerCase();

export function suiteTabs(style) {
  const types = new Set(['all']);
  for (const item of style?.items || []) {
    const kind = item.packageType || item.product_kind || '';
    const faces = Object.keys(item.faces || {});
    if (item.schemaVersion === 4) {
      const physical = new Set(item.designAreas.map(a => a.regionKey));
      for (const key of faces) {
        if (physical.has(key)) types.add(kind === 'pouch' ? 'pouch' : 'box');
        else if (key === 'bagFront' || key === 'bagBack') types.add('bag');
      }
      if (item.has_3d_model && item.glb_url) types.add('model');
      continue;
    }
    const isPouch = item.packageType === "pouch" || /pouch|泡袋/i.test(kind + (item.templateId || '') + (item.productPreview?.title || ''))
      || (!faces.some(k => /bag|box/i.test(k)) && /泡袋/.test(item.title || ''))
      || faces.some(k => /^(backleft|backright|gusset)/.test(cleanKey(k)));
    for (const key of faces) {
      const k = cleanKey(key);
      if (/^(bag|carrybag|handbag)/.test(k) || kind === 'bag') types.add('bag');
      else if (isPouch || k.startsWith('pouch')) types.add('pouch');
      else types.add('box');
    }
    if (item.has_3d_model && item.glb_url) types.add('model');
  }
  return Object.keys(TAB_LABELS)
    .filter(id => types.has(id))
    .map(id => ({ id, name: TAB_LABELS[id] }));
}

// Exported box clips share seconds: time=duration is closed, time=0 is open.
export function createSuiteBoxAnimation(root, clips = [], Three) {
  const usable = (clips || []).filter(clip => Number.isFinite(clip.duration) && clip.duration > 0 && clip.tracks?.length);
  if (!usable.length) return null;
  const mixer = new Three.AnimationMixer(root);
  const actions = usable.map(clip => {
    const action = mixer.clipAction(clip);
    action.setLoop(Three.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    action.paused = true;
    return action;
  });
  const duration = Math.max(...usable.map(clip => clip.duration));
  let time = duration;
  let target = duration;
  let disposed = false;
  const clamp = value => Math.min(duration, Math.max(0, Number.isFinite(value) ? value : duration));

  function sample(value) {
    if (disposed) return;
    const clamped = clamp(value);
    for (const action of actions) {
      action.enabled = true;
      action.paused = true;
      action.time = Math.min(clamped, action.getClip().duration);
    }
    mixer.update(0);
    root.updateMatrixWorld?.(true);
  }

  sample(time);
  return {
    duration,
    sample,
    getState() {
      const moving = Math.abs(target - time) > 1e-6;
      const isOpen = moving ? target === 0 : time < duration * 0.5;
      return { time, duration, moving, isOpen, openness: 1 - time / duration };
    },
    toggle() {
      if (disposed) return false;
      target = Math.abs(target - time) > 1e-6 ? (target === 0 ? duration : 0) : (time === 0 ? duration : 0);
      return target === 0;
    },
    open() { if (!disposed) target = 0; },
    close() { if (!disposed) target = duration; },
    seek(value) {
      time = target = clamp(value);
      sample(time);
    },
    resetClosed() {
      time = target = duration;
      sample(time);
    },
    update(delta) {
      if (disposed || time === target || !Number.isFinite(delta) || delta <= 0) return false;
      time = target > time ? Math.min(target, time + delta) : Math.max(target, time - delta);
      if (Math.abs(target - time) < 1e-6) time = target;
      sample(time);
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
    },
  };
}

export function navigateBackToFlatTab({ tab, styleIndex = 0, wx, shareToken = '', internalPreview = false }) {
  const mini = wx?.miniProgram;
  if (!mini) return 'noop';
  const index = Number.isInteger(styleIndex) && styleIndex >= 0 ? styleIndex : 0;
  if (typeof mini.postMessage === 'function') {
    mini.postMessage({ data: { type: 'suite-tab', tab, style: index } });
  }
  const fallback = () => {
    if (typeof mini.redirectTo === 'function' && !internalPreview && shareToken) {
      mini.redirectTo({
        url: '/pages/design/preview?s=' + encodeURIComponent(shareToken)
          + '&tab=' + encodeURIComponent(tab) + '&style=' + index,
      });
    }
  };
  if (typeof mini.navigateBack === 'function') {
    mini.navigateBack({ delta: 1, fail: fallback });
    return 'navigateBack';
  }
  fallback();
  return 'redirectTo';
}

export const DEFAULT_VIEW = [-.58, .86, 1];

export function bagArtwork(item) {
  const bagUrl = key => item.schemaVersion === 4 && item.designAreas.some(a => a.regionKey === key)
    ? null : item.face_urls?.[key]?.trim();
  const front = bagUrl('bagFront');
  const back = bagUrl('bagBack');
  if (!front && !back) return null;
  return [front || back, (item.bag_diff_sides && back) || front || back];
}
