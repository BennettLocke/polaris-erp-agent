"""One-way import of the admin-approved model catalog. No production credentials at runtime."""
import json
import os
import re
import subprocess
import sys
import urllib.request
import zlib
from pathlib import Path

from .archive import Archive, encode, require, sha

HERE = Path(__file__).resolve().parent
STUDIO = HERE.parent/"desktop"/"proof-studio"
SOFT = dict(version=1,three="0.186.1",environment="SoftStudio",sigma=.04,size=256,width=768,height=1024,
            rawBytes=6291456,compressedBytes=832009,sha256="9e900408bae837c7406843432fd1bca9a0079e795a19a4be8527251b45ec66fc")
ROOM = dict(version=1,three="0.186.1",environment="RoomEnvironment",sigma=.04,size=128,width=384,height=512,
            rawBytes=1572864,compressedBytes=341817,sha256="939b4597f9e575809348035c12f1470988fcfe101baa686e39e943220ec46cbb")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None


def fetch(url,size):
    require(0 < size <= 128*1024*1024)
    with urllib.request.build_opener(NoRedirect).open(url,timeout=40) as r:
        data = r.read(size+1)
        require(len(data)==size)
        return data


def prepare_template(archive, item, glb, common):
    require(item["enabled"] and 2 <= len(item["boards"]) <= 14 and item["mode"] in ("shared","individual"))
    require(re.fullmatch(r"https://img\.513sjbz\.com/product_models/[\w/-]+\.glb",item["url"]))
    require(re.fullmatch(r"[a-f0-9]{64}",item["sha256"]))
    cached = archive.files/item["sha256"]
    model = glb or (cached.read_bytes() if cached.is_file() else fetch(item["url"],item["bytes"]))
    require(len(model)==item["bytes"] and sha(model)==item["sha256"])
    files = dict(common, model=archive.put(model,"model/gltf-binary"))
    geometry = subprocess.run(["node","scripts/design-template.mjs",str(cached.resolve())],
                              cwd=STUDIO, check=True, input=encode(item).encode(),capture_output=True,timeout=60)
    return dict(**json.loads(geometry.stdout),files=files)


def prepare(root, data, glb=None, *, append=False):
    archive = Archive(root)
    items = data["items"]
    if append:
        current = archive.catalog()
        require("templates" in current and len(items) == 1)
        require(all(i["assetId"] != items[0]["assetId"] and i["spuId"] != items[0]["spuId"]
                    for i in current["items"]), "只能追加新的测试盒型")
        data = current
    profile = data["profile"]
    require(profile["engine"]["version"]=="0.186.1")
    require(items and len({i["assetId"] for i in items}) == len(items))
    meta = {"SoftStudio":SOFT,"RoomEnvironment":ROOM}[profile["settings"]["environment"]["type"]]
    env = (HERE/"soft-studio-186.bin").read_bytes() if meta is SOFT else fetch(
        "https://img.513sjbz.com/model_environments/e09d90ad846c465768e2e2a88253b5c113b13fc5dd6fce03508610a4b6f83226.bin",
        meta["compressedBytes"])
    require(len(env)==meta["compressedBytes"] and sha(zlib.decompress(env))==meta["sha256"])
    common = dict(environment=archive.put(env,"application/octet-stream"),
                 profile=archive.put(encode(profile).encode(),"application/json"))
    templates = {str(i["assetId"]):prepare_template(archive,i,glb,common) for i in items}
    if append:
        items = current["items"] + items
        templates = {**current["templates"], **templates}
    catalog = dict(items=items,profile=profile,renderRevision=data["renderRevision"],templates=templates,environmentMeta=meta)
    catalog["catalogVersion"] = sha(encode(catalog).encode())
    with archive.connection(True):
        if append:
            require(current["catalogVersion"] == archive.catalog()["catalogVersion"], "模型库已更新，请重试")
        path = archive.root/"catalog.next"
        path.write_text(encode(catalog),encoding="utf8")
        os.replace(path,archive.root/"catalog.json")


if __name__ == "__main__":
    if sys.argv[2:] not in ([], ["--append"]):
        raise SystemExit("prepare ROOT [--append]")
    prepare(sys.argv[1], json.load(sys.stdin.buffer), append="--append" in sys.argv[2:])
