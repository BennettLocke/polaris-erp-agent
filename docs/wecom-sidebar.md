# 企微聊天工具栏发卡

## 发布顺序

1. 依照 [发布流程](../README.zh-CN.md#发布更新流程) 备份业务库、记录当前 SHA、核对已批准 main 提交和 CI 校验清单。预演 `python scripts/ops/deploy_database_schema.py --only 031_wecom_sidebar --dry-run`。在批准的维护窗口先执行该迁移（去掉 `--dry-run`），检查 auth_user 的可空唯一索引和 sales_order_share。若旧库已有重复的非空 UserId，先停止并核对，禁止自动覆盖归属。确认已有 sales_order_price_log、销售单删除和取消字段。
2. 按 [后台版本切换](admin-release.md) 部署同一 SHA 的服务与 CI admin_dist。保留上一版。只为 ERP HTTP 服务加载 114 的 /opt/sjagent/.env。不调整 sjagent-wecom.service、官方机器人、待办或其凭据。
3. 首次保持 WECOM_SIDEBAR_SALES_CARD_ENABLED=false。先验证设计稿、员工绑定和销售订单列表。小程序正式版通过审核、发布并验证新路径后再按审批流程为 HTTP 服务开启订单发卡。关闭开关即停止新签发，已发卡片按撤销及订单版本继续校验。回退代码走 GitHub 回退提交和快进流程，保留新增表和列。

## 环境和企业微信配置

| 配置 | 要求 |
| --- | --- |
| WECOM_CORP_ID | 当前企业 ID |
| WECOM_SIDEBAR_AGENT_ID | 自建应用 1000032 |
| WECOM_SIDEBAR_SECRET | 仅该应用的 Secret，禁止复用机器人的配置 |
| WECHAT_MINIAPP_APPID | 与小程序 manifest 和企微关联的小程序一致 |
| WECOM_SIDEBAR_SALES_CARD_ENABLED | 默认 false |
| WECOM_SIDEBAR_HOSTS | 默认 ai.513sjbz.com，逗号分隔 HTTPS 主机，可含端口。第一项用于固定回调和兜底图。独立测试环境将测试主机置首 |
| WECOM_SIDEBAR_STATE_DIR | 同机所有 HTTP 进程共用的持久本地目录，默认 data/sessions/wecom-sidebar，仅服务用户可读写，禁止放进静态目录 |

- 配置自建应用可见范围、网页授权和 JS-SDK 可信域名、企业可信 IP、客户联系可调用应用、客户与客户群权限，并关联目标小程序。聊天工具栏入口设为 `https://ai.513sjbz.com/wecom-sidebar`，回调为 `https://ai.513sjbz.com/wecom-sidebar/oauth/callback`。允许加载 res.wx.qq.com 和 open.work.weixin.qq.com 的 SDK。
- 管理员在「员工与角色管理」核对员工身份后填入企微 UserId，清空保存即可解绑。只允许已审批、已启用的内部员工。设计稿沿用设计发布权限，销售单仅管理员能看全部。列表引用有效 10 分钟，刷新列表即可更新。签发后可点「撤销上次分享」。设计稿默认永久，订单变价、核心内容变更或作废后需重新发卡。
- 在客户群和单聊分别核对群名和当前员工备注，验证无权限时仍能手动搜索。跨群每次点击独立签发。用已停用员工、未绑定员工、其他开单人验证权限。用合成测试订单验证改价、撤销和失效页面，避免使用真实客户资料。

## 114 Nginx

将下列片段加入站点的 HTTPS server。复用现有 ERP HTTP 上游，示例端口以现场配置为准。proxy_pass 不追加 URI，保留完整路径和查询。现有 /admin/assets/ 继续提供 CI 资源，确认 /admin/assets/sales-cover.jpg 可匿名访问。若 /api/ 已有独立规则，保留其必要的安全设置。

```nginx
location = /wecom-sidebar {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_cache off;
    access_log off;
}
location ^~ /wecom-sidebar/ {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_cache off;
    access_log off;
}
location = /api/mini/sales-share/resolve {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_cache off;
    access_log off;
}
```

仅信任本机反代覆写的 X-Real-IP。解析接口按 IP 每分钟最多 60 次。禁止上游日志和 APM 采集请求体、Cookie、OAuth 查询串或分享令牌。上线前检查 nginx -t，确认入口 302、无会话 API 401、匿名无效令牌无明细且 no-store，确认回调后地址无 code/state。

## 微信提审材料

- 在 apps/miniprogram 运行 `npm run build:mp-weixin` 后执行 `rsync -a --delete dist/build/mp-weixin/ "$HOME/Downloads/肆计小程序-微信预览/"`，只在微信开发者工具导入该目录。核对 AppID、版本号、合法 request 域名 https://ai.513sjbz.com 和包体检查结果。
- 提供版本说明、服务类目和对应资质、隐私说明、测试联系人、企微进入路径与录屏、只读清单截图和失效态截图。准备专用虚构订单的有效与已撤销测试卡片，在审核渠道安全提供临时测试路径，审核完成后撤销。
- 说明页面为 pages/sales-share/index，企微卡片使用 pages/sales-share/index.html?s=令牌。持链接者可读，无需登录，无支付、确认写入或新增隐私授权。隐藏转发菜单。检查 iOS、Android 和桌面企微发送后微信正式版可正常打开。
