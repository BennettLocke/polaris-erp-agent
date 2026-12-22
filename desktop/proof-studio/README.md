# 礼盒打样 2.1.0

本目录是桌面端发布源码，不是服务器的公开静态资源。正式版本只从 GitHub 指定提交更新。不要把 profiles、用户缓存、GLB、设计稿、私钥或签名工具放入 Git。

## 使用

- 后台商品的 3D 工作台 → 打样 → 自定义设计面与画板。自动识别失败时直接使用上盖、下盖或自定义。选中一个面后设置边界，回到画板映射可改名、排序、切换开闭盒观察状态或复用之前的独立画板。手选面可 90 度转向。共用时边界联动，修改方向前须先独立。已有模板可以在编辑期间撤销。
- 同一份 GLB 的闭盒姿态负责确定物理坐标；点选时可以开盒。要求实体是带法线、应用缩放的刚性网格，按米导出。一个设计面取连续同平面区域；不支持曲面、蒙皮或折弯展开。两片独立盒盖可在同一网格内。相邻且连成同一个平面的部分需在建模时分离。
- 新映射为 layout 3、mode mapped。1 至 24 面；每面 1 至 1000 mm，长宽比至多 20，整个布局序列化后上限 56000 字符。绑定现有自动面或 GLB 网格序号、三角形与四分之一圈转向。画板按首次出现的顺序创建；只允许等尺寸、同轮廓和排除区的 1:1 复用，不缩放拼版。保留旧配置与原始 GLB，不兼容的模板不下发给旧插件。
- 插件从网站重新选择已保存的版本。SJM2 保存名称、板号、朝向和绑定，SJBZ4 稿件按模型版本恢复。分版按 sheet1、sheet2 等编号输出；原有 SJM1 文件仍走正背面和小盒规则。

## 提袋

- 网站 3D 工作台 → 提袋：按闭盒尺寸生成，正反面共用上、右、下、左四个留白值（毫米），默认各 50。保存商品后重新选用最新网站模板；旧稿继续绑定原版本。仅切换视图不会保存修改，也不会开启打样。
- Illustrator 默认不加提袋。正反共用增加一张画板，正反独立增加两张。已有无袋打样稿切回原盒型及小盒模式，选择提袋后可追加。画板是整面尺寸，边界不印刷，超出部分只在导出时裁切。
- 预览可独立看正反面，或与礼盒组合展示。稿件中可选的 bag:shared / bag:individual 位于 SKU 标识之前。无提袋时不写标识。
- 本地预览的 state.bag（version 1）：dimensions、extra、strap、finish、body、margins 描述袋体；board、size、outline 描述画板和可印区；sheets、placements 区分画板与物理面，不镜像复用；resources 按画板提供图案、手动底纹、立体 UV 与正片叠底分版文件名，opacity 为万分比。
- 仅测试插件 2.2.0 对接独立员工站的设计单发布。袋稿与盒稿取同一次导出，转换成 art、mask、flat 和可选 multiply。归档结构见 ../../design_orders/README.md。测试站生成器 sj-paper-bag@1 使用 src/paper-bag.js、bag-handles.js、bag-paper.js，贴图使用 proof-bag.js；兼容旧单时保留该版本的参数语义。

## 开发和发布

在 Windows 独立工作区使用 Node 24，执行 npm ci。仅在本机准备 public/models/xiyue-half.glb 和原有演示素材，运行 npm test、npm run build。没有本机模型时可运行 node --test tests/mapped.test.js tests/proof-export.test.js。真实三小盒测试命令为 node tests/proof-model-browser.mjs <GLB路径>，需安装 Chrome 并创建 .tmp。

保留单个「肆计包装设计」面板时，用本机 .tmp/ZXPSignCmd.exe 和 node scripts/install-illustrator.mjs --design-test --upgrade 验签、备份并更新 CEP 插件。2.3.2 起只接受北极星网站管理员账号，设计单仍保存在隔离测试站，预览服务为 127.0.0.1:5298。独立调光网页仍使用 npm run dev 和 127.0.0.1:5188，不需要另装插件。更新后重启预览服务和 Illustrator，不要覆盖用户稿件或现有灯光方案。

同步更新后台 proof-geometry 下的 mapped-faces.js 与 design-region.js 时，须同时核对本目录 src 下对应的几何实现。

## SJ1045 离线验收

在桌面端根目录执行 `npm ci`，本机准备上述 GLB。需要 Chrome，可通过 CHROME_PATH 指定。以下脚本只构建合成样例，不访问正式站或 Illustrator 用户目录。不要提交输入快照、生成包、模型或客户设计稿。

1. 在 .tmp 放只读脱敏选盒快照：JSON 顶层为 item、profile、renderRevision。item 是已启用的半斤模板，保留 assetId、spuId、sha256、bytes、revision、mode、boards、margins、enabled、config、materials（只需 index）、有效 skus（只需 id 和 color），如有 layout 一并提供。测试目标为红色 SKU 10、材质 1/2/3。环境仅需同版 SoftStudio 元数据和压缩文件。
2. `node scripts/half-handoff.mjs .tmp/catalog.json .tmp/soft.json .tmp/soft.bin .tmp/new-SJ1045-V1`。只写新目录。测试稿以 SJBZ4 协议模拟，不读已有 current.txt。正式发布须另行接入明确的插件导出批次。
3. `node scripts/verify-half.mjs .tmp/new-SJ1045-V1` 校验每个文件、裁切及分版；`node tests/half-replay.mjs .tmp/new-SJ1045-V1` 通过工作室真实材质重放包内资源，对比三张参考图。验收脚本的尺寸、工艺、颜色和像素阈值针对这套样稿，不是通用商品限制。
