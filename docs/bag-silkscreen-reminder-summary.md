# 提袋丝印工单定时提醒汇总

桌面端在每个提醒节点调用一次，只读接口本身不发消息。沿用 UV 的环境变量 `SJAGENT_AGENT_READ_TOKEN`，在请求头传 `X-SJ-Agent-Token` 或 `Authorization: Bearer <token>`。无需网页登录。

```http
GET /api/workflow/orders/bag-silkscreen-reminder-summary?slot=morning&morning_time=08:30&as_of=2026-12-24T08:30:00&scope=bag_only
X-SJ-Agent-Token: <token>
```

| 查询参数 | 约定 |
| --- | --- |
| slot | 必填，傍晚 evening、晚间 night、晨间 morning |
| morning_time | 必填，上海时间 HH:mm，每天晨间提醒节点 |
| as_of | 可选，默认上海当前时间，格式 YYYY-MM-DDTHH:mm:ss，也可用空格代替 T |
| date | 可选，YYYY-MM-DD，须与 as_of 同日 |
| scope | 可选，默认且仅允许 bag_only，含手工建单与来源工单同步的丝印单 |

```json
{
  "ok": true,
  "date": "2026-12-24",
  "generated_at": 1798072200,
  "scope": "bag_only",
  "reminder": {
    "slot": "morning",
    "cycle_start": "2026-12-23 08:30:00",
    "as_of": "2026-12-24 08:30:00",
    "unmade_total": 1,
    "cycle_made": 3,
    "unmade_items": [
      {"id": 4, "customer_name": "示例茶庄", "goods_name": "半斤礼盒提袋", "color": "墨绿", "quantity": "120"}
    ]
  }
}
```

- `generated_at` 是响应生成时的 Unix 秒数。晨间从昨天晨间节点起算，傍晚和晚间从当天晨间节点起算，节点前试发从昨天起算。区间为 `(cycle_start, as_of]`，精确到秒。
- 以 `bag_print_workorders` 为准，按丝印单 ID 计数。`unmade_total` 包括截至触发时所有日期的 waiting 和历史 printing，排除取消、删除、已完成及尚未创建的单。无积压时明细为空数组。
- `cycle_made` 只计周期内完成且截至触发时仍为 done 的单。按 `events_json` 追加顺序读取 complete 的 at，兼容 waiting 一步完成和 printing 完成。withdraw 撤回后排除，再次完成只算一次。编辑和来源同步不会刷新完成时间，无完成事件不推算。回放使用当前客户、规格和颜色，已物理删除的单无法还原。
- `unmade_items` 按丝印单 created_at、id 升序，固定最多 15 条。剩余条数为总数减数组长度。id 是丝印单 ID，goods_name 为 bag_spec。quantity 原样字符串化 qty，保留已有小数和单位，不补单位。当前表为无符号整数，录单仅允许正整数。
- color 优先取丝印单 color_name（同步建单时已复制礼盒颜色）。去空白后为空时，按 source_workflow_order_id 关联 workflow_order.id，取礼盒工单 color_snapshot。无关联或无颜色返回空字符串。color_hex 有界面默认值，不据此猜色。无需配送字段。
- 鉴权失败返回 HTTP 401 `{"ok":false,"error":"unauthorized"}`。参数错误返回 HTTP 400，error 为 invalid_slot、invalid_morning_time、invalid_as_of、invalid_date 或 invalid_scope。查询失败返回 HTTP 500，error 为 summary_failed。
