"""Series targets are photo observations. Model-specific tints stay on the binding."""
import json
import unicodedata
from datetime import datetime

from src.engine.native_db import _normalize_public_image_url, _normalize_public_image_urls


def normalize(value):
    return "".join(unicodedata.normalize("NFKC", value or "").casefold().split())


def priority(label):
    for rank, text in enumerate(("半斤", "大盒", "一斤", "三两", "二两", "一两")):
        if text in label:
            return rank
    return 6


def read(cur, spu_id, *, sources=False):
    cur.execute("""SELECT series,size_label FROM product_spu WHERE id=%s AND deleted_at IS NULL""", (spu_id,))
    spu = cur.fetchone()
    if not spu:
        raise ValueError("商品不存在")
    series = normalize(spu["series"])
    cur.execute("""SELECT id,color FROM product_sku WHERE spu_id=%s AND deleted_at IS NULL
                   AND status='active' AND is_listed=1 ORDER BY id""", (spu_id,))
    colors = {}
    for sku in cur.fetchall():
        name = normalize(sku["color"])
        if name:
            colors.setdefault(name, dict(color_name=sku["color"], sku_ids=[], calibration=None,
                                         images=[], candidates=[]))["sku_ids"].append(sku["id"])
    result = dict(spu_id=spu_id, series=spu["series"], series_key=series, size_label=spu["size_label"],
                  colors=list(colors.values()))
    if not colors:
        return result
    if series and not sources:
        cur.execute("""SELECT color_name,target_srgb,source_spu_id,source_size_label,source_image_url,
                              sample_meta_json,updated_at FROM product_series_color_calibration
                       WHERE series_key=%s AND color_name IN (""" + ",".join(["%s"]*len(colors)) + ")",
                    (series, *colors))
        for entry in cur.fetchall():
            if entry["color_name"] in colors:
                colors[entry["color_name"]]["calibration"] = entry
    missing = {k: c for k, c in colors.items() if not c["calibration"]}
    if not missing:
        return result
    # Include SPU-wide galleries but never another SKU's color-specific media.
    cur.execute("""SELECT p.id AS source_spu_id,p.series,p.size_label AS source_size_label,s.color,
                          s.main_image_url,s.detail_image_urls,m.url
                   FROM product_spu p JOIN product_sku s ON s.spu_id=p.id
                   LEFT JOIN product_media m ON m.spu_id=p.id AND (m.sku_id=s.id OR m.sku_id IS NULL)
                     AND m.is_active=1 AND m.media_type IN ('color_image','main_image','detail_image')
                   WHERE p.deleted_at IS NULL AND s.deleted_at IS NULL AND s.status='active' AND s.is_listed=1
                     AND (p.id=%s OR (p.status='active' AND %s<>'' AND
                       LOWER(REPLACE(REPLACE(TRIM(p.series),' ',''),'　',''))=%s))
                   ORDER BY p.id,s.id,m.sort_order,m.id""", (spu_id, series, series))
    seen = set()
    for row in cur.fetchall():
        key = normalize(row["color"])
        sid = row["source_spu_id"]
        if key not in missing or (sid != spu_id and (not series or normalize(row["series"]) != series)):
            continue
        label = row["source_size_label"] or ""
        if sid != spu_id and label and normalize(label) == normalize(spu["size_label"]):
            continue
        dest = missing[key]["images" if sid == spu_id else "candidates"]
        for url in [_normalize_public_image_url(row["main_image_url"]),
                    *_normalize_public_image_urls(row["detail_image_urls"]), _normalize_public_image_url(row["url"])]:
            if not url or (key, sid, url) in seen:
                continue
            seen.add((key, sid, url))
            dest.append(dict(source_spu_id=sid, source_size_label=label, source_image_url=url))
    for item in missing.values():
        item["candidates"].sort(key=lambda r: (priority(r["source_size_label"]), r["source_spu_id"]))
    return result


def observations(config):
    samples = config.get("samples") if isinstance(config, dict) else None
    if isinstance(samples, dict):
        for key, pair in samples.items():
            sample = pair.get("closed") if isinstance(pair, dict) else None
            if (isinstance(sample, dict) and sample.get("source") == "photo"
                    and sample.get("state") in ("matched", "confirmed")
                    and isinstance(sample.get("origin"), dict) and sample["origin"].get("kind") in ("own", "borrowed")):
                yield key, sample


def valid_origin(origin):
    return (isinstance(origin, dict) and set(origin) == {"kind", "pose", "source_spu_id", "source_image_url",
                                                         "source_size_label", "color_name"}
            and origin["pose"] == "closed" and origin["kind"] in ("own", "borrowed", "series")
            and type(origin["source_spu_id"]) is int and origin["source_spu_id"] > 0
            and all(isinstance(origin[k], str) and len(origin[k]) <= limit for k, limit in
                    (("source_size_label", 255), ("color_name", 128), ("source_image_url", 2048))))


def sync(cur, spu_id, config, previous, actor):
    old = dict(observations(previous))
    changed = [(k, s) for k, s in observations(config) if old.get(k) != s]
    if not changed or not actor:
        return
    data = read(cur, spu_id, sources=True)
    if not data["series_key"]:
        return
    by_sku = {str(i): c for c in data["colors"] for i in c["sku_ids"]}
    for key, sample in changed:
        color = by_sku.get(key)
        origin = sample["origin"]
        if not color or not valid_origin(origin) or normalize(origin["color_name"]) != normalize(color["color_name"]):
            continue
        images = color["images"] if origin["kind"] == "own" else color["candidates"]
        source = next((r for r in images if r["source_spu_id"] == origin["source_spu_id"]
                       and r["source_image_url"] == origin["source_image_url"]), None)
        if not source:
            continue
        meta = dict(pose="closed", center=sample["center"], radius=sample["radius"], lighting=sample["lighting"])
        cur.execute("""INSERT INTO product_series_color_calibration
                       (series_key,color_name,target_srgb,source_spu_id,source_size_label,source_image_url,
                        sample_meta_json,updated_at,updated_by) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)
                       ON DUPLICATE KEY UPDATE target_srgb=VALUES(target_srgb),source_spu_id=VALUES(source_spu_id),
                       source_size_label=VALUES(source_size_label),source_image_url=VALUES(source_image_url),
                       sample_meta_json=VALUES(sample_meta_json),updated_at=VALUES(updated_at),updated_by=VALUES(updated_by)""",
                    (data["series_key"], normalize(color["color_name"]), sample["target"], source["source_spu_id"],
                     source["source_size_label"], source["source_image_url"], json.dumps(meta), datetime.now(), actor))
