"""Physical measurements belong to the whole gift box, never to a colour SKU."""
from decimal import Decimal


def validate_dimensions(value):
    if value is None:
        return
    if not isinstance(value, list) or len(value) != 3 or not all(
        type(v) in (int, float) and 0.01 <= v <= 100000 and round(v, 2) == v
        for v in value
    ):
        raise ValueError("请完整填写有效的长、宽、高（最多三位小数，单位厘米），或全部留空")


def measurements(row):
    values = [row[k] for k in ("length_mm", "width_mm", "height_mm")]
    return [float(v) for v in values] if all(v is not None for v in values) else None


def list_gift_dimensions(db):
    rows = db.query("""
        SELECT p.id, p.title, p.length_mm, p.width_mm, p.height_mm,
               COALESCE(c.name, '未分类') AS category, s.sku_no
        FROM product_spu p
        JOIN product_sku s ON s.spu_id=p.id AND s.deleted_at IS NULL
        LEFT JOIN product_category c ON c.id=p.default_category_id
        WHERE p.product_type='gift_box' AND p.deleted_at IS NULL
        ORDER BY p.id DESC, s.id
    """)
    items = {}
    for r in rows:
        if r["id"] not in items:
            items[r["id"]] = dict(id=r["id"], title=r["title"], category=r["category"],
                                  codes=[], dimensions_mm=measurements(r))
        if r["sku_no"]:
            items[r["id"]]["codes"].append(r["sku_no"])
    return list(items.values())


def save_gift_dimensions(db, changes):
    if not isinstance(changes, list) or not 1 <= len(changes) <= 1000:
        raise ValueError("请提交 1 至 1000 款礼盒的尺寸")
    pending = {}
    for change in changes:
        if not isinstance(change, dict) or not {"id", "previous_mm", "dimensions_mm"} <= change.keys():
            raise ValueError("礼盒尺寸数据不完整")
        spu_id = change["id"]
        if type(spu_id) is not int or spu_id <= 0 or spu_id in pending:
            raise ValueError("礼盒标识无效或重复")
        validate_dimensions(change["previous_mm"])
        validate_dimensions(change["dimensions_mm"])
        pending[spu_id] = change

    # Lock in ID order. A simultaneous product edit must not be silently overwritten.
    with db.transaction() as cursor:
        for spu_id in sorted(pending):
            cursor.execute("""
                SELECT id, title, length_mm, width_mm, height_mm FROM product_spu
                WHERE id=%s AND product_type='gift_box' AND deleted_at IS NULL
                  AND EXISTS (SELECT 1 FROM product_sku WHERE spu_id=%s AND deleted_at IS NULL)
                FOR UPDATE
            """, (spu_id, spu_id))
            current = cursor.fetchone()
            if not current:
                raise ValueError("礼盒不存在或已删除，请刷新后核对")
            change = pending[spu_id]
            value = change["dimensions_mm"]
            if measurements(current) == value:
                continue
            if measurements(current) != change["previous_mm"]:
                raise ValueError(f"{current['title']} 的尺寸已被修改，本次未保存，请刷新核对")
            params = [Decimal(str(v)) for v in value] if value else [None] * 3
            cursor.execute("""
                UPDATE product_spu SET length_mm=%s, width_mm=%s, height_mm=%s, updated_at=NOW()
                WHERE id=%s AND product_type='gift_box' AND deleted_at IS NULL
            """, (*params, spu_id))
    return {"saved": len(pending)}
