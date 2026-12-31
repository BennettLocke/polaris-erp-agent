# 肆计包装官方小程序

肆计包装微信小程序，基于 uni-app + Vue 3 开发。源码与网站主仓库统一保存在 `apps/miniprogram/`。目前用于浏览商品和案例、查看 3D 模型、预览设计单以及查询业务订单；不包含购物车、在线下单和微信支付。

## 功能范围

- 首页：搜索、分类入口、主推系列、新品、热销与推荐商品模块。
- 分类：分类导航、商品卡片、综合/最新/价格排序、全局搜索入口；礼盒和泡袋分类采用公共轮换综合排序。
- 搜索：热门词、最近搜索、分类关键词直达、结果排序、分享海报实时生成。
- 案例：礼盒、泡袋和小盒案例分类，瀑布流图片、放大预览及图片分享。
- 商品详情：主图/规格颜色、商品参数、收藏、客服和分享；支持商品 3D 模型的旋转、缩放、开合及 AR 实景入口。AR 能力受手机、微信与图形接口支持情况影响。
- 设计单：管理列表与独立分享预览页；先看正背面平面稿，可手势缩放，并切换 3D 视角查看开盒效果。员工设计测试入口与演示数据分开。
- 订单：未登录可按关键词查询；客户账号可查看自己的订单；员工/管理员可查看与编辑工作流订单。
- 我的：登录、注册、账号信息、客户绑定、销售订单、设置与协议页面。

## 后续拓展

- 接入提袋设计稿与 3D 提袋模型，并增加“仅提袋 / 礼盒与提袋组合”查看方式。
- 打通网站和设计插件生成的设计单，让管理员查找并分享，客户打开后先看设计稿、再按需进入 3D 预览。
- 持续扩大 AR 设备兼容范围；不支持 AR 的手机保留普通 3D 查看。

## 数据来源

小程序不直连数据库，所有业务数据通过 sjagent 服务层读取：

- 默认生产域名：`https://ai.513sjbz.com`
- 统一配置文件：`src/config.js`
- 产品/分类/首页接口：`src/api/products.js`、`src/api/categories.js`、`src/api/home.js`
- 登录/客户/订单接口：`src/api/auth.js`、`src/api/customer.js`、`src/api/orders.js`、`src/api/sales-orders.js`

本仓库不保存数据库账号密码，也不保存服务器私钥。数据库连接、身份绑定、上下架过滤和销量统计由 sjagent 后端负责。

## 页面结构

```text
src/
  pages/home/index.vue          首页
  pages/category/index.vue      商品分类
  pages/product/list.vue        商品搜索/列表
  pages/product/detail.vue      商品详情
  pages/orderflow/index.vue     工作流订单
  pages/sales-orders/index.vue  销售订单
  pages/my/index.vue            我的
  pages/settings/index.vue      设置
  pages/profile/index.vue       账号资料
  pages/policy/index.vue        用户协议/隐私政策
  pages/contact/index.vue       联系咨询
```

## 本地运行

```bash
npm install
npm run dev:mp-weixin
```

也可以用 HBuilderX 导入项目根目录，运行到微信开发者工具。

## 构建与检查

```bash
npm run test:unit
npm run check:ui-colors
npm run build:mp-weixin
node scripts/verify-model-package.mjs
```

构建产物在 `dist/build/mp-weixin`，该目录为生成文件，不提交到仓库。

CI 按构建产物 `app.json` 排除各分包目录，主包其余文件合计不得超过 1850 KB（每 KB 为 1024 字节），为微信二次编译预留余量。超限时打印最大的 10 个主包文件。

## 发布前注意

- 微信小程序 AppID 在 `src/manifest.json`。
- 小程序合法域名需要包含 `https://ai.513sjbz.com` 和图片域名 `https://img.513sjbz.com`。
- 分享图优先由页面 canvas 生成临时图；静态分享图只作为兜底资源保留在 `src/static/share/`。
- `docs/`、`dist/`、`node_modules/`、`.tmp/`、本地环境文件和开发工具私有配置不提交。

## 设计预览脚本

虚构的打样图片放在 `tests/fixtures/static/proof/`，由本机预览服务映射到 `/static/proof/`。正式设计预览通过设计快照加载资源。不要把演示图片放回会被整目录打包的 `src/static/`。

本机浏览器验证需单独安装 Playwright，可在本目录执行 `npm install --no-save --package-lock=false --legacy-peer-deps playwright`。运行需要两个样例的预览时，用环境变量 DESIGN_HALF、DESIGN_THREE 分别指定本机 GLB 文件路径，脚本会核对摘要。离线预览不需要这两个变量。
