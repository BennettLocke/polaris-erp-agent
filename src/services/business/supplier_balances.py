"""Append-only supplier movements. Caller holds supplier_account_state row 1."""

from collections import defaultdict
from datetime import date
from decimal import Decimal
import hashlib
import json
import re

from src.engine.native_db import _now


def _cash(value):
    return Decimal(str(value)).quantize(Decimal("0.01"))


def _history(cur):
    cur.execute("SELECT * FROM supplier_balance_entry ORDER BY id")
    entries = list(cur.fetchall())
    for r in entries:
        for k in ("delta", "balance_before", "balance_after"):
            r[k] = _cash(r[k])
        for k in ("created_at", "business_date"):
            r[k] = str(r[k])
    return entries


def _actor(cur, user):
    if not user:
        return None, "系统同步"
    cur.execute("SELECT display_name,username FROM auth_user WHERE id=%s", (user,))
    record = cur.fetchone()
    if not record:
        raise ValueError("登录账号已失效，请重新登录")
    return user, (record["display_name"] or record["username"] or str(user))[:180]


def _add(
    cur,
    supplier,
    event,
    day,
    delta,
    before,
    actor,
    note,
    *,
    item=None,
    reverse=None,
    key=None,
    digest=None,
    method="",
):
    cur.execute(
        """INSERT INTO supplier_balance_entry
      (supplier_id,event_type,business_date,delta,balance_before,balance_after,receipt_item_id,
       reversed_entry_id,request_key,request_hash,method,note,actor_id,actor_name,created_at)
      VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        (
            supplier,
            event,
            day,
            delta,
            before,
            before + delta,
            item,
            reverse,
            key,
            digest,
            method,
            note,
            *actor,
            _now(),
        ),
    )


def reconcile(cur, rows, user=None, changed=()):
    """Apply only the difference from each receipt's last recorded contribution."""
    entries = _history(cur)
    if not entries:
        return entries
    cutoffs = {}
    balance = {}
    recorded = defaultdict(Decimal)
    for entry in entries:
        sid = entry["supplier_id"]
        if entry["event_type"] == "opening":
            cutoffs[sid] = entry["business_date"]
        balance[sid] = entry["balance_after"]
        if entry["receipt_item_id"]:
            recorded[(sid, entry["receipt_item_id"])] += entry["delta"]
    actual = {}
    for r in rows:
        sid = r["supplier_id"]
        if r["state"] == "posted" and sid in cutoffs and str(r["confirmed_at"])[:10] >= cutoffs[sid]:
            actual[(sid, r["id"])] = r
    actor = _actor(cur, user)
    wrote = False
    for sid, item in sorted(set(recorded) | set(actual)):
        line = actual.get((sid, item))
        old = recorded[(sid, item)]
        diff = (_cash(line["amount"]) if line else Decimal(0)) - old
        if not diff:
            continue
        if line:
            note = f"{line['doc_no']} · {line['title']} {line['color']} · {line['quantity']}{line['unit']} × {line['unit_cost']}"
            if line.get("operator"):
                note += f" · 入库：{line['operator']}"
            day = str(line["confirmed_at"])[:10]
        else:
            note = f"入库明细 #{item} 已排除或原单已撤销"
            day = _now()[:10]
        _add(
            cur,
            sid,
            "receipt" if not old else "reprice",
            day,
            diff,
            balance[sid],
            actor if item in changed else (None, "系统同步"),
            note[:512],
            item=item,
        )
        balance[sid] += diff
        wrote = True
    return _history(cur) if wrote else entries


def _hash(data):
    return hashlib.sha256(
        json.dumps(data, ensure_ascii=False, default=str, sort_keys=True).encode()
    ).hexdigest()


def _overview(suppliers, rows, entries, month):
    result = []
    today = _now()[:10]
    for party in suppliers:
        sid = party["id"]
        events = [e for e in entries if e["supplier_id"] == sid]
        start = events[0]["business_date"] if events else None
        daily = defaultdict(lambda: {"amount": Decimal(0), "pending": 0})
        for r in rows:
            day = str(r["confirmed_at"])[:10]
            if r["supplier"] != sid or (start and day < start) or r["state"] == "excluded":
                continue
            if r["state"] == "posted":
                daily[day]["amount"] += _cash(r["amount"])
            else:
                daily[day]["pending"] += 1
        reversed_ids = {e["reversed_entry_id"] for e in events if e["reversed_entry_id"]}
        paid = [e for e in events if e["event_type"] == "payment" and e["id"] not in reversed_ids]
        opening = Decimal("0.00")
        for e in events:
            if e["event_type"] in ("opening", "opening_revision"):
                e["opening_before"] = opening
                opening += e["delta"]
                e["opening_after"] = opening
            e["reversed"] = e["id"] in reversed_ids
        result.append(
            dict(
                id=sid,
                name=party["name"],
                start=start,
                opening=opening if events else None,
                active=party["status"] == "active",
                due=events[-1]["balance_after"] if events else None,
                purchases=sum((d["amount"] for d in daily.values()), Decimal(0)),
                pending=sum(d["pending"] for d in daily.values()),
                paid=-sum((e["delta"] for e in paid), Decimal(0)),
                month_paid=-sum((e["delta"] for e in paid if e["business_date"][:7] == month), Decimal(0)),
                adjustments=sum(
                    (
                        e["delta"]
                        for e in events
                        if e["event_type"] in ("increase", "decrease", "undo_adjustment")
                    ),
                    Decimal(0),
                ),
                days={} if start else dict(daily),
                events=list(reversed(events)),
                token=_hash([sid, party["name"], events[-1]["id"] if events else None, dict(daily)]),
            )
        )
    unknown = sum(1 for r in rows if not r["supplier"] and r["state"] == "pending")
    return dict(accounts=result, today=today, unknown=unknown)


def _record(cur, account, body, user, entries):
    sid = account["id"]
    key = body.get("request_id")
    if not isinstance(key, str) or not re.fullmatch("[A-Za-z0-9_-]{16,64}", key):
        raise ValueError("无效的操作标识")
    digest = _hash([user, body])
    duplicate = next((e for e in entries if e["request_key"] == key), None)
    if duplicate:
        if duplicate["request_hash"] != digest:
            raise ValueError("请求已使用，请刷新后核对")
        return
    if body.get("token") != account["token"]:
        raise ValueError("供货商账目已变化，请刷新核对后再操作")
    event = body.get("event")
    if event not in ("opening", "opening_revision", "payment", "increase", "decrease", "reverse"):
        raise ValueError("不支持的账务操作")
    start = account["start"]
    if (event == "opening") != (start is None):
        raise ValueError("请先设置期初，已建账厂家请使用修订期初")
    opening = event in ("opening", "opening_revision")
    if opening:
        cur.execute("""SELECT id FROM party WHERE id=%s AND kind IN ('supplier','both')
                       AND status='active' AND deleted_at IS NULL FOR UPDATE""", (sid,))
        if not cur.fetchone():
            raise ValueError("请选择启用的供货商")
    note = body.get("note", "")
    if not isinstance(note, str) or len(note) > 300 or (not opening and not note.strip()):
        raise ValueError("请填写凭证或原因，最多 300 字")
    today = _now()[:10]
    day = body.get("date") if event == "payment" else today
    if opening:
        day = body.get("date", start or today)
    if event == "opening_revision" and day != start:
        raise ValueError("修订期初不能改变进货起算日")
    if not isinstance(day, str) or not re.fullmatch(r"20\d\d-\d\d-\d\d", day):
        raise ValueError("请选择有效日期")
    try:
        date.fromisoformat(day)
    except ValueError:
        raise ValueError("日期不正确") from None
    if day > today or (start and day < start):
        raise ValueError("日期不能早于起算日或晚于今天")
    reverse = None
    method = ""
    if event == "reverse":
        reverse = body.get("entry")
        original = next((e for e in account["events"] if e["id"] == reverse), None)
        if (
            type(reverse) is not int
            or not original
            or original["reversed"]
            or original["event_type"] not in ("payment", "increase", "decrease")
        ):
            raise ValueError("此流水不能冲销或已被冲销")
        event = "undo_payment" if original["event_type"] == "payment" else "undo_adjustment"
        delta = -original["delta"]
    else:
        raw = str(body.get("amount", ""))
        if not re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,2})?", raw):
            raise ValueError("请输入有效金额，最多两位小数")
        delta = _cash(raw)
        if not delta and not opening:
            raise ValueError("金额必须大于零")
        if event == "opening_revision":
            delta -= account["opening"]
        if event == "payment":
            method = body.get("method")
            if method not in ("银行转账", "微信", "支付宝", "现金", "其他"):
                raise ValueError("请选择结款方式")
        if event in ("payment", "decrease"):
            delta = -delta
    before = account["due"] or Decimal(0)
    if before + delta < 0 and delta < 0 and body.get("confirm_credit") is not True:
        raise ValueError("本次操作产生预付余额，请核实后确认")
    _add(
        cur,
        sid,
        event,
        day,
        delta,
        before,
        _actor(cur, user),
        note.strip(),
        reverse=reverse,
        key=key,
        digest=digest,
        method=method,
    )


def balances(cur, suppliers, rows, month, user=None, body=None):
    entries = reconcile(cur, rows)
    report = _overview(suppliers, rows, entries, month)
    if body is not None:
        sid = body.get("supplier")
        account = next((a for a in report["accounts"] if a["id"] == sid), None)
        if type(sid) is not int or not account or type(user) is not int or user <= 0:
            raise ValueError("登录账号或供货商无效")
        _record(cur, account, body, user, entries)
        report = _overview(suppliers, rows, reconcile(cur, rows), month)
    return report
