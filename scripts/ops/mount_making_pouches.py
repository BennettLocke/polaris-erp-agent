"""Verify and seed the six 2026-12-29 standard pouches without overwriting replacements."""
import argparse
from pathlib import Path
import sys
from urllib.request import urlopen

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from src.services.business import making_pouches as bags, product_models

SOURCES = bags.STANDARD_ASSETS


def download(url):
    with urlopen(url, timeout=45) as response:
        return response.read(product_models.MAX_MODEL_BYTES + 1)


def run(db, actor, apply=False):
    if type(actor) is not int or actor <= 0:
        raise ValueError("请提供有效的操作人 ID")
    assets = {}
    for style, (stem, digest) in SOURCES.items():
        key = f"product_models/20261229/{stem}.glb"
        url = "https://img.513sjbz.com/" + key
        asset = product_models.validate_model_bytes(download(url))
        if asset["sha256"] != digest:
            raise ValueError(f"{style} SHA256 不匹配")
        assets[style] = dict(asset, url=url, oss_key=key, file_name=asset["specKey"] + "_标准版.glb")
    with db.transaction() as cur:
        changes = [s for s, asset in assets.items() if bags.bind(cur, s, asset, actor, apply=apply)]
    print("apply" if apply else "dry-run", f"校验 {len(assets)}，新增 {len(changes)}，保留 {len(assets)-len(changes)}",
          " ".join(changes))
    return len(changes)


if __name__ == "__main__":
    from src.engine.native_db import NativeDBClient

    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="仅预演（默认）")
    mode.add_argument("--apply", action="store_true", help="提交挂载事务")
    parser.add_argument("--actor", type=int, required=True, help="后台操作人 ID")
    args = parser.parse_args()
    run(NativeDBClient(), args.actor, args.apply)
