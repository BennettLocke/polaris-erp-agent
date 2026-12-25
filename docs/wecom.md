# 企业微信智能机器人一期

在企微后台选择长连接，只允许机器人进入指定内部工作群。禁用私聊业务入口。群成员无需绑定个人账号。UV 群及提醒保持原状。

## 部署

按仓库发布流程在合并后部署。依赖已有业务库、system_setting 表、模型配置和 websockets。服务需要出站访问 wss://openws.work.weixin.qq.com，不需要对外新增监听端口。

| /opt/sjagent/.env | 含义 |
| --- | --- |
| WECOM_BOT_ID | 企微后台 Bot ID，必填 |
| WECOM_BOT_SECRET | 企微后台 Secret，必填，仅机器人进程需要 |
| WECOM_ALLOWED_CHAT_IDS | 内部群 chatid，英文逗号分隔，空值默认拒绝 |
| WECOM_AUTO_LOCK_FIRST_GROUP | 默认 0。设为 1 且没有配置群、手工授权或移除记录时，首次群内 @ 文本回调锁定一个群 |

HTTP 和机器人使用相同白名单环境及同一业务库。修改环境后重启相关服务。使用现有 SJAGENT_CORE_DB_HOST、SJAGENT_CORE_DB_PORT、SJAGENT_CORE_DB_NAME、SJAGENT_CORE_DB_USER、SJAGENT_CORE_DB_PASSWORD。无需运行迁移。群状态保存在 system_setting 的 wecom_groups_v1 行。管理员移除优先于环境配置，重新 allow 可解除移除。

建议保持自动锁定关闭，先在指定内部群 @机器人，管理员核实登记 ID 后授权。自动模式依赖企微只向机器人投递被 @ 的群消息，无法从缺少群属性的回调独立确认群归属。开启前须在企微限制机器人使用范围，锁定后关闭开关。普通事件仅登记。禁止把外部群加入白名单。

安装 deploy/systemd/sjagent-wecom.service 至 /etc/systemd/system/，确保与 HTTP 进程同一 Linux 用户，按实际情况设置 User 和 Group。执行 systemctl daemon-reload 和 systemctl enable --now sjagent-wecom。仅运行一个实例，入口为 python main.py --mode wecom。停用执行 systemctl disable --now sjagent-wecom。检查 journalctl -u sjagent-wecom 及后台测试推送回执。

## 使用与验收

- 后台管理员登录会话 GET /api/wecom/groups，查看 registered 和 allowed。POST /api/wecom/groups 提交 JSON `{"action":"allow","chat_id":"群ID"}`，撤销使用 remove。
- POST /api/wecom/test-push 提交 JSON `{"chat_id":"群ID"}`，收到企微成功回执才返回成功。确认群内收到了测试文案。
- 同机业务进程调用 `src.channels.wecom.pusher.send_group(chat_id, content, msgtype="text")`，支持 text、markdown，最多 2048 字节。通过 /run/sjagent-wecom/push.sock 转发，调用方处理 False、连接异常或超时，回执未知时避免重复推送。本期不自动触发业务播报。
- 在群中 @机器人发送「查岩味库存」「查销售单60」「查工单」「你好」。查询最多 10 条，查单仅返回编号、状态和数量。知识库仅将审核可群发的 Markdown 放入知识库 raw/wecom/，更新后重启机器人刷新缓存。常规问答使用现有模型。
- 验证未绑定成员可查询，删单、管理查询和成本查询均拒绝，未授权群、私聊不回复，撤销后不能推送。会话审计采用群和人的哈希标识，消息去重窗口 10 分钟，最多 4096 条，重启后清空。
