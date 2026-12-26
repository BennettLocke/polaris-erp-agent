import { bagProgress, bagSteps, canAdvance, rollbackLabel, teaRollback } from '../src/components/business/orders/progress.ts';

const lines = ['uv', 'tea', 'bag'];
for (const [role, scopes] of Object.entries({
  admin: lines, designer: lines, uv_staff: ['uv'], screen_staff: ['bag'], tea_staff: ['tea'], customer: [],
})) {
  test(role + ' progress follows server permissions and scopes', () => {
    const user = { permissions: ['工单推进'], workorder_scopes: scopes };
    expect(lines.filter(line => canAdvance(user, line))).toEqual(scopes);
    expect(canAdvance({ ...user, permissions: ['开单'] }, 'uv')).toBe(false);
  });
}

test('undo distinguishes production from completion and excludes void tea orders', () => {
  expect(rollbackLabel('uv', false)).toBe('取消制作完成');
  expect(rollbackLabel('bag', false)).toBe('');
  for (const line of ['uv', 'bag']) expect(rollbackLabel(line, true)).toBe('取消完成');
  expect(['received', 'waiting', 'done', 'canceled'].map(teaRollback)).toEqual([null, 'unqueue', 'reopen', null]);
});

test('screen print has one pending step, including historical printing records', () => {
  expect(bagSteps).toEqual(['已下单', '待印刷', '已完成']);
  expect(bagProgress('printing')).toEqual(bagProgress('waiting'));
  expect(bagProgress('waiting')).toMatchObject({pending:true, step:1, undo:''});
  expect(bagProgress('done')).toMatchObject({pending:false, step:2, undo:'取消完成'});
  expect(['waiting', 'printing', 'done', 'canceled'].filter(status => bagProgress(status).pending))
    .toEqual(['waiting', 'printing']);
});
