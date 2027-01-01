# Studio 图片工具与 V4 分体正面

## 图片工具

两条 POST 均使用工作台 access token 和绑定设备，仅限设计师、管理员。沿用网页选区协议。下列 JSON 描述 HTTP 报文，`bodyFile` 表示直接发送文件字节，客户端按文件长度设置 Content-Length。不要发送 JSON、multipart 或 base64。省略 Sec-Fetch-Site，跨站和同站非同源请求会被拒绝。

```json
{"method":"POST","path":"/api/studio/design/upscale","headers":{"Authorization":"Bearer <studio_token>","X-Studio-Device":"0123456789abcdef0123456789abcdef","Content-Type":"image/png","X-SJ-Upscale":"confirm","X-SJ-Multiple":"2.5"},"bodyFile":"selection.png"}
```

放大成功返回 HTTP 200，Content-Type 为 `image/png`，正文直接是 PNG 文件。512 × 256 输入在 2.5 倍时得到 1280 × 640。没有 JSON 成功包装。输入不超过 10 MiB，倍率 1.01–30，最多两位小数。优先专业档（输入短边 ≥256、长边 ≤2048，输出长边 ≤10240），否则标准档（输入短边 16–1440、长边 ≤2160，倍率 ≤8，输出长边 ≤6144）。输出两边向上取整后总像素 ≤8192²。

```json
{"method":"POST","path":"/api/studio/design/ocr","headers":{"Authorization":"Bearer <studio_token>","X-Studio-Device":"0123456789abcdef0123456789abcdef","Content-Type":"image/png","X-SJ-OCR":"confirm"},"bodyFile":"selection.png"}
```

OCR 输入不超过 8 MiB。两接口均要求静态 PNG，每边 4–2160 像素。OCR 成功返回 HTTP 200，box 为像素坐标 [左,上,右,下]，无文字时 lines 为空数组。

```json
{"code":0,"msg":"","data":{"width":512,"height":256,"lines":[{"text":"茶","raw":"茶","box":[1,2,30,40]}]}}
```

HTTP 状态与错误 JSON 的 code 相同。工作台鉴权错误示例为 `{"code":401,"msg":"请登录工作台","data":{}}`。图片处理错误示例为 `{"code":400,"msg":"请输入 1.01 至 30 倍，最多两位小数","data":null}`。

| HTTP | 含义 |
| --- | --- |
| 400 | 确认头、类型、来源、PNG、倍率或像素不合法 |
| 401 | 设备、登录、凭证或续期失效 |
| 403 | 工作台角色无权限 |
| 413 | 空请求、缺 Content-Length 或超过字节上限。全局限制先拦截时 data 为 {} |
| 429 | 本地频率或并发限制 |
| 500 | 图片处理意外异常，返回“设计服务异常，未自动重试” |
| 502 | 上游授权、额度、限流、超时、上传、响应或下载异常，包括上游 401/403/429 |
| 503 | 密钥不可用或服务配置读取失败 |

服务端不自动重试。超时或上游错误时先核对用量。日志仅记录路径、用户编号、请求字节数、状态与耗时。

## 商品和整板

商品列表使用 `skuColors[skuId]`，3D 使用 `config.sku_colors[skuId]` 和 `config.material_colors[skuId][materialIndex]`。保留既有摄影色缺失时的展示回退。

V4 礼盒 `modelLayout.compositeCanvases` 仅对可用组合下发。按闭合态的正面实体标称宽高推导上下盖 front/frontLip 或左右盖 lidLeft/lidRight。缝宽为 size_mm 对应总长减两个成员长度。轮廓倒角、裁切和安全边距不改变标称尺寸。左上角为原点，向右、向下为正，单位 mm。客户整图应保留缝隙，编辑器应禁止在 noPrintZones 内设计。

```json
[{"canvasKey":"frontComposite","label":"正面","orientation":"vertical","widthMm":360,"heightMm":245,"flatPreviewKey":"front","members":[{"regionKey":"front","xMm":0,"yMm":0,"widthMm":360,"heightMm":218.5},{"regionKey":"frontLip","xMm":0,"yMm":220.5,"widthMm":360,"heightMm":24.5}],"noPrintZones":[{"xMm":0,"yMm":218.5,"widthMm":360,"heightMm":2,"label":"合盖缝 · 禁止设计区"}]}]
```

可在 GLB asset.extras 显式声明如下配置，空数组关闭自动推导。regionKeys 按上到下或左到右排列，gapMm 可省略。尺寸始终取自真实子面。

```json
{"compositeCanvases":[{"canvasKey":"frontComposite","label":"正面","orientation":"horizontal","regionKeys":["lidLeft","lidRight"],"gapMm":2,"flatPreviewKey":"front"}]}
```

发布时使用最新 designRevision。以下为 `POST /api/studio/designs/publish` 中相关字段。普通上传提供完整平面图，子面按原 regionKey 提供本次 requestId 下 purpose=proof3d 的独立上传，使用 rgba 或 dual（另需 whiteUploadId）。左右盖同理，faces 保留 front，proof3d.faces 改用 lidLeft 和 lidRight。其他已印面也需列入 proof3d，普通面允许 baked。

```json
{"faces":{"front":"<wholeUploadId>","back":"<backUploadId>"},"proof3d":{"version":1,"faces":{"front":{"mode":"rgba","artUploadId":"<upperUploadId>"},"frontLip":{"mode":"rgba","artUploadId":"<lowerUploadId>"},"back":{"mode":"baked"}}}}
```

归档的 compositePreviews 标识整图键，printedFaces 保留物理面。确认单、灯箱、开单和 UV 使用 faces，3D 按定位节点加载独立贴图。旧稿不追溯合并。
