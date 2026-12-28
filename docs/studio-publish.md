# Studio 客户与设计单 API（阶段 1）

所有路径以 /api/studio 为前缀，含文件下载都必须带以下请求头。工作台登录和续期沿用现有接口，网站 cookie 和小程序票据无效。

    Authorization: Bearer <access>
    X-Studio-Device: <登录时的 32 位小写十六进制设备 ID>

除下载外，HTTP 200 响应为 `{"code":0,"msg":"","data":{}}`。以下 JSON 展示 data 字段，短 ID、摘要和签名仅为示例。时间戳为 Unix 秒，publishedAt 为 UTC ISO 8601。列表可传 page（1–100000，默认 1）、page_size（1–100，默认 20，缺省时兼容 limit）。

## GET /api/studio/customers?keyword=示例&page=1&page_size=20

keyword 可选，去空格后最多 100 字符。按主站客户范围排除软删除和非客户，匹配名称、联系人、电话、规范化号码，按名称和 ID 排序。customerId 为 party.id 正整数，同名客户以此区分。电话只显示末四位，缺失或过短返回空字符串。

```json
{"items":[{"customerId":17,"name":"示例","contactName":"张","phoneMasked":"****5678"}],"total":1,"page":1,"pageSize":20}
```

## GET /api/studio/customers/17

```json
{"customerId":17,"name":"示例","contactName":"张","phoneMasked":"****5678"}
```

## POST /api/studio/designs/upload?filename=sample.vectorcraft

每次发送一个原始二进制文件，带 Content-Length，文件名 URL 编码、1–240 字符且不含路径。工程文件仅存公司 NAS。旧端 .vectorcraft 或 .sj 用 application/octet-stream，1 字节至 64 MiB，服务端在内存中分块计算摘要后丢弃，只返回 discarded=true 的兼容回执。效果图和各面 .png 用 image/png，最多 20 MiB，静态 RGB 或 RGBA，每边 ≤16384 且总像素 ≤2400 万，校验并解码。扩展名不区分大小写。每次返回的 uploadId 仅当前账号可用，1 小时内可复用。bytes 为文件长度，sha256 为十六进制摘要，只有 PNG 有 width 和 height。

```json
{"uploadId":"u1","expiresAt":1800000000,"bytes":30000,"sha256":"abc","mime":"application/octet-stream","discarded":true}
```
```json
{"uploadId":"u2","expiresAt":1800000000,"bytes":1234,"sha256":"def","mime":"image/png","width":640,"height":480}
```

## POST /api/studio/designs/publish

application/json，最多 256 KiB。下例新建设计单。追加版本时同时增加 `"orderId":"o1","baseVersionId":"v1"`，基于当前版本提交，不可换客户或追加到停用单。客户名称由服务端查询并在建单时快照。requestId 每次发布生成新值，同账号同请求原样重试返回原回执，修改内容须换新值。

```json
{"requestId":"req1","customerId":17,"templateId":"spu:9","productCode":"P1","designRevision":"rev1","title":"春","sku":{"id":8},"process":{"foil":true},"note":"初版","render3d":"u2","faces":{"front":"u3","back":"u4"}}
```

title 默认 productCode，sku、process 为可选 JSON 对象（默认 {}），note 可选，最长 2000 字符（默认空）。纯平面稿可省略 render3d。source 可省略，旧端传入时仍检查回执归属、类型和期限，发布后清单始终省略该键。文本编号与标题为 1–80 个可打印字符。templateId、designRevision 原样取自 products，作为客户端快照记录，服务端不校验模板新旧。render3d 为 3D 效果 PNG 的 uploadId。faces 为 1–64 个面名到 PNG uploadId 的映射，键匹配 [A-Za-z][A-Za-z0-9_-]{0,47}，如 front、back、left、flat。版本去重后最多 256 MiB。

```json
{"orderId":"o1","orderNo":"DS20261224AABBCCDDEE","versionId":"v1","versionNo":1,"publishedAt":"2026-12-24T10:00:00.000000+00:00"}
```

## GET /api/studio/designs/history?customer_id=17&product_code=P1&page=1&limit=20

两个筛选条件均可选，同时提供时取交集。product_code 精确匹配各历史版本，按发布时间倒序。currentVersionId 是追加发布时的并发校验依据。旧单 customerId 为 null。

```json
{"items":[{"orderId":"o1","orderNo":"DS20261224AABBCCDDEE","customerId":17,"customerName":"示例","versionId":"v1","versionNo":1,"productCode":"P1","title":"春","designer":"设计师","publishedAt":"2026-12-24T10:00:00.000000+00:00","currentVersionId":"v1"}],"total":1,"page":1,"pageSize":20}
```

## GET /api/studio/designs/versions/v1

data 为上述单条历史对象，增加 manifest 字段。以下为 manifest 示例（仅示范一个面）。旧版清单保留原结构。studio-v1 中 render3d 和 faces 的值指向 resources 的键。历史 source 仅在本地仍有文件时供员工下载，缺失时下载返回 404。后续分享须单独校验可撤销分享凭据，按白名单返回预览资源，禁止直接转发员工详情。3D 重建需结合模板版本与面映射，本阶段没有开放匿名接口。

```json
{
  "schema":"studio-v1","versionId":"v1","versionNo":1,"publishedAt":"2026-12-24T10:00:00.000000+00:00",
  "customerId":17,"templateId":"spu:9","productCode":"P1","designRevision":"rev1",
  "title":"春","boxLabel":"P1","color":{"label":""},"sku":{"id":8},"process":{"foil":true},"note":"初版",
  "render3d":"render3d","faces":{"front":"face_front"},
  "resources":{
    "render3d":{"mime":"image/png","bytes":1234,"sha256":"def","width":640,"height":480,"expiresAt":1800000000,"url":"/api/studio/designs/file/v1/render3d?until=1800000000&sig=bbb"},
    "face_front":{"mime":"image/png","bytes":5678,"sha256":"ghi","width":800,"height":600,"expiresAt":1800000000,"url":"/api/studio/designs/file/v1/face_front?until=1800000000&sig=ccc"}
  }
}
```

## GET /api/studio/designs/file/{versionId}/{resourceId}?until=...&sig=...

新 PNG 上传和详情直接返回 OSS 原图 URL，访问 OSS 禁止携带鉴权头。旧资源使用详情返回的完整相对 URL 和原鉴权头。签名绑定员工、版本和资源，有效 600 秒。HTTP 200 为对应 MIME 的二进制内容，源稿强制附件下载。过期后重新获取同版本详情。

## 错误

HTTP 状态与 code 一致，例如 `{"code":404,"msg":"客户不存在","data":{}}`。400 参数、设备格式或请求体错误，401 凭据无效、设备不匹配或需续期，403 账号权限变更或无权使用上传凭据，404 客户、单或版本不存在，409 版本冲突、停用、换客户或 requestId 冲突，410 上传凭据过期或签名无效，413 超限，415 MIME 与扩展名不符，422 PNG 或资源校验失败，503 归档目录未配置。

## 存储与升级

在 ERP 服务端设置 SJAGENT_STUDIO_ARCHIVE 指向独立、非公开、仅服务账号可读写的绝对目录，禁止指向 design-test 站点或静态目录。反向代理须允许相应请求大小。未发布的过期上传凭据在下次上传时清理，摘要对象保留，容量管理需考虑孤立文件，不能按凭据过期直接删文件。

升级前备份 SQLite（含 WAL）和 objects。首次打开 Archive 时在写事务内按列检查补充 design_order.customer_id INTEGER NULL 和索引 design_customer(customer_id,id)、design_version 的 design_product(product_code,order_id,seq)，schema.sql 幂等创建 studio_upload 及过期索引。user_version 仅向上升至 4。跨库绑定通过发布时校验实现，历史不按姓名猜测 ID，不改写版本或触发器。回退应用保留增量列、索引和归档，旧查看器不支持 studio-v1，切勿接入同一目录。恢复旧备份前先处理新增版本。

### 上线迁移与清盘

1. 按正式发布流程确认批准的 main SHA 和匹配的后台 CI 产物。暂停写入，在 NAS 备份归档目录、SQLite 和 WAL，核对工程文件已在公司 NAS 留存，确认备份可还原。保留原版后台产物。核对实际 `SJAGENT_STUDIO_ARCHIVE`，禁止混用旧测试站目录。
2. 检查现有 oss_config 指向 sjscw 和 https://img.513sjbz.com，允许来自预览站点的匿名跨域 GET，核对 CDN 返回 CORS 头并支持 WebP 图片处理，微信 request 与 downloadFile 合法域名均加入图片域名。上传路径 /api/studio/designs/upload 在反代设置 `client_max_body_size 64m;`、`proxy_http_version 1.1;`、`proxy_request_buffering off;`，核对上游未启用请求体落盘，检查配置并重载。新图写入 design_archive/<uuid4>/<sha256>.png，独立 object_storage 索引不修改设计快照。
3. 在已部署版本的 ERP 环境中按顺序执行前两条命令。第一条只读盘点，第二条上传并逐一 GET 核对 200、长度和 SHA-256。重复执行会复验已有索引，失败时保留本地文件，检查网络、域名、源图和索引后重试。
4. 核验旧单、新单、分享、全屏、3D 和源稿 404，确认所有需要保留的工程已备份。保持停写，才执行第三条命令。它重新验证全量引用及索引，清理已迁移 PNG、已识别的源稿摘要文件及 .vectorcraft 和 .sj，保留模型和无法判断类型的对象。检查剩余文件后恢复写入。

```sh
python3 scripts/ops/migrate_studio_archive_to_oss.py --archive-dir "${SJAGENT_STUDIO_ARCHIVE:?}" --dry-run
python3 scripts/ops/migrate_studio_archive_to_oss.py --archive-dir "${SJAGENT_STUDIO_ARCHIVE:?}"
python3 scripts/ops/migrate_studio_archive_to_oss.py --archive-dir "${SJAGENT_STUDIO_ARCHIVE:?}" --cleanup-local
```

114 的 /var/lib/sj-design-test/objects 约 50 MB，另由运维确认测试服务已退役、无在用引用并完成 NAS 备份后统一清理。禁止递归清空在用归档。回滚经 GitHub 回退提交和服务器快进，切回对应产物，旧代码需要先恢复本地预览并核对迁移后的新增版本。
