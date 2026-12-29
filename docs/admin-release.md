# 后台静态资源发布与回滚

仓库只保存源码。开发机在仓库根目录运行 `python scripts/ops/package_admin_dist.py`，脚本在 `apps/admin` 安装锁定依赖、执行 tsc 和 Vite 清空重建，检查入口及依赖，拒绝缺失、空文件和孤儿资源，再回读压缩包核验每个文件。新工作区未构建时 Flask 的 `/admin/` 返回 503。生产机无需安装前端依赖。

正式发布使用批准的 main SHA 对应的 GitHub Actions 成功运行。先核对运行的 headSha 和发布清单，备份现有静态目录及配置。运维在本机设置 RUN_ID、HOST、RELEASE_SHA，目标机预建空的版本收件目录并授予发布账号权限。

```sh
gh run download "$RUN_ID" -R BennettLocke/polaris-erp-agent -n admin_dist -D artifacts/admin_dist
scp artifacts/admin_dist/{admin_dist.tar.gz,manifest.json,SHA256SUMS} "$HOST:/opt/sjagent-releases/$RELEASE_SHA/"
```

首次迁移会由 Git 删除旧版跟踪的静态文件。快进前先让反向代理临时从已备份的旧目录提供 /admin/ 入口和资源，或在隔离的新发布目录完成交接再切流。不要把新包直接解压到正在服务的目录。按 README.zh-CN.md 核对并快进代码，确认后台进程对版本目录有读取权限。以下命令仅供运维在已批准的 Linux 发布窗口执行。

```bash
set -eu
cd /opt/sjagent
test "$(git rev-parse HEAD)" = "${RELEASE_SHA:?}"
release="/opt/sjagent-releases/$RELEASE_SHA"
live="$PWD/src/channels/http_api/admin_dist"
stage="$release/src/channels/http_api"
(cd "$release" && sha256sum -c SHA256SUMS)
mkdir -p "$stage"
test ! -e "$stage/admin_dist"
tar -xzf "$release/admin_dist.tar.gz" -C "$stage"
.venv/bin/python scripts/ops/check_admin_dist.py --root "$release"
test ! -e "$live" || test -L "$live"
readlink "$live" > "$release/previous" || true
ln -s "$stage/admin_dist" "$live.next"
mv -Tf "$live.next" "$live"
.venv/bin/python scripts/ops/smoke_http_routes.py
```

同目录重命名原子替换符号链接。若首次快进后仍有旧文件形成实体目录，先确认其来源并由运维备份迁出，禁止覆盖。核验 /admin/ 和静态资源后恢复正常代理，保留旧包及旧哈希资源供已打开的页面过渡。后续回滚时确认 previous 指向可用的兼容版本，执行 `ln -s "$(cat "$release/previous")" "$live.next" && mv -Tf "$live.next" "$live"` 并复测。首次回滚用备份目录。后端回退遵循 GitHub 审核流程。

涉及礼盒上传、识别、入库或其依赖的版本，快进到批准的提交后必须单独执行 `systemctl restart sjagent-gift.service`。仅重启 Web 服务无法更新常驻礼盒进程。用 `systemctl is-active sjagent-gift.service` 和 `systemctl show sjagent-gift.service -p ExecMainStartTimestamp` 核对运行状态与本次启动时间，再从 `journalctl -u sjagent-gift.service` 核对任务阶段和逐图耗时。

原有三个 systemd 入口继续透传参数和退出码。新装服务使用 deploy/systemd/ 的模板。渲染依赖独立于后台构建，在对应环境用 `npm --prefix scripts/render ci` 和 `npm --prefix scripts/render/bag_template ci` 安装。scripts/common 保留共享业务转换工具，运维、迁移、打印、渲染入口分别位于 scripts/ops、scripts/migrations、scripts/print、scripts/render。
