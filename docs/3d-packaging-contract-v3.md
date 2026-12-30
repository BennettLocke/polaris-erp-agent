# 3D 包装交付契约 V3

建模师交付贴图内嵌的 GLB 2.0，文件名为「款名_标准版.glb」，出厂上限 5,000,000 字节。网站保留 50 MiB 上传上限以兼容历史资产。按米导出几何并应用缩放，尺寸统一用毫米。把契约写进 GLB JSON 块的 `asset.extras`。正面朝 `-Z`，调光版 `size_mm` 依次为宽、前后深、高，泡袋另用 `flat_mm` 记录展开宽高和 `gusset_mm` 记录风琴宽度。实际印刷尺寸逐区读取。

调光版 V3 礼盒默认闭合显示，动画末帧为闭盒、零秒为开盒，打开时反向播放一次并停住。交付时同时填写 `designRegionVersion: 3`、`specKey`、`insertCount` 和动画礼盒的 `playOnce: true`。小盒从 `inner1` 连续编号。

## 礼盒样例

```json
{
  "schemaVersion": 3,
  "packageType": "box",
  "seriesKey": "喜悦",
  "frontAxis": "-Z",
  "size_mm": [55, 110, 36],
  "specKey": "喜悦示例",
  "insertCount": 0,
  "designRegionVersion": 3,
  "playOnce": true,
  "paperFinish": {
    "skuMaterials": [0, 1],
    "liningMaterials": [2],
    "finishOverrides": [],
    "fixedMaterials": [3, 4],
    "albedoMean": [1.0, 1.0, 1.0],
    "base": "#f5f5f5"
  },
  "designAreas": [
    {
      "id": "front",
      "regionKey": "front",
      "surfaceMode": "planar",
      "widthMm": 55,
      "heightMm": 110,
      "width_mm": 55,
      "height_mm": 110,
      "materialIndex": 0,
      "uvChannel": 0,
      "sealMarginsMm": { "top": 0, "bottom": 0, "left": 0, "right": 0 },
      "guideOnly": true,
      "node": 3,
      "name": "正面设计区域",
      "part": "顶盖",
      "normalLocal": [0, 1, 0],
      "rightLocal": [1, 0, 0]
    }
  ]
}
```

- `seriesKey` 填系列名，如喜悦、吉福、岩味或泡袋。实际校色按商品库的 `product_spu.series` 归组，导出文件无法改变商品归属。
- 所有材质号都从 GLB 原始 `materials[0]` 开始计数。外纸或外膜填 `skuMaterials`，内衬填 `liningMaterials`，金属、装饰等固定材质填 `fixedMaterials`。三组互斥，第一组不能为空。`finishOverrides` 是外纸槽的无重复整数子集，未定义工艺用空数组。可选 `albedoMean` 是纸张底图线性 RGB 均值，各通道在 0 到 1 之间。`base` 是外纸或膜面基准 sRGB 色。内衬从自身线性 `baseColorFactor` 读取，颜色不统一时保留各槽原色。
- 设计区可用 `id` 或 `regionKey`，宽高可用 `widthMm/heightMm` 或 `width_mm/height_mm`，安全边距可用 `sealMarginsMm` 或 `sealMargins_mm`。两个别名同时出现时值必须一致，接口统一返回两种写法。每区宽高均为 1 到 1000 mm。
- 礼盒可省略 `sealStyle`。设计区采用 `planar`，支持 `front`、`back`、`inner1` 到 `inner12`、`panel1` 到 `panel999`，最多 24 区。用实体印刷面材质号和网格局部法线、向右轴确定朝向。两轴应正交，平面应能容纳画板。多个相近面共用材质时，把具名辅助面作为目标网格的子节点，用整数 `node` 引用原始 GLB 节点下标（包括 0），`name` 和 `part` 分别记录辅助面与实体名称。旧式 `guideNode` 字符串名称仍可使用。将辅助节点的 `extras.guideOnly` 置为真。辅助面中心用于定位，辅助面本身隐藏。

## 泡袋样例

五个区域键固定。下例用非连续材质号和不同宽度演示侧封，实际尺寸由建模师逐区填写。

```json
{
  "schemaVersion": 3,
  "packageType": "pouch",
  "seriesKey": "泡袋",
  "specKey": "侧封示例",
  "designRegionVersion": 3,
  "insertCount": 0,
  "sealStyle": "side_seal",
  "frontAxis": "-Z",
  "size_mm": [72, 32, 170],
  "flat_mm": [72, 178],
  "gusset_mm": 32,
  "paperFinish": {
    "skuMaterials": [6, 3, 2, 4, 1],
    "liningMaterials": [],
    "fixedMaterials": [7],
    "finishOverrides": [],
    "albedoMean": [0.9, 0.93, 0.88],
    "base": "#f5f5f5"
  },
  "designAreas": [
    {"id":"front", "surfaceMode":"uv-map", "widthMm":72, "heightMm":178, "materialIndex":6, "uvChannel":0, "sealMarginsMm":{"top":9,"bottom":9,"left":4,"right":4}},
    {"id":"backLeft", "surfaceMode":"uv-map", "widthMm":40, "heightMm":178, "materialIndex":3, "uvChannel":0, "sealMarginsMm":{"top":9,"bottom":9,"backSeam":4}},
    {"id":"backRight", "surfaceMode":"uv-map", "widthMm":32, "heightMm":178, "materialIndex":2, "uvChannel":0, "sealMarginsMm":{"top":9,"bottom":9,"backSeam":4}},
    {"id":"left", "surfaceMode":"uv-map", "widthMm":32, "heightMm":178, "materialIndex":4, "uvChannel":0, "sealMarginsMm":{"top":9,"bottom":9}},
    {"id":"right", "surfaceMode":"uv-map", "widthMm":32, "heightMm":178, "materialIndex":1, "uvChannel":0, "sealMarginsMm":{"top":9,"bottom":9}}
  ]
}
```

- `center_seal` 表示中封，`side_seal` 表示侧封。五区各用独立实体材质槽，原始网格应有 `TEXCOORD_0`。每个画板按自身宽高铺满 UV0，按 glTF 贴图方向导出，避免翻转或镜像。
- 边距均为非负毫米数，省略按零处理。`backSeam` 加在背面左区的右边、背面右区的左边。若展开画板已排除折边，单独提供 `fin.width_mm`，编辑器在背面画板外显示折边，不再缩减可用宽度。例如 11CM 侧封展开宽 52 mm，左区 36 mm、折边 5 mm、右区 11 mm。安全线只提示避让范围，画布仍覆盖整区。各方向扣除边距后须保留可用面积。
- 默认 `pouch_shared_side=true`，右风琴使用左图。切换分图后分别使用左右图，缺右图时右侧保留膜面。后台试贴图片仅在本地预览，商品保存风琴模式，正式印稿和当次模式随设计工作台发布。分享页和小程序 3D 使用同一套分享渲染代码。
- 缺少版本号或 v1/v2 沿用旧逻辑。旧泡袋继续按 `SPECS`、外膜槽 0 至 5 和辅助面识别。显式 V3 缺区、重槽、越界、无 UV0 或别名冲突会拒绝上传。

## 网页手传与脚本代传

在测试环境用拥有「设置」「图片上传」权限的登录会话。令 `BASE_URL` 指向测试站，`COOKIE_JAR` 为本机登录会话文件，`SPU_ID` 为可替换模型的测试商品编号。代传会立即替换该商品绑定并触发旧资产清理。

```sh
curl --fail-with-body -b "$COOKIE_JAR" \
  -F 'model=@box.glb;type=model/gltf-binary' \
  -F "spu_id=$SPU_ID" -F 'auto_bind=true' \
  "$BASE_URL/api/product/models/upload"
```

只校验并暂存时仅提交 `model`。网页采用这个流程，保存商品时提交 `model_asset_id` 和编辑后的 `model_config`。取消时原绑定不变。代传将资产登记与绑定放在同一事务。两条路径共用解析、默认值和绑定逻辑。

检查响应 `data` 中的原始契约字段、`auto_material_indices`、`auto_lining_indices`、`auto_design_regions` 和 `auto_config`。结构化元数据保存在 `product_model_asset.materials_json.packaging`。绑定配置仍用 version 2，初始 `sku_colors` 为空。礼盒返回 `auto_proof` 草稿，绑定时按真实 SPU 写入 `proof_model_v1_<asset_id>`，每区一张画板，默认关闭对外打样。泡袋返回 `designRegions`。两种模型都无需手选面。

## 闭盒校色验收

```sh
curl --fail-with-body -b "$COOKIE_JAR" \
  "$BASE_URL/api/product/models/series-calibration?spu_id=$SPU_ID"
```

核对 `data.colors[]` 只含当前 SPU 未删除、有效且在售的 SKU。每种颜色附有 `sku_ids`。例如三两在售黑色而一两没有时，一两响应中不能出现黑色。进入「商品管理 → 编辑 → 3D 模型 → 进入工作台 → 配色」，合上礼盒。已保存 SPU 的 V3 模型会自动补齐空白基础色。

1. 命中系列色库时，复用 `calibration.target_srgb`，显示来源规格。用当前 GLB 底图和已发布 `model_render_v2` 柔光重新求解该 SKU 的输入色。
2. 未命中时先检查 `images`。仅采纳视觉定位返回 `pose="closed"`、颜色匹配、带有效外纸框和中心点的单个闭盒实拍。剔除折角、高光、阴影、烫金和文字离群像素后取中位色。极暗色设纸纹保底。
3. 本款无合格图时依次检查同系列其他规格同色的 `candidates`，优先半斤、大盒。核对来源商品、规格和图片地址，以及「借用同系列」提示。
4. 均不合格时显示「缺闭盒图待人工补图」，保持未校色。开盒、半开、露内衬、构图不明的图均不能作为自动校色依据。

保存商品或工作台配色时，后端复核来源图库和 SKU，将新增或变更的闭盒实拍 `matched`、`confirmed` 记录同步到 `product_series_color_calibration`。表按归一化系列和颜色唯一，初始化可重复执行。保存目标 sRGB、来源 SPU、规格、URL、采样参数、时间和操作人。复用记录及待复核样本不回写。模型输入色仅在该商品绑定中保存。

## 泡袋联调验收

在空白泡袋商品的「定制泡袋 3D 模型」上传 GLB，逐区核对尺寸、材质号和热封、背封安全线。给五面分别试贴带方向标记的不同图片，往返切换同图和分图，检查原右图能恢复。保存并在设计工作台发布测试稿，打开 3D 分享页和小程序设计分享的「3D立体」，旋转检查五面、左右方向和灯光。用 `python -m pytest -q tests/test_packaging_v3.py` 可离线回归上传、绑定和系列隔离。

## 加工服务泡袋模板

在「加工服务 → 泡袋」的公共配置中新增、编辑、排序或停用模板。四种工艺共用同一列表。上传后先检查五面、安全区和 3D 预览，保存时再写入模型资产。封口代码沿用 V3 的 `sealStyle`，可以自定义。尺寸按宽、侧、高填写，须与 GLB 的展开尺寸一致。更换模型会保留旧资产，已发布的订单继续使用归档快照。

加工服务要求 `paperFinish.skuMaterials` 和实体网格都覆盖外膜槽 0 至 5。五个印刷区域各用独立的 UV0 材质，右侧可使用槽 7。换色只联动 0 至 5。上面的商品示例使用非连续材质号，作为加工服务模板交付前须补齐外膜槽。

| 管理接口 | 请求及结果 |
| --- | --- |
| `GET /api/making/pouches` | 按顺序返回全部模板，包含已停用和待绑定的种子模板。 |
| `POST /api/making/pouches/inspect` | 表单上传 `model` 文件，返回封口、尺寸、默认膜色、五面、边距和联动材质槽。预检不写入对象存储。 |
| `POST /api/making/pouches` | 表单字段 `model` 和 JSON 字符串 `template`。名称 `label` 必填，另可提供 `seal_style`、`dimensions_mm`、`default_color` 和 `enabled`。 |
| `POST /api/making/pouches/<bag_style>` | JSON 局部更新，例如 `{"enabled":false}`。更换模型用新增表单格式，并在 `template` 中传入当前 `expected_asset_id`。 |
| `POST /api/making/pouches/sort` | JSON 字段 `styles` 包含全部 `bag_style`，按新顺序排列。 |

首次读取在 `system_setting.making_pouch_templates_v1` 初始化六个原标识并承接原启停设置。模板按 `bag_style` 索引，资产和前序资产继续由 `making_pouch_model_v1_<bag_style>` 绑定。备份恢复时应一并保留设置、`product_model_asset` 和关联的 GLB。新建时事务锁定模板配置，递增 `next_spu_id` 并生成 `pouch_<spu_id>`。停用保留编号，不提供物理删除入口。

Studio 继续使用 `templateId=pouch:<bag_style>` 和数值 `spuId`。新建选项按 `makingProjects[].bag_styles` 顺序读取，`models` 是包含停用项的元数据索引。模板模型额外提供 `bag_style`、`enabled`、`sort_order` 和 `linkedMaterialIndices`。发布时可附带 `spuId`，服务端按模板校验并写入归档，历史分享从快照读取。
