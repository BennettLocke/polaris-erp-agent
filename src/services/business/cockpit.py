"""Read-only operating metrics. Amounts are Decimal until the JSON boundary."""

import os
import sqlite3
from collections import defaultdict
from contextlib import closing
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

from design_orders.checkout import VERSIONS

from .base import BusinessService

VALID = """s.status IN ('confirmed','completed') AND s.deleted_at IS NULL
           AND s.canceled_at IS NULL AND s.receivable_amount >= 0"""
DAY = timedelta(days=1)
SHANGHAI = ZoneInfo("Asia/Shanghai")
PHYSICAL = {"gift_box": "礼盒成品", "bag": "提袋成品", "accessory": "配件", "bubble_bag": "泡袋成品"}
SERVICES = {
    "bag_uv": "提袋 UV",
    "label_print": "标签",
    "shrink_wrap": "烫膜",
    "tea_packing_machine": "机器包茶",
    "tea_packing_manual": "手工包茶",
    "pouch_uv": "泡袋 UV",
    "pouch_hotstamp_small": "泡袋小烫金",
    "pouch_hotstamp_factory": "泡袋厂家烫金",
    "pouch_hotstamp_small_batch": "泡袋小批量烫金",
}


def money(x):
    return Decimal(str(x or 0))


def serialize(x):
    if isinstance(x, Decimal):
        return float(x.quantize(Decimal(".01"), rounding=ROUND_HALF_UP))
    if isinstance(x, dict):
        return {k: serialize(v) for k, v in x.items()}
    if isinstance(x, list):
        return [serialize(v) for v in x]
    return x


def metric():
    return dict(revenue=Decimal(0), profit=None, covered=Decimal(0), orders=0, qty=Decimal(0))


def finish(row):
    row["margin"] = 100 * row["profit"] / row["covered"] if row["covered"] else None
    return row


def classify(row):
    code, service = row["project_code"], row["service_type"]
    if code or service or row["price_source"] == "making" or row["product_type"] == "service":
        return SERVICES.get(code) or service or "其他加工", "service"
    if row["product_type"] in PHYSICAL:
        return PHYSICAL[row["product_type"]], "goods"
    return ("运费" if row["product_type"] == "shipping" else "未识别"), "other"


def sales(rows, start, end):
    total, trend, mix = metric(), defaultdict(metric), defaultdict(metric)
    customers, styles, missing = defaultdict(metric), defaultdict(metric), {}
    missing_orders, seen = set(), set()
    total.update(goods=Decimal(0), service=Decimal(0), direct=Decimal(0), estimate=None)
    monthly = (end - start).days > 62
    for n in range((end - start).days):
        trend[(start + n * DAY).isoformat()[: 7 if monthly else 10]]
    for r in rows:
        order, sku = r["id"], r["sku_id"]
        point = trend[str(r["sales_at"])[: 7 if monthly else 10]]
        customer = customers[r["customer_id"]]
        customer.update(id=r["customer_id"], name=r["customer_name_snapshot"] or "未记名")
        if order not in seen:
            seen.add(order)
            amount = money(r["receivable_amount"])
            for group in (total, point, customer):
                group["orders"] += 1
                group["revenue"] += amount
            if (
                r["pay_status"] == "paid"
                and r["pay_type"] not in ("monthly", "balance")
                and not r["settlement_ledger_id"]
            ):
                total["direct"] += amount
        if sku is None and r["amount"] is None:
            continue
        name, kind = classify(r)
        part = mix[(kind, name)]
        part.update(name=name, kind=kind)
        amount, qty = money(r["amount"]), money(r["quantity"])
        part["revenue"] += amount
        if kind == "service":
            total["service"] += amount
        if kind != "goods":
            continue
        total["goods"] += amount
        style = styles[r["spu_id"]]
        style.update(id=sku, name=r["title"] or r["title_snapshot"])
        style["qty"] += qty
        style["revenue"] += amount
        cost = money(r["cost_price_snapshot"])
        if cost > 0 and qty > 0:
            for group in (total, point, customer, part, style):
                group["covered"] += amount
                group["profit"] = money(group["profit"]) + amount - cost * qty
        else:
            missing_orders.add(order)
            item = missing.setdefault(
                sku,
                dict(
                    id=sku, name=r["title_snapshot"], code=r["sku_no_snapshot"], orders={}, revenue=Decimal(0)
                ),
            )
            item["orders"][r["sales_no"]] = None
            item["revenue"] += amount
            if money(r["cost_price"]) > 0 and qty > 0:
                total["estimate"] = money(total["estimate"]) + amount - qty * money(r["cost_price"])
    total.update(
        coverage=100 * total["covered"] / total["goods"] if total["goods"] else None,
        average=total["revenue"] / total["orders"] if total["orders"] else None,
        difference=total["revenue"] - sum(v["revenue"] for v in mix.values()),
        missingOrders=len(missing_orders),
    )
    return dict(
        kpi=finish(total),
        trend=[dict(day=k, **finish(v)) for k, v in trend.items()],
        mix=[finish(v) for v in mix.values()],
        customers=[finish(v) for v in customers.values()],
        styles=[finish(v) for v in styles.values()],
        missing=[dict(v, orders=list(v["orders"])) for v in missing.values()],
    )


class Cockpit(BusinessService):
    def period(self, start, end, entries):
        bounds = (start.isoformat(), end.isoformat())
        result = sales(
            self.db.query(
                f"""
            SELECT s.id,s.sales_no,s.customer_id,s.customer_name_snapshot,s.sales_at,s.receivable_amount,
              s.pay_status,s.pay_type,s.settlement_ledger_id,i.sku_id,i.sku_no_snapshot,i.title_snapshot,
              i.quantity,i.amount,i.cost_price_snapshot,i.project_code,i.price_source,
              k.cost_price,k.service_type,k.spu_id,p.product_type,p.title
            FROM sales_order s LEFT JOIN sales_order_item i ON i.sales_order_id=s.id
            LEFT JOIN product_sku k ON k.id=i.sku_id LEFT JOIN product_spu p ON p.id=k.spu_id
            WHERE {VALID} AND s.sales_at>=%s AND s.sales_at<%s ORDER BY s.id,i.id""",
                bounds,
            ),
            start,
            end,
        )
        kpi = result["kpi"]
        flows = {
            r["entry_type"]: money(r["amount"])
            for r in self.db.query(
                """
            SELECT entry_type,SUM(CASE WHEN entry_type='adjustment' THEN balance_delta ELSE amount END) amount
            FROM customer_balance_ledger WHERE created_at>=%s AND created_at<%s
            AND entry_type IN ('receipt','recharge','adjustment','settlement','opening_receipt') GROUP BY entry_type""",
                bounds,
            )
        }
        kpi["cash"] = kpi["direct"] + flows.get("settlement", 0) + flows.get("opening_receipt", 0)
        result["flows"] = flows
        purchases = self.db.query(
            """
            SELECT SUM(CASE WHEN r.state='posted' THEN r.amount ELSE 0 END) amount,
                   SUM(CASE WHEN r.state='pending' THEN 1 ELSE 0 END) pending
            FROM supplier_receipt r JOIN stock_document_item i ON i.id=r.item_id
            JOIN stock_document d ON d.id=i.stock_document_id JOIN product_sku k ON k.id=i.sku_id
            JOIN product_spu p ON p.id=k.spu_id
            WHERE p.product_type='gift_box' AND d.direction='in' AND d.status='confirmed'
            AND d.canceled_at IS NULL AND d.doc_type IN ('purchase_in','other_enter') AND i.quantity>0
            AND d.confirmed_at>=%s AND d.confirmed_at<%s""",
            bounds,
        )[0]
        reversed_ids = {e["reversed_entry_id"] for e in entries}
        paid = (
            -sum(
                (
                    money(e["delta"])
                    for e in entries
                    if e["event_type"] == "payment"
                    and e["id"] not in reversed_ids
                    and start.isoformat() <= str(e["business_date"])[:10] < end.isoformat()
                ),
                Decimal(0),
            )
            if entries
            else None
        )
        kpi.update(
            purchases=money(purchases["amount"]),
            pending=int(purchases["pending"] or 0),
            paid=paid,
            net=kpi["cash"] - paid if paid is not None else None,
        )
        return result

    def funnel(self, start, end):
        root = Path(os.getenv("SJAGENT_STUDIO_ARCHIVE") or "")
        if not root.is_absolute():
            return None
        try:
            uri = (root / "archive.sqlite3").as_uri() + "?mode=ro"
            with closing(sqlite3.connect(uri, uri=True, timeout=2)) as con:
                con.row_factory = sqlite3.Row
                rows = con.execute(
                    "SELECT order_id,version_id,customer_ref,internal_ref FROM ("
                    + VERSIONS
                    + ") WHERE date(published_at,'+8 hours')>=? AND date(published_at,'+8 hours')<?",
                    (start.isoformat(), end.isoformat()),
                ).fetchall()
        except sqlite3.Error:
            return None
        confirmed = {(r["order_id"], r["version_id"]) for r in rows if r["customer_ref"] or r["internal_ref"]}
        linked = (
            {
                (r["design_order_id"], r["design_version_id"])
                for r in self.db.query(f"""
            SELECT c.design_order_id,c.design_version_id FROM design_order_claim c
            JOIN sales_order s ON s.id=c.sales_order_id WHERE {VALID}""")
            }
            if confirmed
            else set()
        )
        return [len(rows), len(confirmed), len(confirmed & linked), len(confirmed - linked)]

    def overview(self, first, last):
        today = datetime.now(SHANGHAI).date()
        try:
            start = date.fromisoformat(first or today.replace(day=1).isoformat())
            end = date.fromisoformat(last or today.isoformat()) + DAY
            prior = start - (end - start)
        except (ValueError, OverflowError):
            raise ValueError("日期格式无效") from None
        if not 0 < (end - start).days <= 730:
            raise ValueError("请选择 1 至 730 天")
        entries = self.db.query("""SELECT id,supplier_id,event_type,business_date,delta,balance_after,
                                   reversed_entry_id FROM supplier_balance_entry ORDER BY id""")
        result = self.period(start, end, entries)
        result["previous"] = self.period(prior, start, entries)["kpi"]
        balances = {e["supplier_id"]: money(e["balance_after"]) for e in entries}
        result["due"] = sum(max(v, 0) for v in balances.values()) if entries else None
        accounts = {
            r["customer_id"]: r
            for r in self.db.query(f"""
            SELECT s.customer_id,MAX(s.sales_at) latest,
            SUM(CASE WHEN pay_status IN ('monthly','partial','unpaid') THEN receivable_amount ELSE 0 END) debt
            FROM sales_order s WHERE {VALID} GROUP BY s.customer_id""")
        }
        for opening in self.db.query("""
            SELECT l.customer_id,-SUM(l.balance_delta) AS remaining
            FROM customer_balance_ledger l JOIN party p ON p.id=l.customer_id
            WHERE l.entry_type IN ('opening_debt','opening_receipt') AND p.deleted_at IS NULL
            GROUP BY l.customer_id"""):
            account = accounts.setdefault(opening["customer_id"], {"debt": 0})
            account["debt"] = money(account["debt"]) + money(opening["remaining"])
        result["debt"] = sum(money(r["debt"]) for r in accounts.values())
        for row in result["customers"]:
            account = accounts.get(row["id"], {})
            row.update(debt=money(account.get("debt")), latest=str(account.get("latest", ""))[:10])
            row["sleeping"] = bool(row["latest"] and row["latest"] < (today - 60 * DAY).isoformat())
        result["customers"] = sorted(result["customers"], key=lambda r: -r["revenue"])[:10]
        result["margins"] = sorted(
            [r for r in result["styles"] if r["margin"] is not None], key=lambda r: -r["margin"]
        )[:10]
        result["styles"] = sorted(result["styles"], key=lambda r: -r["qty"])[:10]
        result["stock"] = self.db.query(
            f"""
            SELECT k.id,p.title name,k.sku_no code,b.qty,k.cost_price cost,b.qty*k.cost_price occupied,
                   COALESCE(sold.units,0) units
            FROM (SELECT sku_id,SUM(quantity) qty FROM inventory_balance GROUP BY sku_id) b
            JOIN product_sku k ON k.id=b.sku_id JOIN product_spu p ON p.id=k.spu_id
            LEFT JOIN (SELECT i.sku_id,SUM(i.quantity) units FROM sales_order_item i
              JOIN sales_order s ON s.id=i.sales_order_id WHERE {VALID} AND s.sales_at>=%s AND s.sales_at<%s
              GROUP BY i.sku_id) sold ON sold.sku_id=k.id
            WHERE k.deleted_at IS NULL AND p.deleted_at IS NULL AND k.cost_price>0 AND b.qty>0
              AND COALESCE(sold.units,0)<=b.qty*0.05 ORDER BY occupied DESC,k.id LIMIT 10""",
            ((today - 59 * DAY).isoformat(), (today + DAY).isoformat()),
        )
        result["funnel"] = self.funnel(start, end)
        result["backlog"] = self.db.query("""
            SELECT (SELECT COUNT(*) FROM workflow_order WHERE deleted_at IS NULL
              AND status NOT IN ('completed','canceled','deleted') AND COALESCE(is_delivered,0)<>1) uv,
              (SELECT COUNT(*) FROM bag_print_workorders WHERE status IN ('waiting','printing')) bag,
              (SELECT COUNT(*) FROM tea_packing_order WHERE status IN ('received','waiting')) tea""")[0]
        return serialize(result)
