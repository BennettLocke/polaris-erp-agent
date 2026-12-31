# 包装 3D 模型与多设计面跨端协议 V4 规范

适用方为 sjbz-box 建模与质检、北极星后端及各显示端、肆计设计软件（肆界）。基线为 polaris-erp-agent `ca5355092cddbc603b94521d13fa9744309c50de`。文中“现行 / V3”记录该提交的行为，“V4 / 必须”规定待实现的交付与验收条件。示例中的资源标识、节点名、局部轴和动画参数是建模约定，未测量实物文件。

## 1. 版本定位与零破坏兼容

**已经定稿的 V2、V3 礼盒和泡袋全部无需重做、无需改动。** 无批量转换、重传、重存旧稿或改写历史订单要求。仅新做多面盒型（欢喜半斤试点）和主动增面且要求全端识别的旧款重新出 V4。新版本读取旧资产，旧程序没有天然读取 V4 的能力。

**GLB（几何和设计面自描述真源） → 北极星后端（识别、三路合并、业务唯一权威源） → 网站后台、3D 分享页、小程序、肆界（按声明消费）**。建模决定哪块物理表面可用，运营决定展示和业务用法，稿件记录本次印哪些面。客户端只以同一资产的有效契约驱动界面和贴图，禁止按款名、槽位顺序或面数猜测。历史订单使用发布时的快照。

|asset.extras.schemaVersion|识别及读取策略|
|---|---|
|缺失、1、2|保留无契约、旧泡袋、具名辅助面、designRegionVersion=2、旧手点面及原绑定逻辑。不能仅凭 designAreas 存在推断 V4。|
|整数 3|原封不动使用 V3 的 parse → pack/unpack → expand/defaults/proof 及原显示路径。失败原样报错。|
|整数 4|使用独立 V4 验证器并规范化。失败阻断绑定，显示字段路径。|
|其他显式值|新入口报版本不支持。旧库原始快照仍由对应旧读取器访问。|

现行 `packaging_v3.parse` 对非 3 返回 None，`pouch.identify` 随后会尝试旧识别。必须先分流 4，再调用旧识别。V4 严格继承 V3 字段及别名语义，增加新资产约束，不能把 V4 的版本改成 3 发给旧端。先升级存取、校验、归档与所有读端，再放开 V4 绑定。过渡期不支持 V4 的客户端仅展示已生成的平面或效果图，禁止按旧模型误贴、保存或覆盖。

### 1.1 旧泡袋和旧礼盒回归基准

- `pouch.py` 的旧满膜分支由四个非正面标准辅助名任一命中触发，否则 identify 返回空元数据。名称含“设计区域”或带真值 guideOnly 的节点全部计入辅助集合，名称唯一、严格 guideOnly=true、槽集合恰为 {6}。其余实体合计恰为 0–5。五个节点的 extras.regionKey 分别为 front、backLeft、backRight、left、right，名称依次为正面设计区域、背面左侧设计区域、背面右侧设计区域、左侧风琴面设计区域、右侧风琴面设计区域。height_mm 全 150，width_mm 依次 55、22.5、27.5、25、25（中封）或 55、39、11、25、25（侧封），margin_mm、bleed_mm 缺省或等于 0。
- 旧存储 `{model_family:"pouch",seal_style,design_regions,materials}` 解包兼读 sealStyle、designRegions。先认有效封口码，再由背宽对推断，最后中封。按 SPECS 重建五区 id/name/widthMm/heightMm/insetMm=0/bleedMm=0，linkedMaterialIndices=[0…5]。纯材质数组为 gift_box，非数组兜底空列表。有 packaging 的 envelope 走版本化 expand。禁止将 SPECS 套到 V3/V4。
- 旧礼盒 V2 使用原节点、部件名与辅助面验证，V3 使用原材质和轴。绑定配置版本 1/2、GLB schemaVersion、designRegionVersion、layout.version、proof3d.version 和归档 schema 各自独立。

## 2. GLB 顶层 asset.extras

交付 `款名_标准版.glb`，glTF 2.0 单文件、贴图内嵌、几何按米、已应用缩放，出厂 ≤5,000,000 字节。网站历史上传默认上限 50 MiB。下表前 16 项覆盖 `packaging_v3.FIELDS`。所有数值有限，整数不接受布尔、字符串或浮点字面量。范围均含端点，缺省指省略字段，未声明可空时拒绝 null。V4 导出写规范名，归一化读取适配旧别名。

|字段|类型与 V3 基线|V4 交付|
|---|---|---|
|schemaVersion|必填整数 3|必填 4|
|packageType|必填 box 或 pouch|同左。盒体可混用两条轨道。提袋关联仍走 bag。|
|seriesKey|字符串，去首尾空白后 1–128 字符|必填，存去空白值。校色归组取商品 product_spu.series。|
|sealStyle|泡袋必填，全匹配 `[a-zA-Z][a-zA-Z0-9_-]{0,63}`。盒可省、null、center_seal、side_seal|同左。中封 center_seal、侧封 side_seal，保留自定义码。|
|frontAxis|必填字符串 -Z|固定 "-Z"|
|size_mm|必填三元数，各 0.01–10000|闭合宽、前后深、高。泡袋为成型外包络。|
|paperFinish|必填对象|见 2.1|
|designAreas|对象数组 1–24|必填 1–64，见第 3、4 节|
|designRegionVersion|选填整数 3|选填，写则为 4。分流只看 schemaVersion。|
|specKey|选填字符串 1–128|同左，建议填写规格标识|
|insertCount|选填整数 0–12|同左，统计内盒实体。见 4.2。|
|playOnce|选填布尔|有开合动画必须 true，无动画可省|
|flat_mm|选填二元数，各 0.01–1000|泡袋展开宽、高，省略取 front 宽高|
|gusset_mm|选填数 0.01–1000|风琴宽，省略取 left 宽|
|fin|泡袋折边对象，见下|可选，仅泡袋|
|liningBase|派生的 #RRGGBB 或 null|只读，忽略源文件同名值并重算，入库保留|
|contractRevision|V4 新增|可选正整数，缺省 1，建模交付修订号。不能替代文件摘要。|
|animations|V4 新增|可选开合语义对象，见 2.2。与根级 glTF animations 数组分开。|

`fin.width_mm` 为 0–1000 的数，V3 仅在泡袋且对象含该键时收录，V4 声明 fin 时必填。可选 `back_layout_mm` 为三个 0–1000 数，依次背左、折边、背右，中项必须等于 width_mm，V4 两侧也必须等于对应画板宽。`direction` 取 back-view-left 或 back-view-right。`root_mm`、`freeEdge_mm` 为可选 0–1000 数，V4 按背视展开左缘起算的折根、自由边位置。独立折边画在背板外，不重复扣宽。五面泡袋的左右风琴等宽、各区等高，flat_mm、gusset_mm 与实值一致。

### 2.1 材质、绑定与灯光

|paperFinish 子键|约束及用途|
|---|---|
|skuMaterials|非空、按声明顺序的原始 materials 零基整数数组。外纸 / 外膜换色白名单。|
|liningMaterials|内衬数组，默认 []|
|fixedMaterials|固定装饰、五金等，默认 []，不得联动|
|finishOverrides|默认 []，无重复的 skuMaterials 子集，表示有工艺覆盖的槽号，不能扩大换色范围|
|name|可选字符串，最长 128|
|base|sRGB 六位十六进制带 #，默认 #ffffff|
|albedoMean|可选线性 RGB 三元数，每项 0–1|

前三组各自去重检查且两两互斥，所有槽须在 [0,materials.length) 内。V4 SKU 槽必须由实体使用，辅助面专用材质不得联动。**硬盒不因设计面拆分连续外纸或换色槽**。同一实体可共用一个外纸槽，内盖允许指向真实内衬。内衬逐槽取 pbrMetallicRoughness.baseColorFactor 前三项，缺省白。线性通道 x≤0.0031308 时乘 12.92，否则 1.055×x^(1/2.4)−0.055，乘 255 后按 Python round 取整。只有换算后恰好一种颜色才生成 liningBase，多色或空组为 null，保持原色。

- 新绑定 `model_config` 固定 version=2，asset_id 为绑定资产整数，material_indices **逐项同序等于** skuMaterials，sku_colors={}，default_sku_key=null，camera_direction=null，default_pose 盒 closed、泡袋 open。统一内衬色存在时初始化 lining={indices:liningMaterials,color:liningBase}。显式 lining 仅这两个键，indices 非空、同序一致且与 SKU 不交叉。旧 v1 单槽 material_index 可空，仅旧资产可用。V3 现有 closed 与白名单判断须扩展到 4。
- 保存配置严格检查字段集。sku_colors 键为本次 base 键，落库映射真实 SKU ID 字符串，值 #RRGGBB 归一大写。默认键可空，读取按可见 SKU 顺序过滤，无效默认选首个已配色项或 null。相机方向可空或有限非零三向量，归一化。可选 material_colors[sku][槽号字符串] 只覆盖已配色 SKU 的选中槽，其余用主色。泡袋可选布尔 pouch_shared_side。samples 沿用后台取色校验和来源复核，仅编辑端可见。
- `render_config` 去掉 samples、lining，有 SKU 色时将统一内衬扩入渲染副本 material_indices，逐 SKU 补固定 material_colors。此副本严禁回写编辑配置。材质引用用 parser.associations.get(originalMaterial).materials，复制材质前缓存。禁止运行时 UUID、遍历顺序或数组展示位置。
- **灯光唯一来源为北极星已发布的 model_render_v2**。目录下发 profile、renderRevision，分享按服务端当前配置投影，模型师不内置独立灯光，客户端不按款名另配灯。统一环境、曝光、色彩空间和模型朝向补偿。沿用闭盒实拍校色，优先系列目标色，再本款、同系列合格闭盒图，缺图保留未校色。

### 2.2 动画与姿态

V4 约定 `animations.openClose={clips:string[],openAngleDeg?:number}`。clips 非空、名称唯一，每项精确命中唯一 glTF 动画，所有片段共用 [0,T] 秒且 T>0，目标节点和属性不可争写。无语义对象时，已有开合动画按原全部片段同步时间轴，0 秒全开，最末帧闭合，短轨钳制到末帧。默认闭盒，打开反播一次，关闭正播一次并停帧。定位面禁止独立动画。

pose="closed" 对应 T，"open" 对应 0。数值为相对闭合角度 θ（度），须显式提供正数 openAngleDeg=A，0≤θ≤A，按 t=T×(1−θ/A) 定位。建模必须线性烘焙该开合角，非线性或多关节无法统一标角时仅用枚举。无动画时仅允许静态 closed 面姿态，泡袋配置的 open 仅为旧查看器初始状态。切面定位在取景前完成。

## 3. 双轨设计面几何

### 3.1 A 轨 planar

一个刚性实体可承载 N 面。保持真实外壳、倒角和纸纹连续。一个面对应一个全局唯一命名的隐藏 mesh 节点，直接挂在对应可印实体 mesh 下。内盖和顶面可共用随动顶盖父节点。节点 `extras.guideOnly=true`，加载后即 `userData.guideOnly=true`。建议同时写 extras.regionKey、part、width_mm、height_mm、normalLocal、rightLocal，有重复声明须一致。实体、定位面及其祖先用已应用的单位缩放、无镜像，定位面和实体无蒙皮、变形或实例歧义。不得按 meshIndex、triangleIndex、node 数字或面数组顺序建立 V4 身份。

采用右手系，+Y 向上，正面朝 −Z。frontAxis 描述整机展示朝向，不能替代某面的法线。N=normalLocal 指向承印侧，R=rightLocal 是从承印侧正视时的画面右方，两者均在**实体父网格自身局部系**。上向 Uₚ=N×R，下向 D=R×N。定位面顶点先乘 inverse(parent.matrixWorld)×guide.matrixWorld。如此即使内盖转动，轴仍随父节点运动。

画板原点左上，x 向右、y 向下，单位 mm。令 O 为画板左上角在实体局部系的位置（米），则

```text
P(x,y) = O + (x R + y D) / 1000
TEXCOORD_0 = (x / widthMm, y / heightMm)
O_i = P_i - (u_i widthMm R + v_i heightMm D) / 1000
```

全部 O_i 必须落在同一原点的 0.05 mm 容差内，取算术均值为 O。异形面同样以整板为基准，不能用缺角后的包围盒中心替代。UV 左上 (0,0)，右下 (1,1)，+U 同 R，**+V 向下**。glTF UV0 直接加载 PNG 时 Three.js `flipY=false`，禁止再做 1−v。旧投影 shader 如用朝上局部 y，须只在转换到图像坐标时翻一次。面朝外三角形的空间叉积沿 N，因此 UV 行列式为负。示例三角形为左上、左下、右上。用带“上↑、右→、左上红点”的非对称图做开闭两态验收。

定位面按真实可印边界三角化，排除孔洞。clipToGuide=true，印刷覆盖限制在定位面与有效轮廓交集。隐藏辅助面原材质，使用随动贴花或裁剪后的覆盖层，深度偏移只在渲染时处理。贴合误差绝对值 ≤0.05 mm。允许同一刚体和材质承载多个区域，不允许同侧可印面积重叠。禁止以全体共面三角形代表每个不同区域。

主正、背面按标称整尺寸，不预扣业务留白。分盖正面按不跨缝净区，折沿另建。主面圆角通过 outline 限定。辅助面按实际可印净尺寸，避开折脊、导轨、倒角与遮挡。不得用外包络高度替代可印高度。

### 3.2 B 轨 uv-map

适用于泡袋、连续曲面、跨折连印。以 `materials[].name + uvChannel` 精确定位，名称在原始 materials 中唯一。V4 当前只开放整数 0。由名称反查原始 materialIndex，导出保留该整数，缺失时后端补齐，若同时提交却不一致则拒绝。不得在 V4 名称失效时猜数字。每个锚点只能属于一个设计面，可覆盖同面多个 primitive。所有引用该槽的实体图元均须参与该面且具备 VEC2 UV0。连续印区不许重复铺贴、塌缩、镜像、无意断缝或跨面串图。曲面沿展开图判断右和下，不用全局平面法线代替。每块板按自身尺寸映射整个 UV 域。

标准泡袋固定 front、backLeft、backRight、left、right 五个独立实体槽，扩展面需求须另行升级泡袋业务模板。盒体可在同一 GLB 中声明曲面，连续硬盒外纸无法单独定位时优先用 A 轨，不可为独立平面硬拆换色槽。封口边距仅作避让提示，贴图始终整板。backSeam 加到背左的右侧、背右的左侧，其他面 V4 必须为零或省略。已排除的 fin 不重复计入安全线。

## 4. designAreas[] 字段、命名与数量

### 4.1 规范化字段表

下表的必填写法约束新导出。适配器可从旧同义字段补值。输出兼容 id、width_mm、height_mm、sealMargins_mm、guideNode，各对别名同时出现时必须逐值相等，冲突拒绝。除派生字段外，未声明的属性不得进入业务存储。

|字段|类型、必填条件、默认|校验与消费|
|---|---|---|
|regionKey / id|string，主键必填|按 4.2，精确区分大小写，id 作为同值兼容键|
|label|string，必填|1–24 字符，去边空白后不变，同模型唯一，无 U+0000–001F、竖线、正反斜杠。用户界面和 target.label。|
|name|string，选填 1–128|旧辅助面描述，缺省取 label。旧稿缺 label 可从 name 建议，冲突须人工处理。|
|part|string，选填 1–128|部件中文名或节点说明，诊断显示，不用于索引|
|widthMm / width_mm、heightMm / height_mm|必填数，各 1–1000|整板 mm，盒最大轴 ≤20 倍最小轴。泡袋沿用无长宽比限制。|
|surfaceMode|必填 planar 或 uv-map|按面选择解析器，V3 缺省盒 planar、泡袋 uv-map|
|guideNodeName / guideNode|planar 必填 string，1–128|精确匹配唯一原始 nodes[].name。旧 guideNode 同义，不能用 Three.js 改写后的重名。|
|node|旧可选非负整数|原始节点下标含 0，若随 V4 提供须与名称同指一个节点，仅作冗余校验|
|guideOnly|可选布尔，planar 面记录默认 true|节点 extras 必须显式 true，面记录不能覆盖节点事实|
|normalLocal、rightLocal|planar 必填，各三元数，分量 −1…1|第 3 节单位正交轴，uv-map 无需提供|
|materialName|uv-map 必填 string，1–128|原始唯一材质名，planar 可选交叉核对实体槽|
|materialIndex|整数，V4 导出应附，规范化输出必有|原始零基槽，planar 从父实体唯一承印槽推导，多槽须显式指定并唯一匹配。uv-map 按名称推导。|
|uvChannel|uv-map 必填，planar 默认 0|仅整数 0，planar 指辅助面 UV|
|sealMarginsMm / sealMargins_mm|对象，缺省 {}|仅 top/right/bottom/left/backSeam，各 0–1000，缺边 0。上下和 < 高，左右与 backSeam 和 < 宽。|
|group|枚举，可选|exterior 外观、interior 内面、insert 内盒、pouch 泡袋。缺省泡袋 pouch，其他 exterior，内面显式写。|
|order|可选非负安全整数，缺省 10×一基声明位置|建议 10、20、30 递增，同序按 regionKey 的 ASCII 排序。仅展示。|
|defaultEnabled|可选 boolean，默认 true|新稿是否建板。false 仍须在面栏可选。|
|required|可选 boolean，默认 false|true 强制启用且发布须有非空稿，与 defaultEnabled=false 冲突|
|pose|可选 closed、open 或角度数，默认 closed|见 2.2，控制切面取景。不得按 inner 前缀推断。|
|sharedDesignGroup|可选 string，缺省独立|同 regionKey 字符和长度规则，独立命名空间。同值建议共板，见 6.3。|
|clipToGuide|planar 默认 true，必须保持 true|裁剪到定位面，uv-map 省略|
|outline|可选 Point[]，Point=[x,y] mm|矩形缺省 [[0,0],[w,0],[w,h],[0,h]]，异形必须显式提供。规范化后必有精确轮廓。|
|holes|可选 Point[][]，默认 []|孔洞与 outline 同一坐标，存在孔洞时必须列全|
|safeInsetMm|可选数 0–1000|V4 默认盒外/内 2、insert 1.5、泡袋 0。按轴取 min(默认值,(轴长−1)/2)，统一标量取两轴较小值。显式值须留可用区。安全线仅提示。|
|bleedMm|可选数 0–1000，默认 0|印前出血提示，不能扩展 UV、改变 sheet.size 或越界贴图|
|aliases|可选 string[]，默认 []|旧键到该面的迁移索引，特别用于 panelN。不得作为新稿发布键。|

轮廓按末点隐式连首点，不重复首点。每环 3–4096 个不同顶点，均在 [0,w]×[0,h]，简单、非自交，面积 >0.001 mm²。屏幕坐标外环顺时针、孔逆时针，最多 12 孔，严格内含、不交叠、不接触。V4 允许多边形孔，旧 cut.holes 仅矩形，详见 6.3。安全区按物理轮廓向内偏移 safeInsetMm 后与封口提示矩形求交，孔向外扩，结果须有正面积。禁止重复扣留白。

### 4.2 键治理和推荐词典

- 三方新写入统一全匹配 **`^[a-z][a-zA-Z0-9_-]{0,47}$`**，推荐小写开头小驼峰，1–48 个 ASCII 字符。历史发布读取及 aliases 兼容 `^[A-Za-z][A-Za-z0-9_-]{0,47}$`。全程原样匹配，禁止转小写、删连字符或下划线。建议使用 Map 保存键。
- 禁止以 **_art、_white、_grain、_uv** 结尾。为同时通过现行 PLATE 和新协议，V4 统一拒绝不区分大小写的 `[-_](art|artwork|white|grain|uv|gold|mask|multiply|foil|roughness|normal)$`。现行 PLATE 未列 white，升级时补齐，仅对新写入生效。历史层名不得自动当设计面迁移。
- 每 GLB 1–64 面，regionKey 全局唯一，planar 的 guideNodeName 全局唯一。aliases 不得重复、指向自身、占用任何现键、跨面重用或链式引用。旧名均平铺在最终面上。发布总计含附加提袋面也不得超过 64。
- V3 盒键仅 front、back、inner1…12、panel1…999。若写 insertCount，旧逻辑取所有 startswith("inner") 的键与连续集合严格相等。V4 仅按 `^inner([1-9]|1[0-2])(?:_[a-zA-Z0-9_-]+)?$` 提取实体编号并去重，必须从 1 连续，声明数量时相等。innerLid 不计入内盒。panelN 仅作兼容，新增优先语义键。

|类别|推荐键与中文名|
|---|---|
|礼盒主面|front 正面主盖，frontLip 正面折沿，back 背面底板，lidLeft 左盖，lidRight 右盖|
|外侧壁|sideFront 前侧壁，sideBack 后侧壁，sideLeft 左侧壁，sideRight 右侧壁|
|内面|innerLid 内盖，innerBase 内底，innerFront 内前壁，innerBack 内后壁，innerLeft 内左壁，innerRight 内右壁|
|内盒配件|inner1…inner12 第 N 内盒主面，inner1_front 第 1 内盒正面，inner1_sideLeft 第 1 内盒左壁，tray 内托，sleeve 腰封，card 卡片。单一主面与拆面命名择一。|
|提袋|bagFront 提袋正面，bagBack 提袋背面，bagLeft 左风琴，bagRight 右风琴。现有参数化提袋仅前后，扩展侧面须有独立映射。|
|泡袋|front 正面，backLeft 背面左侧，backRight 背面右侧，left 左风琴，right 右风琴。背面按背视方向。|

## 5. sjbz-box 建模与质检门禁

`regions.cjs` 从声明生成辅助面和 extras，同时输出规范化清单。`check.cjs` 必须重新读取最终 GLB 的 JSON 和 BIN，独立检查。任一失败返回非零，报文件、regionKey、JSON 路径、节点/材质、期望、实测和最大偏差。下列容差为 V4 验收值。

1. 先检查文件、资源、导出单位。按第 2、4 节建立 JSON Schema（2020-12），用 const、enum、required、if/then、minItems/maxItems、uniqueItems、additionalProperties:false 校验契约对象。原生 glTF 其他 extras 不纳入契约。额外程序检查整数原始类型、重复 JSON 键、别名一致、唯一索引、五面完整和数量。
2. 解码 accessor 时处理 byteOffset、byteStride、normalized、稀疏及索引，无法解码即失败。检查图元三角形、索引范围、POSITION/NORMAL/UV 数量相等且有限。按原始节点名解析父链，检查单一父节点、mesh、guideOnly、无独立动画、无负尺度，各轴缩放距 1 ≤1e−4。
3. 对 planar 要求 |‖N‖−1|、|‖R‖−1|、|N·R| 均 ≤1e−4。空间三角面积 >1e−14 m²，单位绕序法线与 N 点积 >0.99999。UV 各分量在 [0,1]（浮点容差 1e−6），令 det=Δu₁Δv₂−Δu₂Δv₁，须 <−1e−12。由空间边 e₁、e₂ 计算 dP/du=(e₁Δv₂−e₂Δv₁)/det、dP/dv=(e₂Δu₁−e₁Δu₂)/det，单位化后与 R、D 点积各 >0.9999。两向导数长度乘 1000 与声明宽高分别相差 ≤0.05 mm。
4. 按第 3 节反推 O 并验残差。将定位三角形投影到板面，验证无内部重叠，三角并集与 outline 减 holes 拓扑一致，边界双向 Hausdorff 距离 ≤0.05 mm。沿 ±N 将实体承印三角裁到平面 ±0.05 mm 薄层，再投影并求并集验证覆盖整个定位区，禁止只量中心。所有关键帧及相邻关键帧中点检查随动、开合方向、姿态可达性。
5. uv-map 检查名称、槽与实体引用、UV0 范围及 det、空间面积，外表面绕序下 det 同为负。连续边两端 UV 对应差 ≤1e−6，排除设计边界后不得出现断裂。展开域无内部交叠，按声明轮廓检查覆盖。核对封口、折边、五区尺寸。弯曲实体尺寸按展开图验收，禁止拿三维包围盒当展开尺。
6. 检查 paperFinish 三组、覆盖子集、实体换色白名单、内衬原色、无自带灯光。检查同组共板几何。用非对称网格图逐区试贴，切换共板、分图、空白、闭合与开盖。打乱节点和材质顺序并同步重算派生序号后，同名锚点必须仍落在同一物理面。

## 6. 北极星识别、合并、目录、发布与归档

### 6.1 上传、展开和落库

1. `POST /api/product/models/upload` 以 multipart 字段 model 暂存。要求设置与图片上传权限。网页保存商品 `POST /api/product/save` 带 model_asset_id 和编辑配置，省略资产 ID 保留、null 解绑、正整数绑定。脚本附 spu_id 和 auto_bind=true 走同事务，存在合并冲突时禁止静默代绑。取消编辑保留原绑定。
2. 校验 GLB、计算原文件 SHA-256、按第 1 节分流。V3 检查每区为对象，id 与 regionKey、宽高、边距别名相等，尺寸及封口边距如第 4 节。每面 materialIndex 必需、uvChannel 缺省 0，盒仅 planar，袋仅 uv-map。两轴在 V3 可选，给出时分量 −1…1 且非零，同时给出只查叉积非零。name、part、guideNode 长 1–128，guideOnly 若有必须布尔。node 若有须原始合法索引且不重复，节点有 mesh 和 extras.guideOnly=true，直接父有 mesh 且至少一个 primitive 对应 materialIndex。旧字符串 guideNode 本身未验证实际指向。泡袋五键恰好齐全，五槽不同、均有实体引用，所有命中 primitive 必须有 VEC2 TEXCOORD_0。V3 并未执行完整 V4 几何检查。
3. 资产基本字段 id、url、file_name、byte_size、sha256、animation_count、materials 保留。`product_model_asset.materials_json={materials,packaging}`。V3 只持久化 FIELDS 中存在的字段。V4 单独维护白名单，加入 contractRevision、animations 及完整规范化面字段，禁止仅改 parse 而继续使用 V3 pack。unpack 由 packaging.schemaVersion 分派，结构层不可被运营写回。
4. expand 输出 modelFamily=gift_box 或 pouch，auto_material_indices、auto_lining_indices、auto_design_regions。泡袋按词典五键顺序，V3 缺 name 补中文名加“设计区域”，补 insetMm=0、bleedMm=0，另给 designRegions 和 linkedMaterialIndices。V4 保留显式 bleedMm，展示排序用 order。返回 auto_config，盒另给 auto_proof。
5. V3 proof 初始化 assetId、sha256、真实 spuId、revision=0、enabled=false、visible=true、mode=mapped、margins=[0,0,0,0]、boards 和 version=3 布局。每面一板，target.label 取 name 或正面/背面/键，binding.auto=键，inner 前缀 open，其他 closed。整板尺寸不变，outline 与矩形 cut 按主盒 2、inner 1.5 mm 留边，按轴钳到至少剩 1 mm，边界取三位小数。泡袋走独立满膜路径，现行 settings 禁止写泡袋 proof。V4 按声明姿态、轮廓和共板生成，不再按前缀推断。
6. `product_model_binding.model_config` 存编辑配置，`system_setting.proof_model_v1_<asset_id>` 存礼盒有效设置，`flat_design_v1_<spu_id>` 保留独立平面稿。现行 settings 只接受 assetId、sha256、spuId 一致的已存模板，否则仅沿用 revision。工作台保存复核三者及 revision，调色同时核对 previousConfig、skuKeys。按 SPU→绑定→设置加锁，同事务写入、读回比对、变更递增 revision 并记日志，冲突返回 409。替换前先保全旧结构、覆盖和已发布资产引用，再执行旧资源清理。
7. 加工服务模板另走 `/api/making/pouches/inspect` 和模板保存。现行 inspect 限 V3，film_slots 要求 SKU 列表至少包含 0–5，均为实体且排除 fixed/lining，返回完整声明列表。标准种子另校验固定规格、5 mm 折边及印刷槽 [0,1,2,3,7]。商品通用泡袋无此固定序号要求。V4 需同步升级模板预检和读回分支，未升级前勿投该入口。

### 6.2 三路合并

以同 SPU 的 B=旧版规范化 GLB 基线、L=当前运营有效值及显式覆盖/删除记录、N=新版规范化 GLB 为输入。每次绑定保留基线摘要、逐键覆盖、删除标记及迁移记录。B 缺失且 L 无法证明来源时标为待核对，不猜人工意图。

|字段组|规则|
|---|---|
|结构|版本、文件摘要、类型、系列规格、尺寸、动画、材质名单和索引、实体/定位面、局部轴、UV、物理 outline/holes、clipToGuide、封口与折边、part、身份与 aliases 一律取 N。|
|可编辑默认值|label、group、order、defaultEnabled、required、pose、sharedDesignGroup、safeInsetMm、bleedMm 和有效裁切按字段合并。显式覆盖优先，未改字段取 N。|
|绑定业务|保留同 SPU 有效 SKU 色、可用默认键、可见性、启用、提袋设置、共板拆分、泡袋同图开关及人工关闭面。按新槽名和角色核对分槽色与内衬，禁止拷贝旧序号。模型或灯光变更重验取色、视角。|

1. 同键优先，其余对 N.aliases 做精确一对一匹配。重命名时迁移覆盖、清空标记、sheet/placement、面图与工艺引用，记录 old→new。两个旧面指向一个新面、别名抢占或一对多均阻断。保留历次别名。新增面按 N 初始化，已清空的键不复活。
2. 无显式覆盖时，L=B 取 N，N=B 或 L=N 取 L。三者都不同则预选 L，在差异弹窗列出旧值、人工值、新默认，用户确认后方可提交。显式覆盖即使等于 B 也保留，重置覆盖才跟随 N。任何保留值必须重过 V4 校验。
3. 尺寸、方向、模式、孔洞变化或新轮廓容不下旧裁切时并排预览，禁止自动拉伸、截断和静默丢图。删面时显示原标签、尺寸、引用和缩略图，选择映射到未占用新面、保留为孤立历史稿并停印、取消。required 被删除标记压住或共板失配必须解决后才能保存。历史版本只读。
4. V3 手点绑定的实际形状是 `{mesh,triangle,turn}`，对应旧 meshIndex、triangleIndex 概念。mesh 为原场景 mesh 遍历号，triangle 为图元内三角序号，turn 为绕法线 −90° 的次数 0–3。仅同 SHA 可复用。换 SHA 时先在旧文件还原位置和旋转，按键/别名给候选并核对方向，确认后改成 `{auto:regionKey}`。无法对应留旧快照，不将数字带到新文件。

### 6.3 布局、共板和校验器升级

- `layout.version=3` 表示映射骨架。boards 与 surfaces 同序逐面 [w,h]，即使共板也逐面列出。每面有 id、target={label,binding:{auto:键},pose}、outline、holes、cut。V4 增加第 4 节适用字段，id=regionKey。surface.outline/holes 表示运营生效范围，原物理轮廓保留在 designAreas。生效区必须是物理区子集，初始相同。安全线和出血不改变物理板。boardBasis=full 或 trimmed，均直接使用已给坐标。新版 margins 全零。
- sheets 每个实际画板一项 {id,size}。placements 每面一项 {face,sheet,matrix:[1,0,0,1,0,0]}，顺序与 surfaces 相同，单位矩阵映射板到面。独立板 id=面键，共板以排序后第一成员为 owner，先列 owner 再引用。共板要求同尺寸、相同 holes、外环 Hausdorff 距离 ≤0.01 mm、安全线和出血一致，均按画面正读。拆分时复制图层和板，恢复本面 sheet，保留其他引用。仅声明分组不强制合并用户已拆开的板，读取以 placements 为准。
- 现行 model_proof.validate_layout 对 mapped 严格限制布局顶层为 version/surfaces/sheets/placements 加可选 boardBasis，面和 target 键集固定。面 id 仅 front/back/inner1…999/panel1…999，auto 限 inner1…12，绑定唯一。手点三整数在 [0,2³¹)，turn≤3。mapped 1–24 面，shared/individual 2–14 面，旧 shared 小盒同尺寸同 cut，指向 inner1。旧留白上右下左 0–1000、最多两位小数，正面至少剩 1 mm，有布局须全零。
- 现行 cut.kind=auto/rect/round/polygon，box=[x,y,w,h] 不越界且宽高≥1，radius 为 0–1000，polygon 的 points 最多 256，其他 points=[]。frame 外扩 0.002 mm 须覆盖 outline。坐标界限容差 0.0001 mm，holes 与 cut.holes 等数且后者为矩形框，前者须与对应矩形几何相等。V4 保持矩形格式，异形外沿用 auto 加整板 box 并以 outline 精确裁剪，异形孔新增 cut.holeRings 与 holes 同值、cut.holes=[]，升级校验器后才允许。旧路径不接收扩展。
- 现行紧凑 json.dumps(layout,separators=(",",":")) 长度 ≤56000 字符。V4 必须独立放开面数至 64、扩展键集、pose、校验白名单和孔语义，按资产版本分流。现有 state 递归删除 bleed 前缀字段，V4 必须保留。超出现有存储容量时将结构与覆盖分开持久化并在读时组装，先验证存储列、请求体和读回容量，禁止截断或静默减面。目录专用字段不直接回写旧 validate_layout。
- clearedSurfaceIds 为已移除面键，重新加入撤销。designAreaCleared=true 表示明确存空，V4 使用独立清空状态投影空 arrays，不传给要求至少一面的旧保存器。缺布局、空布局、未启用面语义不同。已存布局只认实际 surfaces。旧无布局时可按商品尺寸补正背，零留白且正面两轴均小 6 mm 才推断 trimmed。保留已存 bag，否则尺寸可用时按长宽高加 15/30/10 mm、默认留白 50 mm 钳制，提手按服务端计算。直接消费 bag.dimensions/extra/margins/outline/finish/strap/spacing（spacing 在 strap 内）、unit、strapRuleVersion。

### 6.4 POST /api/studio/products

Studio 请求头 Authorization: Bearer <access> 与 X-Studio-Device（32 位小写十六进制），JSON 对象 `{}` 即可，正文 1–8192 字节。成功 HTTP 200、code=0、msg=""，data 含 items、profile、renderRevision、makingProjects、giftBoxCategories。现行只放行 layout.version≤3。保留目录原有商品、SKU、分类、缩略图、config、materials、bag 和加工选项。

现行 studio_design.enrich 仅在已有模型布局且存在平面 draft 时保存 modelLayout，再用 flat_design.project 将 layout 改为 v2。泡袋也投影成 v2。**V4 始终额外输出 modelLayout.version=3**，若无独立二维布局，layout 与 modelLayout 相同。二维稿仍可走 layout、designFaces，三维优先 modelLayout，旧数据再取 layout 或 designRegions。两者不同按键映射，禁止按数组配对。二维独有面只展示平面，禁止猜测贴图。纯二维商品 assetId=null，url/model_url 为空。

下例为 data.items[] 单面商品的字段节选，展示二维投影与模型布局共存。摘要为格式示例。modelSha256 为 V4 新增，等于原 sha256。示例省略商品和材质详情。

```json
{
  "templateId":"spu:9","spuId":9,"assetId":5,"previousAssetIds":[3],"legacyKeys":["5","3"],
  "schemaVersion":4,"contractRevision":1,"packageType":"box","modelFamily":"gift_box","frontAxis":"-Z",
  "sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "modelSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "designRevision":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "designUpdatedAt":"2026-12-31T10:00:00.000000","revision":2,
  "boards":[[100,60]],"mode":"individual","margins":[2,2,2,2],"defaultInsetMm":2,
  "designFaces":[{"id":"front","name":"正面","width":100,"height":60}],
  "layout":{
    "version":2,"boardBasis":"full","clearedSurfaceIds":[],"designAreaCleared":false,
    "surfaces":[{"id":"front","outline":[[2,2],[98,2],[98,58],[2,58]],"holes":[],
      "cut":{"kind":"rect","box":[2,2,96,56],"radius":0,"points":[],"holes":[]}}],
    "sheets":[{"id":"front","size":[100,60]}],
    "placements":[{"face":"front","sheet":"front","matrix":[1,0,0,1,0,0]}]
  },
  "modelLayout":{
    "version":3,"boardBasis":"full","clearedSurfaceIds":[],"designAreaCleared":false,
    "surfaces":[{
      "id":"front","regionKey":"front","label":"正面","part":"顶盖","surfaceMode":"planar",
      "widthMm":100,"heightMm":60,"width_mm":100,"height_mm":60,
      "guideNodeName":"G_front","guideNode":"G_front","guideOnly":true,
      "materialIndex":0,"uvChannel":0,"normalLocal":[0,1,0],"rightLocal":[-1,0,0],
      "group":"exterior","order":10,"pose":"closed","required":true,"defaultEnabled":true,
      "clipToGuide":true,"aliases":["panel1"],"safeInsetMm":2,"bleedMm":0,
      "sealMarginsMm":{},"sealMargins_mm":{},
      "target":{"label":"正面","binding":{"auto":"front"},"pose":"closed"},
      "outline":[[0,0],[100,0],[100,60],[0,60]],"holes":[],
      "cut":{"kind":"rect","box":[0,0,100,60],"radius":0,"points":[],"holes":[]}
    }],
    "sheets":[{"id":"front","size":[100,60]}],
    "placements":[{"face":"front","sheet":"front","matrix":[1,0,0,1,0,0]}]
  }
}
```

模板先匹配 templateId=spu:<编号> 或 pouch:<bag_style>。previousAssetIds 来自同 origin_spu_id 的历史资产，legacyKeys 为当前和历史 ID 字符串。designRevision 现行取 assetId、sha256、mode、boards、margins、layout、bag、defaultInsetMm、designFaces、modelLayout，缺项 null，V3 加 designRegions、pouchSharedSide，非空时加 skuColors。V4 在同一规则上加 schemaVersion、contractRevision、modelSha256、规范化 designAreas、animations 和合并后的 modelLayout，沿用 Python json.dumps(sort_keys=True,separators=(",",":")) UTF-8 后 SHA-256 小写十六进制。仅服务端生成。designUpdatedAt 为本地 ISO 时间提示，revision 管设置并发，renderRevision 管灯光。SHA 变更重取 GLB，designRevision 变更重取布局，禁止凭时间或旧 ID 复用几何。

### 6.5 POST /api/studio/designs/publish

1. 先 POST /api/studio/designs/upload?filename=...，原始二进制带 Content-Length，文件名 1–240 字符无路径或控制符。静态 RGB/RGBA PNG，image/png，≤20 MiB，单边 ≤16384、总像素 ≤2400 万。普通 uploadId 同账号 1 小时有效。旧 .sj/.vectorcraft 用 application/octet-stream，≤64 MiB，兼容回执 discarded=true，源稿留在 NAS。
2. 发布 JSON ≤256 KiB。requestId、templateId、productCode、designRevision 必填，文本去边空白后 1–80 可打印字符，customerId 正整数。title 默认 productCode，sku、process 为对象默认 {}，note 默认空最长 2000。追加同时给 orderId、baseVersionId，须同客户、当前版本且订单可用。同账号同 requestId 同内容幂等，变化换号。现行 designRevision 仅记录，V4 新写入须由服务端比对模板与版本，旧请求幂等回执先返回，过期新请求 409 触发重读。
3. faces 必须含 1–64 个**实际印刷面**，键为规范 regionKey，值为完整平面预览 PNG uploadId。未印省略，required 不得漏。共板逐面列出、复用同一个 uploadId，禁止只传组名或 owner。分板后按各自资源提交。若有 proof3d，用 faceSheets 明确共板。无分层也可用 baked 记录关系。相同摘要只去重资源，不推断业务共板。服务端生成 faces[key]="face_"+key，resources 保存资源，去重总量 ≤256 MiB。
4. 可选 render3d 为效果 PNG 回执，source 仅兼容校验不入清单。alias、pouch_color.name、planned_quantity（1–10000000 整数或 null）、planned_unit（个、套、空或 null）、proof.lighting 沿用旧入口。publish_group_id（非空最长 128）、style_group_name、product_kind、base_color_hex、bag_diff_sides、pouch_shared_side 兼读对应驼峰。批次、款式组、面共板互相独立。加工模板可带 spuId，process.making 如有须通过模板、报价与数量校验。泡袋显式传当次同图布尔，商品通常默认 true，加工预览默认 false。提袋默认同图。
5. proof3d.version=1，faces 键为板 ID，匹配 `[A-Za-z][A-Za-z0-9_-]{0,127}`，板数 1 至已发布面数。faceSheets 从已印面映射到已列板，未列默认同名，每板须被引用。dual 必传 artUploadId、whiteUploadId，rgba 仅必传 artUploadId，两者可加 grainUploadId、uvUploadId，baked 仅 mode。同板各层像素尺寸相同。层图上传增加 purpose=proof3d、requestId、sha256，绑定本次请求、账号和会话，不得当普通图。读回资源 ID 为 proof3d_<按板键排序的零基序号>_<层名>。严禁把分版塞到 faces。
6. 示例为左右风琴共板的商品稿，其他非必印面省略。成功 data 有 orderId、orderNo、versionId、versionNo、publishedAt。400 参数、403 无权、409 冲突、410 上传过期、413 超限、415 类型、422 资源无效。

```json
{
  "requestId":"pub-901","customerId":17,"templateId":"spu:18","productCode":"P18",
  "designRevision":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  "product_kind":"pouch","pouch_shared_side":true,
  "faces":{"front":"uFront","left":"uSide","right":"uSide"},
  "proof3d":{"version":1,"faces":{"front":{"mode":"baked"},"left":{"mode":"baked"}},
             "faceSheets":{"front":"front","left":"left","right":"left"}}
}
```

### 6.6 三端读取及开单

|入口|现行事实|V4 必做|
|---|---|---|
|后台 proof-material.js、guide-axes.js、mapped-faces.js|V3 优先 node，再 guideNode。按材质关联、轴和尺寸找平面，辅助面中心投影定位。缺轴默认 back +Z、其他 −Z、右 +X。宽高容差 0.1 mm，共面阈值 0.01 mm。mapped 还按三角集合判重。|按名称唯一绑定，按第 3 节 UV、轮廓和孔洞裁剪，同一实体分面按实际面积判重，禁止取最近候选。|
|分享页 apps/admin/suite.js|frontAxis=-Z 时根绕 Y 转 π 并给灯光 modelYawRad。PNG flipY=false。V3 盒按 node/guideNode 识别，有图时显示辅助网格承载图。泡袋按原始材质号贴 UV0。现有面图键会小写、移除 - 和 _ 并改写 side 等词。|V4 独立精确键表，不复用旧规范化函数。保留原始局部轴，整机展示只补偿一次。隐藏原辅助面，独立显示有图覆盖层。|
|小程序 box-scene.js|当前仅 schemaVersion===3 按 guideOnly 或 guideNode 隐藏，使用 parser.associations 换色，末帧测量，再按 (1−openness)×T 取帧。该文件未直接解析 frontAxis 或 V4 面轴。小程序设计分享 3D 另走 suite 页面。|两条入口分别验收。原生查看器先隐藏辅助面，排除辅助面参与尺寸/AR 测量，再按共同朝向和声明渲染。不可把旧投影生成的向上 UV 当成 GLB 原始 UV0。|
|开单、分享和归档|现行 sharing.packaging 仅透出 V3 的 schemaVersion、packageType、sealStyle、designRegions、size_mm、frontAxis、flat_mm、gusset_mm、fin。studio-v1 现有 productPreview 未保证包含完整模型快照。|服务端从可信绑定冻结 assetId、modelSha256、designRevision、有效 modelLayout、面清单、材质配置、板映射、SKU 色、当次开关及可追溯 GLB 引用。同步扩展发布、分享白名单、开单面名、缩略图和资源授权。无匹配 SHA 时展示归档平面/效果图，不套现款几何。|

订单用版本号和原始面键追溯，每面独立列出，印刷资源可按板和摘要复用。不得因共板丢掉对应实体或重复计算订单数量。已归档资源须防止换模清理误删。后台私有样本、存储密钥及源稿不进入公开清单。

## 7. 肆界消费速览

1. 打开 .sj 后按 templateId、同 SPU 历史资产 ID 找模板，比较两种摘要。键精确命中优先，再查唯一 aliases，携带原图层、变换、工艺、共板和不印状态。新键增量加入，删除面保留孤立可恢复副本。重名、尺寸或方向变化要求确认，原稿另存迁移前版本。
2. 依 exterior、interior、insert、pouch 分栏，栏内按 order、regionKey，显示 label。新稿只为 required 或 defaultEnabled 的面懒建板，共板只建一次。任意非必印面可以关闭，关闭只停印，恢复时取回原图层。用户已保存状态优先于默认。所有面空白允许存本地，禁止提交空 faces。
3. 切换面先应用 pose，再对准变换后的 N、R 和 N×R，按 sheet.size、outline、holes 画可印范围。安全线、折边、出血分层提示，不重复裁剪。分板复制后可独立修改。泡袋同图时右取左，分图缺右图保留膜面，切换不得清空旧右图。
4. 无图、空白或未启用面不加载纹理、不画白片，保留纸张、膜面及内衬。共板共享纹理并计引用，切换模板释放无引用贴图与几何。贴图异步结果须核对当前模板、版本和面键。预览和发布使用同一张面到画板映射表。

## 8. 完整实操样例

### 8.1 欢喜半斤 · 360 × 245 × 72 mm · 8 面

整段复制到 asset.extras。配套 GLB 必须按下述结构建立节点、材质和动画（局部轴以实际导出 `box.sculta` 为准，以下按平放闭合态示意：观察者从 −Z 朝 +Z 看，+Y 向上，画面右为 −X；左壁位于 +X，右壁位于 −X）。顶盖外纸槽 0、内盖槽 1 分属随动顶盖的不同承印图元，槽 2 固定；欢喜为折脊分盖书型盒，顶盖正面净深 218.5 mm、前折沿面宽 24.5 mm 位于 2 mm 缝隙前方（218.5 + 2 + 24.5 = 245 mm）并挂载于一体包壳「底盖」，与顶盖正面同向但归属不同刚体且各自以 `clipToGuide: true` 严格防串面；前侧壁挂于「底盖」闭合态可见。辅助面名称见 `guideNodeName`，其节点 `extras` 必须另写 `guideOnly=true`。`LidClose` 从 95° 开到 0° 闭。示例采用矩形净区，实物有切角或孔洞时必须替换轮廓。`panel1…6` 仅为迁移示范，交付前须与线上该款实际手加面号核对。

```json
{
  "schemaVersion": 4,
  "contractRevision": 1,
  "packageType": "box",
  "seriesKey": "欢喜",
  "specKey": "欢喜半斤",
  "designRegionVersion": 4,
  "insertCount": 0,
  "frontAxis": "-Z",
  "size_mm": [360,245,72],
  "playOnce": true,
  "animations": {"openClose":{"clips":["LidClose"],"openAngleDeg":95}},
  "paperFinish": {"name":"连续外纸","skuMaterials":[0],"liningMaterials":[1],"fixedMaterials":[2],"finishOverrides":[],"albedoMean":[0.94,0.94,0.94],"base":"#F5F5F5"},
  "designAreas": [
    {
      "regionKey":"front", "id":"front", "label":"正面主盖", "part":"顶盖", "widthMm":360, "heightMm":218.5, "surfaceMode":"planar",
      "guideNodeName":"G_front", "guideNode":"G_front", "guideOnly":true, "materialIndex":0, "uvChannel":0,
      "normalLocal":[0,1,0], "rightLocal":[-1,0,0],
      "group":"exterior", "order":10, "defaultEnabled":true, "required":true, "pose":"closed",
      "aliases":[],
      "clipToGuide":true, "outline":[[0,0],[360,0],[360,218.5],[0,218.5]], "holes":[], "safeInsetMm":2, "bleedMm":0
    },
    {
      "regionKey":"frontLip", "id":"frontLip", "label":"前折沿面", "part":"底盖", "widthMm":360, "heightMm":24.5, "surfaceMode":"planar",
      "guideNodeName":"G_frontLip", "guideNode":"G_frontLip", "guideOnly":true, "materialIndex":0, "uvChannel":0,
      "normalLocal":[0,1,0], "rightLocal":[-1,0,0],
      "group":"exterior", "order":20, "defaultEnabled":true, "required":false, "pose":"closed",
      "aliases":["panel1"],
      "clipToGuide":true, "outline":[[0,0],[360,0],[360,24.5],[0,24.5]], "holes":[], "safeInsetMm":2, "bleedMm":0
    },
    {
      "regionKey":"back", "id":"back", "label":"背面底板", "part":"底盖", "widthMm":360, "heightMm":245, "surfaceMode":"planar",
      "guideNodeName":"G_back", "guideNode":"G_back", "guideOnly":true, "materialIndex":0, "uvChannel":0,
      "normalLocal":[0,-1,0], "rightLocal":[-1,0,0],
      "group":"exterior", "order":30, "defaultEnabled":true, "required":false, "pose":"closed",
      "aliases":[],
      "clipToGuide":true, "outline":[[0,0],[360,0],[360,245],[0,245]], "holes":[], "safeInsetMm":2, "bleedMm":0
    },
    {
      "regionKey":"innerLid", "id":"innerLid", "label":"内盖面", "part":"顶盖", "widthMm":354, "heightMm":214.8, "surfaceMode":"planar",
      "guideNodeName":"G_innerLid", "guideNode":"G_innerLid", "guideOnly":true, "materialIndex":1, "uvChannel":0,
      "normalLocal":[0,-1,0], "rightLocal":[-1,0,0],
      "group":"interior", "order":40, "defaultEnabled":true, "required":false, "pose":"open",
      "aliases":["panel2"],
      "clipToGuide":true, "outline":[[0,0],[354,0],[354,214.8],[0,214.8]], "holes":[], "safeInsetMm":2, "bleedMm":0
    },
    {
      "regionKey":"sideFront", "id":"sideFront", "label":"前侧面", "part":"底盖", "widthMm":360, "heightMm":72, "surfaceMode":"planar",
      "guideNodeName":"G_sideFront", "guideNode":"G_sideFront", "guideOnly":true, "materialIndex":0, "uvChannel":0,
      "normalLocal":[0,0,-1], "rightLocal":[-1,0,0],
      "group":"exterior", "order":50, "defaultEnabled":false, "required":false, "pose":"closed",
      "aliases":["panel3"],
      "clipToGuide":true, "outline":[[0,0],[360,0],[360,72],[0,72]], "holes":[], "safeInsetMm":2, "bleedMm":0
    },
    {
      "regionKey":"sideBack", "id":"sideBack", "label":"后脊面", "part":"底盖", "widthMm":360, "heightMm":65.6, "surfaceMode":"planar",
      "guideNodeName":"G_sideBack", "guideNode":"G_sideBack", "guideOnly":true, "materialIndex":0, "uvChannel":0,
      "normalLocal":[0,0,1], "rightLocal":[1,0,0],
      "group":"exterior", "order":60, "defaultEnabled":false, "required":false, "pose":"closed",
      "aliases":["panel4"],
      "clipToGuide":true, "outline":[[0,0],[360,0],[360,65.6],[0,65.6]], "holes":[], "safeInsetMm":2, "bleedMm":0
    },
    {
      "regionKey":"sideLeft", "id":"sideLeft", "label":"左侧面", "part":"底盖", "widthMm":245, "heightMm":68.8, "surfaceMode":"planar",
      "guideNodeName":"G_sideLeft", "guideNode":"G_sideLeft", "guideOnly":true, "materialIndex":0, "uvChannel":0,
      "normalLocal":[1,0,0], "rightLocal":[0,0,-1],
      "group":"exterior", "order":70, "defaultEnabled":false, "required":false, "pose":"closed",
      "aliases":["panel5"],
      "clipToGuide":true, "outline":[[0,0],[245,0],[245,68.8],[0,68.8]], "holes":[], "safeInsetMm":2, "bleedMm":0
    },
    {
      "regionKey":"sideRight", "id":"sideRight", "label":"右侧面", "part":"底盖", "widthMm":245, "heightMm":68.8, "surfaceMode":"planar",
      "guideNodeName":"G_sideRight", "guideNode":"G_sideRight", "guideOnly":true, "materialIndex":0, "uvChannel":0,
      "normalLocal":[-1,0,0], "rightLocal":[0,0,1],
      "group":"exterior", "order":80, "defaultEnabled":false, "required":false, "pose":"closed",
      "aliases":["panel6"],
      "clipToGuide":true, "outline":[[0,0],[245,0],[245,68.8],[0,68.8]], "holes":[], "safeInsetMm":2, "bleedMm":0
    }
  ]
}
```

### 8.2 五面侧封泡袋 · 商品通用最小结构

五个实体材质按数组下标分别命名 Film_front、Film_backLeft、Film_backRight、Film_left、Film_right。展开背宽 39+5+11=55 mm，折边在两板之间，热封只提示上下各 8 mm。省略的名称别名、默认值由后端展开。共板可拆。此例用于商品路径，加工服务另有 0–5 实体联动要求。

```json
{
  "schemaVersion": 4,
  "packageType": "pouch",
  "seriesKey": "泡袋",
  "sealStyle": "side_seal",
  "frontAxis": "-Z",
  "size_mm": [55,25,145],
  "flat_mm": [55,150],
  "gusset_mm": 25,
  "fin": {"width_mm":5,"back_layout_mm":[39,5,11]},
  "paperFinish": {"skuMaterials":[0,1,2,3,4]},
  "designAreas": [
    {
      "regionKey":"front", "label":"正面", "widthMm":55, "heightMm":150, "surfaceMode":"uv-map",
      "materialName":"Film_front", "materialIndex":0, "uvChannel":0,
      "sealMarginsMm":{"top":8,"bottom":8}
    },
    {
      "regionKey":"backLeft", "label":"背面左侧", "widthMm":39, "heightMm":150, "surfaceMode":"uv-map",
      "materialName":"Film_backLeft", "materialIndex":1, "uvChannel":0,
      "sealMarginsMm":{"top":8,"bottom":8}
    },
    {
      "regionKey":"backRight", "label":"背面右侧", "widthMm":11, "heightMm":150, "surfaceMode":"uv-map",
      "materialName":"Film_backRight", "materialIndex":2, "uvChannel":0,
      "sealMarginsMm":{"top":8,"bottom":8}
    },
    {
      "regionKey":"left", "label":"左侧风琴", "widthMm":25, "heightMm":150, "surfaceMode":"uv-map",
      "materialName":"Film_left", "materialIndex":3, "uvChannel":0,
      "sealMarginsMm":{"top":8,"bottom":8}, "sharedDesignGroup":"gusset"
    },
    {
      "regionKey":"right", "label":"右侧风琴", "widthMm":25, "heightMm":150, "surfaceMode":"uv-map",
      "materialName":"Film_right", "materialIndex":4, "uvChannel":0,
      "sealMarginsMm":{"top":8,"bottom":8}, "sharedDesignGroup":"gusset"
    }
  ]
}
```

### 8.3 联调验收与依据

|用例|预期|
|---|---|
|旧 V2、V3 礼盒、老满膜、非连续材质 V3 袋|旧稿、配色、姿态、板和订单保持原行为，无重导|
|欢喜八面|一次识别 8 面，默认启用 front/frontLip/back/innerLid（其余 4 侧面按需勾选），内盖开盖 95° 随动，前折沿与顶盖不跨缝不串面，旧 panel 逐一迁移|
|五面袋|5 面默认合计 4 板，拆分后 5 板，右侧缺图不误贴|
|64/65 面、同名节点、_white、别名冲突、退化 UV、0.051 mm 超差|64 面完成上传到发布回读，65 面和其余违规样本逐项拒绝|
|换模重排、人工删面、并发编辑、旧分享|槽号重算，删面不复活，冲突 409，历史按原 SHA 恢复或降级平面|

核对资料以本篇开头的提交为准。

- 文档 `docs/3d-packaging-contract-v3.md`、`docs/product_models.md`、`docs/studio-products.md`、`docs/studio-publish.md`、`docs/mini-design-share.md`。
- 服务 `src/services/business/` 下 packaging_v3.py、pouch.py、model_proof.py、studio_design.py、flat_design.py、model_render.py、making_pouches.py，另见 `src/engine/product_model_config.py`。
- API 与订单 `src/channels/http_api/` 下 studio.py、studio_publish.py、__init__.py，以及 `design_orders/` 下 studio_archive.py、studio_layers.py、sharing.py、archive.py。
- 渲染 `apps/admin/src/components/business/products/proof-geometry/` 下 proof-material.js、guide-axes.js、artwork-surface.js、mapped-faces.js，以及 `apps/admin/suite.js`、`apps/miniprogram/src/package-model/three/box-scene.js`、`apps/miniprogram/src/package-model/three/proof/faces.js`。

以上是契约与验收用例。JSON 自身无法证明对应 GLB 的真实几何、材质和动画合格，交付时须对最终文件执行第 5 节门禁。
