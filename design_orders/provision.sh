#!/bin/bash
# First install only. Invoke in a fresh, verified GitHub main checkout. No production writes.
set -euo pipefail
base=/opt/sj-design-test
state=/var/lib/sj-design-test
cd "$base"
test "$(git branch --show-current)" = main
test "$(git rev-parse HEAD)" = "$1"
test "$(git rev-parse origin/main)" = "$1"
test -z "$(git status --porcelain --untracked-files=no)"
test ! -e "$state/accounts"
test ! -e /etc/systemd/system/sj-design-test.service
if ! id sjdesign >/dev/null 2>&1; then
    useradd --system --home-dir "$state" --shell /usr/sbin/nologin --user-group sjdesign
fi
install -d -m 700 -o sjdesign -g sjdesign "$state"
python3 -m venv .venv
.venv/bin/pip install --disable-pip-version-check --no-cache-dir -q -r design_orders/requirements.txt
studio="$base/apps/desktop/proof-studio"
install -d -o sjdesign -g sjdesign "$studio/node_modules" "$studio/dist"
runuser -u sjdesign -- npm --prefix "$studio" ci --no-audit --no-fund --ignore-scripts --registry=https://registry.npmjs.org
(
    cd "$studio"
    runuser -u sjdesign -- node scripts/build-design-site.mjs
)
# The isolated user only receives the approved SKU, public model and current rig data.
(
    cd /opt/sjagent
    PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=/opt/sjagent .venv/bin/python "$base/design_orders/export_catalog.py" "$2"
) | runuser -u sjdesign -- .venv/bin/python -B -m design_orders.prepare "$state"
runuser -u sjdesign -- .venv/bin/python -B -m design_orders.accounts --install "$state"
install -m 644 design_orders/sj-design-test.service /etc/systemd/system/sj-design-test.service
systemctl daemon-reload
systemctl enable --now sj-design-test.service
curl --retry 4 --retry-connrefused --retry-delay 1 --max-time 5 -fsS http://127.0.0.1:18759/health
