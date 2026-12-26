"""Bag printing and the scoped mini-program production queue."""
import json
import re
from datetime import datetime, timezone, timedelta
from urllib.parse import urlsplit

from .tea_packing import Conflict, like, decode

FIELDS = dict(customer_name=120, customer_phone=40, bag_spec=200, bag_size=80,
              color_name=80, color_hex=7, craft=200, plate_no=80, artwork_url=2048, note=1000)
STEPS = {
    "waiting": {"start": "printing", "cancel": "canceled"},
    "printing": {"complete": "done", "withdraw": "waiting", "cancel": "canceled"},
    "done": {"withdraw": "printing"},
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
        cur.execute("SELECT * FROM bag_print_workorders WHERE id=%s", (oid,))
        return public(cur.fetchone())


def list_orders(db, args):
    status = args.get("status", "all")
    if status not in (*STEPS, "all", "active"):
        raise ValueError("未知状态")
    q = args.get("keyword", "").strip()[:100]
    where, params = " WHERE 1=1", []
    if q:
        where += " AND CONCAT_WS(' ',order_no,customer_name,customer_phone,bag_spec,bag_size,color_name,craft,plate_no,note) LIKE %s ESCAPE '='"
        params.append(like(q))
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
    "bag": """SELECT 'bag' line,id,created_at,status phase,urgent
        FROM bag_print_workorders WHERE status<>'canceled'""",
}
DETAIL = {
    "uv": """SELECT id,workflow_no order_no,customer_name_snapshot customer_name,
        goods_name_snapshot bag_spec,color_snapshot color_name,quantity qty,remark note,
        order_image_urls FROM workflow_order""",
    "tea": "SELECT id,order_no,status,revision,details FROM tea_packing_order",
    "bag": "SELECT * FROM bag_print_workorders",
}


def summary(db, scopes, args):
    line = args.get("line", "all")
    phase = args.get("phase", "active")
    conditions = {"active": "phase<>'done'", "waiting": "phase='waiting'",
                  "printing": "phase='printing'", "done": "phase='done'",
                  "urgent": "urgent=1 AND phase<>'done'", "all": "1=1"}
    if phase not in conditions or line not in (*scopes, "all"):
        raise ValueError("产线或状态无效")
    union = " UNION ALL ".join(LINES[key] for key in scopes)
    counts = db.query(f"""SELECT line,COUNT(*) pending,SUM(urgent) urgent FROM ({union}) jobs
                       WHERE phase<>'done' GROUP BY line""")
    source = union if line == "all" else LINES[line]
    offset = (max(1, int(args.get("page", 1))) - 1) * 20
    rows = db.query(f"""SELECT line,id,phase,urgent FROM ({source}) jobs WHERE {conditions[phase]}
                     ORDER BY urgent DESC,created_at DESC,line,id DESC LIMIT 21 OFFSET %s""", (offset,))
    items = {}
    for key in scopes:
        ids = [row["id"] for row in rows[:20] if row["line"] == key]
        if not ids:
            continue
        for row in db.query(DETAIL[key]+" WHERE id IN ("+",".join(["%s"]*len(ids))+")", ids):
            if key == "tea":
                d = decode(row)
                row = dict(id=d["id"], order_no=d["order_no"], revision=d["revision"],
                           customer_name=d["customer"]["name"], bag_spec=d["tea"],
                           qty=f"{d['total']}{d['total_unit']}", note=d["note"], craft=f"{d['grams']}g/泡")
            elif key == "uv":
                images = json.loads(row.pop("order_image_urls") or "[]")
                row["artwork_url"] = images[0] if images else ""
                row["qty"] = str(row["qty"])
            else:
                row = public(row)
            items[key, row["id"]] = row
    return dict(counts=[dict(line=r["line"], pending=int(r["pending"]), urgent=int(r["urgent"])) for r in counts],
                items=[{**items[r["line"], r["id"]], **r} for r in rows[:20] if (r["line"], r["id"]) in items],
                more=len(rows)>20)
