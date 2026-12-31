# 设计单测试服务

设计单保存在独立测试站，使用单独 Linux 用户、受限 systemd 单元、私有 SQLite/WAL 和摘要文件目录。测试域名复用 ai.513sjbz.com 已有证书，只有 /design-test/ 转发到 127.0.0.1:18759。禁止使用真实客户资料。仅允许受控测试，不支持生产客户访问。

设计单网页直接向网站 /api/web-auth/design-login 验证管理员账号。隔离站只接收最长 8 小时的专用凭证，每次访问经 127.0.0.1:8080/api/web-auth/design-verify 复核，不接收网站密码或通用会话，不直连 ERP 数据库。停用、撤权、重置密码后拒绝访问；网站不可用时不放行。旧测试密码和登录会话无效，小程序只读令牌独立。先部署网站验证接口，再更新隔离服务。

## 部署边界

- 仅从 GitHub main 核对 SHA 后在 /opt/sj-design-test 独立工作树发布。保留 /opt/sjagent 代码、进程、配置和数据库。不要把账号、实际模型、文档、日志、归档目录提交 Git。
- 首次部署才使用 provision.sh <sha> <已审核模型资产编号>。本地运行 python -m design_orders.accounts --new <私密新目录>，权限仅本人；只将 account.hash 经加密连接作为标准输入，不能传密码、令牌或正式会话。仅保管 mini-token.txt，不再生成网页测试账号密码。生产目录中只运行只读 export_catalog.py，输出过滤后的 2 面商品配置；实际模型、模板、环境及方案由隔离进程预检。隔离服务无生产数据库权限。后续更新测试目录需单独审核、备份归档和 SQLite，不能重复执行首装。
- 路由单独使用 test-route.py add <变更前虚拟站点配置哈希>；先检查服务、保存配置备份、语法检测，再平滑加载，失败回退。撤下用 remove 和当时核对的哈希，先撤路由，再禁用独立服务。不要重启 ERP、替换证书或改默认站点。
- 运行时 catalog.json 是只读导入快照。更新模型时由操作员重新运行受审核的 export_catalog 与 prepare 管道，确认 SHA、模板版本、有效 SKU、全局灯光及几何绑定。变更后发布需刷新确认，旧单仍读不可变归档。软光贴图是固定引擎的通用资源，不是商品素材。prepare 支持多个标准模板，按资产 ID 分开生成几何、材质和资源快照，支持共用或独立小盒画板；不接受任意 mapped 布局。
- 客户端发布时传 boxMode、bagMode（none/shared/individual）及有袋时的 bagHex。服务端核对颜色和画板映射，按选中 SKU 及同版本模板生成 manifest.carryBag（version 1，sj-paper-bag@1），不接受客户端指定几何。旧单无此字段；新单 enabled=false 不配袋，enabled=true 且 printed=false 为素袋。通过 carryBag.faceToBoard 查 carryBag.boards，blank=true 时不请求图案；其余板与礼盒共享 finish 及同版 resources。还原旧单不重新取商品参数。
- 发布分 start、upload、commit 三步。仅通过网站管理员验证的设计单会话可写；员工 token 只读列表、详情、资源。所有归档按内容去重，缺图和并发失败不切换当前版；未提交批次一小时失效。测试期间监控磁盘空间，不自动删除历史资产。第三期只预建 design_share、design_share_grant、design_share_event，禁止发放客户凭据。
- 生产启用前须复核独立权限、会话隔离、资源配额和未引用文件清理策略；当前测试路径和正式站同源，不作为跨租户安全边界。

### 前端构建与稀疏检出

后台的 `polaris-release` 只切换 `admin_dist`，设计站独立发布。CI 从完整检出构建的 `design_dist` 根目录包含 `index.html` 和 `assets/`，对应同一提交的 `design_orders/web/dist/design/`。运行时无需提供源码目录。

若在独立构建工作区使用稀疏检出，先由检出用户执行 `git sparse-checkout add apps/shared/geometry`，保留原有目录。核对提交后，在 `design_orders/web` 执行 `npm ci && npm run build`。全量 `npm test` 还需检出灯光测试使用的 `src/services/business/model_render_default.json`，CI 已包含该文件。两个站点各自提供 Three.js，设计站无需安装后台依赖。首次安装使用完整检出。

## 本机

Adobe Illustrator 插件已下线。桌面设计统一使用肆计设计软件（siji-studio）。独立设计单网页及离线模板生成器位于 design_orders/web，共用同一套几何计算和 Three.js 版本。

在 design_orders/web 执行 npm ci、npm test 和 npm run build。网页输出到 dist/design。导入模型时，prepare.py 从该目录调用 scripts/design-template.mjs，无需启动桌面软件。

在仓库根目录执行 python -m pytest -q design_orders tests/test_design_admin.py。使用独立测试数据目录时可执行 python -m design_orders.run --local <目录>，仅监听 127.0.0.1:18759。
