"""Check that React admin_dist points to existing built assets."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import urljoin, urlsplit


ADMIN_PREFIX = "/admin/"
ASSET_PREFIX = "/admin/assets/"


def extract_admin_asset_paths(html: str) -> list[str]:
    paths: list[str] = []
    for match in re.finditer(r"""(?:src|href)\s*=\s*["']([^"']+)["']""", html, flags=re.IGNORECASE):
        value = match.group(1).strip()
        if not value.startswith(ASSET_PREFIX):
            continue
        value = urlsplit(value).path
        if value not in paths:
            paths.append(value)
    return paths


def _asset_path(admin_dist: Path, public_path: str) -> Path:
    relative = public_path.removeprefix(ADMIN_PREFIX).strip("/")
    return admin_dist.joinpath(*relative.split("/"))


def verify_admin_dist(root: str | Path | None = None) -> dict:
    project_root = Path(root or Path(__file__).resolve().parents[2]).resolve()
    admin_dist = project_root / "src" / "channels" / "http_api" / "admin_dist"
    index_path = admin_dist / "index.html"
    result = {
        "code": 0,
        "admin_dist": str(admin_dist),
        "index": str(index_path),
        "assets": [],
        "missing": [],
        "empty": [],
        "orphans": [],
    }
    if not index_path.exists():
        result["code"] = 1
        result["missing"].append(str(index_path))
        return result

    html = index_path.read_text(encoding="utf-8")
    assets = extract_admin_asset_paths(html)
    result["assets"] = assets
    if not assets:
        result["code"] = 1
        result["missing"].append("no /admin/assets references found in index.html")
        return result

    pages = (index_path, admin_dist / "suite.html", admin_dist / "design-share.html", admin_dist / "wecom-sidebar.html")
    for page in pages[1:]:
        if page.is_file():
            assets.extend(extract_admin_asset_paths(page.read_text(encoding="utf-8")))
    pending = assets.copy()
    seen = set()
    while pending:
        public_path = pending.pop()
        if public_path in seen:
            continue
        seen.add(public_path)
        path = _asset_path(admin_dist, public_path)
        if not path.is_file() or not path.resolve().is_relative_to(admin_dist.resolve()):
            result["missing"].append(public_path)
            continue
        if path.stat().st_size <= 0:
            result["empty"].append(public_path)

        if path.suffix in {".js", ".css"}:
            source = path.read_text(encoding="utf-8")
            # Vite emits absolute asset URLs, relative imports and CSS url() references.
            for ref in re.findall(r"""["']((?:/admin/assets/|\.\.?/|assets/)[^"'\s]+)["']|url\(\s*['"]?([^'")\s]+)""", source):
                value = ref[0] or ref[1]
                if value.startswith("assets/"):
                    value = ADMIN_PREFIX + value
                url = urlsplit(urljoin(public_path, value))
                if not url.netloc and url.path.startswith(ASSET_PREFIX) and "." in Path(url.path).name:
                    pending.append(url.path)

    referenced = {url.removeprefix(ADMIN_PREFIX) for url in seen}
    result["orphans"] = sorted(
        file.relative_to(admin_dist).as_posix()
        for file in admin_dist.rglob("*")
        if file.is_file() and file not in pages and file.relative_to(admin_dist).as_posix() not in referenced
    )
    if result["missing"] or result["empty"] or result["orphans"]:
        result["code"] = 1
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify admin_dist index.html references existing assets.")
    parser.add_argument("--root", default=str(Path(__file__).resolve().parents[2]), help="Project root path")
    args = parser.parse_args(argv)
    result = verify_admin_dist(args.root)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return int(result["code"])


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
