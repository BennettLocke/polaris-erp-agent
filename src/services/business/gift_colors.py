"""Join the worker's observations to current SKU photos and SPU-owned colors."""
from collections import defaultdict
import json
import time

from src.engine.native_db import _normalize_public_image_url
from . import flat_design


def observations(report, sku_ids, photos):
    images = dict(zip(map(str, sku_ids), photos))
    return {key: dict(name=name, image=images.get(key), value=value if value != "-" else None,
                      automatic=status == "写入", reason="色相待确认" if check == "未通过" else
                      "候选色待确认" if status == "待人工确认" else "提取失败")
            for key, name, value, check, status in report}


def rows_sql(count):
    return """SELECT s.spu_id,s.id,s.color,s.main_image_url,fd.setting_value AS draft
        FROM product_sku s JOIN product_spu sp ON sp.id=s.spu_id
        LEFT JOIN system_setting fd ON fd.setting_key=CONCAT('flat_design_v1_',s.spu_id)
        WHERE sp.deleted_at IS NULL AND s.deleted_at IS NULL AND sp.product_type='gift_box'
          AND ((sp.length_mm>0 AND sp.width_mm>0) OR JSON_LENGTH(fd.setting_value,'$.faces')>0)
          AND NOT EXISTS (SELECT 1 FROM product_model_binding b JOIN product_model_asset a
              ON a.id=b.model_asset_id AND a.deleted_at IS NULL WHERE b.spu_id=sp.id)
          AND s.spu_id IN (""" + ",".join(["%s"]*count) + ") ORDER BY s.spu_id,s.id"


def layout(rows):
    raw = rows[0]["draft"]
    return json.loads(raw) if isinstance(raw, str) else raw or {}


def summary(rows, data):
    saved = layout(rows)
    colors = flat_design.palette(saved, None, (r["id"] for r in rows))
    report = data.get("color_report", {})
    missing = []
    automatic = 0
    for row in rows:
        key = str(row["id"])
        name = row["color"] or ""
        photo = _normalize_public_image_url(row["main_image_url"])
        ref = report.get(key, {})
        if ref.get("name") != name or _normalize_public_image_url(ref.get("image")) != photo:
            ref = {}
        if key in colors:
            if ref.get("automatic") and colors[key] == ref.get("value"):
                automatic += 1
            continue
        missing.append(dict(skuId=key, colorName=name, imageUrl=photo,
                            candidateHex=ref.get("value"), reason=ref.get("reason", "尚未取色")))
    return dict(total=len(rows), auto_count=automatic, revision=saved.get("revision", 0),
                pending=data.get("sampling_until", 0) > time.time(), missing_color_skus=missing)


def enrich(db, tasks):
    ids = {task["spu_id"] for task in tasks if task["status"] == "published" and task.get("spu_id")}
    if not ids:
        return
    groups = defaultdict(list)
    for row in db.query(rows_sql(len(ids)), tuple(ids)):
        groups[row["spu_id"]].append(row)
    for task in tasks:
        rows = groups.get(task.get("spu_id"))
        if rows and task["status"] == "published":
            task["color_summary"] = summary(rows, task["data"])


def save(cur, task, item, owner, data):
    spu = task["spu_id"]
    if task["status"] != "published" or task["revision"] != item.get("revision") or not spu:
        raise ValueError("任务状态已变化，请刷新")
    cur.execute("SELECT id FROM product_spu WHERE id=%s AND deleted_at IS NULL FOR UPDATE", (spu,))
    if not cur.fetchone():
        raise LookupError
    cur.execute(rows_sql(1) + " FOR UPDATE", (spu,))
    rows = cur.fetchall()
    if not rows:
        raise ValueError("商品已不属于仅 2D 礼盒")
    live = summary(rows, data)
    changes = item.get("colors")
    if live["pending"] or not isinstance(changes, dict) or not changes:
        raise ValueError("请等待取色完成并选择底色")
    missing = {r["skuId"]: r for r in live["missing_color_skus"]}
    saved = layout(rows)
    colors = dict(saved.get("sku_colors", {}))
    for key, choice in changes.items():
        if (key not in missing or not isinstance(choice, dict)
                or any(choice.get(k) != missing[key][k] for k in ("imageUrl", "colorName"))):
            raise ValueError("规格、实拍图或底色已变化，请刷新核对")
        colors[key] = choice.get("value")
    flat_design.save(cur, spu, dict(revision=item.get("colorRevision"), faces=saved.get("faces", []),
                                    sku_colors=colors), owner)
