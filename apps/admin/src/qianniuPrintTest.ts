export function purchaseTimeout(op?: string) {
  return op === "qianniuPrintTest" ? 35000 : 12000;
}

export function printTestAction(
  state: { config: { target_group: string } },
  { busy, dirty, ready, paused }: { busy: boolean; dirty: boolean; ready?: boolean; paused: boolean },
) {
  const group = state.config.target_group;
  const allowed = group === "北极星测试群";
  return {
    disabled: busy || dirty || !ready || !allowed || paused,
    hint: !allowed ? "试发仅限北极星测试群" : dirty ? "请先保存设置" : group,
    question: "确认静默刷新千牛并向北极星测试群试发刷新后的清单？最多等待 28 秒，0 单不发送。",
  };
}

export function printTestNotice(result: { nothing_to_print?: boolean }) {
  return result.nothing_to_print === true ? "已核实待打印 0 单，无需发送" : "已加入队列，请核对发送记录";
}
