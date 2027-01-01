# Studio 第十期接口约定

## 泡袋发布与一键开单

以 `process.making.project_code` 区分工艺。只有 `pouch_hotstamp_small` 使用门店空白袋。UV、批量、工厂沿用各自的报价和起订量校验。礼盒逻辑不变。

- 新稿优先传 `process.making.color_name`。可选 `process.making.sku_id` 必须与当前业务色绑定一致，不能覆盖后台配置。只传该 ID 时须唯一匹配。显式值无效时拦截。
- 旧稿允许无业务色发布。归档原样保留加工参数、SKU 和业务色信息，无需补写旧版本。开单时若业务色缺失、为 null 或空白，按 `pouch_color.name`、`sku.label`、`sku.id` 顺序匹配启用项目的 `config.colors`，名称去首尾空白后精确匹配，ID 须唯一。命中后仍校验当前袋型、价格、数量、SKU 在售状态。
- 缺色只报 `color_name`「请选烫金业务色」。已选色但未绑定才报 `blank_sku`「请为业务色关联空白袋 SKU」。已失效、下架或不可售则提示「请选择在售的空白袋 SKU」。
- 在售且袋型匹配的空白袋可绑定并开单。若 `is_stock_item=0`，预填行标记为不扣库存，提交时跳过库存检查与扣减，数量和应收照常计入销售单。若为 1，沿用原库存策略。取消或作废时仅回滚实际出库流水。

## 图片工具

延续[第九期报文与状态码](studio-phase9.md)。两条 POST 均需有效的 Studio Bearer、绑定的 `X-Studio-Device` 及管理员或设计师权限。直接发送 `Content-Type: image/png` 的静态 PNG 字节，每边 4–2160 px。

| 路径 | 必需请求头 | 约定 |
| --- | --- | --- |
| `/api/studio/design/ocr` | `X-SJ-OCR: confirm` | ≤8 MiB。快速档由客户端缩至长边 1440 px，可用 L 灰度。服务端保持 max/spotting，JSON 的 width、height 和 lines[].box 均以输入图像素为准，客户端按比例回映。 |
| `/api/studio/design/upscale` | `X-SJ-Upscale: confirm`、`X-SJ-Multiple: 2.5`（示例） | ≤10 MiB。倍率 1.01–30，至多两位小数，成功返回 PNG。沿用自动选档，无需模式头。 |

优先 professional + fidelity_first（短边 ≥256、长边 ≤2048、输出长边 ≤10240），否则仅在短边 16–1440、长边 ≤2160、倍率 ≤8、输出长边 ≤6144 时使用 standard。两档均限制输出 ≤8192² 像素，超限返回 400。

每次均先鉴权、验图及校验参数。同进程按原始 PNG 的 SHA-256 和 OCR 档位或放大倍率及实际模式缓存成功结果 30 分钟。OCR 上限 128 条 / 8 MiB，放大 16 条 / 64 MiB，先入先出。超过容量的单个结果仅返回。命中无外部请求，同键处理中返回 429。不同进程、重启、过期或淘汰后可能重新计费。错误不缓存。仅同源 MediaKit POST 复用线程内连接，签名 PUT 和 CDN GET 独立发送，不转发鉴权头。

通过鉴权后，响应头和服务日志包含相同的分段数据，例如 `X-SJ-Timing: auth=4,decode=12,upload=86,infer=510,download=0,cache_hit=0`。前五项分别为鉴权、输入校验与哈希、申请地址及上传、推理、下载及结果校验的整数毫秒数。未执行或不足 1 ms 为 0，cache_hit 为 0 或 1。客户端应兼容缺失该头的响应。
