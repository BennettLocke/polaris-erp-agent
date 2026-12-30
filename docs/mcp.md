# 北极星远程 MCP 只读通道

在受信任的内部助手配置 HTTPS 地址 `https://<业务域名>/mcp`，选择 Streamable HTTP。密钥持有人能查询内部业务摘要，请勿分享给外部客户。禁用后所有请求返回 403。桌面网关不接受此通道或策略。

## 部署与日志

沿用现有 Flask 应用和 Agent。无需安装 MCP SDK、增加进程或迁移数据库。在服务环境中配置下列变量，重启后生效。

|变量|用途|
|---|---|
|POLARIS_MCP_ENABLED|默认 0，仅 1 或 true 启用|
|POLARIS_MCP_TOKEN|必填，单独用 `openssl rand -hex 32` 生成并保密。空值或不足 32 字节均拒绝|
|POLARIS_MCP_USER|可选审计标识，默认 mcp_owner。最多 64 个字母、汉字、数字、点、下划线或连字符|

首选 `Authorization: Bearer <token>`。仅支持一个 URL 框的客户端可填 `https://<业务域名>/mcp?token=<URL 编码后的密钥>`。每个请求均需鉴权，有 Authorization 时仅使用该头。凭据不匹配返回 401。凭据可能留在客户端历史、云同步、代理日志或监控中。仅在确认全链路不记录原始 URL 和请求头时启用 URL 方式，泄漏时更换密钥并重启。

在已限定域名的 HTTPS server 引入 [Nginx 示例](../deploy/nginx/mcp.conf)，拒绝未知 Host，检查 `nginx -t`。后端仅监听回环地址。同步 Gunicorn 的超时须覆盖一次 Agent 多轮查询。示例关闭该路径访问日志并丢弃可能携带原始请求行的 Nginx 错误日志，应从应用审计和状态码监控故障。网关、CDN、WAF、Gunicorn、APM 也必须禁用原始请求采集，Gunicorn 如需访问日志只保留方法、路径、状态和耗时（如 `%(m)s %(U)s %(s)s %(D)s`），去掉查询串、完整请求行、Referer 和 Authorization。应用记录审计归属、工具名、是否拒绝、调用数和耗时。按现有会话目录的内部数据规则限制历史访问及保留期限。

## 调用约定

遵循 [MCP Streamable HTTP 规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)。POST 使用 UTF-8 JSON-RPC 2.0 单条消息，Content-Type 为 application/json，上限 64 KiB。建议同时声明 Accept 为 application/json 和 text/event-stream，也支持单独声明其一。若带 Origin，须匹配站点。

1. POST `initialize`，协商 2025-11-25、2025-06-18 或 2025-03-26，保存响应头 Mcp-Session-Id。
2. 后续请求带上该 ID 与协商的 MCP-Protocol-Version。发送无 id 的 `notifications/initialized`，成功返回 202 空响应。
3. 发送 `ping`、`tools/list` 或 `tools/call`。例如

   ```json
   {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"query_inventory","arguments":{"query":"西岳半斤还剩多少"}}}
   ```

4. DELETE 同一地址结束会话，204 后继续使用原 ID 返回 404，须重新初始化。会话与审计用户和密钥绑定，使用现有会话目录跨 worker 共享。客户端应串行发送同一会话的消息，退出时主动 DELETE。
5. POST 可返回单个 SSE 事件后关闭。没有主动推送，GET 返回 405。同步 worker 在持久连接期间无法处理其他请求，因此不提供 Legacy SSE 的 /mcp/sse 和 /mcp/messages。

## 工具和可见范围

四个入口只收一个 `query` 字符串（最多 2000 字符），全部交给 ChannelAgent。只读白名单在模型工具列表和执行时分别生效。写操作需要到企微或小程序确认。

|工具|数据边界|
|---|---|
|query_inventory|商品、礼盒和泡袋库存。Agent 选择库存工具后，优先真实名称，再按在售目录唯一同音或近音匹配，歧义保留原词|
|query_orders_and_shipping|销货单、进货明细、未打单、工单交付、UV、丝印、包茶。发货取 ERP 工单交付标记，无承运商实时轨迹|
|query_customer_and_designs|按关键词查询客户编号、登记时间、状态及近期订单，按客户或单号查设计版本和分享次数。只读打开现有 SJAGENT_STUDIO_ARCHIVE 下的 archive.sqlite3，不生成链接|
|ask_polaris|读取 SJWIKI_DIR（默认 /opt/sjwiki）的 index.md 和指定全文，标准售价使用 query_product_price，禁止进价、底价和财务流水|

本地复验用 `python -m pytest -q -s tests/test_mcp_channel.py tests/test_channel_true_agent.py`。测试通过回环 HTTP 和临时数据运行，外部模型由可重复的工具调用脚本替代。
