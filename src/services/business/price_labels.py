"""Separate price-label queue. No order, stock, or purchase writes."""
import base64
import hashlib
import hmac
import json
import secrets
import time
import uuid
from datetime import datetime
from decimal import Decimal

from . import label_layout as layout


def dump(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def one(cur, sql, args=()):
    cur.execute(sql, args)
    return cur.fetchone()


def station(cur, lock=False):
    row = one(cur, "SELECT * FROM price_label_station WHERE id=1" + (" FOR UPDATE" if lock else ""))
    if not row:
        raise ValueError("请先安装价签数据库迁移")
    return row


def info(row):
    return dict(templates=json.loads(row["templates_json"]) if row["templates_json"] else [layout.DEFAULT],
                revision=row["revision"], paired=bool(row["token_hash"]), device=row["device"] or "",
                online=row["heartbeat"] >= int(time.time()) - 45)


def preferred_terminal(cur, uid):
    saved = one(cur, "SELECT terminal_id FROM price_label_preference WHERE user_id=%s", (uid,))
    if not saved:
        # First visit after upgrading: use the operator's last successful label, not another user's.
        saved = one(cur, """SELECT COALESCE(d.terminal_id,1) AS terminal_id
                    FROM price_label_batch b JOIN price_label_line l ON l.batch_id=b.id
                    LEFT JOIN print_dispatch d ON d.label_line=l.id
                    WHERE b.operator_id=%s AND l.state='sent' ORDER BY l.id DESC LIMIT 1""", (uid,))
    return saved["terminal_id"] if saved else None


def remember_terminal(db, uid, tid):
    from .print_terminals import destination
    if type(tid) is not int:
        raise ValueError("请选择价签打印终端")
    with db.transaction() as cur:
        if tid == 1:
            if not station(cur, True)["device"]:
                raise ValueError("原打印中心未设置标签机")
        else:
            destination(cur, "label", tid)
        cur.execute("REPLACE INTO price_label_preference(user_id,terminal_id,updated_at) VALUES (%s,%s,%s)",
                    (uid,tid,now()))
    return {"label_id":tid}


def configure(db, user_id, body):
    with db.transaction() as cur:
        row = station(cur, True)
        if body.get("revision") != row["revision"]:
            raise ValueError("模板或配对已变更，请刷新")
        if body.get("pair") is True:
            if one(cur, "SELECT id FROM price_label_line WHERE state IN ('pending','sending') LIMIT 1"):
                raise ValueError("仍有价签在排队或投递，请先核对任务")
            secret = secrets.token_urlsafe(32)
            cur.execute("""UPDATE price_label_station SET token_hash=%s,device=NULL,heartbeat=0,
                        revision=revision+1,updated_at=%s,updated_by=%s WHERE id=1""",
                        (digest(secret), now(), user_id))
            return dict(**info(station(cur)), token=secret)
        templates = body.get("templates")
        if not isinstance(templates, list) or not 1 <= len(templates) <= 20:
            raise ValueError("请保留 1 至 20 个模板")
        templates = [layout.validate(t) for t in templates]
        if len({t["name"] for t in templates}) != len(templates):
            raise ValueError("模板名不能重复")
        cur.execute("""UPDATE price_label_station SET templates_json=%s,revision=revision+1,
                    updated_at=%s,updated_by=%s WHERE id=1""", (dump(templates), now(), user_id))
        return info(station(cur))


def compact(value):
    text = format(value, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def catalog(cur, ids=None, lock=False):
    sql = """SELECT s.id,s.spu_id,p.title,p.size_label,s.sku_no,s.color,s.retail_price,
       p.length_mm,p.width_mm,p.height_mm,p.case_pack_qty,
       s.is_listed,u.name AS unit,c.name AS category
       FROM product_sku s JOIN product_spu p ON s.spu_id=p.id
       LEFT JOIN product_unit u ON u.id=s.unit_id
       LEFT JOIN product_category c ON c.id=COALESCE(s.primary_category_id,p.default_category_id)
       WHERE s.deleted_at IS NULL AND p.deleted_at IS NULL AND p.status='active'
       AND s.status='active' AND p.product_type NOT IN ('shipping','service')"""
    # A single-SKU preview must see the same palette as the batch, including siblings.
    if ids is not None:
        sql += " AND s.spu_id IN (SELECT spu_id FROM product_sku WHERE id IN (" + ",".join(["%s"] * len(ids)) + "))"
    cur.execute(sql + " ORDER BY p.id,s.id" + (" FOR UPDATE" if lock else ""), tuple(ids or ()))
    palettes = {}
    items = []
    selected = set(ids) if ids is not None else None
    for r in cur.fetchall():
        colors = palettes.setdefault(r["spu_id"], [])
        color = (r["color"] or "").strip()
        if color == "默认颜色":
            color = ""
        if color and color not in colors:
            colors.append(color)
        if selected is not None and r["id"] not in selected:
            continue
        dims = [r[k] for k in ("length_mm", "width_mm", "height_mm")]
        size = ""
        if all(d and d > 0 for d in dims):
            size = " × ".join(compact(Decimal(str(d)) / 10) for d in dims) + " cm"
        pack = r["case_pack_qty"]
        items.append(dict(id=r["id"], spu=r["spu_id"], title=r["title"], spec=r["size_label"] or "",
                          code=r["sku_no"] or "", color=color, colors=colors, size=size,
                          pack=compact(Decimal(str(pack))) if pack and pack > 0 else "",
                          price=format(r["retail_price"] or 0, ".2f"), unit=r["unit"] or "",
                          listed=bool(r["is_listed"]), category=r["category"] or "未分类"))
    return items


def png(data):
    return base64.b64encode(data).decode("ascii")


def preview(db, body):
    with db.transaction() as cur:
        if type(body.get("original")) is int:
            row = one(cur, "SELECT image,sku_json FROM price_label_line WHERE id=%s", (body["original"],))
            if not row:
                raise ValueError("原价签不存在")
            return {"image": png(row["image"]), "item": json.loads(row["sku_json"])}
        items = catalog(cur, [body["sku"]]) if type(body.get("sku")) is int else []
    if not items:
        raise ValueError("商品已失效，请重新选择")
    return {"image": png(layout.render(body.get("template"), items[0])), "item": items[0]}


def check_lines(body):
    rows = body.get("items")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 500:
        raise ValueError("每批最多打印 500 张，请分批")
    counts = {}
    for line in rows:
        if not isinstance(line, dict) or not isinstance(line.get("sku"), dict):
            raise ValueError("请选择有效商品")
        sid, count = line["sku"].get("id"), line.get("count")
        if type(sid) is not int or sid in counts or type(count) is not int or not 1 <= count <= 99:
            raise ValueError("同一规格不能重复添加，每色限 1 至 99 张")
        counts[sid] = count
    total = sum(counts.values())
    if total > 500 or (total > 100 and body.get("large") is not True):
        raise ValueError("超过 100 张需再次确认，单批最多 500 张")
    if body.get("test") and total != 1:
        raise ValueError("试打只能选一张")
    return counts


def check_snapshot(cur, body, counts, lock=False):
    from .print_terminals import destination
    data = info(station(cur, lock))
    target = destination(cur, "label", body.get("terminal_id"), lock)
    device = target["label"] if target else data["device"]
    if not device or device != body.get("device") or (not target and not data["online"]):
        raise ValueError("标签打印机未绑定、已离线或已变更，请检查打印中心")
    template = body.get("template")
    if data["revision"] != body.get("revision") or (not body.get("original") and template not in data["templates"]):
        raise ValueError("模板已变更，请刷新后重新确认")
    found = {s["id"]: s for s in catalog(cur, list(counts), lock)}
    for item in body["items"]:
        s = item["sku"]
        if s["id"] not in found or found[s["id"]] != (body.get("current") if body.get("original") else s):
            raise ValueError("商品资料或价格有变化，请重新核对：" + str(s.get("title", ""))[:80])
        if not s["unit"] or float(s["price"]) <= 0:
            raise ValueError(f'{s["title"]} {s["color"]} 缺少售价或单位')
    return found, target


def submit(db, uid, name, body):
    try:
        batch = str(uuid.UUID(str(body.get("key"))))
    except ValueError:
        raise ValueError("缺少打印请求编号") from None
    counts = check_lines(body)
    fingerprint = digest(dump(body))

    def exists(cur, lock=False):
        row = one(cur, "SELECT operator_id,request_hash FROM price_label_batch WHERE id=%s" +
                  (" FOR UPDATE" if lock else ""), (batch,))
        if row and (row["operator_id"] != uid or row["request_hash"] != fingerprint):
            raise ValueError("请求编号已使用，请核对打印记录")
        return bool(row)

    source = body.get("source")
    if body.get("original") and not source:
        raise ValueError("缺少原始记录")
    reason = str(body.get("reason") or "").strip()[:120]
    with db.transaction() as cur:
        if exists(cur):
            return {"id": batch}
        if source is not None:
            old = one(cur, """SELECT l.sku_id,l.state,l.sku_json,l.image,b.template_json
                       FROM price_label_line l JOIN price_label_batch b ON b.id=l.batch_id WHERE l.id=%s""", (source,))
            if not old or old["state"] in ("pending", "sending") or list(counts) != [old["sku_id"]] or not reason:
                raise ValueError("请选择已结束的规格并填写补打原因")
            if body.get("original") and (json.loads(old["sku_json"]) != body["items"][0]["sku"] or
                                          json.loads(old["template_json"]) != body.get("template")):
                raise ValueError("原价签资料不符")
        found, original_target = check_snapshot(cur, body, counts)
    # Render before locking, then compare catalog & template again under the locks.
    if body.get("original"):
        images = {old["sku_id"]: old["image"]}
        found = {old["sku_id"]: json.loads(old["sku_json"])}
    else:
        images = {sid: layout.render(body["template"], found[sid]) for sid in counts}
    with db.transaction() as cur:
        station(cur, True)
        if exists(cur, True):
            return {"id": batch}
        _, target = check_snapshot(cur, body, counts, True)
        if (target or {}).get("id") != (original_target or {}).get("id"):
            raise ValueError("默认终端已更换，请重新确认")
        purpose = "reprint" if source else "test" if body.get("test") else "batch"
        cur.execute("""INSERT INTO price_label_batch
            (id,operator_id,operator_name,created_at,device,template_json,purpose,request_hash,source_line,reason)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            (batch, uid, name, now(), body["device"], dump(body["template"]), purpose, fingerprint, source, reason))
        for sid, count in counts.items():
            cur.execute("""INSERT INTO price_label_line(batch_id,sku_id,sku_json,copies,image)
                        VALUES (%s,%s,%s,%s,%s)""", (batch, sid, dump(found[sid]), count, images[sid]))
            if target:
                from .print_terminals import enqueue
                enqueue(cur, target, "label", uid, label_line=cur.lastrowid)
    return {"id": batch}


def expire(cur):
    from .print_terminals import expire as expire_dispatch
    expire_dispatch(cur)
    cur.execute("""UPDATE price_label_line SET state='unknown',message='回报超时，请核对实物和打印队列'
                   WHERE state='sending' AND claimed_at<%s""", (int(time.time()) - 180,))


def history(db, batch=None):
    with db.transaction() as cur:
        expire(cur)
        cur.execute("""SELECT id,operator_name,created_at,device,template_json,purpose,source_line,reason,cancelled_by
                    FROM price_label_batch """ + ("WHERE id=%s " if batch else "") +
                    "ORDER BY created_at DESC,id DESC LIMIT 50", (batch,) if batch else ())
        batches = cur.fetchall()
        for row in batches:
            row["created_at"] = str(row["created_at"])
            row["template"] = json.loads(row.pop("template_json"))
            route = one(cur, """SELECT d.terminal_name FROM print_dispatch d JOIN price_label_line l
                         ON l.id=d.label_line WHERE l.batch_id=%s LIMIT 1""", (row["id"],))
            if route:
                row["device"] = route["terminal_name"] + " · " + row["device"]
            cur.execute("""SELECT id,sku_json,copies,state,message FROM price_label_line
                           WHERE batch_id=%s ORDER BY id""", (row["id"],))
            row["lines"] = cur.fetchall()
            for line in row["lines"]:
                line["sku"] = json.loads(line.pop("sku_json"))
        return batches


def cancel(db, batch, uid, admin):
    with db.transaction() as cur:
        station(cur, True)
        record = one(cur, "SELECT operator_id FROM price_label_batch WHERE id=%s FOR UPDATE", (batch,))
        if not record or not (admin or record["operator_id"] == uid):
            raise ValueError("只能取消本人未发送的任务")
        cur.execute("""UPDATE print_dispatch SET state='cancelled',finished_at=%s,message=%s
                     WHERE state='pending' AND label_line IN (SELECT id FROM price_label_line WHERE batch_id=%s)""",
                    (now(),"由用户 "+str(uid)+" 取消",batch))
        cur.execute("""UPDATE price_label_line SET state='cancelled',finished_at=%s
                     WHERE batch_id=%s AND state='pending'""", (now(), batch))
        if cur.rowcount:
            cur.execute("UPDATE price_label_batch SET cancelled_by=%s,cancelled_at=%s WHERE id=%s",
                        (uid, now(), batch))
    return {"id": batch}


def agent(db, secret, body):
    with db.transaction() as cur:
        row = station(cur, True)
        if not secret or not row["token_hash"] or not hmac.compare_digest(digest(secret), row["token_hash"]):
            raise PermissionError("打印中心未配对")
        if "claim" in body:
            status = body.get("state")
            if status not in ("sent", "failed", "unknown"):
                raise ValueError("回报状态无效")
            line = one(cur, """SELECT state FROM price_label_line WHERE id=%s AND claim_id=%s
                       AND NOT EXISTS (SELECT 1 FROM print_dispatch d WHERE d.label_line=price_label_line.id) FOR UPDATE""",
                       (body.get("id"), body.get("claim")))
            if not line:
                raise ValueError("打印回执不匹配")
            if line["state"] in ("sending", "unknown"):
                cur.execute("""UPDATE price_label_line SET state=%s,message=%s,finished_at=%s
                            WHERE id=%s""", (status, str(body.get("message", ""))[:250], now(), body["id"]))
            return {"accepted": True}

        device = str(body.get("device") or "").strip()[:180]
        cur.execute("UPDATE price_label_station SET heartbeat=%s,device=%s WHERE id=1",
                    (int(time.time()), device))
        expire(cur)
        if not device or not body.get("ready"):
            return {}
        task = one(cur, """SELECT l.id,l.image,l.copies,b.template_json FROM price_label_line l
                        JOIN price_label_batch b ON b.id=l.batch_id
                        WHERE l.state='pending' AND b.device=%s
                        AND NOT EXISTS (SELECT 1 FROM print_dispatch d WHERE d.label_line=l.id)
                        ORDER BY l.id LIMIT 1 FOR UPDATE""", (device,))
        if not task:
            return {}
        claim = str(uuid.uuid4())
        cur.execute("""UPDATE price_label_line SET state='sending',claim_id=%s,claimed_at=%s
                    WHERE id=%s""", (claim, int(time.time()), task["id"]))
        t = json.loads(task["template_json"])
        return dict(id=task["id"], copies=task["copies"], image=png(task["image"]),
                    width=t["width"], height=t["height"], claim=claim, device=device)

