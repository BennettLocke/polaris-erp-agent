import { canAdvance, rollbackLabel, teaRollback } from '../src/components/business/orders/progress.ts';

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
  expect(rollbackLabel('bag', false)).toBe('取消开始');
  for (const line of ['uv', 'bag']) expect(rollbackLabel(line, true)).toBe('取消完成');
  expect(['received', 'waiting', 'done', 'canceled'].map(teaRollback)).toEqual([null, 'unqueue', 'reopen', null]);
});
