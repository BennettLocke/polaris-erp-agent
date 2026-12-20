# 礼盒打样 1.9.0

本目录是桌面端发布源码，不是服务器的公开静态资源。正式版本只从 GitHub 指定提交更新。不要把 profiles、用户缓存、GLB、设计稿、私钥或签名工具放入 Git。

## 使用

- 后台商品的 3D 工作台 → 打样 → 自定义设计面与画板。自动识别失败时直接使用上盖、下盖或自定义。选中一个面后设置边界，回到画板映射可改名、排序、切换开闭盒观察状态或复用之前的独立画板。手选面可 90 度转向。共用时边界联动，修改方向前须先独立。已有模板可以在编辑期间撤销。
- 同一份 GLB 的闭盒姿态负责确定物理坐标；点选时可以开盒。要求实体是带法线、应用缩放的刚性网格，按米导出。一个设计面取连续同平面区域；不支持曲面、蒙皮或折弯展开。两片独立盒盖可在同一网格内。相邻且连成同一个平面的部分需在建模时分离。
- 新映射为 layout 3、mode mapped。1 至 24 面；每面 1 至 1000 mm，长宽比至多 20，整个布局序列化后上限 56000 字符。绑定现有自动面或 GLB 网格序号、三角形与四分之一圈转向。画板按首次出现的顺序创建；只允许等尺寸、同轮廓和排除区的 1:1 复用，不缩放拼版。保留旧配置与原始 GLB，不兼容的模板不下发给旧插件。
- 插件从网站重新选择已保存的版本。SJM2 保存名称、板号、朝向和绑定，SJBZ4 稿件按模型版本恢复。分版按 sheet1、sheet2 等编号输出；原有 SJM1 文件仍走正背面和小盒规则。

## 开发和发布

在 Windows 独立工作区使用 Node 24，执行 npm ci。仅在本机准备 public/models/xiyue-half.glb 和原有演示素材，运行 npm test、npm run build。没有本机模型时可运行 node --test tests/mapped.test.js tests/proof-export.test.js。真实三小盒测试命令为 node tests/proof-model-browser.mjs <GLB路径>，需安装 Chrome 并创建 .tmp。

用本机 .tmp/ZXPSignCmd.exe 和 node scripts/install-illustrator.mjs --upgrade 验签、备份并更新 CEP 插件。预览服务使用 npm run dev，限本机 127.0.0.1:5188。重开 Illustrator 面板，必要时重启本地预览服务。不要覆盖用户稿件或现有灯光方案。

同步更新后台 proof-geometry 下的 mapped-faces.js 与 design-region.js 时，须同时核对本目录 src 下对应的几何实现。
