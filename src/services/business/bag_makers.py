"""SPU-level bag attribution. Only apply may change the official supplier."""

import json
from uuid import uuid4

from src.engine.native_db import (
    _normalize_public_image_url,
    _normalize_public_image_urls,
    _now,
)
from . import supplier_accounts as accounts
from .supplier_accounts import _rows

MAKERS = {
    292: "天龙",
    6: "岩色",
    293: "士豪",
    7: "鑫创艺",
    285: "神画",
    286: "金山",
    288: "顶点",
    8: "武洋",
}
_SCOPE = """
 FROM product_spu p JOIN product_sku s ON s.spu_id=p.id AND s.deleted_at IS NULL
 JOIN product_category c ON c.id=COALESCE(s.primary_category_id,p.default_category_id)
 LEFT JOIN product_category parent ON parent.id=c.parent_id
 WHERE p.deleted_at IS NULL AND p.product_type IN ('bag','bubble_bag')
 AND (c.product_type='bag' OR c.code='bag' OR parent.code='bag')"""


def cards(cur):
    categories = _rows(
        cur,
        """SELECT c.id,c.name FROM product_category c
        LEFT JOIN product_category root ON root.id=c.parent_id WHERE (root.code='bag' OR c.product_type='bag') AND c.code<>'bag' AND c.is_enabled=1
        ORDER BY c.sort_order DESC,c.id""",
    )
    items = {}
    for row in _rows(
        cur,
        """SELECT p.id,p.title,p.default_supplier_id AS current_id,
        s.sku_no,s.is_listed,s.main_image_url,s.detail_image_urls,c.id AS category_id,c.name AS category,
        (SELECT url FROM product_media WHERE spu_id=p.id AND sku_id IS NULL AND media_type='main_image'
        AND is_active=1 ORDER BY sort_order,id DESC LIMIT 1) AS cover"""
        + _SCOPE
        + " ORDER BY p.id,s.is_listed DESC,s.id",
    ):
        card = items.setdefault(
            row["id"],
            dict(
                id=row["id"],
                title=row["title"],
                current_id=row["current_id"],
                sku=row["sku_no"],
                listed=bool(row["is_listed"]),
                category=row["category"],
                categories=[],
                images=[],
                image_kinds=[],
                status=None,
                revision=None,
                supplier_label=None,
            ),
        )
        card["categories"].append(row["category_id"])
        # Match the product list cover, keeping the source of every additional image.
        candidates = [
            ("main", _normalize_public_image_url(row["cover"])),
            ("sku", _normalize_public_image_url(row["main_image_url"])),
        ]
        candidates.extend(
            ("detail", url) for url in _normalize_public_image_urls(row["detail_image_urls"])
        )
        for kind, url in candidates:
            if url and url not in card["images"]:
                if kind == "sku" and not card["images"]:
                    kind = "main"
                card["images"].append(url)
                card["image_kinds"].append(kind)
    for tag in _rows(
        cur, "SELECT spu_id,status,revision,supplier_label FROM bag_maker_tag_staging"
    ):
        if tag["spu_id"] in items:
            items[tag.pop("spu_id")].update(tag)
    return dict(
        items=list(items.values()),
        categories=categories,
        makers=[dict(id=k, label=v) for k, v in MAKERS.items()],
    )


def _valid(cur, supplier):
    if type(supplier) is not int or supplier not in MAKERS:
        return False
    return bool(
        _rows(
            cur,
            """SELECT id FROM party WHERE id=%s AND kind='supplier'
        AND status='active' AND deleted_at IS NULL FOR UPDATE""",
            (supplier,),
        )
    )


def edit(cur, user, body, undo=False):
    spu = body.get("id")
    if type(spu) is not int:
        raise ValueError("请选择泡袋")
    rows = _rows(
        cur, "SELECT p.default_supplier_id" + _SCOPE + " AND p.id=%s FOR UPDATE", (spu,)
    )
    if not rows:
        raise ValueError("泡袋已不存在")
    cur.execute(
        "SELECT * FROM bag_maker_tag_staging WHERE spu_id=%s FOR UPDATE", (spu,)
    )
    old = cur.fetchone() or {}
    base = rows[0]["default_supplier_id"]
    if body.get("revision") != old.get("revision") or body.get("current_id") != base:
        raise ValueError("厂家信息已变化，请刷新后重选")
    if undo:
        if not old or old["updated_by"] != user or old["status"] == "applied":
            raise ValueError("无法撤回此记录")
        previous = json.loads(old["audit_snapshot"])["previous"]
        if not previous:
            cur.execute("DELETE FROM bag_maker_tag_staging WHERE spu_id=%s", (spu,))
            return dict(status=None, revision=None, supplier_label=None)
        previous["audit_snapshot"] = accounts._json(previous["audit_snapshot"])
        fields = (
            "status",
            "supplier_id",
            "supplier_label",
            "base_supplier_id",
            "updated_by",
            "updated_at",
            "applied_by",
            "applied_at",
            "revision",
            "audit_snapshot",
        )
        cur.execute(
            "UPDATE bag_maker_tag_staging SET "
            + ",".join(f"{k}=%s" for k in fields)
            + " WHERE spu_id=%s",
            tuple(previous[k] for k in fields) + (spu,),
        )
        return {k: previous[k] for k in ("status", "revision", "supplier_label")}
    supplier = body.get("supplier_id")
    if "supplier_id" not in body or (
        supplier is not None and not _valid(cur, supplier)
    ):
        raise ValueError("厂家无效或已停用，请核对厂家资料")
    status = "tagged" if supplier else "pending"
    label = MAKERS.get(supplier, "待定")
    now, revision = _now(), uuid4().hex
    if old:
        old["audit_snapshot"] = json.loads(old["audit_snapshot"])
    audit = accounts._json(
        dict(
            previous=old,
            before=base,
            after=supplier,
            user=user,
            time=now,
            result=status,
        )
    )
    args = (status, supplier, label, base, user, now, revision, audit, spu)
    if old:
        cur.execute(
            """UPDATE bag_maker_tag_staging SET status=%s,supplier_id=%s,supplier_label=%s,
            base_supplier_id=%s,updated_by=%s,updated_at=%s,revision=%s,audit_snapshot=%s,
            applied_by=NULL,applied_at=NULL WHERE spu_id=%s""",
            args,
        )
    else:
        cur.execute(
            """INSERT INTO bag_maker_tag_staging (status,supplier_id,supplier_label,base_supplier_id,
            updated_by,updated_at,revision,audit_snapshot,spu_id) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            args,
        )
    return dict(status=status, supplier_label=label, revision=revision)


def _receipts(cur, changes):
    if not changes:
        return []
    suppliers, products = accounts._catalog(cur, changes)
    active = {s["id"] for s in suppliers if s["status"] == "active"}
    lines = []
    for row in _rows(
        cur,
        accounts._LINES + " AND (r.item_id IS NULL OR r.state='pending') ORDER BY i.id",
    ):
        if row["spu_id"] not in changes:
            continue
        _, _, origin, supplier, ready, amount = accounts._posting(row, products, active)
        if ready and supplier == changes[row["spu_id"]]:
            lines.append(
                dict(
                    id=row["id"],
                    spu=row["spu_id"],
                    sku=row["sku_no"] or row["sku_id"],
                    title=row["title"],
                    amount=str(amount),
                    origin=origin,
                )
            )
    return lines


def batch(cur, user, preview=None):
    # Lock products first, in the same order as edits. Recheck revisions under lock.
    products = {
        r["id"]: r
        for r in _rows(
            cur,
            """SELECT p.id,p.title,p.default_supplier_id"""
            + _SCOPE
            + """ AND p.id IN (SELECT spu_id FROM bag_maker_tag_staging WHERE status='tagged')
        ORDER BY p.id FOR UPDATE""",
        )
    }
    tags = _rows(
        cur,
        """SELECT * FROM bag_maker_tag_staging WHERE status='tagged' ORDER BY spu_id FOR UPDATE""",
    )
    conflicts, changes, versions = [], {}, {}
    valid = {
        sid
        for sid in MAKERS
        if any(t["supplier_id"] == sid for t in tags) and _valid(cur, sid)
    }
    for tag in tags:
        spu, supplier = tag["spu_id"], tag["supplier_id"]
        product = products.get(spu, {})
        reason = None
        if not product:
            reason = "已删除或分类变化"
        elif product["default_supplier_id"] != tag["base_supplier_id"]:
            reason = "正式厂家已变化"
        elif supplier not in valid:
            reason = "厂家已失效"
        if reason:
            conflicts.append(
                dict(
                    id=spu,
                    title=product.get("title"),
                    reason=reason,
                    before=tag["base_supplier_id"],
                    current=product.get("default_supplier_id"),
                )
            )
        else:
            changes[spu] = supplier
            versions[str(spu)] = tag["revision"]
    lines = _receipts(cur, changes)
    result = dict(
        count=len(changes), conflicts=conflicts, lines=lines, versions=versions
    )
    if preview is None:
        return result
    if (
        not isinstance(preview, dict)
        or not isinstance(preview.get("versions"), dict)
        or not isinstance(preview.get("lines"), list)
    ):
        raise ValueError("请先预览")
    if (
        set(preview["versions"]) - {str(t["spu_id"]) for t in tags}
        or any(preview["versions"].get(k) != v for k, v in versions.items())
        or [
            r
            for r in preview["lines"]
            if isinstance(r, dict) and r.get("spu") in changes
        ]
        != lines
    ):
        raise ValueError("暂存或应付明细已变化，请重新预览")
    now = _now()
    for tag in tags:
        spu = tag["spu_id"]
        if spu not in changes:
            continue
        cur.execute(
            "UPDATE product_spu SET default_supplier_id=%s WHERE id=%s",
            (changes[spu], spu),
        )
        audit = accounts._json(
            dict(
                before=tag["base_supplier_id"],
                after=changes[spu],
                time=now,
                user=user,
                result="applied",
                revision=tag["revision"],
            )
        )
        cur.execute(
            """UPDATE bag_maker_tag_staging SET status='applied',applied_by=%s,applied_at=%s,
            audit_snapshot=%s,revision=%s WHERE spu_id=%s""",
            (user, now, audit, uuid4().hex, spu),
        )
    return result
