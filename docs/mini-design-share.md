# 小程序设计稿分享与定稿确认

正式接口使用主站 HTTPS 域名和 SJAGENT_STUDIO_ARCHIVE 私有归档。复用 design_share 和 design_share_event，无新增数据库迁移。独立 design-test 站点及其测试票据保持隔离。

成功返回 HTTP 200 和 `{"code":0,"msg":"","data":{...}}`。错误按 HTTP 状态和 msg 展示，分享错误另有稳定的 error 字段。时间戳均为 Unix 秒，publishedAt 和 updatedAt 为 ISO 8601。列表使用 page（默认 1）和 page_size（默认 20，最多 100），返回 items、total、page、pageSize。

## 管理员

使用现有小程序登录返回的 `Authorization: Bearer <token>`、`X-SJ-Client: miniapp`。列表、详情、资源、分享管理每次重新检查会话及管理员权限。401 需登录，403 无权限。不能用网站 Cookie、Studio 设备票据或测试站凭证替代。

| 方法与路径 | 入参和 data |
| --- | --- |
| GET /api/mini/designs | 可组合 customer_id、customer（快照姓名精确匹配，适用于旧单）、status（all/published/disabled）、keyword。items 含 orderId、customerId、customer、title、versionId、versionNo、status 等。 |
| GET /api/mini/designs/{orderId} | 可选 version_id，缺省取当前版。返回 order（当前摘要）、history（版本倒序）、manifest（所选版本，含签名预览，无源文件）。 |
| GET /api/mini/designs/file/{versionId}/{resourceId} | 使用 resources 返回的完整相对 URL 和管理员鉴权头，返回二进制。 |
| POST /api/mini/designs/{orderId}/shares | JSON 如 `{"versionId":"…","ttlSeconds":604800}`，传 {} 默认当前版及 7 天，有效期 1 至 2592000 秒。返回 shareId、versionId、token、createdAt、expiresAt、status。每次新建，只有此时可取得明文。 |
| GET /api/mini/designs/{orderId}/shares | 分页返回 shareId、versionId、createdAt、expiresAt、revokedAt、status（active/revoked/expired/disabled）。 |
| POST /api/mini/designs/{orderId}/shares/{shareId}/revoke | 无需请求体，返回 shareId、status=revoked、revokedAt，重复撤销保留首次时间。 |

无效入参 400，单或版本不匹配 404 VERSION_UNAVAILABLE，停用单不能签发 409 ORDER_DISABLED。分享始终固定签发版本，后续发布不会更新已有链接。任何持有令牌的人均可看此版，禁止将令牌写入日志、埋点或资源请求。

## 客户免登录

- POST /api/mini/design-share/resolve，JSON `{"token":"<创建时的 token>"}`。返回 data.expiresAt 和 data.manifest，无需用户会话，不接受客户端切换版本。
- POST /api/mini/design-share/confirm 需提交 token 和 versionId。持有效链接者可确认该链接绑定的版本，重复确认返回首次 confirmedAt，管理员在分享列表查看。此记录不能验证持有人的身份。
- GET /api/mini/design-share/file/{shareId}/{versionId}/{resourceId}。将主站域名与 manifest.resources[id].url 拼接并保留 until、sig，直接读取二进制。每次下载复核分享及白名单。URL 最长 600 秒且不超过分享有效期，禁止缓存。撤销不能收回已经下载的副本。
- 公开清单包括 title、versionId、versionNo、publishedAt、resources。资源字段为 mime、bytes、sha256、url、expiresAt，PNG 另有 width、height。
- schema=studio-v1 时，有 render3d 且 productPreview.hasModel 不为 false 时使用 resources[render3d] 显示效果图，纯平面稿展示 productPreview 的商品主图和尺寸。使用 resources[faces[面名]] 读取各面 PNG，另有 templateId 和 designRevision。PR #6 未归档独立 GLB 或贴图定位几何，缺少匹配模板时展示效果图，不推断模型。
- schemaVersion=1 时，使用 cover、boards 的 flat 展示平面图，按 model.glb、render.profile、render.environment、layout、faceToBoard、color、finish 和画板 art/mask/multiply 重建场景，携带提袋的版本另有 carryBag。提袋 source 仅包含材质与 UV 几何。

| HTTP / error | 提示 |
| --- | --- |
| 404 SHARE_NOT_FOUND | 分享不存在，请检查链接 |
| 410 SHARE_REVOKED | 分享已撤销，请联系分享人 |
| 410 SHARE_EXPIRED | 分享已过期，请联系分享人 |
| 410 SHARE_DISABLED | 设计稿已停用，请联系分享人 |
| 403 RESOURCE_INVALID / 410 RESOURCE_EXPIRED | 重新解析分享获取资源地址 |
| 422 ASSET_INCOMPLETE / 503 UNAVAILABLE | 资源异常或服务未配置，请联系管理员 |
