# 工作台商品设计契约

沿用 `POST /api/studio/products`、设备头、Bearer 及 JSON 请求体。以下为 `data.items[]` 的节选，省略 SKU、配置、cut、target 等原有字段，哈希缩写。

```json
{
  "templateId":"spu:9", "spuId":9, "assetId":5,
  "previousAssetIds":[3], "legacyKeys":["5","3"],
  "designRevision":"0e1d…", "designUpdatedAt":"2026-12-24T14:12:08.123456",
  "layout":{
    "version":3, "boardBasis":"full", "designAreaCleared":false,
    "clearedSurfaceIds":["back"],
    "surfaces":[{"id":"front","outline":[[2,2],[278,2],[278,203],[2,203]],"holes":[]}],
    "sheets":[{"id":"front","size":[280,205]}],
    "placements":[{"face":"front","sheet":"front","matrix":[1,0,0,1,0,0]}]
  },
  "bag":{
    "version":1, "unit":"mm", "strapRuleVersion":1,
    "dimensions":{"width":295,"height":235,"depth":56},
    "extra":{"width":15,"height":30,"depth":10},
    "outline":[[50,50],[245,50],[245,185],[50,185]], "margins":[50,50,50,50],
    "finish":{"mode":"cover","roughness":0.79,"metalness":0},
    "strap":{"type":"inside","width":20,"length":416,"spacing":145.73,"color":"#442808","metal":"#000000"}
  }
}
```

- 打开或切盒时先用 `templateId` 匹配。每个 SPU 最多绑定一个模型。仅 2D 商品的 assetId 为 null，url 和 model_url 为空字符串。designFaces 按面返回 id、name、width、height（毫米），layout 是对应整面画板。补传模型后保留这些面位，另有已校准模型布局时见 modelLayout。旧稿按当前 assetId、同 SPU 的 previousAssetIds 或其十进制字符串 legacyKeys 匹配。历史取自 origin_spu_id，包含软删除资产。映射只定位现行模板，旧文件与旧网格坐标能否复用需另核对 SHA。
- 同模板比较 `designRevision`（SHA-256 内容哈希），有变化就重读布局与袋参数。原 revision、renderRevision 仍各自用于设置并发与渲染。designUpdatedAt 是网站本地 ISO-8601 时间，设置保存记录微秒，历史记录回退到设置或资产时间。依赖商品尺寸的默认值也参考商品更新时间（数据库精度为秒）。同秒改尺寸或规则升级请以哈希为准。
- 画板按毫米计，原点左上。`full` 表示整面坐标，`trimmed` 表示画板已扣边。两种均直接用 outline 和 holes，不再扣边。网站可显式保存 boardBasis，现有 v2/v3 默认整面。无布局的旧画板仅当零留白且正面两轴均比商品长宽小 6 mm 时推断已扣边。旧留白只影响正面，共用小盒仍指向 inner1。
- 已保存布局以实际 surfaces 为准。clearedSurfaceIds 记录本功能上线后保存时移除的面，再加入会撤销标记。designAreaCleared 表示已存空面集。禁止向已删除面补默认区域。上线前已删除的 ID 无法仅靠当前快照还原，勿补齐映射中未列出的面。
- 未配置画板时保留原 boards，按礼盒长宽提供默认正反面，尺寸以 sheets 为准。礼盒 defaultInsetMm 为主盒默认留边 2 mm，小盒面（inner*）默认留边 1.5 mm，提袋默认留边 50 mm。每轴设计区至少保留 1 mm，泡袋独立处理。无可用尺寸时省略 layout，区别于手动清空。
- 已保存 bag 优先。未保存且礼盒三维尺寸足以满足网站默认留白时，按长宽高加 15/30/10 mm、四边各 50 mm（小尺寸按轴钳制），按后台 bag-handles.js 的 20 mm 织带与曲线计算单条全长（含隐藏段）。spacing 为两个安装点中心距，margins 按上右下左排列。无足够尺寸也没有保存值时省略 bag。禁止再套客户端默认参数。
- 以上是只读目录投影，不要把整个条目回传到工作台保存接口。无需数据库迁移。
