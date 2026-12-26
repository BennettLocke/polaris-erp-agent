# UV 提醒汇总接口

沿用 GET /api/workflow/orders/uv-reminder-summary 与 X-SJ-Agent-Token 鉴权。未传新参数时完全沿用旧响应。三时段客户端示例

```http
GET /api/workflow/orders/uv-reminder-summary?slot=morning&morning_time=08:30&as_of=2026-12-03T08:30:00&scope=uv_only
```

- slot 与 morning_time 成对传入。evening 为傍晚，night 为晚间，morning 为晨间。morning_time 使用上海时间 HH:mm。
- as_of 可省略，默认上海当前时间。显式传值使用上海本地 YYYY-MM-DDTHH:mm:ss。date 若传入，须与 as_of 同日。
- 晨间从前一天晨间节点起算，其他时段从当日晨间节点起算（晨间节点前试发则从前一天起算）。区间左开右闭，按秒计算。
- 新模式默认 scope=uv_only，沿用原有备注、颜色、商品名包含 UV 的筛选。显式指定 all 或 exclude_screen_print 会沿用相应范围。旧模式仍默认 all。
- 原 counts、today_unmade_items、yesterday_unmade_items 保留原语义。limit 只控制旧明细。新模式额外返回如下 reminder 对象，按下单时间、工单 ID 升序，最多 15 条，余量为 unmade_total 减去数组长度。

```json
{
  "reminder": {
    "slot": "morning",
    "cycle_start": "2026-12-02 08:30:00",
    "as_of": "2026-12-03 08:30:00",
    "unmade_total": 1,
    "cycle_made": 3,
    "unmade_items": [
      {"id": 4, "customer_name": "示例客户", "goods_name": "礼盒", "color": "", "quantity": "10.25"}
    ]
  }
}
```

cycle_made 只计周期内有制作完成状态日志且截止时仍已制作的工单，每单最多一次。撤回配送、重复标记、一般编辑不算制作完成。无制作日志的历史单不以更新时间猜测完成时间。as_of 可回放有状态日志的制作进度，客户、商品及删除取消状态按当前记录读取，不能还原未记录的历史编辑。
