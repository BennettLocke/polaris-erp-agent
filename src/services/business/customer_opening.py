"""Customer opening receivables share the ledger and the customer settlement lock."""

import re
from datetime import date
from decimal import Decimal
from uuid import uuid4

from src.engine.native_db import _now

from .base import BusinessService


def _money(value):
    return Decimal(str(value)).quantize(Decimal("0.01"))


def _read(cur, customer_id):
    cur.execute(
        """SELECT l.id,l.entry_type,l.amount,l.balance_delta,l.pay_type,l.note,l.created_at,
                  l.created_by_user_id AS actor_id,COALESCE(u.display_name,u.username) AS actor_name
           FROM customer_balance_ledger l LEFT JOIN auth_user u ON u.id=l.created_by_user_id
           WHERE l.customer_id=%s AND l.entry_type IN ('opening_debt','opening_receipt')
           ORDER BY l.id""",
        (customer_id,),
    )
    amount = paid = Decimal("0.00")
    history = []
    day = None
    for row in cur.fetchall():
        receipt = row["entry_type"] == "opening_receipt"
        delta = -_money(row["balance_delta"])
        before = amount - paid if receipt else amount
        if receipt:
            paid -= delta
        else:
            amount = _money(row["amount"])
            # Immutable, human-readable date prefix keeps ledger exports self-contained.
            day, _, row["note"] = row["note"].removeprefix("基准日 ").partition(" · ")
        history.append(
            {
                "id": row["id"],
                "action": "receipt" if receipt else "set",
                "date": day,
                "before": before,
                "after": before + delta,
                "delta": delta,
                "note": row["note"],
                "pay_type": row["pay_type"],
                "actor_id": row["actor_id"],
                "actor_name": row["actor_name"],
                "created_at": str(row["created_at"]),
            }
        )
    return {
        "amount": amount,
        "paid": paid,
        "remaining": amount - paid,
        "date": day,
        "version": history[-1]["id"] if history else 0,
        "history": history[::-1],
    }


class CustomerOpening(BusinessService):
    def account(self, customer_id, user_id, body=None):
        with self.db.transaction() as cur:
            cur.execute(
                "SELECT id FROM party WHERE id=%s AND kind='customer' AND deleted_at IS NULL FOR UPDATE",
                (customer_id,),
            )
            if not cur.fetchone():
                raise ValueError("客户不存在")
            account = _read(cur, customer_id)
            if body is None:
                return account
            if type(body.get("version")) is not int or body["version"] != account["version"]:
                raise ValueError("期初流水已变化，请重新打开核对")
            raw = str(body.get("amount", ""))
            if not re.fullmatch(r"[0-9]{1,10}(?:\.[0-9]{1,2})?", raw):
                raise ValueError("请输入非负金额，整数最多 10 位，最多两位小数")
            amount = _money(raw)
            note = body.get("note", "")
            if not isinstance(note, str) or len(note) > 300:
                raise ValueError("备注最多 300 字")
            now = _now()
            action = body.get("action", "set")
            if action == "receipt":
                kind = "opening_receipt"
                pay = body.get("pay_type")
                if pay not in ("wechat", "cash", "transfer", "alipay"):
                    raise ValueError("请选择实收方式")
                if not 0 < amount <= account["remaining"]:
                    raise ValueError("回款须大于零且不超过期初未收金额")
                delta = applied = amount
            elif action == "set":
                kind, pay = "opening_debt", None
                if amount < account["paid"]:
                    raise ValueError("期初欠款不能低于已核销金额")
                day = body.get("date", account["date"] or now[:10])
                if (
                    not isinstance(day, str)
                    or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", day)
                    or day > now[:10]
                ):
                    raise ValueError("基准日期无效或晚于今天")
                try:
                    date.fromisoformat(day)
                except ValueError:
                    raise ValueError("基准日期无效") from None
                note = f"基准日 {day} · {note.strip()}"
                delta, applied = account["amount"] - amount, Decimal(0)
            else:
                raise ValueError("不支持的期初操作")
            cur.execute(
                """INSERT INTO customer_balance_ledger
                   (ledger_no,customer_id,entry_type,pay_type,amount,applied_amount,balance_delta,
                    note,created_by_user_id,created_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                ("CB" + uuid4().hex, customer_id, kind, pay, amount, applied, delta, note, user_id, now),
            )
            return _read(cur, customer_id)
