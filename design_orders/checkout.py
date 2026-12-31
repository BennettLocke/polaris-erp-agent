"""Version- and owner-scoped archive reads. Shared internal approval receipts for Studio and ERP."""

import json
import re

from . import storage
from .archive import encode, instant, opaque, product_rank, require, sha


def owners(uid):
    # site.verify_admin gets the same auth_user.id from ERP design-verify as Studio.
    return (f"studio:{uid}", f"web:{uid}")


def identity(body, uid):
    key = body.get("request_id")
    require(isinstance(key, str) and re.fullmatch(r"[a-zA-Z0-9._:-]{1,128}", key), "request_id 无效")
    return key, sha(encode([uid, body]).encode())


def references(items):
    require(isinstance(items, list) and 1 <= len(items) <= 100, "请选择 1 至 100 款设计稿")
    for item in items:
        require(
            isinstance(item, dict)
            and set(item) == {"order_id", "version_id"}
            and all(isinstance(v, str) and re.fullmatch("[a-f0-9]{32}", v) for v in item.values()),
            "设计稿或版本编号无效",
        )
    require(len({i["order_id"] for i in items}) == len(items), "请勿重复选择同款")
    return items


def authorized(c, user, oid, *, own_only=False):
    row = c.execute("SELECT * FROM design_order WHERE id=?", (oid,)).fetchone()
    require(row, "设计稿不存在", "NOT_FOUND", 404)
    require(
        (user["role"] == "admin" and not own_only) or row["owner"] in owners(user["id"]),
        "无权操作此设计稿",
        "FORBIDDEN",
        403,
    )
    return row


def current(row, ref, cid):
    require(
        row["status"] == "published" and row["current_version"] == ref["version_id"],
        "设计稿已停用或版本已更新，请刷新",
        "STALE_VERSION",
        409,
    )
    require(row["customer_id"] and row["customer_id"] == cid, "请仅选择同一客户的设计稿", "CUSTOMER_MISMATCH")


def approve(store, user, body, check_customer, *, own_only=True):
    require(user["role"] in ("admin", "designer"), "无核准权限", "FORBIDDEN", 403)
    require(isinstance(body, dict) and set(body) <= {"request_id", "customer_id", "items", "reason"})
    items = references(body.get("items"))
    cid, reason = body.get("customer_id"), body.get("reason", "")
    require(type(cid) is int and 0 < cid < 2**63 and isinstance(reason, str) and len(reason) <= 500)
    key, digest = identity(body, user["id"])
    with store.connection(True) as c:
        orders = [authorized(c, user, ref["order_id"], own_only=own_only) for ref in items]
        prior = c.execute("SELECT * FROM design_internal_approval WHERE request_id=?", (key,)).fetchone()
        if prior:
            require(prior["payload_digest"] == digest, "request_id 已用于其他请求", "REQUEST_CONFLICT", 409)
        else:
            for row, ref in zip(orders, items):
                current(row, ref, cid)
            check_customer(cid)
            aid = opaque()
            c.execute(
                """INSERT INTO design_internal_approval
                       (id,actor_user_id,actor_name,approved_at,reason,request_id,payload_digest)
                       VALUES(?,?,?,?,?,?,?)""",
                (aid, user["id"], user["name"], instant(), reason, key, digest),
            )
            c.executemany(
                "INSERT INTO design_internal_approval_item VALUES(?,?,?)",
                [(aid, ref["order_id"], ref["version_id"]) for ref in items],
            )
            prior = c.execute("SELECT * FROM design_internal_approval WHERE id=?", (aid,)).fetchone()
        return dict(
            approval_id=prior["id"],
            request_id=key,
            customer_id=cid,
            items=items,
            actor_user_id=prior["actor_user_id"],
            actor_name=prior["actor_name"],
            approved_at=prior["approved_at"],
            reason=prior["reason"],
            confirmation_source="internal",
        )


VERSIONS = """SELECT o.id AS order_id,o.number,o.owner,o.customer_id,o.customer,o.publish_group_id,
    v.id AS version_id,v.seq,v.title,v.product_code,v.designer,v.published_at,v.manifest,
    (SELECT r.share_id FROM design_share_confirmation r WHERE r.share_id IN (
      SELECT id FROM design_share WHERE issued_version=v.id
      UNION SELECT share_id FROM design_share_member WHERE version_id=v.id)
      ORDER BY r.confirmed_at,r.share_id LIMIT 1) AS customer_ref,
    (SELECT approval_id FROM design_internal_approval_item WHERE version_id=v.id
      ORDER BY rowid LIMIT 1) AS internal_ref
    FROM design_order o JOIN design_version v ON v.id=o.current_version
    WHERE o.status='published'"""


def faces(manifest):
    if manifest.get("schema") == "studio-v1":
        mapping = manifest["faces"]
    else:
        boards = {**manifest.get("boards", {}), **manifest.get("carryBag", {}).get("boards", {})}
        mapping = {k: b.get("flat") for k, b in boards.items() if not b.get("blank")}
    return {
        k: manifest["resources"][rid]
        for k, rid in mapping.items()
        if rid
        and re.fullmatch(r"front|back|backLeft|backRight|inner\w*|bagFront|bagBack|side\w*|left|right|bottom", k)
        and manifest["resources"][rid].get("mime") == storage.PNG
    }


FACE_NAMES = {
    "front": "正面", "back": "背面", "backLeft": "左背面", "backRight": "右背面",
    "left": "左侧面", "right": "右侧面", "bottom": "底面",
    "bagFront": "提袋正面", "bagBack": "提袋背面",
}


def face_name(key):
    if key.startswith("inner"):
        return "内小盒" + key[5:]
    if key.startswith("side"):
        return "侧面" + key[4:]
    return FACE_NAMES[key]


def describe(c, row):
    item = dict(row)
    item.pop("owner")
    m = json.loads(item.pop("manifest"))
    item["product_rank"] = product_rank(m)
    item["title"] = m.get("alias") or item["title"]
    item["confirmations"] = [k for k in ("customer", "internal") if item[k + "_ref"]]
    specs = faces(m)
    urls = {k: url for k, spec in specs.items() if (url := storage.location(c, spec))}
    item["artwork_urls"] = urls
    item["previews"] = {k: f"/api/my-designs/{row['order_id']}/{row['version_id']}/faces/{k}" for k in specs}
    item["requires_manual_sku"] = m.get("templateId") == "custom:gift-box"
    item["planned_quantity"] = m.get("planned_quantity")
    item["planned_unit"] = m.get("planned_unit")
    item["product_name"] = m.get("productPreview", {}).get("title") or m.get("boxLabel", "")
    item["dimensions"] = m.get("productPreview", {}).get("dimensions")
    item["kind"] = (
        "pouch"
        if (
            m.get("templateId", "").startswith("pouch:")
            or m.get("product_kind") == "pouch"
            or m.get("productPreview", {}).get("packageType") == "pouch"
        )
        else "gift_box"
    )
    names = m.get("productPreview", {}).get("names") or {}
    order = ["front", "back", "backLeft", "backRight", "left", "right", "bottom"]
    inner = sorted(k for k in specs if k not in order and k not in ("bagFront", "bagBack"))
    item["faces"] = []
    for key in order + inner + ["bagFront", "bagBack"]:
        if key not in specs:
            continue
        label = face_name(key)
        if item["kind"] == "gift_box" and key in ("front", "back"):
            label = "礼盒" + label
        item["faces"].append(dict(key=key, name=names.get(key) or label, url=item["previews"][key]))
    item["screen_print"] = bool(
        {"bagFront", "bagBack"} & specs.keys() or m.get("process", {}).get("is_screen_print")
    )
    return item, m
