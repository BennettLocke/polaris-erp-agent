import { request } from '../api/request.js';

const sessions = new WeakMap();
let localVisitor = '';

function visitor() {
  if (localVisitor) return localVisitor;
  const key = 'sj_category_visitor';
  try { localVisitor = uni.getStorageSync(key); } catch {}
  if (!localVisitor) {
    localVisitor = Date.now().toString(36) + Math.random().toString(36).slice(2);
    try { uni.setStorageSync(key, localVisitor); } catch {}
  }
  return localVisitor;
}

function flush(state) {
  clearTimeout(state.flushTimer);
  if (!state.pending.size) return;
  const events = [...state.pending.values()];
  state.pending.clear();
  request('/api/mini/category-exposure', {
    method: 'POST', auth: false,
    data: { category_id: state.category, cycle_slot: state.slot, visitor: visitor(), events },
  }).catch(() => {});
}

function enqueue(state, position, kind) {
  if (!Number.isInteger(position) || position < 0 || state[kind].has(position)) return;
  state[kind].add(position);
  const event = state.pending.get(position) || { position };
  event[kind] = true;
  state.pending.set(position, event);
  if (kind === 'click' || state.pending.size >= 40) flush(state);
  else if (state.pending.size === 1) state.flushTimer = setTimeout(() => flush(state), 200);
}

function disconnect(state) {
  const observer = state.observer;
  state.observer = null;
  if (observer) observer.disconnect();
  state.timers.forEach(clearTimeout);
  state.timers.clear();
}

export function observeCycle(page) {
  const state = sessions.get(page);
  if (!state || !page.cycleVisible || !uni.createIntersectionObserver) return;
  disconnect(state);
  page.$nextTick(() => {
    if (sessions.get(page) !== state || !page.cycleVisible || state.observer) return;
    try {
      const observer = uni.createIntersectionObserver(page, { observeAll: true, thresholds: [0, 0.5, 1] });
      state.observer = observer;
      observer.relativeTo(state.container).observe('.cycle-item', (entry) => {
        if (state.observer !== observer) return;
        const position = Number(entry.dataset.position);
        if (entry.intersectionRatio < 0.5) {
          clearTimeout(state.timers.get(position));
          state.timers.delete(position);
        } else if (!state.seen.has(position) && !state.timers.has(position)) {
          state.timers.set(position, setTimeout(() => {
            state.timers.delete(position);
            enqueue(state, position, 'seen');
          }, 1000));
        }
      });
    } catch {
      disconnect(state);
    }
  });
}

export function stopCycle(page, discard = false) {
  const state = sessions.get(page);
  if (!state) return;
  disconnect(state);
  flush(state);
  if (discard) sessions.delete(page);
}

export function clickCycle(page, position) {
  const state = sessions.get(page);
  if (state) {
    state.openedDetail = true;
    enqueue(state, position, 'click');
  }
}

export function staleCategory(page) {
  const state = sessions.get(page);
  if (!state) return false;
  const returning = state.openedDetail;
  state.openedDetail = false;
  return !returning && Date.now() >= state.expires;
}

export function cycleParams(page, category, number) {
  if (number === 1) stopCycle(page, true);
  if (!category || page.activeSort !== 'sales' || page.keyword) return {};
  if (number === 1) return { category_cycle: true };
  const state = sessions.get(page);
  return state ? { category_cycle: true, cycle_slot: state.slot, cycle_cursor: state.cursor } : {};
}

export function acceptCycle(page, category, result, container) {
  const previous = sessions.get(page);
  // A long pause or a settings change can invalidate the pinned order.
  if (previous && previous.slot !== result.cycle_slot) return false;
  if (!result.cycle_slot) return true;
  const state = previous || {
    expires: Date.now() + result.cycle_ttl * 1000,
    category, container, slot: result.cycle_slot, timers: new Map(),
    pending: new Map(), seen: new Set(), click: new Set(),
  };
  state.cursor = result.cycle_cursor;
  sessions.set(page, state);
  page.pageTotal = result.cycle_more ? Math.max(page.page + 1, page.pageTotal) : page.page;
  page.$nextTick(() => {
    if (sessions.get(page) === state) observeCycle(page);
  });
  return true;
}
