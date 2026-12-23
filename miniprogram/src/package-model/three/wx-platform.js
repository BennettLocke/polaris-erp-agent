import PlatformBlob from './vendor/platformize/Blob.js';
import PlatformTextDecoder from './vendor/platformize/TextDecoder.js';

// WeChat's global ArrayBuffer wrapper is not the constructor of typed-array buffers.
// Keep the matching constructor scoped to this engine bundle, not the app globals.
const NativeBuffer = new Uint8Array(0).buffer.constructor;
const bufferLength = Object.getOwnPropertyDescriptor(NativeBuffer.prototype, 'byteLength').get;
function ScopedArrayBuffer(length) { return new Uint8Array(length).buffer; }
ScopedArrayBuffer.prototype = NativeBuffer.prototype;
ScopedArrayBuffer.isView = NativeBuffer.isView;
Object.defineProperty(ScopedArrayBuffer, Symbol.hasInstance, { value(value) {
  try { bufferLength.call(value); return true; } catch (_) { return false; }
} });
export { ScopedArrayBuffer as ArrayBuffer };

let activePlatform = null;
let sequence = 0;
const current = () => {
  if (!activePlatform || activePlatform.disposed) throw new Error('No active Three platform');
  return activePlatform;
};

class Events {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  dispatchEvent(event) {
    event.target ||= this;
    event.preventDefault ||= () => {};
    event.stopPropagation ||= () => {};
    for (const fn of [...(this.listeners.get(event.type) || [])]) fn.call(this, event);
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() { return true; }
}

// Only the DOM facades bubble; abort signals retain their standalone dispatcher.
class DomEvents extends Events {
  dispatchEvent(event) {
    const path = event.bubbles && this.ownerDocument ? [this, this.ownerDocument] : [this];
    let stopped = false, immediate = false;
    event.target = this;
    event.defaultPrevented = Boolean(event.defaultPrevented);
    event.preventDefault = () => { if (event.cancelable) event.defaultPrevented = true; };
    event.stopPropagation = () => { stopped = true; };
    event.stopImmediatePropagation = () => { stopped = true; immediate = true; };
    try {
      for (const target of path) {
        event.currentTarget = target;
        for (const fn of [...(target.listeners.get(event.type) || [])]) {
          if (immediate) break;
          if (target.listeners.get(event.type)?.has(fn)) fn.call(target, event);
        }
        if (stopped) break;
      }
    } finally {
      event.currentTarget = null;
    }
    return !event.defaultPrevented;
  }
}

export class AbortSignal extends Events {
  constructor() { super(); this.aborted = false; this.reason = undefined; }
  throwIfAborted() { if (this.aborted) throw this.reason; }
  static any(signals) {
    const combined = new AbortController();
    const callbacks = [];
    for (const signal of signals) {
      const abort = () => {
        for (const [source, callback] of callbacks) source.removeEventListener('abort', callback);
        combined.abort(signal.reason);
      };
      if (signal.aborted) { abort(); break; }
      callbacks.push([signal, abort]);
      signal.addEventListener('abort', abort);
    }
    return combined.signal;
  }
}
export class AbortController {
  constructor() { this.signal = new AbortSignal(); }
  abort(reason = Object.assign(new Error('Operation aborted'), { name: 'AbortError' })) {
    if (this.signal.aborted) return;
    this.signal.aborted = true;
    this.signal.reason = reason;
    this.signal.dispatchEvent({ type: 'abort' });
  }
}

export function bindPlatform(platform) {
  if (platform.disposed) throw new Error('Three platform disposed');
  activePlatform = platform;
}

export class Blob extends PlatformBlob {
  constructor(parts, options = {}) {
    super(parts, { type: options.type || 'application/octet-stream' });
    this.owner = current();
  }
}
export const TextDecoder = PlatformTextDecoder;
export const createImageBitmap = undefined;
export const ImageBitmap = undefined;
export const HTMLCanvasElement = undefined;
export const HTMLImageElement = undefined;
export const HTMLVideoElement = undefined;
export const VideoFrame = undefined;
export const WebGLRenderingContext = undefined;
export const navigator = { userAgent: 'WeChat MiniProgram', xr: undefined };
export const performance = { now: () => Date.now() };
export const URL = {
  createObjectURL(blob) {
    const owner = blob.owner;
    if (!owner || owner.disposed) throw new Error('Blob platform disposed');
    return owner.createObjectURL(blob);
  },
  revokeObjectURL(url) { activePlatform?.revokeObjectURL(url); },
};
export const document = {
  createElementNS(_namespace, type) { return current().createElement(type); },
  createElement(type) { return current().createElement(type); },
  addEventListener(type, fn) { current().document.addEventListener(type, fn); },
  removeEventListener(type, fn) { activePlatform?.document.removeEventListener(type, fn); },
};
export const window = { URL, navigator, performance,
  requestAnimationFrame: fn => current().native.requestAnimationFrame(fn),
  cancelAnimationFrame: id => activePlatform?.native.cancelAnimationFrame(id),
  addEventListener: (...args) => document.addEventListener(...args),
  removeEventListener: (...args) => document.removeEventListener(...args),
};
export const self = window;
export function Image() { return current().createElement('img'); }
export function OffscreenCanvas(width, height) {
  return current().api.createOffscreenCanvas({ type: '2d', width, height });
}

function blobBytes(parts) {
  const arrays = parts.map(part => ArrayBuffer.isView(part)
    ? new Uint8Array(part.buffer, part.byteOffset, part.byteLength) : new Uint8Array(part));
  const bytes = new Uint8Array(arrays.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of arrays) { bytes.set(part, offset); offset += part.byteLength; }
  return bytes.buffer;
}

export function createWechatPlatform(native, { api, width, height, antialias = true } = {}) {
  const context = native.getContext('webgl2', { antialias, alpha: false, depth: true, preserveDrawingBuffer: true });
  if (!context || typeof context.texStorage2D !== 'function') throw Object.assign(new Error('Current device does not support WebGL2'), { code: 'WEBGL2_UNSUPPORTED', stage: 'capability' });
  const fs = api.getFileSystemManager();
  const folder = `${api.env.USER_DATA_PATH}/sj-three-textures`;
  try { fs.mkdirSync(folder, true); } catch (_) { /* Existing sandbox directory. */ }
  const session = `${Date.now().toString(36)}-${++sequence}`;
  const files = new Set(), images = new Set(), pointers = new Map();
  const doc = new DomEvents();
  const surface = new DomEvents();
  let displayWidth = width, displayHeight = height, imageSequence = 0;
  Object.defineProperties(surface, {
    width: { get: () => native.width, set: value => { native.width = value; } },
    height: { get: () => native.height, set: value => { native.height = value; } },
    clientWidth: { get: () => displayWidth }, clientHeight: { get: () => displayHeight },
  });
  Object.assign(surface, {
    style: {}, ownerDocument: doc, getRootNode: () => doc,
    getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, right: displayWidth, bottom: displayHeight, width: displayWidth, height: displayHeight }),
    getContext: (type, options) => type === 'webgl2' ? native.getContext(type, options) : null,
    setAttribute() {}, focus() {},
  });
  const platform = {
    native, api, canvas: surface, context, document: doc, disposed: false,
    updateSize({ width: nextWidth, height: nextHeight }) { displayWidth = nextWidth; displayHeight = nextHeight; },
    createElement(type) {
      if (platform.disposed) throw new Error('Three platform disposed');
      if (type === 'canvas') return api.createOffscreenCanvas({ type: '2d', width: 1, height: 1 });
      if (type !== 'img') throw new Error(`Unsupported native element: ${type}`);
      const image = native.createImage();
      const events = new Map();
      for (const name of ['load', 'error']) image[`on${name}`] = event => {
        for (const listener of [...(events.get(name) || [])]) listener.call(image, event || { type: name, target: image });
      };
      image.addEventListener = (name, listener) => {
        if (!events.has(name)) events.set(name, new Set());
        events.get(name).add(listener);
      };
      image.removeEventListener = (name, listener) => events.get(name)?.delete(listener);
      images.add(image);
      return image;
    },
    createObjectURL(blob) {
      if (platform.disposed) throw new Error('Three platform disposed');
      const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[blob.options.type];
      if (!extension) throw new Error('Only embedded image object URLs are supported');
      const path = `${folder}/${session}-${++imageSequence}.${extension}`;
      fs.writeFileSync(path, blobBytes(blob.parts));
      files.add(path);
      return path;
    },
    ownsObjectURL(path) { return files.has(path); },
    revokeObjectURL(path) {
      if (!files.delete(path)) return;
      try { fs.unlinkSync(path); } catch (_) { /* Already reclaimed. */ }
    },
    dispatchTouchEvent(event) {
      if (platform.disposed) return;
      const type = { touchstart: 'pointerdown', touchmove: 'pointermove', touchend: 'pointerup', touchcancel: 'pointercancel' }[event.type];
      if (!type) return;
      const changed = event.changedTouches?.length ? event.changedTouches : type === 'pointercancel' ? [...pointers.values()] : [];
      for (const touch of changed) {
        if (platform.disposed) break;
        const id = touch.identifier;
        if (type === 'pointerdown') pointers.set(id, touch);
        if (type === 'pointermove') pointers.set(id, touch);
        if (type === 'pointerup' || type === 'pointercancel') pointers.delete(id);
        const x = touch.x ?? touch.clientX ?? touch.pageX;
        const y = touch.y ?? touch.clientY ?? touch.pageY;
        surface.dispatchEvent({ type, bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: x, clientY: y, pageX: x, pageY: y, button: 0, buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1 });
      }
    },
    dispose() {
      if (platform.disposed) return;
      platform.disposed = true;
      for (const image of images) {
        try { image.onerror?.({ type: 'error', message: 'Scene disposed' }); } catch (_) { /* Notify all pending decoders. */ }
        image.onload = null; image.onerror = null;
      }
      images.clear();
      for (const file of [...files]) platform.revokeObjectURL(file);
      surface.listeners.clear(); doc.listeners.clear(); pointers.clear();
      if (activePlatform === platform) activePlatform = null;
      native.width = 1; native.height = 1;
    },
  };
  return platform;
}
