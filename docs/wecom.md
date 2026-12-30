# 企业微信智能机器人

使用本企业内部智能机器人的 API 长连接。指定内部工作群继续通过 @ 提问，群成员无需绑定个人账号。单聊默认关闭，按内部成员单独授权。群推送、UV 群及提醒保持原状。

## 开通或撤销单聊

1. 管理员核对本企业通讯录成员的账号（UserID）。只使用已核实的在职授权成员账号，区分大小写。不要填姓名、手机号、群 ID、外部联系人 ID 或通配符。此通道不做实时通讯录查询，禁止用于跨企业或对外机器人。
2. 核对现有机器人的可见范围。管理员可从企微管理后台「安全与管理 → 管理工具 → 智能机器人」找到机器人。也可由有编辑权限的人员在电脑版企微「工作台 → 智能机器人 → 现有机器人 → 编辑 → 使用模式 → 多人使用 → 可使用成员」添加获批成员并保存，保留原有必要的群使用权限。目标成员已可见时无需另开单聊开关，无需新建机器人或更换长连接。参见[成员设置说明](https://help.aliyun.cn/zh/starops/user-guide/connect-to-wecom)。
3. 在 `sjagent-wecom.service` 实际加载的机器人环境文件中单独维护 `WECOM_ALLOWED_USER_IDS`。例如 `WECOM_ALLOWED_USER_IDS=staff_a,staff_b`（虚构账号）。若 systemd 有多个 EnvironmentFile，以最后覆盖该变量的文件为准。按发布流程重启机器人服务后生效，无需修改 HTTP 服务或数据库。
4. 撤权先从企微可使用成员中移除，再从白名单删除并重启机器人。清空变量即可关闭全部单聊。账号转交前须处理旧会话，避免新持有人继承历史。移除单聊授权不会自动撤销群内权限，员工离岗还应退出相关群。

单聊仅接收已认证长连接的 `aibot_msg_callback`。按[官方 SDK 的消息结构](https://github.com/WecomTeam/aibot-node-sdk/blob/main/src/types/message.ts)，`body.chattype=single`，使用 `body.from.userid` 核对白名单，校验 `body.aibotid`，不要求 @ 或群 `chatid`。`chat_type` 不能替代 `chattype`。身份冲突、外部联系人标记、未知发送者字段、未授权成员和进入会话事件均不触发模型或业务回复。只通过 [aibot_respond_msg](https://github.com/WecomTeam/aibot-node-sdk) 透传原 `headers.req_id`，占位与最终帧共用 `stream.id`，结束时 `finish=true`。单聊授权不赋予主动推送权限。

单聊按 `wecom_d_<用户摘要>` 隔离，群聊按 `wecom_g_<群摘要>_<用户摘要>` 隔离。同一成员的单聊追问排队处理。文本沿用统一 Agent 的 `internal_readonly` 策略和输出脱敏，库存、标准售价、工单、销售单摘要、共享知识和内部 Wiki 只读，禁止写入及对外发送。

## 部署

按仓库发布流程在合并后部署。依赖已有业务库、system_setting 表、模型配置和 websockets。服务需要出站访问 wss://openws.work.weixin.qq.com，不需要对外新增监听端口。

| 环境变量 | 含义 |
| --- | --- |
| WECOM_BOT_ID | 企微后台 Bot ID，必填 |
| WECOM_BOT_SECRET | 企微后台 Secret，必填，仅机器人进程需要 |
| WECOM_ALLOWED_CHAT_IDS | 内部群 chatid，英文逗号分隔，空值默认拒绝 |
| WECOM_ALLOWED_USER_IDS | 单聊内部成员 UserID，英文逗号分隔。空值或含无效 ID 时拒绝所有单聊，不影响群 |
| WECOM_AUTO_LOCK_FIRST_GROUP | 默认 0。设为 1 且没有配置群、手工授权或移除记录时，首次群内 @ 文本回调锁定一个群 |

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
