# 企业微信智能机器人

使用本企业内部智能机器人的 API 长连接。指定内部工作群继续通过 @ 提问，群成员无需绑定个人账号。单聊默认关闭，可按企微可见范围开放或用成员白名单收窄。群推送、UV 群及提醒保持原状。

## 开通或撤销单聊

1. 仅使用本企业内部机器人。单聊准入不做实时通讯录查询，禁止用于跨企业或对外机器人。管理员在企微后台「安全与管理 → 管理工具 → 智能机器人」核对可见范围，或在电脑版企微「工作台 → 智能机器人 → 现有机器人 → 编辑 → 使用模式 → 多人使用 → 可使用成员」管理成员，保留必要的群权限。参见[成员设置说明](https://help.aliyun.cn/zh/starops/user-guide/connect-to-wecom)。
2. 在 `sjagent-wecom.service` 实际加载的环境文件中按下表配置。多个 EnvironmentFile 以最后覆盖变量的文件为准。按发布流程重启机器人服务后生效，无需更换机器人、修改 HTTP 服务或数据库。
3. 撤权时从企微可使用成员中移除。使用白名单时同步删除账号并重启。**清空最后一项前先将全员开关设为 0**，否则会扩大授权。账号转交前处理旧会话，员工离岗还应退出相关群。

| WECOM_ALLOWED_USER_IDS | WECOM_ALLOW_INTERNAL_DM | 单聊范围 |
| --- | --- | --- |
| 非空且全部合法，如 `staff_a,staff_b` | 任意 | 仅名单内可见成员。使用通讯录 UserID，区分大小写 |
| 含非法项、空项或通配符 | 任意 | 全部拒绝，不回退到全员 |
| 空或未配置 | `1` | 企微可见范围内本企业全体内部成员 |
| 空或未配置 | 其他或未配置 | 全部拒绝（默认） |

**关闭全部单聊**时设置 `WECOM_ALLOW_INTERNAL_DM=0`、清空 `WECOM_ALLOWED_USER_IDS` 并重启机器人。以上设置不影响群聊或主动推送。

### 协议与拦截排查

仅接收已认证长连接的 `aibot_msg_callback`。按[官方 SDK 消息定义](https://github.com/WecomTeam/aibot-node-sdk/blob/80615b987ef69c6028ad764924609247c0725955/src/types/message.ts)，单聊要求 `body.chattype=single`、`aibotid` 匹配当前机器人、`chatid` 缺省或为空，使用 `from.userid` 识别成员，无需 @。兼容 `create_time`、`response_url`、`quote` 和 `msgtype`，仅将当前文本交给模型。SDK 的 MessageFrom 只声明 userid，兼容额外的显示名 name，不参与授权。SDK 未声明本企业 corpid，服务端无可信企业 ID 可比对，遇到该字段保守拒绝。只通过 [aibot_respond_msg](https://github.com/WecomTeam/aibot-node-sdk) 透传原 `headers.req_id`，占位与最终帧共用 `stream.id`，结束时 `finish=true`。

在机器人日志搜索 `WeCom single blocked`。每个原因每 10 秒最多记录一次，keys 只列有限的字段名，不含字段值、正文或凭据。

| reason | 排查方向 |
| --- | --- |
| disabled | 白名单为空且全员开关不是字面值 1 |
| invalid_allowlist / not_in_allowlist | 名单存在无效项 / 成员未列入名单 |
| external | body 或 from 有外部联系人 ID、is_external、外部 chat_type、非 internal 的 user_type 或无法核验的 corpid |
| self | is_self 或 is_bot 标记 |
| invalid_envelope | 检查机器人 ID、会话类型、chatid、请求及消息 ID、发送者格式或 userid 与机器人 ID 冲突 |
| unknown_sender | from 出现未识别字段，按 keys 核对协议 |

单聊按 `wecom_d_<用户摘要>` 隔离，群聊按 `wecom_g_<群摘要>_<用户摘要>` 隔离。同一成员的单聊追问排队处理。文本沿用统一 Agent 的 `internal_readonly` 策略和输出脱敏，库存、标准售价、工单、销售单摘要、共享知识和内部 Wiki 只读，禁止 ERP 写入及对外发送。原生待办和泡袋操作另按下文授权。

## 部署

按仓库发布流程在合并后部署。依赖已有业务库、system_setting 表、模型配置和 websockets。服务需要出站访问 wss://openws.work.weixin.qq.com，不需要对外新增监听端口。

| 环境变量 | 含义 |
| --- | --- |
| WECOM_BOT_ID | 企微后台 Bot ID，必填 |
| WECOM_BOT_SECRET | 企微后台 Secret，必填，仅机器人进程需要 |
| WECOM_ALLOWED_CHAT_IDS | 内部群 chatid，英文逗号分隔，空值默认拒绝 |
| WECOM_ALLOW_INTERNAL_DM | 默认 0。白名单为空时仅 1 开放可见范围内的内部单聊 |
| WECOM_ALLOWED_USER_IDS | 可选内部成员 UserID，英文逗号分隔。非空优先，非法项拒绝全部单聊 |
| WECOM_PRODUCT_ADMIN_USERIDS | 允许单聊确认下架及恢复的内部 userid，英文逗号分隔，默认空值关闭 |
| WECOM_AUTO_LOCK_FIRST_GROUP | 默认 0。设为 1 且没有配置群、手工授权或移除记录时，首次群内 @ 文本回调锁定一个群 |
| POLARIS_WECOM_STATUS_FILE | 可选。企微非敏感心跳状态文件路径，默认 `data/agent_console/wecom_status.json`（权限 `0600`，不含任何密钥） |

企微独立进程（`sjagent-wecom.service`）会在启动、长连接建立/重连及每 30 秒心跳时原子写入 `wecom_status.json`（仅含连接状态、心跳时间、授权群数、私聊开关及 `secret_configured` 布尔值，严禁写入明文密钥）。主进程 `sjagent.service` 无需读取 `/etc/polaris/sjagent-wecom.env`，仅只读该状态文件即可在总控台准确展示「运行中 / 离线 / 心跳超时」。请确保 `sjagent-wecom.service` 与 `sjagent.service` 使用同一 Linux 用户，且 `data/agent_console` 目录归属该用户（权限 `0700` 或 `0750`）。

HTTP 和机器人使用相同白名单环境及同一业务库。修改环境后重启相关服务。使用现有 SJAGENT_CORE_DB_HOST、SJAGENT_CORE_DB_PORT、SJAGENT_CORE_DB_NAME、SJAGENT_CORE_DB_USER、SJAGENT_CORE_DB_PASSWORD。无需运行迁移。群状态保存在 system_setting 的 wecom_groups_v1 行。管理员移除优先于环境配置，重新 allow 可解除移除。

建议保持自动锁定关闭，先在指定内部群 @机器人，管理员核实登记 ID 后授权。自动模式依赖企微只向机器人投递被 @ 的群消息，无法从缺少群属性的回调独立确认群归属。开启前须在企微限制机器人使用范围，锁定后关闭开关。普通事件仅登记。禁止把外部群加入白名单。

安装 deploy/systemd/sjagent-wecom.service 至 /etc/systemd/system/，确保与 HTTP 进程同一 Linux 用户，按实际情况设置 User 和 Group。执行 systemctl daemon-reload 和 systemctl enable --now sjagent-wecom。仅运行一个实例，入口为 python main.py --mode wecom。停用执行 systemctl disable --now sjagent-wecom。检查 journalctl -u sjagent-wecom 及后台测试推送回执。

## 使用与验收

- 后台管理员登录会话 GET /api/wecom/groups，查看 registered 和 allowed。POST /api/wecom/groups 提交 JSON `{"action":"allow","chat_id":"群ID"}`，撤销使用 remove。
- POST /api/wecom/test-push 提交 JSON `{"chat_id":"群ID"}`，收到企微成功回执才返回成功。确认群内收到了测试文案。
- 同机业务进程调用 `src.channels.wecom.pusher.send_group(chat_id, content, msgtype="markdown")`。主动推群仅允许 Markdown，传 text 会抛出 ValueError，避免 aibot_send_msg 返回 40008。被动回复仍使用 aibot_respond_msg。超过 2048 字节时按 UTF-8 字符边界截断，提示后缀计入上限。返回 PushResult，仅读到成功 ACK 时为真，详见 ok、code、errcode、truncated。
- 在群中 @机器人发送「查岩味库存」「查销售单60」「查工单」「你好」。查询最多 10 条，查单仅返回编号、状态和数量。知识库仅将审核可群发的 Markdown 放入知识库 raw/wecom/，更新后重启机器人刷新缓存。常规问答使用现有模型。
- 在企微搜索机器人名称，授权成员直接发「喜悦半斤库存」「黄色呢」「多少钱」「验收流程是什么」，验证上下文及只读工具。文件、表情等不支持的回调及空白或超长文本仅提示发送文字。未授权成员不回复。发送同一问题到群，验证历史不串用。
- 验证群内未绑定成员仍可查询，删单、管理查询和成本查询均拒绝，未授权群不回复，撤销群授权后不能推送。会话审计采用群和人的哈希标识，消息去重窗口 10 分钟，最多 4096 条，重启后清空。

## 114 本机内部群告警

在 HTTP 服务配置独立随机密钥 `WECOM_INTERNAL_PUSH_TOKEN`，与本机调用方安全共享。仅在 HTTP 服务设置固定目标 `WECOM_INTERNAL_ALERT_CHAT_ID`。任一为空即拒绝。核实目标是内部群，确认两进程的 `WECOM_ALLOWED_CHAT_IDS` 和业务库一致，或通过管理员授权。HTTP 和 WS 发送前各查一次名单。机器人将明确标为外部群的回调 ID 保存在 wecom_groups_v1 的 external 列表，排除优先于 allow。历史回调没有持久化此标记，启用前须人工核实群归属。两服务同步更新并重启，push.sock 回执已改为单行 JSON。

调用方直连回环地址，POST `/api/internal/wecom/push-group`，使用 `Authorization: Bearer <独立密钥>` 和 `Content-Type: application/json`。来源及 X-Forwarded-For、X-Real-IP 的每个地址只接受 127.0.0.1 或 ::1。不要传会话、群 ID、异常详情或凭据。

```json
{"event_id":"purchase-123","title":"进货通知未发送成功","lines":["请核对通知状态"],"url":"https://example.org/orders/123"}
```

event_id 为 1 至 128 个可打印字符，仅用于关联日志，不提供幂等保证。title 和 lines 中每项均须非空，至少一项。url 可省略，仅接受 HTTP(S) 无凭据链接。成功返回 200 和 `{"ok":true,"event_id":"purchase-123","truncated":false}`。失败返回 ok=false 和 code。400 参数非法，403 来源、密钥或目标不合规，503 wecom_offline 表示套接字或长连接不可用，504 ack_timeout 表示结果未知，须先核实再决定是否重发，502 wecom_rejected 附企微 errcode。

在 114 所有公网 HTTP/HTTPS server 引入 `deploy/nginx/internal.conf`。用 nginx -T 检查不存在更具体的反代或改写绕过限制，nginx -t 校验后再重载。确认公网 POST 在 Nginx 直接返回 403、无 upstream，同时禁止公网直连应用端口。仅从本机直连应用验收。

## 智能体中心语音验收（#252）

- 复用[企微长连接消息结构](https://github.com/WecomTeam/aibot-node-sdk/blob/main/src/types/message.ts)，单聊接收 `voice.content`，单聊和已授权群支持文字引用 `quote.voice.content`。群内仍须 @机器人。仅使用服务端转写，无需下载音频。引用内容与本轮文字合计受 2000 字上限约束。
- 114 沿用锁文件中的 `pypinyin==0.55.0`。在服务虚拟环境执行 `python -c "import pypinyin; print(pypinyin.__version__)"`。无需新依赖、表或密钥。进程按需缓存 240 秒，来源为有效商品系列及标题、客户与加工厂、总控台单聊备注和已验证私聊显示名、现有通讯录搜索返回的姓名和别名。未出现过且无本地备注的员工，首次可能需要提供文字全名。行业词集中在 `src/core/wecom_voice.py`。
- 用授权成员单聊说「查一下洗月礼盒还有多少」「查炮带库存」，检查终帧首行仅出现一次「🎙️ 识别为」，转写保留原话。敏感内容遮蔽，过长回显会截短以留出正文。追问「黄色呢」核对历史。总控台查看 `[voice]` 和 `[quote.voice]` 标记。再分别在单聊和授权群引用语音追问，在未授权群及未授权账号验证静默。
- 音近候选最多八条，交给 Agent 判断。群里仅提示商品及行业词。单聊可用转写中的客户名或召回的候选全名精确筛选销售单，返回字段仍限原脱敏摘要。无结果时核对候选再查询。
- 用具有指派权限的测试账号说「让小夜明天早点来」，核对同音人选、未产生待办，再用文字写明唯一接收人、内容和日期，检查仅创建一次且截止日期为上海明天。引用语音、词库异常、存在音近候选、缺少明确指派人或标题、日期无法核实时均要求用文字明确操作。无指派人的个人待办和勾选完成也请使用文字。群聊不开放待办。

## 企微原生待办（总管事项 #240）

### 接入依据

沿用 `sjagent-wecom.service` 的长连接接收消息。通过既有 Python 依赖 httpx 单独请求企微 CLI 网关，无需 Node、CLI 常驻进程、额外密钥或扫码。依据官方 [签名交换](https://github.com/WecomTeam/wecom-cli/blob/e65c6a09421a5c24d6d539f104c5ea08c229d44f/crates/wecom-cli/src/auth/bootstrap.rs)、[网关封装](https://github.com/WecomTeam/wecom-cli/blob/e65c6a09421a5c24d6d539f104c5ea08c229d44f/crates/wecom-cli/src/transport/catalog.rs) 和 [待办定义](https://github.com/WecomTeam/wecom-cli/tree/e65c6a09421a5c24d6d539f104c5ea08c229d44f/skills/wecomcli-todo)，用现有 BotID 与 Secret 签名调用 `/cgi-bin/aibot/cli/get_cli_config`（bind_source=1），Bearer 仅在单次工具执行内存中使用。通过官方 @wecom/cli 1.3.6 在线发现确认 POST 路径为 `/cli/contact/users/search` 和 `/cli/todo/{create,list,get,update,finish}`。协议与公开发现接口已核验，目标机器人的实际业务权限、人员可见范围和端侧提醒需上线验收。

[Issue #114](https://github.com/WecomTeam/wecom-cli/issues/114) 中维护者说明业务权限到期应在原机器人管理页续期。不要执行扫码初始化、重建或更换机器人。业务授权可能约 7 天到期。遇 850003 或 853004 时工具提示检查原授权，后者也可能是 CLI 令牌失效。下次操作重新换令牌，不自动重放写入。进程内 `src.core.tools.wecom_gateway.authorization_status()` 返回最近观测状态、错误码与时间戳，启动时为 unknown，未接定时告警。

### 待办权限与员工指派

在企微服务环境中配置，重启机器人服务后生效。先确认成员在机器人内部可见范围且已通过上面的单聊准入。待办授权不会扩大原单聊范围，也不改变 ERP 权限。

| 来源 | 可用的企微工具 |
| --- | --- |
| 已认证的网站管理员、单个 `WECOM_TODO_ADMIN_USERID` 对应的内部私聊 | 创建、列表、详情、更新、完成、通讯录搜索共六项，可建个人待办 |
| `WECOM_TODO_CREATE_USERIDS` 指定的内部私聊 | 仅创建，必须在本轮原话中明确指定至少一名接收人。不能单独搜索通讯录、查看、修改或完成待办 |
| 群聊、外部来源、其他员工 | 无 |

例如设置 `WECOM_TODO_CREATE_USERIDS=88888`。多个经核验的内部 userid 用英文逗号分隔，区分大小写，空值默认关闭。若使用 `WECOM_ALLOWED_USER_IDS`，需在保留原成员的基础上包含该账号。不得填写姓名、通配符、群 chatid 或外部 ID。含空项、非法字符、`wm`、`wo`、`wr` 前缀或与 `WECOM_ALLOWED_CHAT_IDS` 重叠时整份创建名单失效。群消息和带 chatid 的单聊不会获得权限。管理员同时入名单时保留完整权限，撤销时核对两个变量。

创建时内部按姓名查找，用 `["小彬", "彬"]` 做 list 模式搜索，姓名或别名中的独立词段可匹配「设计师:小彬」。结果不完整、无匹配或多人匹配时不写入。入站私聊 userid 与出站通讯录返回的 `wo…` 分派人 ID 用途不同。按 [官方 CLI 1.3.6 创建规范](https://github.com/WecomTeam/wecom-cli/blob/e65c6a09421a5c24d6d539f104c5ea08c229d44f/skills/wecomcli-todo/references/todo-create.md)，创建者不会自动算作分派人。员工明确指派给机器人创建者时，在 `follower_ids` 中保留其去重后的 ID。仅管理员给自己记个人待办时可省略。审计以实际发起人 userid 生成 actor_masked，并记录 sender_id，不向标题追加账号。

### 114 发布与验收

1. 按 [发布更新流程](../README.zh-CN.md#发布更新流程) 核实远端、main、工作区、备份及已批准 SHA，只快进拉取已验证合入版本。无需新增依赖或迁移。
2. 企微工作台 → 智能机器人 → 现有「智能体中心」→ 权限，确认创建者为老板、待办与通讯录搜索授权有效，目标成员在可见范围。核对两个服务均能读取同一组 `WECOM_BOT_ID`、`WECOM_BOT_SECRET`，能通过 HTTPS 访问 qyapi.weixin.qq.com。仅在企微服务环境设置单个 `WECOM_TODO_ADMIN_USERID` 为经核验的老板私聊 userid，空值关闭私聊管理员授权。按需配置仅创建名单。原单聊白名单或内部可见范围仍须允许相应成员。网站普通与流式对话均以已认证的管理员角色授权，所有网站管理员均可使用。未确认的 ERP 操作期间禁用待办工具。
3. 按实际服务名与端口执行健康检查，随后在总控台查看企微心跳及工具审计。

```bash
sudo systemctl restart sjagent.service sjagent-wecom.service
sudo systemctl is-active sjagent.service sjagent-wecom.service
curl -fsS http://127.0.0.1:8080/health
sudo journalctl -u sjagent-wecom.service --since '5 minutes ago' --no-pager
```

4. 老板私聊「叫小叶明天下午 3 点跟进测试打样」。唯一命中后核对回执姓名、标题和上海时间 15:00，再由小叶在手机和电脑查看同一条原生待办，核对到期提醒并打勾。老板追问「查刚才的测试打样待办详情」，核对状态。另建测试条目验证网站管理员改期、勾选本人部分。只有明确要求全部完成时才传 finished_all。用未授权员工和内部群复测拒绝，再查一次库存。
5. 总控台备注来自 `agent_thread_alias` 的 `wecom_dm:<userid>`，只使用企微待办所需的 wo 前缀成员 ID。结果不完整、无匹配或多人时不写入，请用明确全名或唯一备注重新指定。编辑指派人会全量替换，单次支持 1 至 10 个称呼。默认「下班前」为上海时间 18:00，具体时刻开启到期提醒，仅日期按企微默认规则，未提供时间则无截止时间。超时后先查询核对再决定是否重试。

6. 仅创建员工私聊「叫小彬明天跟进测试打样」，核对工具审计中的员工 userid、回执接收人及日期。管理员核对该条详情中的分派人，并在老板手机和电脑分别检查同一待办及提醒。再用员工账号验证未指派、查询、改期和完成均被拒绝。CLI 本地校验和接口成功回执不能证明双端送达。


## 智能体中心拍照查泡袋与管理员下架

已授权内部成员可单聊发一张照片，再说「查一下这款泡袋还有多少库存」，也可用图文混排，或在图片链接有效期内引用照片发文字或语音。机器人回复一张原生 JPEG 对比图，展示前三个匹配款的主图、编号、色号和售价。库存按在架 SKU 与仓库查询可用量。每个机器人按成员分开保留识图结果 5 分钟，重启或换图后失效。新图即使下载失败也会清除旧确认单。普通问答继续走原通道。

- 仅管理员可以说「把这个泡袋下架」或「把第 1 个下架」。首款低于 80% 或领先第二款不足 5 个百分点时须先指定序号。阈值是初始操作规则，相似度不代表命中概率。
- 识图和下架确认都不发「正在查询…」占位。确认时机器人先向该管理员单聊发送单款图，再通过原回调回复一行可复制的确认指令。拉取主图、拼图、上传或发图失败时，文字明细包含主图链接（如有），确认指令单独占末行。被动文字回复失败时再主动补发一次 Markdown，回执超时可能造成文字重复。
- 请核对名称、SPU、在架 SKU 数量、色号和主图。须在识图后 5 分钟内单独发文字 `确认下架 51 839201`（数字以当次回复为准）。语音、引用、图文混排和口头同意无法执行。输错需重新发起。只允许正常在售的普通泡袋，按识图服务同一规则拦截空白袋。群、Web、MCP 和通用 Agent 均无此写工具。
- 管理员可单独发文字 `恢复上架 51`。ERP 同库 InnoDB 表 `wecom_pouch_snapshot` 记录 SPU、操作人、时间与全部 SKU 的 JSON 快照，包括编号、色号、删除时间、原始 is_listed 与 status。锁定商品和 SKU 后，快照与下架一次提交，仅改变有效在架 SKU。恢复仅使用最近一次未被恢复的最新快照，核对下架后的完整状态，新增、移除或状态冲突时拒绝覆盖。恢复后登记操作人及时间，原先停用、下架或删除的 SKU 保持原状。两种操作提交后均通知识图服务更新索引。企微审计 SQLite 另记录 wecom_pouch 操作及结果，隐藏确认码。
- 按[官方 SDK 解密实现](https://github.com/WecomTeam/aibot-node-sdk/blob/80615b987ef69c6028ad764924609247c0725955/src/crypto.ts)使用 Base64 解码的 32 字节密钥和前 16 字节 IV，AES-256-CBC 解密后逐字节校验 1 至 32 字节填充。只接受 JPEG、PNG、WEBP 文件头，下载上限 15 MiB。群、外部或未授权回调静默丢弃。不要开启原始长连接帧调试或打印密钥、带签名链接和图片。

长连接按[官方 SDK 的上传和收发实现](https://github.com/WecomTeam/aibot-node-sdk/blob/80615b987ef69c6028ad764924609247c0725955/src/client.ts#L324-L540)传临时素材，分片从 0 开始，逐片等 ACK。排查时查看 `aibot_msg_callback` 的入队结果、`upload_media` 的分片数和耗时，以及 `reply_media` 或 `send_media` 的错误码。验收须在手机上确认能点开大图、复制文字且无持续加载气泡，单看 `errcode=0` 无法确认客户端展示。

### 114 上线和真机验收

1. 按正式发布流程备份、核对批准的 main 提交和 ERP 实际库名。用 `scripts/ops/deploy_database_schema.py --only 030_wecom_pouch_snapshot --dry-run` 核对，再由发布人员明确指定目标数据库执行迁移。确认机器人能读商品、模型和库存表，更新 SKU，读写快照表。保留快照并纳入业务库备份。
2. 按[识图服务手册](pouch-vision.md)核对本机健康状态与新版 spu_results。在 sjagent-wecom.service 实际环境设置 `POUCH_VISION_URL=http://127.0.0.1:18790` 和与服务一致的 `POUCH_SCAN_TOKEN`。允许 HTTPS 443 访问 work.weixin.qq.com、wework.qpic.cn、wwcdn.weixin.qq.com 及子域。每跳均校验公网地址，若真机域名不匹配，先脱敏核对官方来源。无需在机器人安装模型。
3. 先留空 `WECOM_PRODUCT_ADMIN_USERIDS`，重启单实例服务，验证普通员工能拍照查库存且无写权限，群聊和未授权成员发图无响应。再仅填经核验的老板内部 userid，仍须符合原单聊准入。禁止群 ID、通配符、空项、wm/wo/wr 前缀或与群名单重叠。重启后生效。撤权时清空并重启。
4. 在隔离验收环境准备含在架、停用、已下架 SKU 的测试款，先记下原始状态。手机依次试单发图接语音、图文混排、引用图接文字，核对候选和主图。试近似款选序号、语音读确认码、换图和过期旧码，均不得误写。最后按提示文字确认一次，重复发送应失败，检查库存查询、审计、快照、索引刷新，再文字恢复并逐 SKU 比对。生产真机只读验证，写操作须另有授权。
