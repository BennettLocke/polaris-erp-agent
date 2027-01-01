"""Read-only catalog access for the isolated vision process."""
import os
from contextlib import closing
from itertools import islice

import pymysql


class CatalogUnavailable(RuntimeError):
    """Never fall back to a stale listing flag."""


def _connect():
    return pymysql.connect(
        host=os.getenv("SJAGENT_CORE_DB_HOST") or os.getenv("DB_HOST", "127.0.0.1"),
        port=int(os.getenv("SJAGENT_CORE_DB_PORT") or os.getenv("DB_PORT", "3306")),
        user=os.getenv("SJAGENT_CORE_DB_USER") or os.environ["DB_USER"],
        password=os.getenv("SJAGENT_CORE_DB_PASSWORD") or os.environ["DB_PASSWORD"],
        database=os.getenv("SJAGENT_CORE_DB_NAME") or os.getenv("DB_NAME", "sjagent_native"),
        charset="utf8mb4",
        cursorclass=pymysql.cursors.DictCursor,
        read_timeout=5,
        connect_timeout=2,
    )


_ACTIVE = """
    FROM product_spu sp
    JOIN product_sku s ON s.spu_id = sp.id
    LEFT JOIN product_category cat ON cat.id = COALESCE(s.primary_category_id, sp.default_category_id)
    LEFT JOIN product_model_binding b ON b.spu_id = sp.id
    LEFT JOIN product_model_asset a ON a.id = b.model_asset_id AND a.deleted_at IS NULL
    WHERE sp.deleted_at IS NULL AND sp.status = 'active'
      AND s.deleted_at IS NULL AND s.status = 'active'
      AND sp.product_type IN ('bag', 'bubble_bag')
"""
_FIELDS = """
    SELECT sp.id AS spu_id, sp.title, sp.product_type, COALESCE(cat.name, '') AS category_name,
           s.id AS sku_id, COALESCE(s.sku_no, '') AS sku_no, COALESCE(s.color, '') AS color,
           s.is_listed, s.retail_price
"""
# Native saves store the color image on the SKU and the common cover in product_media.
# Legacy rows without media records still use the original SKU URLs.
_IMAGES = """
    , COALESCE(
        CASE WHEN NOT EXISTS (
            SELECT 1 FROM product_media m WHERE m.sku_id=s.id AND m.media_type='color_image'
              AND m.url=s.main_image_url AND m.is_active=0
        ) THEN NULLIF(TRIM(s.main_image_url), '') END,
        (SELECT m.url FROM product_media m WHERE m.spu_id=sp.id AND m.sku_id IS NULL
           AND m.media_type IN ('main_image','main') AND m.is_active=1
           ORDER BY m.sort_order, m.id DESC LIMIT 1)
      ) AS main_image_url,
      s.detail_image_urls,
      (SELECT JSON_ARRAYAGG(m.url) FROM product_media m WHERE m.spu_id=sp.id
        AND m.media_type IN ('detail_image','detail') AND m.is_active=0) AS removed_details
"""
# Same model families and title rules as making_projects.pouch_catalog.
# Read only the family, never the full GLB material list.
_BLANK = """
    , s.is_sellable,
      JSON_UNQUOTE(JSON_EXTRACT(a.materials_json,'$.model_family')) AS legacy_family,
      JSON_UNQUOTE(JSON_EXTRACT(a.materials_json,'$.packaging.packageType')) AS package_type
"""


def fetch_pouch_rows_readonly():
    with closing(_connect()) as conn, conn.cursor() as cur:
        cur.execute(_FIELDS + _IMAGES + _ACTIVE + " ORDER BY sp.id, s.id")
        return [row for row in cur.fetchall() if (row["main_image_url"] or "").strip()]


def _live_rows(cur, spu_ids, include_unlisted):
    placeholders = ",".join(["%s"] * len(spu_ids))
    query = _FIELDS + _BLANK + _ACTIVE + f" AND sp.id IN ({placeholders})"
    if not include_unlisted:
        query += " AND s.is_listed=1"
    cur.execute(query, tuple(spu_ids))
    for row in cur.fetchall():
        title = row["title"]
        row["is_blank_pouch"] = bool(
            row["is_sellable"]
            and (row["package_type"] == "pouch" or row["legacy_family"] == "pouch"
                 or "纯色泡袋" in title or "空白泡袋" in title)
        )
        yield row


def verified_hits(entries, order, top_k, include_unlisted):
    """Verify ranked candidates in batches until K distinct eligible SPUs are found.

    Fetch sibling SKUs together so even lower-ranked matched colors of these
    styles can be returned without a second lookup. Ignore reassigned SKU IDs.
    """
    ranked = {}
    for idx in order:
        item = entries[int(idx)]
        ranked.setdefault((item["spu_id"], item["sku_id"]), int(idx))

    groups = set()
    hits = []
    verified = {}
    remaining = iter(dict.fromkeys(spu for spu, _ in ranked))
    try:
        with closing(_connect()) as conn, conn.cursor() as cur:
            for (spu, sku), idx in ranked.items():
                if spu not in verified:
                    if len(groups) >= top_k:
                        continue
                    batch = list(islice(remaining, 32))
                    verified.update({candidate: {} for candidate in batch})
                    for row in _live_rows(cur, batch, include_unlisted):
                        verified[row["spu_id"]][row["sku_id"]] = row
                live = verified[spu].get(sku)
                if live is None or (spu not in groups and len(groups) >= top_k):
                    continue
                groups.add(spu)
                hits.append((idx, live))
    except (pymysql.Error, OSError, KeyError, ValueError) as exc:
        raise CatalogUnavailable from exc
    return hits
