"""Terminal routing. Only paired terminals can claim jobs, never the legacy sales agent."""
import hashlib
import json
import secrets
import time
import uuid
from .price_labels import one, now, png, station


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def clock():
    return int(time.time())


def preferences(cur, lock=False):
    return one(cur, "SELECT * FROM print_preferences WHERE id=1" + (" FOR UPDATE" if lock else ""))


def destination(cur, kind, selected=None, lock=True):
    if kind not in ("sales", "label"):
        raise ValueError("请选择打印类型")
    if selected is None:
        selected = preferences(cur, lock)[kind + "_id"]
    if type(selected) is not int or selected <= 0:
        raise ValueError("请选择有效打印终端")
    if selected == 1:
        return None
    row = one(cur, "SELECT * FROM print_terminal WHERE id=%s AND revoked=0" +
              (" FOR UPDATE" if lock else ""), (selected,))
    if not row or not row["token_hash"] or not row[kind]:
        raise ValueError("终端未配对、已解绑或未启用对应打印机，请重新选择")
    return row


def enqueue(cur, target, kind, uid, *, sales_job=None, label_line=None):
    cur.execute("""INSERT INTO print_dispatch
                (terminal_id,terminal_name,kind,device,operator_id,sales_job,label_line,created_at)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
                (target["id"], target["name"], kind, target[kind], uid or 0, sales_job, label_line, now()))
    return cur.lastrowid


def legacy_seen(db):
    # Throttled, best effort. Status reporting must never block the original agent.
    if clock() < getattr(legacy_seen, "next_at", 0):
        return
    legacy_seen.next_at = clock() + 20
    try:
        db.execute("UPDATE print_terminal SET heartbeat=%s WHERE id=1", (clock(),))
    except Exception:
        pass


def expire(cur):
    cutoff = clock() - 180
    cur.execute("""SELECT id,sales_job,label_line FROM print_dispatch WHERE state='sending'
                AND claimed_at<%s FOR UPDATE""", (cutoff,))
    for item in cur.fetchall():
        finish(cur, item, "unknown", "回执超时，请核对实际出纸")


def listing(cur, history=False):
    prefs = preferences(cur)
    legacy = station(cur)
    cur.execute("""SELECT id,name,machine,sales,label,heartbeat,expires,token_hash IS NOT NULL AS paired
                FROM print_terminal WHERE revoked=0 ORDER BY id""")
    rows = cur.fetchall()
    for row in rows:
        old = row["id"] == 1
        if old:
            row.update(paired=True, sales="原销售单打印机", label=legacy["device"] or "")
        row["online"] = row["heartbeat"] >= clock()-55
        row["label_online"] = legacy["heartbeat"] >= clock()-45 if old else row["online"]
        row["expired"] = not row["paired"] and row["expires"] < clock()
    result = dict(sales_id=prefs["sales_id"], label_id=prefs["label_id"], revision=prefs["revision"], items=rows)
    if history:
        expire(cur)
        cur.execute("""SELECT d.id,d.terminal_id,d.terminal_name,d.kind,d.device,d.operator_id,d.state,d.message,
                    d.created_at,d.sales_job,d.label_line,u.display_name AS operator_name,d.claim_id
                    FROM print_dispatch d LEFT JOIN auth_user u ON d.operator_id=u.id
                    ORDER BY CASE WHEN d.state IN ('pending','sending') THEN 0 ELSE 1 END,d.id DESC LIMIT 80""")
        # One row per claimed Windows document. Price-label history still has all SKU lines.
        result["jobs"] = []
        shown = set()
        for job in cur.fetchall():
            claim = job.pop("claim_id")
            if claim and job["label_line"]:
                if claim in shown:
                    continue
                shown.add(claim)
            job["created_at"] = str(job["created_at"])
            result["jobs"].append(job)
    return result


def manage(db, uid, body):
    action = body.get("action")
    with db.transaction() as cur:
        if action in ("list", "settings"):
            return listing(cur, action == "settings")
        prefs = preferences(cur, True)
        if action == "defaults":
            if prefs["revision"] != body.get("revision"):
                raise ValueError("默认终端已变更，请刷新")
            for kind in ("sales", "label"):
                if not body.get(kind):
                    raise ValueError("请选择默认终端")
                destination(cur, kind, body[kind])
            cur.execute("""UPDATE print_preferences SET sales_id=%s,label_id=%s,revision=revision+1,
                        updated_by=%s,updated_at=%s WHERE id=1""", (body["sales"],body["label"],uid,now()))
            return {}
        name = str(body.get("name") or "").strip()
        if action in ("create", "rename"):
            if not 1 <= len(name) <= 60:
                raise ValueError("终端名称限 1 至 60 字")
            cur.execute("UPDATE print_terminal SET revoked=1,code_hash=NULL WHERE token_hash IS NULL AND id<>1 AND expires<=%s AND revoked=0",(clock(),))
            if one(cur,"SELECT id FROM print_terminal WHERE revoked=0 AND name=%s AND id<>%s",
                   (name,body.get("id") if action=="rename" else 0)):
                raise ValueError("该名称已使用")
        if action == "create":
            code = secrets.token_hex(8).upper()
            cur.execute("""INSERT INTO print_terminal(name,code_hash,expires,updated_by,updated_at)
                        VALUES (%s,%s,%s,%s,%s)""", (name,digest(code),clock()+600,uid,now()))
            return dict(id=cur.lastrowid,code=code)
        tid = body.get("id")
        if type(tid) is not int or tid <= 0:
            raise ValueError("请选择终端")
        item = one(cur, "SELECT * FROM print_terminal WHERE id=%s AND revoked=0 FOR UPDATE", (tid,))
        if not item:
            raise ValueError("终端已移除")
        if action == "rename":
            cur.execute("UPDATE print_terminal SET name=%s,updated_by=%s,updated_at=%s WHERE id=%s",
                        (name,uid,now(),tid))
        elif action == "revoke" and tid != 1:
            if tid in (prefs["sales_id"],prefs["label_id"]):
                raise ValueError("请先更换默认终端")
            if one(cur,"SELECT id FROM print_dispatch WHERE terminal_id=%s AND state IN ('pending','sending') LIMIT 1 FOR UPDATE",(tid,)):
                raise ValueError("仍有排队或投递中的任务，请先处理")
            cur.execute("""UPDATE print_terminal SET revoked=1,token_hash=NULL,code_hash=NULL,
                        updated_by=%s,updated_at=%s WHERE id=%s""",(uid,now(),tid))
        elif action == "test" and tid != 1:
            kind = body.get("kind")
            target = destination(cur, kind, tid)
            if target["heartbeat"] < clock()-55:
                raise ValueError("终端离线，无法试打")
            return dict(id=enqueue(cur, target, kind, uid))
        elif action == "cancel" and tid != 1:
            task = one(cur,"SELECT * FROM print_dispatch WHERE id=%s AND terminal_id=%s FOR UPDATE",
                       (body.get("job"),tid))
            if not task or task["state"] != "pending":
                raise ValueError("只能取消未发送的任务")
            finish(cur,task,"cancelled","由用户 "+str(uid)+" 取消")
        else:
            raise ValueError("不支持此操作")
    return {}


def pair(db, body):
    code = str(body.get("code") or "").replace("-", "").strip().upper()
    machine = str(body.get("machine") or "").strip()[:128]
    with db.transaction() as cur:
        row = one(cur,"SELECT * FROM print_terminal WHERE code_hash=%s AND revoked=0 FOR UPDATE",(digest(code),))
        if not machine or not row or row["expires"] <= clock() or row["token_hash"]:
            raise PermissionError("配对码无效、已使用或已过期")
        token = secrets.token_urlsafe(32)
        cur.execute("""UPDATE print_terminal SET machine=%s,code_hash=NULL,token_hash=%s,
                    expires=0,heartbeat=%s WHERE id=%s""",(machine,digest(token),clock(),row["id"]))
        return dict(id=row["id"],name=row["name"],token=token)


def finish(cur, task, state, message):
    cur.execute("UPDATE print_dispatch SET state=%s,message=%s,finished_at=%s WHERE id=%s",
                (state,message,now(),task["id"]))
    if task["label_line"]:
        cur.execute("UPDATE price_label_line SET state=%s,message=%s,finished_at=%s WHERE id=%s",
                    (state,message,now(),task["label_line"]))
    if task["sales_job"]:
        job = one(cur,"SELECT document_id FROM print_job WHERE id=%s AND document_type='terminal_sales' FOR UPDATE",
                  (task["sales_job"],))
        if not job:
            raise ValueError("销售打印任务不存在")
        status = {"sent":"printed","cancelled":"failed"}.get(state,state)
        cur.execute("UPDATE print_job SET status=%s,printed_at=%s,updated_at=%s WHERE id=%s",
                    (status,now() if status=="printed" else None,now(),task["sales_job"]))
        # Don't regress the status of a later reprint.
        cur.execute("""UPDATE sales_order SET print_status=%s, updated_at=%s WHERE id=%s AND NOT EXISTS
                    (SELECT 1 FROM print_job WHERE document_id=%s AND document_type IN ('sales_order','terminal_sales')
                    AND id>%s)""",(status,now(),job["document_id"],job["document_id"],task["sales_job"]))


def claim_label_pack(cur, task, data, line):
    """Use the frozen SKU snapshot, never the live catalog, to decide package membership."""
    spu = json.loads(line["sku_json"]).get("spu")
    if not spu:
        return False
    cur.execute("""SELECT d.id,l.id AS line_id,l.sku_json FROM price_label_line l
                JOIN print_dispatch d ON d.label_line=l.id
                WHERE l.batch_id=%s AND d.terminal_id=%s AND d.device=%s AND d.kind='label'
                AND d.state='pending' AND l.state='pending' ORDER BY d.id FOR UPDATE""",
                (line["batch_id"], task["terminal_id"], task["device"]))
    members = [r for r in cur.fetchall() if json.loads(r["sku_json"]).get("spu")==spu]
    if len(members)<2:
        return False
    if members[0]["id"] != task["id"]:
        raise ValueError("价签顺序变更，请重新领取")
    marks = ",".join(["%s"]*len(members))
    lines = tuple(row["line_id"] for row in members)
    ids = tuple(row["id"] for row in members)
    cur.execute(f"SELECT id,image,copies FROM price_label_line WHERE id IN ({marks}) ORDER BY id", lines)
    pages = {r["id"]:dict(image=png(r["image"]),copies=r["copies"]) for r in cur.fetchall()}
    data.update(pages=[pages[k] for k in lines], copies=sum(p["copies"] for p in pages.values()))
    values = (data["claim"],clock())
    for table,keys in (("print_dispatch",ids),("price_label_line",lines)):
        cur.execute(f"""UPDATE {table} SET state='sending',claim_id=%s,claimed_at=%s
                    WHERE id IN ({marks}) AND state='pending'""", values+keys)
        if cur.rowcount!=len(keys):
            raise ValueError("价签任务已变更")
    return True


def poll(db, token, body):
    if not token:
        raise PermissionError("请先配对")
    with db.transaction() as cur:
        target = one(cur,"SELECT * FROM print_terminal WHERE token_hash=%s AND revoked=0 FOR UPDATE",
                     (digest(token),))
        if not target or target["id"] == 1:
            raise PermissionError("终端已解绑，请重新配对")
        tid = target["id"]
        if "claim" in body:
            task = one(cur,"SELECT * FROM print_dispatch WHERE id=%s AND terminal_id=%s AND claim_id=%s FOR UPDATE",
                       (body.get("id"),tid,body["claim"]))
            if not task or body.get("state") not in ("sent","failed","unknown"):
                raise ValueError("打印回执不匹配")
            members = [task]
            if task["label_line"]:
                cur.execute("""SELECT * FROM print_dispatch WHERE terminal_id=%s AND claim_id=%s
                            AND kind='label' AND label_line IS NOT NULL ORDER BY id FOR UPDATE""",(tid,body["claim"]))
                members = cur.fetchall()
            for member in members:
                if member["state"] in ("sending","unknown"):
                    finish(cur,member,body["state"],str(body.get("message") or "")[:240])
            return {"accepted":True}
        sales, label = [str(body.get(k) or "").strip()[:180] for k in ("sales","label")]
        cur.execute("UPDATE print_terminal SET sales=%s,label=%s,heartbeat=%s WHERE id=%s",
                    (sales,label,clock(),tid))
        result = dict(name=target["name"])
        if not (sales or label):
            return result
        task = one(cur,"""SELECT * FROM print_dispatch WHERE terminal_id=%s AND state='pending'
                   AND ((kind='sales' AND device=%s) OR (kind='label' AND device=%s))
                   ORDER BY id LIMIT 1 FOR UPDATE""", (tid,sales,label))
        if not task:
            return result
        claim = str(uuid.uuid4())
        data = dict(id=task["id"],kind=task["kind"],device=task["device"],claim=claim,copies=1)
        if task["label_line"]:
            line = one(cur,"""SELECT l.state,l.batch_id,l.sku_json,l.image,l.copies,b.template_json FROM price_label_line l
                       JOIN price_label_batch b ON b.id=l.batch_id WHERE l.id=%s FOR UPDATE""",(task["label_line"],))
            if not line or line["state"]!="pending":
                raise ValueError("价签状态异常")
            template = json.loads(line["template_json"])
            data.update(width=template["width"],height=template["height"])
            if body.get("label_protocol")==2 and claim_label_pack(cur,task,data,line):
                return dict(result,task=data)
            data.update(image=png(line["image"]),copies=line["copies"])
            cur.execute("UPDATE price_label_line SET state='sending',claim_id=%s,claimed_at=%s WHERE id=%s",
                        (claim,clock(),task["label_line"]))
        elif task["sales_job"]:
            sale = one(cur,"""SELECT j.document_id,j.copies,s.status FROM print_job j
                       JOIN sales_order s ON s.id=j.document_id WHERE j.id=%s AND j.document_type='terminal_sales'
                       AND j.status='pending' FOR UPDATE""",(task["sales_job"],))
            if not sale or sale["status"] in ("deleted","canceled"):
                finish(cur,task,"failed","销售单失效")
                return result
            data.update(sale=sale["document_id"],copies=sale["copies"])
        else:
            data.update(calibration=True)
        cur.execute("UPDATE print_dispatch SET state='sending',claim_id=%s,claimed_at=%s WHERE id=%s",
                    (claim,clock(),task["id"]))
        result.update(task=data)
        return result
