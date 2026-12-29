"""Verify and seed the six 2026-12-29 standard pouches without overwriting replacements."""
import argparse
from pathlib import Path
import sys
from urllib.request import urlopen

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from src.services.business import making_pouches as bags, product_models

SOURCES = {
    "center_seal": ("3720452d4d99427d9d02518334b7d131", "904400c3569eaee033927959855eb4c4630887d01a4d9f4bcf91675533efc90b"),
    "side_seal": ("84dc9f1a918b44d0b958cd4c616ec00a", "89ea153b49ce6a9df76cb3d0b3bab2c14def6826b139e7b43ff3448b11e4498f"),
    "center_seal_11cm": ("30ef2f35427b49a9be6b1fcb9de95d4a", "a44e4a56c223a6e1fe8a3dc8f212c35744a557ac6f63175771adcce5dd62e9ef"),
    "side_seal_11cm": ("5287459a5bcd4dd9b2ef4b11a14b0706", "fae676344699a3b954954c40321cf8e0ab4d66baebd3f3149452b22cf82b86d3"),
    "center_seal_13cm_wide": ("9637d8da5c104634a5cc690d4f343020", "f6c20791625e9331fd3cfa1a8a5b2f9791ea614683da1beb4dbd2ede50ebaf0c"),
    "side_seal_13cm_wide": ("2f3add81a2b6430b888c105e8a99726f", "d08792c276a649884b3ecb22d3d3291a3b8b1088c7cc932e1a0cfed6f1fa9399"),
}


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
