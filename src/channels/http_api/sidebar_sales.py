"""Public sales projection. Never use sales_detail (its spec can include internal notes)."""

import json
import re
import secrets

from .sidebar_auth import digest, origin


def cover(url):
    if isinstance(url, str) and re.fullmatch(
        r"https://img\.513sjbz\.com/[\w/-]+\.(?:jpg|jpeg|png|webp)", url, re.IGNORECASE | re.ASCII
    ):
        return url + "?x-oss-process=image/resize,m_pad,w_500,h_400/format,jpg"
    return origin() + "/admin/assets/sales-cover.jpg"


def label(value):
    # Historical snapshots sometimes contain a phone or address after the name.
    text = re.split(
        r"[\r\n|]|(?:电话|手机|联系人|收货|地址)[:： ]?|(?<!\d)1[3-9](?:[ -]?\d){9}", value or ""
    )[0]
    return text.strip()


VALID = "s.status IN ('confirmed','completed') AND s.deleted_at IS NULL AND s.canceled_at IS NULL"


def listing(db, owner, keyword, page):
    args = []
    where = VALID
    if owner is not None:
        where += " AND s.created_by_user_id=%s"
        args.append(owner)
    if keyword:
        where += """ AND (s.customer_name_snapshot LIKE %s OR s.sales_no LIKE %s OR EXISTS
          (SELECT 1 FROM sales_order_item t WHERE t.sales_order_id=s.id AND t.title_snapshot LIKE %s))"""
        args.extend(["%" + keyword + "%"] * 3)
    return db.query(
        f"""SELECT s.id,s.customer_name_snapshot,s.sales_at,s.receivable_amount,
          i.title_snapshot,p.main_image_url,
          (SELECT COUNT(*) FROM sales_order_item t WHERE t.sales_order_id=s.id) AS line_count
        FROM sales_order s JOIN sales_order_item i ON i.sales_order_id=s.id
          AND i.line_no=(SELECT MIN(t.line_no) FROM sales_order_item t WHERE t.sales_order_id=s.id)
        LEFT JOIN product_sku p ON p.id=i.sku_id
        WHERE {where} ORDER BY s.sales_at DESC,s.id DESC LIMIT 21 OFFSET %s""",
        [*args, (page - 1) * 20],
    )


def snapshot(db, order_id, owner=None):
    where = " AND s.created_by_user_id=%s" if owner is not None else ""
    rows = db.query(
        f"""SELECT s.customer_name_snapshot,s.customer_id,s.sales_at,s.receivable_amount,s.status,
            i.sku_id,i.unit_id,i.title_snapshot,i.color_snapshot,i.quantity,i.unit_price,i.amount,p.main_image_url,
            (SELECT MAX(l.id) FROM sales_order_price_log l WHERE l.sales_order_id=s.id) AS revision
        FROM sales_order s JOIN sales_order_item i ON i.sales_order_id=s.id
        LEFT JOIN product_sku p ON p.id=i.sku_id
        WHERE s.id=%s AND {VALID}{where} ORDER BY i.line_no""",
        [order_id, owner] if owner is not None else [order_id],
    )
    if not rows:
        return None
    first = rows[0]
    data = {
        "customer": label(first["customer_name_snapshot"])[:24],
        "date": str(first["sales_at"])[:10],
        "total": str(first["receivable_amount"]),
        "status": "已完成" if first["status"] == "completed" else "已确认",
        "items": [
            {
                "title": label(r["title_snapshot"]),
                "spec": label(r["color_snapshot"]),
                "quantity": str(r["quantity"]),
                "price": str(r["unit_price"]),
                "subtotal": str(r["amount"]),
            }
            for r in rows
        ],
    }
    version = digest(
        json.dumps(
            [{k: v for k, v in r.items() if k != "main_image_url"} for r in rows], sort_keys=True, default=str
        )
    )
    return data, version, cover(first["main_image_url"])


def issue(db, order_id, owner, issuer):
    current = snapshot(db, order_id, owner)
    if not current:
        return None
    _, version, image = current
    token, number = secrets.token_urlsafe(32), secrets.token_hex(8).upper()
    db.execute(
        """INSERT INTO sales_order_share (public_no,sales_order_id,token_digest,content_hash,issued_by)
                  VALUES (%s,%s,%s,%s,%s)""",
        (number, order_id, digest(token), version, issuer),
    )
    return {"token": token, "shareId": number, "coverUrl": image}


def resolve(db, token):
    rows = db.query(
        """SELECT public_no,sales_order_id,content_hash,revoked_at,invalidated_at
                       FROM sales_order_share WHERE token_digest=%s""",
        (digest(token),),
    )
    if not rows:
        return None, "分享无效"
    share = rows[0]
    if share["revoked_at"]:
        return None, "分享已撤销"
    if not share["invalidated_at"]:
        current = snapshot(db, share["sales_order_id"])
        if current and current[1] == share["content_hash"]:
            return dict(current[0], number=share["public_no"]), ""
        db.execute(
            "UPDATE sales_order_share SET invalidated_at=NOW() WHERE public_no=%s", (share["public_no"],)
        )
    return None, "订单或价格已变更，请联系销售人员重新发送"
