# 泡袋拍照搜款与 114 切换手册

服务使用 Python 3.11。由单个 systemd 进程运行 `python -m src.services.pouch_vision`，仅监听 `127.0.0.1:18790`。主站只导入 `src.core.pouch_vision_client`，模型、OCR 和内存索引由识图进程独占。保留 114 的 DINOv2-base INT8、SigLIP-base INT8、RapidOCR、前景裁切、CIE Lab 及原融合权重。禁止增加 Uvicorn worker 数量或同时运行其他索引构建进程。

## 调用和数据口径

```python
from src.core.pouch_vision_client import search_pouch_by_image, notify_pouch_index_changed

hits = search_pouch_by_image(image_bytes, top_k=5, include_unlisted=False)
sku_hits, styles = hits["results"], hits["spu_results"]
# 新增写入口时，仅在最外层事务成功提交后调用
notify_pouch_index_changed(reason="catalog")
```

- 客户端默认请求本机服务，`POUCH_VISION_URL` 可覆盖基础地址。搜索需要从主站进程环境读取与识图服务一致的 `POUCH_SCAN_TOKEN`，以 `X-Scan-Token` 发送。通知在独立线程发送，最多一个在途和一个待发，连接和读取超时分别为 0.3 秒和 1 秒。发送前检查服务已支持异步重建，回滚期间不向旧同步接口发请求。失败记 warning，由后续通知或定时任务补齐。搜索失败会向调用者报告错误。
- `GET /health` 公开。页面 `GET /` 和 `POST /api/search` 在配置口令后校验 `k` 或 `X-Scan-Token`。上传 multipart 字段 `file`，最大 15 MB，`top_k` 范围为 1–10。沿用 `/pouch-scan/` 页面和相对路径。仅直连回环地址的 `POST /api/reindex` 免口令。反代应阻断外网重建或覆盖写入真实的 `X-Real-IP` / `X-Forwarded-For`，否则本机代理与本机调用无法区分。不要记录含口令的查询串。
- `results` 保留旧版 SKU 字段和排名。每个 SKU 取主图及最多两张详情图中的最高分。`spu_results` 独立取前 K 款，顶层为最高分 SKU，`matched_colors` 按得分列出同款命中 SKU、编号、颜色、分数及在架状态，包含排名超过第 K 个 SKU 的同款色号。检索池和健康页计数来自快照，结果逐批按 SPU 查询并逐个核对 SKU 归属，支持刚重新上架的旧索引商品。仅纳入 `bag` / `bubble_bag`，标题含“泡袋”的普通礼盒也排除。两级都须 active 且未删除，默认另要求 SKU 在架。勾选包含下架只放宽在架条件，数据库不可用返回 503。
- `is_blank_pouch` 参考 `making_projects.pouch_catalog` 和 `pouch_config` 的可选空白 SKU。要求可销售，并有有效泡袋模型绑定（旧版 `model_family` 或 V3/V4 `packaging.packageType` 为 `pouch`），或标题含“纯色泡袋”或“空白泡袋”。不要求跟踪库存。包含下架时仍展示商品属性，实际开单应另校验在售状态。模型绑定随搜索实时查询。
- 商品保存（新建、编辑、改标题、分类、色图、主图、详情及随单上下架）、媒体删除、分类保存、整款删除及上下架、历史单 SKU 删除和上下架在 `NativeDBClient` 写入成功后通知。编辑时兼顾移出泡袋类型，通用写入口可能合并触发额外刷新。企微上传走同一商品保存。批量导入的 `save_product_in_cursor` 由 `BagImportService._commit` 在商品与任务共同提交后通知。礼盒导入限定为礼盒。仅上传待用素材、编辑草稿和失败事务不会启动重建。
- `POST /api/reindex` 的 200 表示已受理。每次事件延后防抖截止时间，运行中有变化则置 dirty 并在当前轮后再合并执行，失败也保留待跑标记。搜索持有旧快照，构建完成后把目录和三组向量一起写入同目录临时文件，刷盘、`os.replace` 到 `pouch_snapshot.npz` 后切换内存引用。旧版 `catalog.json` 与 `index_v2_dual.npz` 仅在新文件不存在时读取，保留给回滚。单图失败计入 `failed_count`，整批图片均不可用时保留旧快照。队列在内存中，异常重启后应补触发一次。

## 环境

| 变量 | 默认值或来源 |
| --- | --- |
| `POUCH_MODEL_DIR` | `/opt/pouch-vision/models`，需有 `dinov2-base-int8.onnx` 和 `siglip-base-vision-int8.onnx` |
| `POUCH_DATA_DIR` | `/opt/pouch-vision/data`，需可写 |
| `POUCH_LOG_DIR` | `/opt/pouch-vision/logs`，保留近期搜索摘要，限制读取权限 |
| `POUCH_REINDEX_DEBOUNCE_SECONDS` | 10，测试可设为 0 |
| `POUCH_EXEC_MODE` / `POUCH_INTRA_THREADS` / `POUCH_OCR_THREADS` | parallel / 2 / 4 |
| `POUCH_REUSE_OCR` | 0，设 1 仅复用图像内容摘要一致的 OCR |
| `SJAGENT_CORE_DB_{HOST,PORT,USER,PASSWORD,NAME}` | 来自主站环境，兼容 `DB_*`。核实连接实际商品库，建议只读账号 |

生产沿用独立 venv。仅重建该环境时在隔离目录按 `requirements-pouch-vision.txt` 安装，主站无需安装此清单。本地跑测试使用 `python -m pip install -r requirements-lock.txt -r requirements-pouch-vision-test.txt`，无需模型或线上数据库。主站原有图片渲染依赖保持不变。

## 114 首次切换

以下操作仅供批准后的发布窗口执行。保持旧服务在线完成预检，停止旧服务到新进程载入模型之间会有短暂中断。先确认没有正在运行的旧索引任务。核对实际生效的 Nginx 或宝塔/OpenResty 配置，导出清单没有在 `/etc/nginx` 找到代理位置。确认前缀剥离、上传大小、真实 IP 和口令规则。无需改页面链接。

1. 按[发布更新流程](../README.zh-CN.md#发布更新流程)核对远端、分支、暂存区、工作区和批准的完整 SHA。发现分叉、未同步业务改动或覆盖风险就停止。核对磁盘空间并在服务器上备份旧目录、unit 和当前版本，备份含密钥，限制访问。

```bash
set -eu
cd /opt/sjagent
git remote get-url origin
git status --short --branch
git fetch origin main
git diff --name-status HEAD origin/main
test "$(git branch --show-current)" = main
git diff --cached --quiet
test "$(git rev-parse origin/main)" = "${RELEASE_SHA:?设置已批准的 main SHA}"
git merge-base --is-ancestor HEAD "$RELEASE_SHA"
backup="/var/backups/pouch-vision-$(date +%Y%m%d-%H%M%S)"
install -d -m 0700 "$backup"
git rev-parse HEAD > "$backup/previous-sha"
cp -a /opt/pouch-vision /etc/systemd/system/pouch-vision.service "$backup/"
curl -fsS --noproxy '*' http://127.0.0.1:18790/health > "$backup/health.json"
```

2. 按已核对的 main 快进，按[后台发布与回滚](admin-release.md)核对并切换同 SHA 的 CI 包。生产不构建。核实 `/opt/pouch-vision/.env` 权限 0600 且口令非空，保持旧 unit、venv、模型、数据和密钥原位。核对独立环境和 systemd 模板。

```bash
git merge --ff-only "$RELEASE_SHA"
test "$(git rev-parse HEAD)" = "$RELEASE_SHA"
/opt/pouch-vision/.venv/bin/python -m pip check
/opt/pouch-vision/.venv/bin/python -c 'import src.services.pouch_vision.app, src.services.pouch_vision.engine, onnxruntime, rapidocr_onnxruntime, uvicorn'
install -m 0644 deploy/systemd/sjagent-pouch-vision{.service,-reindex.service,-reindex.timer} /etc/systemd/system/
systemctl daemon-reload
systemd-analyze verify /etc/systemd/system/sjagent-pouch-vision*
```

3. 切换单实例并检查计数。失败立即执行下方回滚。确认主站 Web、批量导入及实际使用的企微等常驻写进程按发布清单重启，避免打断正在提交的任务。定时任务依据系统本地时区，先核实为上海时间。

```bash
systemctl disable --now pouch-vision.service
systemctl enable --now sjagent-pouch-vision.service
url=http://127.0.0.1:18790
curl --noproxy '*' -fsS --retry 12 --retry-connrefused --retry-delay 3 "$url/health"
timedatectl show -p Timezone
systemctl enable --now sjagent-pouch-vision-reindex.timer
systemctl list-timers sjagent-pouch-vision-reindex.timer
curl --noproxy '*' -fsS -X POST "$url/api/reindex"
curl --noproxy '*' -fsS "$url/health"
journalctl -u sjagent-pouch-vision.service -n 40 --no-pager
```

4. 等待健康页 `reindex.running`、`pending`、`dirty` 均为 false，`last.ok=true` 且 `built_at` 已更新。核对 SKU、图片、在架数及 `last.failed_count`，逐项排查异常。用原 `/pouch-scan/` 链接和已知样袋验证原图、框选、下架开关、颜色及排名，核对同款聚合和空白袋，确认无口令搜索被拒绝。核验主站健康页、后台资源和导入进程。记录 SHA、备份位置、时间、结果和次日 timer 执行记录。

## 一键切回旧进程

旧目录与旧索引不被新进程覆盖。执行以下一条命令停止定时任务和新进程，再启用保留的旧服务。先核实旧索引可用，回滚后不具备实时在架过滤及自动刷新。

```bash
systemctl disable --now sjagent-pouch-vision-reindex.timer && systemctl stop sjagent-pouch-vision-reindex.service && systemctl disable --now sjagent-pouch-vision.service && systemctl enable --now pouch-vision.service && curl --noproxy '*' -fsS --retry 12 --retry-connrefused --retry-delay 3 http://127.0.0.1:18790/health
```

复测原页面。需要退回主站代码时走 GitHub 回退提交、验证并批准后从 main 快进，后台按同版本切回。再次切换到新服务时补做全量重建和验活。
