"""Bag printing and the scoped mini-program production queue."""
import json
from contextlib import nullcontext
from decimal import Decimal
import re
from datetime import datetime, timezone, timedelta
from urllib.parse import parse_qsl, urlsplit

from src.engine.orderflow import BAG_JOIN, OVERALL_PHASE, PROGRESS_FIELDS, literal_like, progress
from .tea_packing import Conflict, decode, normalize

FIELDS = dict(customer_name=120, customer_phone=40, bag_spec=200, bag_size=80,
              color_name=80, color_hex=7, craft=200, plate_no=80, artwork_url=2048, note=1000)
STEPS = {
    "waiting": {"complete": "done", "start": "printing", "cancel": "canceled"},
    "printing": {"complete": "done", "withdraw": "waiting", "cancel": "canceled"},
    "done": {"withdraw": "waiting"},
    "canceled": {"withdraw": "waiting"},
}


def validate(data):
    result = {}
    for key, limit in FIELDS.items():
        value = data.get(key, "")
        if not isinstance(value, str) or len(value) > limit:
            raise ValueError(f"{key} 格式无效或超过 {limit} 字")
        result[key] = value.strip()
    if not result["customer_name"] or not result["bag_spec"]:
        raise ValueError("请填写客户和提袋规格")
    if not re.fullmatch(r"[1-9][0-9]{0,8}", str(data.get("qty"))):
        raise ValueError("数量必须为正整数，最多九位")
    result["qty"] = int(data["qty"])
    if data.get("urgent", 0) not in (0, 1):
        raise ValueError("加急标识无效")
    result["urgent"] = int(data.get("urgent", 0))
    if result["color_hex"] and not re.fullmatch("#[a-fA-F0-9]{6}", result["color_hex"]):
        raise ValueError("颜色格式无效")
    url = urlsplit(result["artwork_url"])
    if result["artwork_url"] and (url.scheme not in ("http", "https") or not url.hostname):
        raise ValueError("请填写完整的稿件图片网址")
    return result


def public(row):
    events = json.loads(row.pop("events_json"))
    row["revision"] = len(events)
    for key in ("created_at", "updated_at"):
        row[key] = str(row[key])
    return row


def change(db, oid, data, actor, operation):
    now = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S")
    with db.transaction() as cur:
        events = []
        if oid is not None:
            cur.execute("SELECT * FROM bag_print_workorders WHERE id=%s FOR UPDATE", (oid,))
            old = cur.fetchone()
            if not old:
                raise ValueError("工单不存在")
            events = json.loads(old["events_json"])
            if data.get("revision") != len(events):
                raise Conflict("工单已更新，请刷新")
            if operation == "delete":
                cur.execute("DELETE FROM bag_print_workorders WHERE id=%s", (oid,))
                return {"id": oid}
        action = operation
        if operation == "advance":
            action = str(data.get("action"))
            target = STEPS[old["status"]].get(action)
            if not target:
                raise Conflict("当前状态不能执行此操作")
            values = {"status": target}
        else:
            if oid is not None and old["status"] in ("done", "canceled"):
                raise Conflict("请先撤回再编辑")
            values = validate({**(old if oid is not None else {}), **data})
        oid = _persist(cur, oid, values, events, action, actor, now)
        cur.execute("SELECT * FROM bag_print_workorders WHERE id=%s", (oid,))
        return public(cur.fetchone())


def _persist(cur, oid, values, events, action, actor, now):
    events.append(dict(action=action, actor=actor, at=now))
    values.update(updated_at=now, events_json=json.dumps(events))
    if oid is None:
        values.update(created_by=actor, created_at=now)
        cur.execute(f"INSERT INTO bag_print_workorders ({','.join(values)}) VALUES ({','.join(['%s']*len(values))})",
                    tuple(values.values()))
        oid = cur.lastrowid
        number = f"TD-{now[:10].replace('-', '')}-{oid:02d}"
        cur.execute("UPDATE bag_print_workorders SET order_no=%s WHERE id=%s", (number, oid))
    else:
        assignments = ",".join(f"{k}=%s" for k in values)
        cur.execute(f"UPDATE bag_print_workorders SET {assignments} WHERE id=%s", (*values.values(), oid))
    return oid


def _first_artwork(raw):
    try:
        images = json.loads(raw or "[]") if isinstance(raw, (str, bytes)) else raw
        if isinstance(images, list) and images and isinstance(images[0], str):
            image = images[0].strip()
            url = urlsplit(image)
            signed = {"sig", "signature", "until", "expires", "x-oss-signature", "x-amz-signature"}
            if any(k.lower() in signed for k, _ in parse_qsl(url.query, keep_blank_values=True)):
                return ""
            if len(image) <= 2048 and url.scheme in ("http", "https") and url.hostname:
                return image
    except ValueError:
        pass
    return ""


def sync_from_workflow_order(db, order_id, actor, *, cursor=None, backfill=False, bag_artwork_url=None):
    """Lock the source before its bag, joining the UV transaction when supplied."""
    actor = actor or 0  # system task or no native operator
    with nullcontext(cursor) if cursor is not None else db.transaction() as cur:
        cur.execute("""SELECT customer_name_snapshot, customer_phone_snapshot, goods_name_snapshot,
                       color_snapshot, quantity, order_image_urls, remark, is_screen_print,
                       deleted_at, status, is_delivered FROM workflow_order WHERE id=%s FOR UPDATE""", (order_id,))
        source = cur.fetchone()
        if not source:
            return
        active = (int(source["is_screen_print"] or 0) == 1 and source["deleted_at"] is None
                  and source["status"] not in ("canceled", "deleted"))
        if backfill and (not active or source["status"] == "completed" or source["is_delivered"] != 0):
            return
        cur.execute("SELECT * FROM bag_print_workorders WHERE source_workflow_order_id=%s FOR UPDATE", (order_id,))
        old = cur.fetchone()
        if old and backfill:
            return
        events = json.loads(old["events_json"]) if old else []
        if not active:
            if not old or old["status"] != "waiting":
                return
            values = {"status": "canceled"}
            action = "source_cancel"
        else:
            quantity = Decimal(str(source["quantity"] or 0))
            if not 1 <= quantity <= 999999999 or quantity != int(quantity):
                raise ValueError("丝印工单数量必须为正整数，最多九位")
            # Subsequent UV edits must not overwrite a dedicated bag image with the box cover.
            dedicated = any(event.get("action") == "source_bag_artwork" for event in events)
            artwork = old["artwork_url"] if dedicated else _first_artwork(source["order_image_urls"])
            if bag_artwork_url:
                artwork = _first_artwork([bag_artwork_url])
                if not artwork:
                    raise ValueError("请提供永久提袋专图")
            values = validate(dict(
                customer_name=(source["customer_name_snapshot"] or "未指定客户")[:120],
                customer_phone=source["customer_phone_snapshot"] or "",
                bag_spec=source["goods_name_snapshot"] or "未指定规格",
                color_name=source["color_snapshot"] or "",
                qty=int(quantity), artwork_url=artwork,
                note=(source["remark"] or "")[:1000],
                urgent=int((source["remark"] or "").lstrip().startswith(("【加急】", "[加急]"))),
            ))
            action = "source_bag_artwork" if bag_artwork_url else "source_sync"
            if old:
                for key in ("bag_size", "color_hex", "craft", "plate_no"):
                    del values[key]
                if old["status"] == "canceled":
                    values["status"] = "waiting"
                if all(old[k] == v for k, v in values.items()):
                    return
            else:
                values["source_workflow_order_id"] = order_id
        now = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S")
        return _persist(cur, old["id"] if old else None, values, events, action, actor, now)


def list_orders(db, args):
    status = args.get("status", "all")
    if status not in (*STEPS, "all", "active"):
        raise ValueError("未知状态")
    q = args.get("keyword", "").strip()[:100]
    where, params = " WHERE 1=1", []
    if q:
        where += " AND CONCAT_WS(' ',order_no,customer_name,customer_phone,bag_spec,bag_size,color_name,craft,plate_no,note) LIKE %s ESCAPE '='"
        params.append(literal_like(q))
    counts = dict.fromkeys(STEPS, 0)
    counts["urgent"] = 0
    for row in db.query("SELECT status, COUNT(*) n, SUM(urgent) u FROM bag_print_workorders"+where+" GROUP BY status", params):
        counts[row["status"]] = int(row["n"])
        if row["status"] in ("waiting", "printing"):
            counts["urgent"] += int(row["u"])
    counts["all"] = sum(counts[key] for key in STEPS)
    if status == "active":
        where += " AND status IN ('waiting','printing')"
    elif status != "all":
        where += " AND status=%s"
        params.append(status)
    if args.get("urgent") in ("1", "0"):
        where += " AND urgent=%s"
        params.append(int(args["urgent"]))
    offset = (max(1, int(args.get("page", 1))) - 1) * 24
    rows = db.query("SELECT * FROM bag_print_workorders"+where+
                    " ORDER BY (status IN ('waiting','printing')) DESC, urgent DESC,id DESC LIMIT 25 OFFSET %s", [*params, offset])
    return dict(items=[public(row) for row in rows[:24]], counts=counts, more=len(rows)>24)


# Project only authorized lines. Fetch full details for the visible page only.
LINES = {
    "uv": """SELECT 'uv' line,id,created_at,
        CASE WHEN status='completed' OR is_delivered=1 THEN 'done'
             WHEN is_made=1 THEN 'printing' ELSE 'waiting' END phase,
        CASE WHEN SUBSTR(remark,1,4) IN ('【加急】','[加急]') THEN 1 ELSE 0 END urgent
        FROM workflow_order WHERE deleted_at IS NULL AND status NOT IN ('canceled','deleted')""",
    "tea": """SELECT 'tea' line,id,created_at,
        CASE status WHEN 'received' THEN 'waiting' WHEN 'waiting' THEN 'printing' ELSE 'done' END phase,
        CASE WHEN SUBSTR(JSON_UNQUOTE(JSON_EXTRACT(details,'$.note')),1,4) IN ('【加急】','[加急]') THEN 1 ELSE 0 END urgent
        FROM tea_packing_order WHERE status IN ('received','waiting','done')""",
    "bag": """SELECT 'bag' line,id,created_at,
        status phase,urgent
        FROM bag_print_workorders WHERE status<>'canceled'""",
}
DETAIL = {
    "uv": """SELECT id,workflow_no,customer_name_snapshot customer_name,
        goods_name_snapshot bag_spec,color_snapshot color_name,quantity qty,remark note,
        created_at,is_screen_print,order_image_urls FROM workflow_order""",
    "tea": "SELECT id,order_no,status,revision,details FROM tea_packing_order",
    "bag": "SELECT * FROM bag_print_workorders",
}


MERGED_UV = f"""SELECT 'uv' line,wo.id,wo.created_at,({OVERALL_PHASE}) phase,
    CASE WHEN SUBSTR(wo.remark,1,4) IN ('【加急】','[加急]') OR bp.urgent=1 THEN 1 ELSE 0 END urgent
    FROM workflow_order wo {BAG_JOIN}
    WHERE wo.deleted_at IS NULL AND wo.status NOT IN ('canceled','deleted')"""
MERGED_DETAIL = f"""SELECT wo.id,wo.workflow_no,wo.customer_name_snapshot customer_name,
    wo.goods_name_snapshot bag_spec,wo.color_snapshot color_name,wo.quantity qty,wo.remark note,
    wo.created_at,wo.is_screen_print,wo.order_image_urls,{PROGRESS_FIELDS},
    JSON_LENGTH(bp.events_json) bag_revision FROM workflow_order wo {BAG_JOIN}"""


def summary(db, scopes, args):
    line = args.get("line", "all")
    phase = args.get("overall_status") or args.get("phase", "active")
    conditions = {"active": "phase<>'done'", "waiting": "phase='waiting'",
                  "printing": "phase='printing'", "partial": "phase='partial'", "done": "phase='done'",
                  "urgent": "urgent=1 AND phase<>'done'", "all": "1=1"}
    if phase not in conditions or line not in (*scopes, "all"):
        raise ValueError("产线或状态无效")
    keyword = args.get("keyword", "").strip()[:100]
    fields = {
        "uv": "id,workflow_no,customer_name_snapshot,goods_name_snapshot,color_snapshot,remark",
        "tea": "id,order_no,search_text",
        "bag": "id,order_no,customer_name,bag_spec,bag_size,color_name,craft,plate_no",
    }

    merged = line == "all" and {"uv", "bag"}.issubset(scopes)

    def source_for(keys, combine=False):
        sql, params = [], []
        for key in keys:
            query = LINES[key]
            groups = [fields[key]]
            if combine and key == "uv":
                query = MERGED_UV
                # UV and bag tables can have different collations. Compare each
                # independently to avoid a mixed-collation CONCAT_WS (MariaDB 1267).
                groups = [",".join("wo." + field for field in fields["uv"].split(",")),
                          ",".join("bp." + field for field in fields["bag"].split(","))]
            elif combine and key == "bag":
                query += " AND source_workflow_order_id IS NULL"
            if keyword:
                matches = [f"CONCAT_WS(' ',{group}) LIKE %s ESCAPE '='" for group in groups]
                params.extend([literal_like(keyword)] * len(groups))
                # Tea search_text stores normalized names, unlike the raw order number.
                if key == "tea":
                    normalized = normalize(keyword)
                    if normalized and normalized != keyword:
                        matches.append("search_text LIKE %s ESCAPE '='")
                        params.append(literal_like(normalized))
                query += " AND (" + " OR ".join(matches) + ")"
            sql.append(query)
        return " UNION ALL ".join(sql), params

    union, count_params = source_for(scopes)
    counts = db.query(f"""SELECT line,
                       SUM(CASE WHEN phase<>'done' THEN 1 ELSE 0 END) pending,
                       SUM(CASE WHEN phase<>'done' THEN urgent ELSE 0 END) urgent,
                       SUM(CASE WHEN {conditions[phase]} THEN 1 ELSE 0 END) matched
                       FROM ({union}) jobs GROUP BY line""", count_params)
    visible = [line] if line != "all" else scopes
    source, params = source_for(visible, merged)
    if merged:
        total = db.query(f"SELECT COUNT(*) total FROM ({source}) jobs WHERE {conditions[phase]}", params)[0]["total"]
    else:
        total = sum(int(r["matched"]) for r in counts if r["line"] in visible)
    offset = (max(1, int(args.get("page", 1))) - 1) * 20
    rows = db.query(f"""SELECT line,id,phase,urgent FROM ({source}) jobs WHERE {conditions[phase]}
                     ORDER BY urgent DESC,created_at DESC,line,id DESC LIMIT 21 OFFSET %s""", (*params, offset))
    items = {}
    for key in scopes:
        ids = [row["id"] for row in rows[:20] if row["line"] == key]
        if not ids:
            continue
        detail = MERGED_DETAIL + " WHERE wo.id" if merged and key == "uv" else DETAIL[key] + " WHERE id"
        for row in db.query(detail+" IN ("+",".join(["%s"]*len(ids))+")", ids):
            if key == "tea":
                d = decode(row)
                def material(kind):
                    item = d.get(kind) or {}
                    return (item.get("sku") or {}).get("name") or item.get("note") or ("自带" if item else "无")
                row = dict(bag_name=material("bag"), box_name=material("box"), id=d["id"], order_no=d["order_no"], revision=d["revision"],
                           customer_name=d["customer"]["name"], bag_spec=d["tea"],
                           qty=f"{d['total']}{d['total_unit']}", note=d["note"], craft=f"{d['grams']}g/泡")
            elif key == "uv":
                if merged:
                    row.update(progress(row, admin=True))
                    for column in ("uv_status", "uv_updated", "uv_phase", "bag_id", "bag_status", "bag_updated", "bag_revision"):
                        row.pop(column)
                images = json.loads(row.pop("order_image_urls") or "[]")
                row["artwork_url"] = images[0] if images else ""
                # Keep short business numbers, otherwise follow the original UV list.
                number = str(row.pop("workflow_no") or "").strip()
                if not re.fullmatch(r"\d{1,12}|(?=.*[A-Za-z_-])[A-Za-z0-9][A-Za-z0-9_-]{0,22}", number):
                    number = str(row["id"]) if re.fullmatch(r"\d{1,12}", str(row["id"])) else ""
                row["order_no"] = number
                qty = str(row["qty"])
                row["qty"] = qty.rstrip("0").rstrip(".") if "." in qty else qty
                row["created_at"] = str(row["created_at"])
            else:
                row = public(row)
                row["standalone"] = row.get("source_workflow_order_id") is None
            items[key, row["id"]] = row
    return dict(counts=[dict(line=r["line"], pending=int(r["pending"]), urgent=int(r["urgent"])) for r in counts if r["pending"]],
                total=total,
                items=[{**items[r["line"], r["id"]], **r} for r in rows[:20] if (r["line"], r["id"]) in items],
                more=len(rows)>20)


def _reminder_state(row, as_of):
    """Replay production actions in append order, including same-second withdrawals."""
    state, completed_at = "waiting", None
    later_change = False
    for event in json.loads(row["events_json"]):
        action = event["action"]
        if action == "source_sync":
            # A sync only reopens canceled jobs. Editing a done job keeps it done.
            if state != "canceled":
                continue
            action = "withdraw"
        if action == "source_cancel":
            action = "cancel"
        target = STEPS[state].get(action)
        if not target:
            continue
        if event["at"] > as_of:
            later_change = True
            break
        state = target
        completed_at = event["at"] if state == "done" else None
    if not later_change:
        state = row["status"]
    return state, completed_at


def reminder_summary(db, *, slot, cycle_start, as_of):
    # _persist updates updated_at on every event. Older closed orders cannot
    # contribute, but recently changed ones may still be pending at as_of.
    rows = db.query("""
        SELECT b.id, b.customer_name, b.bag_spec, b.qty, b.color_name,
               b.status, b.events_json, w.color_snapshot
        FROM bag_print_workorders b
        LEFT JOIN workflow_order w ON w.id = b.source_workflow_order_id
        WHERE b.created_at <= %s
          AND (b.status IN ('waiting', 'printing') OR b.updated_at > %s)
        ORDER BY b.created_at, b.id
    """, (as_of, cycle_start))
    items = []
    unmade_total = cycle_made = 0
    for row in rows:
        state, completed_at = _reminder_state(row, as_of)
        if state == "done" and completed_at and cycle_start < completed_at <= as_of:
            cycle_made += 1
        if state not in ("waiting", "printing"):
            continue
        unmade_total += 1
        if len(items) < 15:
            items.append(dict(
                id=int(row["id"]), customer_name=row["customer_name"],
                goods_name=row["bag_spec"], quantity=str(row["qty"]),
                color=(row["color_name"] or "").strip() or (row["color_snapshot"] or "").strip(),
            ))
    return dict(slot=slot, cycle_start=cycle_start, as_of=as_of,
                unmade_total=unmade_total, cycle_made=cycle_made, unmade_items=items)
