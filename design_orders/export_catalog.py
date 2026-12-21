"""Operator-only read of active proof templates. Pass sanitized stdout to prepare, never the ERP env."""
import json
import sys
from contextlib import redirect_stdout


def selected(catalog, asset):
    row, = [x for x in catalog["items"] if x["assetId"]==asset and x["enabled"] and x["mode"] in ("shared","individual")]
    fields = ("title","url","sha256","revision","enabled","spuId","assetId","boards","mode","margins","bytes","codes","layout","bag")
    item = {k:row[k] for k in fields if k in row}
    item["materials"] = [{"index":x["index"]} for x in row["materials"]]
    item["skus"] = [dict(id=x["id"],color=x["color"],sku_no=x.get("sku_no") or code)
                    for x,code in zip(row["skus"],row["codes"],strict=True)]
    item["config"] = {k:v for k,v in row["config"].items() if k in (
        "asset_id","material_index","material_indices","version","sku_colors","material_colors","default_sku_key")}
    return dict(items=[item],profile=catalog["profile"],renderRevision=catalog["renderRevision"])


if __name__=="__main__":
    with redirect_stdout(sys.stderr):
        from dotenv import load_dotenv
        load_dotenv(".env")
        from src.services.business.model_proof import catalog
        from src.engine.native_db import get_native_db_client
        result=selected(catalog(get_native_db_client()),int(sys.argv[1]))
    print(json.dumps(result))
