# 小程序设计稿分享与定稿确认

正式接口使用主站 HTTPS 域名和 SJAGENT_STUDIO_ARCHIVE 私有归档。归档初始化时自动补建 design_share_member，原有单款链接不需要迁移。独立 design-test 站点及其测试票据保持隔离。

成功返回 HTTP 200 和 `{"code":0,"msg":"","data":{...}}`。错误按 HTTP 状态和 msg 展示，分享错误另有稳定的 error 字段。时间戳均为 Unix 秒，publishedAt 和 updatedAt 为 ISO 8601。列表使用 page（默认 1）和 page_size（默认 20，最多 100），返回 items、total、page、pageSize。

## 管理员

使用现有小程序登录返回的 `Authorization: Bearer <token>`、`X-SJ-Client: miniapp`。列表、详情、资源、分享管理每次重新检查会话及管理员权限。401 需登录，403 无权限。不能用网站 Cookie、Studio 设备票据或测试站凭证替代。

| 方法与路径 | 入参和 data |
| --- | --- |
| GET /api/mini/designs | 可组合 customer_id、customer（快照姓名精确匹配，适用于旧单）、status（all/published/disabled）、keyword。items 含 orderId、customerId、customer、title、versionId、versionNo、status 等。 |
| GET /api/mini/designs/{orderId} | 可选 version_id，缺省取当前版。返回 order（当前摘要）、history（版本倒序）、manifest（所选版本，含预览地址，无源文件）、styles（studio-v1 完整面稿返回标准 V3 套装数组，旧单为空数组）。 |
| POST /api/mini/designs/{orderId}/preview-token | 单版可传 `{"versionId":"…"}`，整批预览另传含首版在内的有序 `versionIds`。为已鉴权管理员签发 600 秒有效的 3D 内部预览短期签名令牌（仅限只读预览，不可用于客户定稿确认）。 |
| GET /api/mini/designs/file/{versionId}/{resourceId} | 使用 resources 返回的完整相对 URL 和管理员鉴权头，返回二进制。 |
| POST /api/mini/designs/{orderId}/shares | JSON 如 `{"versionId":"…","ttlSeconds":604800}`，传 {} 默认当前版及 7 天，有效期 1 至 2592000 秒。返回 shareId、versionId、token、createdAt、expiresAt、status。每次新建，只有此时可取得明文。 |
| GET /api/mini/designs/{orderId}/shares | 分页返回 shareId、versionId、createdAt、expiresAt、revokedAt、status（active/revoked/expired/disabled）。 |
| POST /api/mini/designs/{orderId}/shares/{shareId}/revoke | 无需请求体，返回 shareId、status=revoked、revokedAt，重复撤销保留首次时间。 |

无效入参 400，单或版本不匹配 404 VERSION_UNAVAILABLE，停用单不能签发 409 ORDER_DISABLED。分享始终固定签发版本，后续发布不会更新已有链接。任何持有令牌的人均可看此版，禁止将令牌写入日志、埋点或资源请求。

## 客户免登录

- POST /api/mini/design-share/resolve，JSON `{"token":"<创建时的 token>"}`。返回 data.expiresAt 和 data.manifest，无需用户会话，不接受客户端切换版本。
- POST /api/mini/design-share/confirm 需提交 token 和 versionId。持有效链接者可确认该链接绑定的版本，重复确认返回首次 confirmedAt，管理员在分享列表查看。此记录不能验证持有人的身份。
- GET /api/mini/design-share/file/{shareId}/{versionId}/{resourceId}。对相对地址，将主站域名与 manifest.resources[id].url 拼接并保留 until、sig，直接读取二进制。每次下载复核分享及白名单。URL 最长 600 秒且不超过分享有效期，原图禁止缓存。撤销不能收回已经下载的副本。
- 公开清单包括 title、versionId、versionNo、publishedAt、resources。资源字段为 mime、bytes、sha256、url，签名地址另带 expiresAt，PNG 另有 width、height。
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

## V3 套装

肆界发布时可传 `publish_group_id` 或 `publishGroupId`（最长 128 字符）。不传或只传空白时该单独立展示。管理员列表按同客户、同非空批次合并后分页，命中任意一款会返回整组。`members` 和 `versionIds` 依次按产品类型、更新时间降序、单 ID 升序排列。整组分享传 `wholeBatch: true`，以首个版本为 `versionId`，其余版本为 `versionIds`。服务端在事务内核对完整批次，批次变化时返回 409，要求刷新。

内部整批 3D 预览使用列表中的完整 `versionIds`，服务端核对同客户、同发布批次、已发布状态与顺序。短期令牌绑定这份清单的摘要，`resolve` 提交 `previewToken` 时再次核对。批次变化返回 409。公开链接仅在该链接已授权的各个 `style_group_name` 之间切换，不扩展到新发布的款式。切换 3D 款式后按所属分组返回平面稿。

预览和分享的 Studio 面稿提供 `face_shas`，按面名映射到 PNG 的 SHA-256。平面预览仅合并同版本下摘要相同的小盒，3D 仍按原始面名加载。

管理员在设计单管理中选择主版本，可勾选当前列表内同一客户的其他已发布设计单。创建分享时可附加 `versionIds` 数组，最多 19 个其他 Studio 版本。服务端在同一事务中校验客户 ID、状态、重复版本和完整预览面。后续发布不会改变套装。撤销或任意成员停用会使整个链接和资源签名失效。整套确认仍提交主版本 ID，记录在主单的分享列表。

resolve 保留原始 manifest，并为 Studio 完整面稿返回 styles 数组。每项有 name 和 items，同名 style_group_name 归为一款，空分组独立成款。仅显式勾选的版本获得授权。items 包含原图 face_urls、原始资源摘要、bag_diff_sides、pouch_shared_side、base_color_hex、has_3d_model 和 glb_url。旧单没有模型地址时沿用已归档的效果图。

Studio 发布支持 style_group_name、product_kind（box、bag、pouch）、bag_diff_sides（默认 false）、pouch_shared_side（默认 true）、base_color_hex（#RRGGBB），也接受对应 camelCase 字段。建议礼盒使用 front、back、inner1、bagFront、bagBack，泡袋使用 front、backLeft、backRight、left、right。模型 URL 仅取自发布时关联商品的有效 HTTPS 绑定。

微信业务域名须包含小程序 API 同源主站。模型按钮打开 /api/mini/design-share/3d，令牌以片段传入并立即清除，解析使用 POST。后台 Vite 同时构建 suite.html 和独立渲染入口，模型和贴图仅按需下载。模型需要具备 regionKey 定位面或同名网格、材质和 UV，外部模型存储须允许主站跨域读取。修改意见使用微信客服会话。

## OSS 预览

管理员、分享和 3D 解析返回的设计图绝对地址限于 `https://img.513sjbz.com/design_archive/<uuid4>/<sha256>.png`。直接匿名读取，网格追加 `?x-oss-process=image/resize,w_800/format,webp`，全屏加载原图。撤销分享会阻止再次解析，但已发出的公开 OSS URL 不随分享过期或撤销。不可将地址写入公开日志。

3D 面图优先使用 `resources[id].textureUrl`，保留签名和内容摘要。服务端先校验权限与资源，再按 PNG 的 SHA-256 读取归档根目录下的 `textures-v1` 派生缓存。首次请求生成最长边 1280 像素的 WebP，编码失败或旧端未提供该字段时沿用原图。浏览器私有强缓存不超过签名剩余时间，撤销不能清除本地已缓存的副本。工艺层仍按原始通道加载。

### 微信卡片与网页链接

- 设计列表、分享创建、分享记录和客户解析均返回可选的 `coverUrl`。按授权版本顺序取首个有公开 OSS 映射的完整设计面，正面优先。卡片使用 500 × 400 留白 JPG。没有合规图片时返回空串，小程序使用本地占位图。
- 微信好友卡片只发 `/pages/design/preview?s=<token>`。管理列表须先选定版本并生成分享。管理员预览可复用本次管理期间创建的同版本、同成员分享，或显式生成 7 天分享。未生成时隐藏转发菜单。模型页和朋友圈不转发管理路由。
- 复制链接使用主站 `/design-share#<token>`。浏览器清除片段后以匿名 POST 解析，页面仅供看稿。客户定稿仍在小程序完成。页面刷新后须重新打开原链接。禁止将令牌加入查询串、埋点或页面元数据。
- 先发布主站和同一提交的 admin_dist，检查分享页、封面及模型域名，再真机检查已关闭调试的微信预览，提审并发布正式版。体验版仅限有权限的成员，外发使用正式版重新生成卡片。
