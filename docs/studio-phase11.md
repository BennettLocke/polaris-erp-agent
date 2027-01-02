# Studio 第十一期 · 设计稿发布与图像工具

礼盒、提袋、泡袋共用下列协议。旧客户端可继续直接上传、发布和下载 PNG。小程序、H5、历史版本和分享链接无需迁移。

## 批量查询可复用的 PNG

`POST /api/studio/designs/prepare` 与 `designs/upload`、`designs/publish` 共用工作台权限、有效的 Studio Bearer 和绑定的 `X-Studio-Device`。服务端从认证会话取账号和会话 ID。请求为 `application/json`，上限 256 KiB，每批 1–256 项。

```json
{
  "items": [
    {"key":"front","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bytes":512,"purpose":"design","width":24,"height":16,"filename":"front.png"},
    {"key":"bagFront","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bytes":512,"purpose":"design"},
    {"key":"art","sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","bytes":608,"purpose":"proof3d","requestId":"publish-42"}
  ]
}
```

- `sha256` 为原文件 64 位小写十六进制摘要，`bytes` 为正整数，最多 20 MiB。`key` 是可选的客户端标识，最多 128 字符。可选 `filename` 须为 PNG 文件名。宽高为可选正整数，最大 16384，只用于比对。
- 普通设计面、`render3d` 和 `pouchFlat` 使用 `purpose="design"`。分层图使用 `purpose="proof3d"`，须带发布的 `requestId`，可选 `proofSession` 必须等于当前登录返回的 `session`。分层图不得跨登录会话、跨批次或转成普通图。工程文件继续走原上传。
- 仅复用同一账号在相应用途下经过真实上传、尺寸和像素上限检查、PNG 模式及静态检查、Pillow `verify()` 和 `load()` 的对象。新增 SQLite 表 `studio_verified_png` 按主体、摘要、用途、会话和批次记录验真信息。还须匹配 `object_storage` 中的对象键、规范 URL、字节数及 PNG 类型。历史对象无验真记录时需先按原流程上传一次，无历史回填或破坏性迁移。
- 未授权复用、缺对象、无验真记录、字节数或尺寸不符均统一返回 `needed=true`，不暴露其他账号的资源信息。参数错误为 400，显式伪造会话为 403。设备、登录和权限错误沿用上传接口。

响应按输入顺序排列。以下示例省略普通图的 `url`，分层图永远不返回 URL。

```json
{
  "code":0,"msg":"","data":{"items":[
    {"key":"front","needed":false,"uploadId":"11111111111111111111111111111111","expiresAt":1800000000,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bytes":512,"mime":"image/png","width":24,"height":16},
    {"key":"bagFront","needed":false,"duplicateOf":0,"uploadId":"11111111111111111111111111111111","expiresAt":1800000000,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bytes":512,"mime":"image/png","width":24,"height":16},
    {"key":"art","needed":true,"sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}
  ]}
}
```

1. 命中项直接使用 `uploadId`，字段沿用上传回执。分层命中还返回 `purpose`、`requestId`。首次签发有效期 1 小时，`expiresAt` 是 Unix 秒。重复请求复用同一凭据，剩余 ≤60 秒时重新签发。
2. 同批同摘要、同权限范围的重复项以 `duplicateOf` 指向从 0 起算的首项。未命中仅上传首项，其他项共享其回执。相同组的字节数须一致，任意尺寸不匹配则整组回退。
3. 未命中通过 `POST /api/studio/designs/upload?filename=front.png` 发送原始 PNG，带 `Content-Type: image/png` 与实际 `Content-Length`。普通图上传不传 purpose。分层上传追加 `&purpose=proof3d&requestId=publish-42&sha256=…`。旧服务若不支持 prepare，可直接走原上传。
4. 按原 `designs/publish` 协议提交。相同账号、requestId 与报文摘要重放直接取回执，不重复访问 ERP。客户、报价、模板和本地旧件检查在写锁外执行。锁内复核请求、当前版本、凭据归属及过期时间，批量查对象索引后原子写入。相同 requestId 改报文或 baseVersionId 落后返回 409，刷新确认后换新 requestId。凭据过期返回 410，重新准备或上传。

## 放大结果协商

`POST /api/studio/design/upscale` 保留[第十期输入、倍率、确认头和角色要求](studio-phase10.md)。仅桌面端显式增加 `X-SJ-Upscale-Response: direct-url` 才参与协商。请先判断 HTTP 状态，再按响应 Content-Type 分流。

- 成功返回 `application/json` 时，字段位于顶层。示例中的地址为占位值。`width`、`height` 可缺省。`verified=false` 表示服务端未下载、未验图，不写入已验证结果缓存。
- 成功返回 `image/png` 时按原二进制流程处理。未协商、Web、命中已验图缓存，或可信 URL 的格式、尺寸提示或额外下载头不适合直拉时走此路径。回退只使用本次推理结果，下载失败、实际非 PNG 或尺寸异常仍返回 502。
- 非 2xx 继续使用原错误 JSON。地址不可信直接返回 502，服务端不会向该地址发起 HTTP 请求，也不会把它交给客户端。

```json
{
  "mode":"direct-url","resultUrl":"https://example.volcvideo.com/output.png?auth_key=REDACTED",
  "contentType":"image/png","width":720,"height":600,"verified":false,"cached":false,
  "timing":{"auth":2,"decode":8,"upload":74,"infer":510,"download":0,"cache_hit":0,"read_body":3,"validate":9,"req_url":22,"put":51,"queue":0}
}
```

[火山开发指南](https://docs.volcengine.com/docs/intelligent-processing/enhance-image-guide?lang=zh)说明同步响应 `result.image_url` 是有效期 24 小时的下载地址，示例带查询签名。[接口说明](https://docs.volcengine.com/docs/intelligent-processing/enhance-image?lang=zh)列出结果格式、字节数和像素尺寸。原服务通过不带业务鉴权头的 GET 下载。仅当 `image_format` 为 PNG 或缺省且路径以 `.png` 结尾时才考虑直拉。已用模拟上游响应验证协议，未使用生产凭据或真实付费推理，具体网络能否直达 CDN 仍需客户端联调确认。

服务端仅允许 HTTPS 默认端口或 443，沿用火山 `.volcvideo.com`、`.volcvod.com`、`.volces.com` 子域名，拒绝用户信息、混淆主机、片段和 IP 字面量。所有 DNS 结果均须为公网单播，拒绝私网、回环、链路本地和元数据地址。客户端也须在实际连接时检查目标并禁止重定向。直接 GET 时不带 Studio Bearer、Cookie 或厂商密钥，禁止记录或持久化签名 URL。限制 272 MiB，验证静态 PNG、解码和实际尺寸（与原边长乘倍率的差须小于 1 像素）后才替换。若客户端网络或防盗链导致直拉失败，提示用户确认后可去掉协商头重新提交，可能重复计费，禁止自动重试。

进程内保留一个放大推理槽，最多两项等候，等待上限 1.5 秒。槽和账号占用在推理结束即释放，DNS、下载、验图与回传均不占槽。队满、等待超时、同键处理中和原频控仍可返回 429。

## Studio 观测字段

鉴权通过后的响应头 `X-SJ-Timing` 和应用日志使用逗号分隔的 `字段=整数`。除 `cache_hit` 外均为毫秒，未执行或不足 1 ms 为 0。按字段名解析，忽略未知字段，兼容旧服务缺字段或缺头。Nginx 可在访问日志记录 `$upstream_http_x_sj_timing`，勿记录请求体、查询签名、凭据和结果地址。

| 路径 | 字段及含义 |
| --- | --- |
| 所有五条路径 | `auth` 鉴权，`read_body` 读包（JSON 含解析），`validate` 输入校验。上传含摘要和验图，prepare 含分组，发布含凭据及对象预查，放大还含结果地址校验 |
| `design/ocr`、`design/upscale` | 保留原前六项 `auth,decode,upload,infer,download,cache_hit`。`decode` 含输入验图和哈希，`upload` 含申请地址、检查及 PUT，`infer` 推理，`download` 下载与校验，`cache_hit` 为 0 或 1。追加 `read_body,validate,req_url,put,queue`，其中 `req_url` 为申请上传授权，`put` 为上传字节，`queue` 为放大等槽 |
| `designs/upload`、`designs/prepare`、`designs/publish` | `auth,read_body,validate,oss,erp,local,lock_wait,lock_hold`。`oss` 为上传，`erp` 为客户与商品、报价和模板查询，`local` 为旧件校验，`lock_wait` 为等待 BEGIN IMMEDIATE，`lock_hold` 为持锁至提交或回滚 |

分段有包含关系，不应累加成总时间。直拉时 `download=0`，客户端传输和验图耗时须单独计量。
