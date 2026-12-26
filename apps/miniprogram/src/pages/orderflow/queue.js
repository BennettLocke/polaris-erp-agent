const stages = {
  uv: [
    ["待制作", "制作完成"],
    ["待配送", "配送完成"],
  ],
  tea: [
    ["已接收", "转待包茶"],
    ["待包茶", "完成包茶"],
  ],
  bag: [
    ["待印刷", "开始印刷"],
    ["印刷晾干中", "确认完工"],
  ],
};

export function jobView(row) {
  const [state, action] =
    row.phase === "done" ? ["已完成", ""] : stages[row.line][row.phase === "waiting" ? 0 : 1];
  return { ...row, key: row.line + "-" + row.id, state, action };
}

export function queueTiles(counts) {
  const result = Object.entries({ uv: "UV制作", tea: "包茶", bag: "提袋印刷" }).map(([id, label]) => {
    const count = counts.find((row) => row.line === id);
    return { id, label, pending: count?.pending || 0, urgent: count?.urgent || 0 };
  });
  return [
    {
      id: "all",
      label: "全部待办",
      pending: result.reduce((n, row) => n + row.pending, 0),
      urgent: result.some((row) => row.urgent),
    },
    ...result,
  ];
}

export function actionRequest({ id, line, phase, revision }) {
  const start = phase === "waiting";
  if (line === "uv")
    return { url: "/api/workflow/orders/" + id + "/status", data: { field: "stage", value: start ? 4 : 5 } };
  const tea = line === "tea";
  return {
    url: (tea ? "/api/tea-orders/" : "/api/bag-print-orders/") + id + "/action",
    data: { revision, action: start ? (tea ? "queue" : "start") : "complete" },
  };
}
