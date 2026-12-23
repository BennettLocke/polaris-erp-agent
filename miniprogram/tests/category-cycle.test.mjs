import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function harness() {
  const calls = [], timers = new Map();
  let serial = 0, callback;
  const ctx = {
    request: async (path, options) => calls.push(options.data),
    uni: {
      createIntersectionObserver() {
        return { relativeTo() { return this; }, observe(selector, cb) { callback = cb; }, disconnect() {} };
      },
    },
    setTimeout(fn, ms) { timers.set(++serial, { fn, ms }); return serial; },
    clearTimeout(id) { timers.delete(id); },
  };
  const source = readFileSync(new URL('../src/utils/category-cycle.js', import.meta.url), 'utf8');
  vm.runInNewContext(source.replace(/^import .*$/gm, '').replaceAll('export function', 'function'), ctx);
  const page = { cycleVisible: true, activeSort: 'sales', page: 1, pageTotal: 1, $nextTick: cb => cb() };
  return { ctx, page, calls,
    entry(position, intersectionRatio) { callback({ dataset: { position }, intersectionRatio }); },
    tick(ms) { for (const [id, t] of [...timers]) if (t.ms === ms) { timers.delete(id); t.fn(); } },
  };
}

test('both category paths opt in, never the home feeds or keyword, price, newest', () => {
  const { ctx, page } = harness();
  const src = path => readFileSync(new URL('../src/pages/' + path + '.vue', import.meta.url), 'utf8');
  assert.match(src('product/list'), /cycleParams\(this, this.categoryId, page\)/);
  assert.match(src('category/index'), /cycleParams\(this, this.activeId, page\)/);
  assert.doesNotMatch(src('home/index'), /cycleParams|category_cycle/);
  assert.equal(ctx.cycleParams(page, 2, 1).category_cycle, true);
  for (const extra of [{ activeSort: 'latest' }, { activeSort: 'price_asc' }, { keyword: '喜悦' }]) {
    assert.equal(ctx.cycleParams({ ...page, ...extra }, 2, 1).category_cycle, undefined);
  }
  assert.equal(ctx.cycleParams(page, '', 1).category_cycle, undefined);
});

test('pagination uses pinned slot and cursor even after hide; refresh resets', () => {
  const { ctx, page } = harness();
  ctx.acceptCycle(page, 2, { cycle_slot: 8, cycle_cursor: 21, cycle_more: true }, '.content');
  ctx.stopCycle(page);
  assert.equal(page.pageTotal, 2);
  assert.equal(ctx.cycleParams(page, 2, 2).cycle_slot, 8);
  assert.equal(ctx.cycleParams(page, 2, 2).cycle_cursor, 21);
  assert.equal(ctx.acceptCycle(page, 2, { cycle_slot: 9 }, '.content'), false);
  assert.equal(ctx.cycleParams(page, 2, 1).cycle_slot, undefined);
});

test('only visible cards count for 1s; cancel on hide and deduplicate clicks', () => {
  const { ctx, page, calls, tick, entry } = harness();
  ctx.acceptCycle(page, 2, { cycle_slot: 8 }, '.content');
  entry(0, 0.5); entry(1, 0.9); entry(1, 0.3); entry(2, 0.49);
  tick(1000); tick(200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].events.length, 1);
  assert.equal(calls[0].events[0].position, 0);
  assert.equal(calls[0].events[0].seen, true);
  ctx.clickCycle(page, 0); ctx.clickCycle(page, 0);
  assert.equal(calls[1].events[0].click, true);
  entry(1, 1); ctx.stopCycle(page); tick(1000); tick(200);
  assert.equal(calls.length, 2);
});

test('returning from detail retains order while a new tab visit refreshes an expired order', () => {
  const { ctx, page } = harness();
  ctx.acceptCycle(page, 2, { cycle_slot: 8, cycle_ttl: -1 }, '.content');
  ctx.clickCycle(page, 1);
  ctx.stopCycle(page);
  assert.equal(ctx.staleCategory(page), false);
  assert.equal(ctx.staleCategory(page), true);
});
