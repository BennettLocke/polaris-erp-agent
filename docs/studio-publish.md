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

每次发送一个原始二进制文件，带 Content-Length，文件名 URL 编码、1–240 字符且不含路径。源稿 .vectorcraft 用 application/octet-stream，1 字节至 64 MiB，按不透明附件保存，不解包、不执行、不验证内部格式。效果图和各面 .png 用 image/png，最多 20 MiB，静态 RGB 或 RGBA，每边 ≤16384 且总像素 ≤2400 万，校验并解码。扩展名不区分大小写。每次返回的 uploadId 仅当前账号可用，1 小时内可复用。bytes 为文件长度，sha256 为十六进制摘要，只有 PNG 有 width 和 height。

```json
{"uploadId":"u1","expiresAt":1800000000,"bytes":30000,"sha256":"abc","mime":"application/octet-stream"}
```
```json
{"uploadId":"u2","expiresAt":1800000000,"bytes":1234,"sha256":"def","mime":"image/png","width":640,"height":480}
```

## POST /api/studio/designs/publish

application/json，最多 256 KiB。下例新建设计单。追加版本时同时增加 `"orderId":"o1","baseVersionId":"v1"`，基于当前版本提交，不可换客户或追加到停用单。客户名称由服务端查询并在建单时快照。requestId 每次发布生成新值，同账号同请求原样重试返回原回执，修改内容须换新值。

```json
{"requestId":"req1","customerId":17,"templateId":"spu:9","productCode":"P1","designRevision":"rev1","title":"春","sku":{"id":8},"process":{"foil":true},"note":"初版","source":"u1","render3d":"u2","faces":{"front":"u3","back":"u4"}}
```

title 默认 productCode，sku、process 为可选 JSON 对象（默认 {}），note 可选，最长 2000 字符（默认空）。纯平面稿可省略 render3d，其余字段必填。文本编号与标题为 1–80 个可打印字符。templateId、designRevision 原样取自 products，作为客户端快照记录，服务端不校验模板新旧。source 为源稿 uploadId，render3d 为 3D 效果 PNG 的 uploadId。faces 为 1–64 个面名到 PNG uploadId 的映射，键匹配 [A-Za-z][A-Za-z0-9_-]{0,47}，如 front、back、left、flat。版本去重后最多 256 MiB。

```json
{"orderId":"o1","orderNo":"DS20261224AABBCCDDEE","versionId":"v1","versionNo":1,"publishedAt":"2026-12-24T10:00:00.000000+00:00"}
```

## GET /api/studio/designs/history?customer_id=17&product_code=P1&page=1&limit=20

两个筛选条件均可选，同时提供时取交集。product_code 精确匹配各历史版本，按发布时间倒序。currentVersionId 是追加发布时的并发校验依据。旧单 customerId 为 null。

```json
{"items":[{"orderId":"o1","orderNo":"DS20261224AABBCCDDEE","customerId":17,"customerName":"示例","versionId":"v1","versionNo":1,"productCode":"P1","title":"春","designer":"设计师","publishedAt":"2026-12-24T10:00:00.000000+00:00","currentVersionId":"v1"}],"total":1,"page":1,"pageSize":20}
```

## GET /api/studio/designs/versions/v1

data 为上述单条历史对象，增加 manifest 字段。以下为 manifest 示例（仅示范一个面）。旧版清单保留原结构。studio-v1 中 render3d 和 faces 的值指向 resources 的键。source 只供员工下载。后续分享须单独校验可撤销分享凭据，按白名单返回预览资源，禁止直接转发员工详情。3D 重建需结合模板版本与面映射，本阶段没有开放匿名接口。

```json
{
  "schema":"studio-v1","versionId":"v1","versionNo":1,"publishedAt":"2026-12-24T10:00:00.000000+00:00",
  "customerId":17,"templateId":"spu:9","productCode":"P1","designRevision":"rev1",
  "title":"春","boxLabel":"P1","color":{"label":""},"sku":{"id":8},"process":{"foil":true},"note":"初版",
  "source":{"mime":"application/octet-stream","bytes":30000,"sha256":"abc","expiresAt":1800000000,"url":"/api/studio/designs/file/v1/source?until=1800000000&sig=aaa"},
  "render3d":"render3d","faces":{"front":"face_front"},
  "resources":{
    "render3d":{"mime":"image/png","bytes":1234,"sha256":"def","width":640,"height":480,"expiresAt":1800000000,"url":"/api/studio/designs/file/v1/render3d?until=1800000000&sig=bbb"},
    "face_front":{"mime":"image/png","bytes":5678,"sha256":"ghi","width":800,"height":600,"expiresAt":1800000000,"url":"/api/studio/designs/file/v1/face_front?until=1800000000&sig=ccc"}
  }
}
```

## GET /api/studio/designs/file/{versionId}/{resourceId}?until=...&sig=...

使用详情返回的完整相对 URL 和原鉴权头。签名绑定员工、版本和资源，有效 600 秒。HTTP 200 为对应 MIME 的二进制内容，源稿强制附件下载。过期后重新获取同版本详情。

## 错误

HTTP 状态与 code 一致，例如 `{"code":404,"msg":"客户不存在","data":{}}`。400 参数、设备格式或请求体错误，401 凭据无效、设备不匹配或需续期，403 账号权限变更或无权使用上传凭据，404 客户、单或版本不存在，409 版本冲突、停用、换客户或 requestId 冲突，410 上传凭据过期或签名无效，413 超限，415 MIME 与扩展名不符，422 PNG 或资源校验失败，503 归档目录未配置。

## 存储与升级

在 ERP 服务端设置 SJAGENT_STUDIO_ARCHIVE 指向独立、非公开、仅服务账号可读写的绝对目录，禁止指向 design-test 站点或静态目录。反向代理须允许相应请求大小。未发布的过期上传凭据在下次上传时清理，摘要对象保留，容量管理需考虑孤立文件，不能按凭据过期直接删文件。

升级前备份 SQLite（含 WAL）和 objects。首次打开 Archive 时在写事务内按列检查补充 design_order.customer_id INTEGER NULL 和索引 design_customer(customer_id,id)、design_version 的 design_product(product_code,order_id,seq)，schema.sql 幂等创建 studio_upload 及过期索引。user_version 仅向上升至 4。跨库绑定通过发布时校验实现，历史不按姓名猜测 ID，不改写版本或触发器。回退应用保留增量列、索引和归档，旧查看器不支持 studio-v1，切勿接入同一目录。恢复旧备份前先处理新增版本。
