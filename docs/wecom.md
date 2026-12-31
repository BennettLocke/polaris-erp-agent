# 企业微信智能机器人

使用本企业内部智能机器人的 API 长连接。指定内部工作群继续通过 @ 提问，群成员无需绑定个人账号。单聊默认关闭，可按企微可见范围开放或用成员白名单收窄。群推送、UV 群及提醒保持原状。

## 开通或撤销单聊

1. 仅使用本企业内部机器人。此通道不做实时通讯录查询，禁止用于跨企业或对外机器人。管理员在企微后台「安全与管理 → 管理工具 → 智能机器人」核对可见范围，或在电脑版企微「工作台 → 智能机器人 → 现有机器人 → 编辑 → 使用模式 → 多人使用 → 可使用成员」管理成员，保留必要的群权限。参见[成员设置说明](https://help.aliyun.cn/zh/starops/user-guide/connect-to-wecom)。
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

单聊按 `wecom_d_<用户摘要>` 隔离，群聊按 `wecom_g_<群摘要>_<用户摘要>` 隔离。同一成员的单聊追问排队处理。文本沿用统一 Agent 的 `internal_readonly` 策略和输出脱敏，库存、标准售价、工单、销售单摘要、共享知识和内部 Wiki 只读，禁止写入及对外发送。

## 部署

按仓库发布流程在合并后部署。依赖已有业务库、system_setting 表、模型配置和 websockets。服务需要出站访问 wss://openws.work.weixin.qq.com，不需要对外新增监听端口。

| 环境变量 | 含义 |
| --- | --- |
| WECOM_BOT_ID | 企微后台 Bot ID，必填 |
| WECOM_BOT_SECRET | 企微后台 Secret，必填，仅机器人进程需要 |
| WECOM_ALLOWED_CHAT_IDS | 内部群 chatid，英文逗号分隔，空值默认拒绝 |
| WECOM_ALLOW_INTERNAL_DM | 默认 0。白名单为空时仅 1 开放可见范围内的内部单聊 |
| WECOM_ALLOWED_USER_IDS | 可选内部成员 UserID，英文逗号分隔。非空优先，非法项拒绝全部单聊 |
| WECOM_AUTO_LOCK_FIRST_GROUP | 默认 0。设为 1 且没有配置群、手工授权或移除记录时，首次群内 @ 文本回调锁定一个群 |
| POLARIS_WECOM_STATUS_FILE | 可选。企微非敏感心跳状态文件路径，默认 `data/agent_console/wecom_status.json`（权限 `0600`，不含任何密钥） |

企微独立进程（`sjagent-wecom.service`）会在启动、长连接建立/重连及每 30 秒心跳时原子写入 `wecom_status.json`（仅含连接状态、心跳时间、授权群数、私聊开关及 `secret_configured` 布尔值，严禁写入明文密钥）。主进程 `sjagent.service` 无需读取 `/etc/polaris/sjagent-wecom.env`，仅只读该状态文件即可在总控台准确展示「运行中 / 离线 / 心跳超时」。请确保 `sjagent-wecom.service` 与 `sjagent.service` 使用同一 Linux 用户，且 `data/agent_console` 目录归属该用户（权限 `0700` 或 `0750`）。

HTTP 和机器人使用相同白名单环境及同一业务库。修改环境后重启相关服务。使用现有 SJAGENT_CORE_DB_HOST、SJAGENT_CORE_DB_PORT、SJAGENT_CORE_DB_NAME、SJAGENT_CORE_DB_USER、SJAGENT_CORE_DB_PASSWORD。无需运行迁移。群状态保存在 system_setting 的 wecom_groups_v1 行。管理员移除优先于环境配置，重新 allow 可解除移除。

建议保持自动锁定关闭，先在指定内部群 @机器人，管理员核实登记 ID 后授权。自动模式依赖企微只向机器人投递被 @ 的群消息，无法从缺少群属性的回调独立确认群归属。开启前须在企微限制机器人使用范围，锁定后关闭开关。普通事件仅登记。禁止把外部群加入白名单。

安装 deploy/systemd/sjagent-wecom.service 至 /etc/systemd/system/，确保与 HTTP 进程同一 Linux 用户，按实际情况设置 User 和 Group。执行 systemctl daemon-reload 和 systemctl enable --now sjagent-wecom。仅运行一个实例，入口为 python main.py --mode wecom。停用执行 systemctl disable --now sjagent-wecom。检查 journalctl -u sjagent-wecom 及后台测试推送回执。

## 使用与验收

- 后台管理员登录会话 GET /api/wecom/groups，查看 registered 和 allowed。POST /api/wecom/groups 提交 JSON `{"action":"allow","chat_id":"群ID"}`，撤销使用 remove。
- POST /api/wecom/test-push 提交 JSON `{"chat_id":"群ID"}`，收到企微成功回执才返回成功。确认群内收到了测试文案。
- 同机业务进程调用 `src.channels.wecom.pusher.send_group(chat_id, content, msgtype="text")`，支持 text、markdown，最多 2048 字节。通过 /run/sjagent-wecom/push.sock 转发，调用方处理 False、连接异常或超时，回执未知时避免重复推送。本期不自动触发业务播报。
- 在群中 @机器人发送「查岩味库存」「查销售单60」「查工单」「你好」。查询最多 10 条，查单仅返回编号、状态和数量。知识库仅将审核可群发的 Markdown 放入知识库 raw/wecom/，更新后重启机器人刷新缓存。常规问答使用现有模型。
- 在企微搜索机器人名称，授权成员直接发「喜悦半斤库存」「黄色呢」「多少钱」「验收流程是什么」，验证上下文及只读工具。图片、文件、语音、表情等非文本回调及空白或超长文本仅提示发送文字。未授权成员不回复。发送同一问题到群，验证历史不串用。
- 验证群内未绑定成员仍可查询，删单、管理查询和成本查询均拒绝，未授权群不回复，撤销群授权后不能推送。会话审计采用群和人的哈希标识，消息去重窗口 10 分钟，最多 4096 条，重启后清空。
