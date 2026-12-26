const stages = {
  uv: [
    ["待制作", "制作完成"],
    ["待配送", "配送完成"],
  ],
  tea: [
    ["待包茶", "确认接收"],
    ["包茶中", "确认完工"],
  ],
  bag: [["待印刷", "完成"]],
};

export const lines = { uv: 'UV', tea: '包茶', bag: '丝印' };

export function productionLines(scopes) {
  if (!scopes || scopes.length < 2) return [];
  return [{ label: '全部', value: 'all' }, ...scopes.map(value => ({
    value, label: lines[value],
  }))];
}

export function productionFilters(line) {
  const labels = { uv: ['待制作', '待配送'], tea: ['待包茶', '包茶中'], bag: ['待印刷'] };
  const [waiting, printing] = labels[line] || ['待处理', '进行中'];
  return [
    { value: 'all', label: '全部' },
    { value: 'waiting', label: waiting },
    ...(printing ? [{ value: 'printing', label: printing }] : []),
    { value: 'urgent', label: '加急' },
    { value: 'done', label: '已完成' },
  ];
}

export function jobView(row) {
  const done = row.phase === 'done';
  const first = row.phase === 'waiting' || row.line === 'bag';
  const [state, action] = done ? ['已完成', ''] : stages[row.line][first ? 0 : 1];
  const base = {
    ...row, key: row.line + '-' + row.id, state, action,
    rollback: done ? '取消完成' : row.phase === 'printing'
      ? { uv: '取消制作完成', tea: '取消接收' }[row.line] : '',
    priority_text: row.urgent ? '加急' : '',
    status_key: done ? 'done' : first ? 'pending_make' : 'pending_delivery',
    goods_name: row.bag_spec, goods_color: row.color_name,
    created_at: String(row.created_at || '').slice(0, 16),
  };
  if (row.line === 'uv') return base;
  const bag = row.line === 'bag';
  const fields = bag ? [
    ['客户', row.customer_name], ['提袋规格', [row.bag_spec, row.bag_size].filter(Boolean).join(' · ')],
    ['提袋颜色', row.color_name], ['印刷数量', row.qty], ['丝印工艺', row.craft], ['网版编号', row.plate_no],
  ] : [
    ['客户', row.customer_name], ['茶品', row.bag_spec], ['每泡克重', row.craft],
    ['包茶总量', row.qty], ['泡袋', row.bag_name], ['礼盒', row.box_name],
  ];
  const labels = bag ? ['已下单', '待印刷', '已完成'] : ['已下单', '待包茶', '包茶中', '已完成'];
  return {
    ...base, fields: fields.map(([label, value]) => ({ label, value: value || '—' })),
    steps: labels.map(label => ({ key: label, label })),
    progress_level: done ? labels.length : first ? 2 : 3,
  };
}

export function actionRequest({ id, line, phase, revision }, undo = false) {
  if (!lines[line]) return null;
  if (undo) {
    if (!['printing', 'done'].includes(phase)) return null;
    const done = phase === 'done';
    if (line === 'uv')
      return { url: '/api/workflow/orders/' + id + '/status', data: { field: 'stage', value: done ? 4 : 2 } };
    if (line === 'tea')
      return { url: '/api/tea-orders/' + id + '/action', data: { revision, action: done ? 'reopen' : 'unqueue', reason: done ? '取消完成' : '取消接收' } };
    return { url: '/api/bag-print-orders/' + id + '/action', data: { revision, action: 'withdraw' } };
  }
  if (!['waiting', 'printing'].includes(phase)) return null;
  const start = phase === "waiting";
  if (line === "uv")
    return { url: "/api/workflow/orders/" + id + "/status", data: { field: "stage", value: start ? 4 : 5 } };
  const tea = line === "tea";
  return {
    url: (tea ? "/api/tea-orders/" : "/api/bag-print-orders/") + id + "/action",
    data: { revision, action: tea && start ? "queue" : "complete" },
  };
}
