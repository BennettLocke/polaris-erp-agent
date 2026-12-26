"""Tea packing has no side effects on inventory, sales, or gift-box production."""

import json
import re
import uuid
from decimal import Decimal

from pymysql.err import IntegrityError

from src.core.product_name import normalize_small_box_aliases
from src.engine.native_db import (
    _normalize_asset_category_name,
    _normalize_public_image_url,
    _now,
)


class Conflict(ValueError):
    pass


STEPS = {
    "queue": (("received",), "waiting"),
    "complete": (("waiting",), "done"),
    "reopen": (("done",), "waiting"),
    "unqueue": (("waiting",), "received"),
    "cancel": (("received", "waiting"), "canceled"),
}
CATEGORIES = {
    name + "泡袋": name
    for name in ("肉桂", "水仙", "大红袍", "红茶", "白茶", "绿茶", "铁观音")
}
GENERIC = {
    "",
    "品种",
    "品种茶",
    "通用",
    "公版",
    "空白",
    "宽版",
    "长袋",
    "短袋",
    "其他",
    "默认",
    "无",
    "岩茶",
    "未分类",
    "纯色",
    "长",
    "短",
    "长版",
    "短版",
    "茶叶",
    "泡袋",
}
TEA_NAMES = (
    *CATEGORIES.values(),
    "金骏眉",
    "正山小种",
    "奇兰",
    "奇丹",
    "百瑞香",
    "石乳",
    "梅占",
    "金牡丹",
    "雀舌",
    "水金龟",
    "黄观音",
    "素心兰",
    "黄玫瑰",
    "金观音",
    "佛手",
    "矮脚乌龙",
)
PRODUCT_SQL = """
    SELECT s.id,s.sku_no AS code,p.title AS name,s.color,s.bag_type,p.size_label,
           s.tea_type AS sku_tea,p.tea_type AS product_tea,t.name AS category,
           s.is_listed,COALESCE(NULLIF(s.main_image_url,''),(
             SELECT m.url FROM product_media m WHERE m.spu_id=p.id AND m.sku_id IS NULL
             AND m.media_type='main_image' AND m.is_active=1 ORDER BY m.sort_order,m.id DESC LIMIT 1
           )) AS image
    FROM product_sku s JOIN product_spu p ON p.id=s.spu_id
    LEFT JOIN product_category t ON t.id=COALESCE(NULLIF(s.primary_category_id,0),p.default_category_id)
    WHERE s.deleted_at IS NULL AND p.deleted_at IS NULL AND p.status='active' AND s.status='active'
"""
CUSTOMER_SQL = """
    SELECT id,name,phone FROM party WHERE deleted_at IS NULL AND kind='customer' AND status='active'
"""
ORDER_SQL = """
    SELECT id,order_no,status,revision,details,created_at,updated_at,queued_at,completed_at
    FROM tea_packing_order
"""


def text(value, limit, label):
    if value is None:
        return ""
    if not isinstance(value, str) or len(value.strip()) > limit:
        raise ValueError(f"{label}最多 {limit} 个字")
    return value.strip()


def positive(value, label):
    if not re.fullmatch("[0-9]{1,19}", str(value)) or not 0 < int(value) < 2**63:
        raise ValueError(f"请选择有效的{label}")
    return int(value)


def weight(value, label):
    raw = str(value).strip()
    if not re.fullmatch(r"[0-9]{1,8}(\.[0-9]{1,2})?", raw) or Decimal(raw) <= 0:
        raise ValueError(f"{label}应为正数，最多两位小数")
    return raw


def compatible_tea(specific, general):
    return general in specific or (
        general == "红茶"
        and specific in {"正山小种", "金骏眉", "小种", "赤甘", "妃子笑"}
    )


def tea_suggestion(row):
    category = CATEGORIES.get(_normalize_asset_category_name(row.get("category")), "")
    candidates = []
    for field in ("sku_tea", "product_tea"):
        tea = re.sub(r"泡袋$", "", (row.get(field) or "").strip())
        if tea not in GENERIC and not any(
            compatible_tea(name, tea) for name in candidates
        ):
            candidates.append(tea)
    if category and not any(compatible_tea(name, category) for name in candidates):
        candidates.append(category)
    title = [t for t in TEA_NAMES if t in row["name"]]
    if len(candidates) == 1 and all(compatible_tea(candidates[0], t) for t in title):
        return candidates[0], []
    return "", list(dict.fromkeys(candidates + title))


def product(row, kind):
    tea, hints = tea_suggestion(row) if kind == "bag" else ("", [])
    return {
        "id": row["id"],
        "name": row["name"],
        "code": row["code"] or "",
        "color": row["color"] or "",
        "spec": (row["bag_type"] if kind == "bag" else "") or row["size_label"] or "",
        "image": _normalize_public_image_url(row["image"]),
        "listed": bool(row["is_listed"]),
        "tea": tea,
        "hints": hints,
    }


def base_sql(kind):
    if kind == "customer":
        return CUSTOMER_SQL
    if kind == "bag":
        return PRODUCT_SQL + " AND p.product_type IN ('bag','bubble_bag')"
    if kind == "box":
        return (
            PRODUCT_SQL
            + " AND p.product_type='gift_box' AND p.title NOT IN ('标签','提袋')"
        )
    raise ValueError("未知的材料类型")


def like(value):
    return "%" + value.replace("=", "==").replace("%", "=%").replace("_", "=_") + "%"


def normalize(value):
    return normalize_small_box_aliases(re.sub(r"[【】\s]", "", value))


def lookup(db, params):
    kind = params.get("kind")
    sql = base_sql(kind)
    args = []
    customer = kind == "customer"
    haystack = (
        "CONCAT_WS(' ',name,phone,contact_name)"
        if customer
        else (
            "CONCAT_WS(' ',CONCAT(p.title,COALESCE(s.color,'')),s.sku_no,s.bag_type,p.size_label,s.tea_type,p.tea_type,t.name)"
        )
    )
    for old, new in (
        ("【", ""),
        ("】", ""),
        (" ", ""),
        ("2小盒", "二小盒"),
        ("两小盒", "二小盒"),
        ("3小盒", "三小盒"),
        ("6小盒", "六小盒"),
        ("10小盒", "十小盒"),
    ):
        haystack = f"REPLACE({haystack},'{old}','{new}')"
    for token in text(params.get("q"), 80, "搜索词").split(maxsplit=5):
        sql += f" AND {haystack} LIKE %s ESCAPE '='"
        args.append(like(normalize(token)))
    sql += (
        " ORDER BY id DESC" if customer else " ORDER BY s.is_listed DESC,p.id DESC,s.id"
    )
    page = min(positive(params.get("page", 1), "页码"), 10000)
    with db.transaction() as cur:
        cur.execute(sql + " LIMIT 21 OFFSET %s", (*args, (page - 1) * 20))
        rows = cur.fetchall()
    return {
        "items": rows[:20] if customer else [product(row, kind) for row in rows[:20]],
        "more": len(rows) > 20,
    }


def material(cur, kind, body, old, incoming):
    label = "泡袋" if kind == "bag" else "礼盒"
    if not isinstance(body, dict) or body.get("source") not in ("company", "own"):
        raise ValueError("请选择" + label + "来源")
    own = body["source"] == "own"
    sku = None
    if not own or body.get("sku_id"):
        sid = positive(body.get("sku_id"), label)
        cur.execute(base_sql(kind) + " AND s.id=%s FOR UPDATE", (sid,))
        row = cur.fetchone()
        if not row:
            raise ValueError(f"{label}已停用或不存在，请重新选择")
        sku = product(row, kind)
    note = text(body.get("note"), 200, label + "描述") if own else ""
    photo = ""
    if own:
        if kind in incoming:
            photo = uuid.uuid4().hex
        elif body.get("photo"):
            if body["photo"] != (old or {}).get("photo"):
                raise ValueError("材料照片不属于此工单")
            photo = body["photo"]
        if not note and not photo:
            raise ValueError(f"请填写自带{label}说明或添加照片")
    return {"source": body["source"], "sku": sku, "note": note, "photo": photo}


def details(cur, data, old, incoming):
    customer_id = positive(data.get("customer_id"), "客户")
    cur.execute(CUSTOMER_SQL + " AND id=%s FOR UPDATE", (customer_id,))
    customer = cur.fetchone()
    if not customer:
        raise ValueError("客户已失效，请重新选择")
    bag = material(cur, "bag", data.get("bag"), old.get("bag"), incoming)
    box = None
    if data.get("boxed") is True:
        box = material(cur, "box", data.get("box"), old.get("box"), incoming)
    elif data.get("boxed") is not False:
        raise ValueError("请选择是否入盒")
    tea = text(data.get("tea"), 60, "茶叶品种")
    if not tea:
        raise ValueError("请填写实际茶叶品种")
    source = "manual"
    if data.get("tea_source") == "auto":
        if tea != (bag["sku"] or {}).get("tea"):
            raise ValueError("泡袋品种已变化，请重新选择泡袋或手动填写")
        source = "auto"
    grams = weight(data.get("grams"), "每泡克重")
    total = "" if data.get("total") in ("", None) else weight(data["total"], "茶叶总量")
    unit = data.get("total_unit", "斤")
    if unit not in ("斤", "克"):
        raise ValueError("总量单位须为斤或克")
    total_g = str(Decimal(total) * (500 if unit == "斤" else 1)) if total else ""
    return {
        "customer": customer,
        "bag": bag,
        "box": box,
        "tea": tea,
        "tea_source": source,
        "grams": grams,
        "total": total,
        "total_unit": unit,
        "total_g": total_g,
        "note": text(data.get("note"), 500, "包茶备注"),
    }


def search_text(d):
    terms = [d["customer"]["name"], d["customer"]["phone"] or "", d["tea"], d["note"]]
    for item in (d["bag"], d["box"]):
        if item:
            terms.append(item["note"])
            if item["sku"]:
                sku = item["sku"]
                terms.extend([sku["code"], sku["name"] + sku["color"]])
    return " ".join(normalize(v) for v in terms)


def decode(row):
    return {
        **{
            k: str(v) if k.endswith("_at") and v else v
            for k, v in row.items()
            if k != "details"
        },
        **json.loads(row["details"]),
    }


def fetch(cur, oid, lock=False):
    cur.execute(ORDER_SQL + " WHERE id=%s" + (" FOR UPDATE" if lock else ""), (oid,))
    row = cur.fetchone()
    if not row:
        raise ValueError("工单不存在")
    return decode(row)


def get_order(db, oid):
    with db.transaction() as cur:
        order = fetch(cur, oid)
        cur.execute(
            """SELECT action,revision,operator_name,created_at,reason,snapshot
                       FROM tea_packing_event WHERE order_id=%s ORDER BY revision DESC""",
            (oid,),
        )
        order["events"] = [
            dict(r, created_at=str(r["created_at"]), snapshot=json.loads(r["snapshot"]))
            for r in cur.fetchall()
        ]
        return order


def list_orders(db, params):
    page = min(positive(params.get("page", 1), "页码"), 100000)
    status = params.get("status", "active")
    clauses, args = [], []
    for key in ("bag", "box"):
        value = params.get(key)
        if value:
            if value == "yes" and key == "box":
                clauses.append("box_source<>'none'")
            elif value in ("own", "company") or (key == "box" and value == "none"):
                clauses.append(f"{key}_source=%s")
                args.append(value)
            else:
                raise ValueError("来源筛选无效")
    for word in text(params.get("q"), 80, "搜索词").split(maxsplit=5):
        clauses.append(
            "(order_no LIKE %s ESCAPE '=' OR search_text LIKE %s ESCAPE '=')"
        )
        args.extend([like(word), like(normalize(word))])
    where = " WHERE " + (" AND ".join(clauses) or "1=1")
    states = {
        "active": ("received", "waiting"),
        "all": ("received", "waiting", "done"),
        **{key: (key,) for key in ("received", "waiting", "done", "canceled")},
    }
    if status not in states:
        raise ValueError("状态筛选无效")
    with db.transaction() as cur:
        cur.execute(
            "SELECT status,COUNT(*) AS n FROM tea_packing_order"
            + where
            + " GROUP BY status",
            args,
        )
        counts = {r["status"]: r["n"] for r in cur.fetchall()}
        totals = {
            key: sum(counts.get(s, 0) for s in options)
            for key, options in states.items()
        }
        states_sql = ",".join(["%s"] * len(states[status]))
        cur.execute(
            ORDER_SQL
            + where
            + f""" AND status IN ({states_sql})
            ORDER BY CASE status WHEN 'waiting' THEN 0 WHEN 'received' THEN 1 ELSE 2 END,
            CASE WHEN status='waiting' THEN queued_at END ASC,
            CASE WHEN status='waiting' THEN id END ASC,id DESC LIMIT 30 OFFSET %s""",
            (*args, *states[status], (page - 1) * 30),
        )
        return {
            "items": [decode(row) for row in cur.fetchall()],
            "counts": totals,
            "total": totals[status],
        }


def log(cur, order, action, actor, reason=""):
    cur.execute(
        """INSERT INTO tea_packing_event
        (order_id,revision,action,operator_id,operator_name,created_at,reason,snapshot)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
        (
            order["id"],
            order["revision"],
            action,
            actor["id"],
            actor["name"],
            order["updated_at"],
            reason,
            json.dumps(order, ensure_ascii=False),
        ),
    )


def check_revision(order, data):
    if order["revision"] != data.get("revision"):
        raise Conflict("工单已被其他人修改，请刷新后核对")


def existing(cur, uid, token):
    cur.execute(ORDER_SQL + " WHERE created_by=%s AND request_id=%s", (uid, token))
    row = cur.fetchone()
    return decode(row) if row else None


def save(db, data, actor, incoming):
    oid = positive(data["id"], "工单") if "id" in data else None
    token = data.get("request_id")
    if not oid and (
        not isinstance(token, str) or not re.fullmatch("[a-z0-9-]{16,64}", token)
    ):
        raise ValueError("请重新打开新建工单窗口")
    try:
        with db.transaction() as cur:
            old = {}
            if oid:
                old = fetch(cur, oid, True)
                check_revision(old, data)
                if old["status"] not in ("received", "waiting"):
                    raise ValueError("已完成或取消的工单不可编辑")
            else:
                prior = existing(cur, actor["id"], token)
                if prior:
                    return prior
            d = details(cur, data, old, incoming)
            now = _now()
            common = (
                d["customer"]["id"],
                d["bag"]["source"],
                (d["box"] or {}).get("source", "none"),
                search_text(d),
                json.dumps(d, ensure_ascii=False),
                now,
            )
            if oid:
                cur.execute(
                    """UPDATE tea_packing_order SET customer_id=%s,bag_source=%s,box_source=%s,
                    search_text=%s,details=%s,updated_at=%s,revision=revision+1 WHERE id=%s""",
                    (*common, oid),
                )
            else:
                number = (
                    "BC" + now[:10].replace("-", "") + uuid.uuid4().hex[:10].upper()
                )
                cur.execute(
                    """INSERT INTO tea_packing_order
                    (customer_id,bag_source,box_source,search_text,details,updated_at,order_no,request_id,created_by,created_at,status)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'received')""",
                    (*common, number, token, actor["id"], now),
                )
                oid = cur.lastrowid
            for kind, image in incoming.items():
                item = d.get(kind)
                if not item or not item["photo"]:
                    raise ValueError("照片与所选材料不一致")
                cur.execute(
                    "INSERT INTO tea_packing_photo (photo_id,order_id,image_data) VALUES (%s,%s,%s)",
                    (item["photo"], oid, image),
                )
            result = fetch(cur, oid)
            log(cur, result, "edit" if old else "create", actor)
            return result
    except IntegrityError as error:
        # A concurrent retry may have committed while this request waited on the unique key.
        if "id" not in data and error.args[0] == 1062:
            with db.transaction() as cur:
                prior = existing(cur, actor["id"], token)
                if prior:
                    return prior
        raise


def advance(db, oid, body, actor):
    action = body.get("action")
    if not isinstance(action, str) or action not in STEPS:
        raise ValueError("无效的工单操作")
    allowed, target = STEPS[action]
    reason = text(body.get("reason"), 300, "原因")
    if action in ("cancel", "reopen") and not reason:
        raise ValueError("请填写原因")
    with db.transaction() as cur:
        order = fetch(cur, oid, True)
        check_revision(order, body)
        if order["status"] not in allowed:
            raise Conflict("当前状态不允许执行此操作，请刷新后核对")
        now = _now()
        cur.execute(
            """UPDATE tea_packing_order SET status=%s,revision=revision+1,updated_at=%s,
            queued_at=%s,completed_at=%s,completed_by=%s WHERE id=%s""",
            (
                target,
                now,
                None if action == "unqueue" else now if action == "queue" else order["queued_at"],
                now if target == "done" else None,
                actor["id"] if target == "done" else None,
                oid,
            ),
        )
        result = fetch(cur, oid)
        log(cur, result, action, actor, reason)
        return result
