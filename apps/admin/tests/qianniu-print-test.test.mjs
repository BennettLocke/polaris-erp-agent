import test from 'node:test';
import assert from 'node:assert/strict';
import { printTestAction, printTestNotice, purchaseTimeout } from '../src/qianniuPrintTest.ts';

const state = {
  config: { target_group: '北极星测试群', send_warnings: false },
  warning: true,
  preview_text: '过期的缓存清单',
};
const available = { busy: false, dirty: false, ready: true, paused: false };

test('only silent print tests extend the purchase request timeout', () => {
  assert.equal(purchaseTimeout('qianniuPrintTest'), 35000);
  for (const op of [undefined, 'qianniuPrintPreview', 'qianniuPrintSave', 'pause', 'qianniuPrintTest2']) {
    assert.equal(purchaseTimeout(op), 12000);
  }
});

test('a warning snapshot allows a fresh test and stays out of the confirmation', () => {
  const action = printTestAction(state, available);
  assert.equal(action.disabled, false);
  assert.equal(action.question, '确认静默刷新千牛并向北极星测试群试发刷新后的清单？最多等待 28 秒，0 单不发送。');
  assert.ok(!action.question.includes(state.preview_text));
  for (const flag of ['busy', 'dirty', 'ready', 'paused']) {
    assert.equal(printTestAction(state, { ...available, [flag]: !available[flag] }).disabled, true);
  }
});

test('only the exact test group is eligible', () => {
  for (const target_group of ['', '北极星测试群2', '正式工作群']) {
    const action = printTestAction({ ...state, config: { ...state.config, target_group } }, available);
    assert.equal(action.disabled, true);
    assert.equal(action.hint, '试发仅限北极星测试群');
  }
});

test('zero orders are reported separately from queued jobs', () => {
  const result = { ok: true, job_id: null, nothing_to_print: true, qianniuPrintReminder: state };
  assert.equal(printTestNotice(result), '已核实待打印 0 单，无需发送');
  assert.equal(printTestNotice({ ok: true, job_id: '1' }), '已加入队列，请核对发送记录');
});
