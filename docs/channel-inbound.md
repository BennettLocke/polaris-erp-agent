# 北极星桌面通道接入

外部 AI 通过独立鉴权的 [MCP 只读通道](mcp.md) 接入。此桌面接口保留原四种策略，拒绝 mcp 渠道及 mcp_readonly 策略。

桌面端用 HTTPS 同步调用 `POST /api/channel/inbound`，设置 `Content-Type: application/json`。接口只返回回复文本，桌面端负责回到原会话发消息。请自行按平台消息 ID 去重。

## 服务身份与角色

用 `X-SJ-Agent-Token: <服务密钥>` 或 `Authorization: Bearer <服务密钥>`，同时提供时优先非空的前者。服务端从环境变量 `SJAGENT_AGENT_READ_TOKEN` 读取并常量时间比对。不要使用后台 Cookie、个人令牌或小程序请求头。

**服务密钥允许选择全部四种策略。** 仅可信适配器可持有密钥。B 工位必须用平台稳定身份匹配全局管理员名单，仅对外部群或测试群中已核验管理员的 @ 指令选择 external_admin。身份不明时用 external_customer。禁止透传聊天文本、昵称或用户指定的 policy，禁止把接口代理成客户可直接调用的公开服务。网关本身不持有管理员名单。

|必填字符串|说明|
|---|---|
|channel|1–48 字符，小写字母开头，其余为小写字母、数字、下划线或连字符。企微用 wecom_desktop，千牛用 qianniu_desktop|
|policy|下表四选一，区分大小写|
|chat_id|平台稳定群 ID 或私聊会话 ID，最多 256 字符|
|sender_id|发送者稳定 ID，最多 256 字符|
|sender_name|显示名，最多 256 字符，仅兼容接入，未参与授权或提示词|
|content|去掉机器人 @ 前缀后的纯文本，最多 2000 字符|

所有字段均不可为空白。会话锁按 `ch_<channel>_<chat_hash12>_<user_hash12>` 隔离，两个摘要分别取原始 ID 的 UTF-8 SHA-256 前 12 位十六进制。锁在单进程内生效。上下文随调用结束恢复，不恢复后台待确认操作。

|策略|允许范围|
|---|---|
|internal_readonly|授权内部群。商品标准售价、库存、脱敏销售单、工单、工作流、群知识库、问答。官方机器人沿用原 WS 入口和群授权|
|external_admin|与内部只读相同|
|external_customer|客户问答与公开知识库|
|qianniu_cs|预留商品答疑和首响，仅客户问答与公开知识库。qianniu_desktop 仅允许此策略|

所有策略禁止写入、成本和利润查询。内部问答仅引用 raw/wecom/，客户问答仅引用 raw/customer/。没有商品名时请用户补充商品名或 SKU。库存最多展示前十条可用量，含仓库和单位。

内部查价通过 `query_product_price` 按品名、系列、规格、颜色或 SKU 实时查询，按商品分组展示最多 12 款在售 SKU 的标准售价和计价单位。只读 `retail_price`，不回退到底价或客户历史价。未匹配时仅提示相近商品名。客户策略均不暴露此工具。

## 请求与响应示例

```http
POST /api/channel/inbound HTTP/1.1
Content-Type: application/json
Authorization: Bearer <服务密钥>

{
  "channel": "wecom_desktop",
  "policy": "external_admin",
  "chat_id": "group-01",
  "sender_id": "staff-02",
  "sender_name": "店员",
  "content": "查一下喜悦库存"
}
```

```json
{
  "ok": true,
  "reply": "可用库存\n喜悦 红 A1 · 店 可用 12套",
  "channel": "wecom_desktop",
  "policy": "external_admin",
  "denied": false,
  "reason": "",
  "elapsed_ms": 123
}
```

HTTP 200 表示处理完成。ok 为布尔值，reply 为可直接展示的字符串，channel 和 policy 回显请求值，elapsed_ms 为服务端处理毫秒数（整数，含锁等待）。denied 表示策略拒绝，此时 reason 为 policy_denied，否则为空字符串。拒绝也返回 200，只显示 reply，禁止换策略重试。查无记录、需要补充信息或查询暂不可用也可能返回 200，请勿将 ok 作为有库存或已送达的证明。

|HTTP|错误 JSON 中的 error|处理|
|---|---|---|
|400|invalid_request 或 invalid_channel_or_policy|检查 JSON 类型、字段、长度、策略及渠道组合|
|401|unauthorized|核对服务端配置和请求头，未配置密钥时一律拒绝|
|503|agent_unavailable|Agent 尚未初始化，稍后重试|

错误示例为 `{"ok":false,"error":"unauthorized"}`。不要向客户显示凭据、请求头或内部错误。
