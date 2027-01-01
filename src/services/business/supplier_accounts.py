"""Supplier accounts are derived from confirmed receipts, never from stock deltas."""

from collections import defaultdict
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
import hashlib
import json
import re

from src.engine.native_db import _now
from . import supplier_balances


def _rows(cur, sql, args=()):
    cur.execute(sql, args)
    return list(cur.fetchall())


def _json(obj):
    return json.dumps(obj, default=str, ensure_ascii=False, sort_keys=True)


def _log(cur, user, kind, key, old, new):
    cur.execute(
        """INSERT INTO supplier_account_log
        (entity,target,before_data,after_data,operator_id,created_at) VALUES (%s,%s,%s,%s,%s,%s)""",
        (kind, str(key), _json(old), _json(new), user, _now()),
    )


def _series(spu, kind, title, series):
    if kind == "gift_box":
        match = re.match(r"^\s*【([^】]+)】", title or "")
        name = (match[1] if match else series or "").strip()
        if name:
            return "gift:" + name, name
    return f"spu:{spu}", title


def _price(value):
    if not re.fullmatch(r"\d{1,8}(?:\.\d{1,4})?", str(value)) or Decimal(str(value)) <= 0:
        raise ValueError("进货单价须大于 0，整数最多 8 位，最多 4 位小数")
    return Decimal(str(value))


def _amount(qty, cost):
    return (Decimal(str(qty)) * Decimal(str(cost))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _month_range(month):
    if not isinstance(month, str) or not re.fullmatch(r"20\d{2}-(?:0[1-9]|1[0-2])", month):
        raise ValueError("请选择对账月份")
    start = datetime.strptime(month, "%Y-%m")
    end = datetime(start.year + (start.month == 12), start.month % 12 + 1, 1)
    return start.strftime("%Y-%m-%d"), end.strftime("%Y-%m-%d")


def _catalog(cur, overrides=None):
    suppliers = _rows(
        cur,
        """SELECT id,name,status FROM party
        WHERE kind IN ('supplier','both') AND deleted_at IS NULL ORDER BY name,id""",
    )
    known = {r["id"] for r in suppliers}
    bindings = {r["series_key"]: r["supplier_id"] for r in _rows(cur, "SELECT * FROM supplier_series")}
    defaults = defaultdict(set)
    products = {}
    for r in _rows(
        cur,
        """SELECT p.id AS spu,p.title,p.product_type,p.series,p.default_supplier_id,
            p.case_pack_qty AS pack,s.id AS sku,s.color,s.unit_id,u.name AS unit,s.retail_price,s.cost_price
        FROM product_spu p JOIN product_sku s ON s.spu_id=p.id AND s.deleted_at IS NULL
        LEFT JOIN product_unit u ON u.id=s.unit_id
        WHERE p.deleted_at IS NULL AND p.product_type NOT IN ('shipping','service')
        ORDER BY p.id,s.id""",
    ):
        key, name = _series(r["spu"], r["product_type"], r["title"], r["series"])
        default = (overrides or {}).get(r["spu"], r["default_supplier_id"])
        if default:
            defaults[key].add(default)
        k = (r["spu"], r["unit_id"])
        product = products.setdefault(
            k,
            dict(
                spu=r["spu"],
                title=r["title"],
                series=name,
                key=key,
                unit_id=r["unit_id"],
                unit=r["unit"],
                pack=r["pack"],
                skus=[],
            ),
        )
        product["skus"].append(
            dict(sku=r["sku"], color=r["color"], retail=r["retail_price"], cost=r["cost_price"])
        )
    for product in products.values():
        key = product["key"]
        ids = defaults[key]
        supplier = bindings.get(key) or (next(iter(ids)) if len(ids) == 1 else None)
        product["supplier"] = supplier if supplier in known else None
        product["conflict"] = not bindings.get(key) and len(ids) > 1
    return suppliers, products


# A receipt is counted once per line, across warehouses. Stocktakes, transfers and
# reversal ledgers are not receipt documents. Cancelled receipts drop out on read.
_LINES = """SELECT d.id AS document_id,i.id,i.sku_id,i.unit_id,i.quantity,i.unit_cost AS source_cost,
    i.title_snapshot AS title,i.sku_no_snapshot AS sku_no,s.spu_id,s.color AS current_color,
    d.doc_no,d.doc_type,d.confirmed_at,d.related_party_id,d.note,d.warehouse_id,
    u.name AS unit,w.name AS warehouse,COALESCE(a.display_name,a.username) AS operator,
    r.item_id,r.supplier_id,r.unit_cost,r.amount,r.color,r.case_pack,r.state,r.historical,r.revision
    FROM stock_document d JOIN stock_document_item i ON i.stock_document_id=d.id
    LEFT JOIN product_sku s ON s.id=i.sku_id
    LEFT JOIN product_unit u ON u.id=i.unit_id LEFT JOIN warehouse w ON w.id=d.warehouse_id
    LEFT JOIN auth_user a ON a.id=d.created_by_user_id
    LEFT JOIN supplier_receipt r ON r.item_id=i.id
    WHERE d.direction='in' AND d.status='confirmed' AND d.canceled_at IS NULL
    AND d.confirmed_at IS NOT NULL AND i.quantity>0 AND d.doc_type IN ('purchase_in','other_enter')"""


def _suggest(row, products):
    p = products.get((row["spu_id"], row["unit_id"]), {})
    sku = next((s for s in p.get("skus", []) if s["sku"] == row["sku_id"]), {})
    source = row["source_cost"]
    # A recorded purchase cost is evidence, not a price rule. Never borrow a sibling SKU's cost.
    if source and source > 0:
        return p, source, "receipt"
    cost = sku.get("cost")
    if cost and cost > 0:
        return p, cost, "cost"
    return p, None, None


def _posting(row, products, active):
    product, cost, origin = _suggest(row, products)
    supplier = product.get("supplier")
    # The historical flag records provenance only. Use the same checks on every sync.
    if supplier not in active or row["related_party_id"] not in (None, 0, supplier):
        supplier = None
    if row["doc_type"] == "other_enter" and not re.fullmatch(r"IN\d{17}(?:-[0-9a-f]{12})?", row["doc_no"]):
        supplier = None
    ready = bool(supplier and cost)
    amount = _amount(row["quantity"], cost) if ready else None
    return product, cost, origin, supplier, ready, amount


def _sync(cur, boundary, suppliers, products):
    active = {p["id"] for p in suppliers if p["status"] == "active"}
    pending = _rows(cur, _LINES + " AND (r.item_id IS NULL OR r.state='pending') ORDER BY i.id")
    values = []
    posted = 0
    for row in pending:
        product, cost, origin, supplier, ready, amount = _posting(row, products, active)
        if row["item_id"] is not None:
            if not ready:
                continue
            cur.execute(
                """UPDATE supplier_receipt SET supplier_id=%s,unit_cost=%s,amount=%s,state='posted',
                revision=revision+1,updated_at=%s WHERE item_id=%s AND state='pending' AND revision=%s""",
                (supplier, cost, amount, _now(), row["id"], row["revision"]),
            )
            if cur.rowcount != 1:
                raise ValueError("明细已被修改，请刷新")
            _log(
                cur, 0, "receipt", row["id"],
                {k: row[k] for k in ("state", "supplier_id", "unit_cost", "amount")},
                dict(state="posted", supplier_id=supplier, unit_cost=cost, amount=amount,
                     action="auto_post", source=origin),
            )
            posted += 1
            continue
        values.append(
            (
                row["id"],
                supplier if ready else None,
                cost if ready else None,
                amount,
                row["current_color"] or "",
                product.get("pack"),
                "posted" if ready else "pending",
                int(row["id"] <= boundary),
                _now(),
            )
        )
    if values:
        cur.executemany(
            """INSERT INTO supplier_receipt
            (item_id,supplier_id,unit_cost,amount,color,case_pack,state,historical,updated_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            values,
        )
    return len(values) + posted


def _begin(cur):
    # Serialize snapshot creation with price changes, not with stock entry.
    cur.execute("SELECT historical_through,revision FROM supplier_account_state WHERE id=1 FOR UPDATE")
    state = cur.fetchone()
    suppliers, products = _catalog(cur)
    n = _sync(cur, state["historical_through"], suppliers, products)
    token = hashlib.sha256(
        _json([state["revision"], suppliers, list(products.values())]).encode()
    ).hexdigest()
    return suppliers, products, token, n


def sync(db):
    with db.transaction() as cur:
        _, products, _, n = _begin(cur)
        supplier_balances.reconcile(cur, _all_receipts(cur, products))
        return n


def _lines(cur, month, products):
    lines = _rows(
        cur,
        _LINES + " AND d.confirmed_at>=%s AND d.confirmed_at<%s AND r.item_id IS NOT NULL "
        "ORDER BY d.confirmed_at DESC,d.id DESC,i.line_no",
        _month_range(month),
    )
    return _decorate(lines, products)


def _decorate(lines, products):
    for r in lines:
        p, cost, origin = _suggest(r, products)
        r["title"] = r["title"] or p.get("title") or r["sku_no"] or f"SKU #{r['sku_id']}"
        r["unit"] = r["unit"] or f"单位 #{r['unit_id']}"
        r["suggested_supplier"] = p.get("supplier")
        r["supplier"] = p.get("supplier") if r["state"] == "pending" else r["supplier_id"] or p.get("supplier")
        suggested = cost if r["state"] == "pending" and r["supplier"] == p.get("supplier") else None
        r["suggested_price"] = suggested
        r["suggested_amount"] = _amount(r["quantity"], suggested) if suggested else None
        r["price_source"] = origin if suggested else None
        r["conflict"] = bool(
            p.get("conflict") or (r["related_party_id"] and r["related_party_id"] != r["supplier"])
        )
        r["series"] = p.get("series")
        r["can_undo"] = r["doc_type"] == "purchase_in" and r["doc_no"].startswith("GP-")
        r["confirmed_at"] = str(r["confirmed_at"])
    return lines


def _all_receipts(cur, products):
    return _decorate(_rows(cur, _LINES + " AND r.item_id IS NOT NULL ORDER BY i.id"), products)


def balances(db, month, user=None, body=None):
    _month_range(month)
    with db.transaction() as cur:
        suppliers, products, _, _ = _begin(cur)
        return supplier_balances.balances(cur, suppliers, _all_receipts(cur, products), month, user, body)


def overview(db, month):
    _month_range(month)
    with db.transaction() as cur:
        suppliers, products, token, _ = _begin(cur)
        return dict(
            suppliers=suppliers,
            products=list(products.values()),
            token=token,
            month=month,
            lines=_lines(cur, month, products),
        )


def _list(values):
    if (
        not isinstance(values, list)
        or not 1 <= len(values) <= 2000
        or any(not isinstance(v, dict) for v in values)
    ):
        raise ValueError("请勾选 1 至 2000 条记录")
    return values


def _configure(cur, user, body, suppliers, products):
    chosen = []
    for x in _list(body.get("items")):
        if any(type(x.get(k)) is not int for k in ("spu", "unit_id")):
            raise ValueError("商品编号或单位不正确")
        p = products.get((x["spu"], x["unit_id"]))
        if not p:
            raise ValueError("商品已变化，请刷新")
        chosen.append(p)
    keys = {p["key"] for p in chosen}
    supplier = body.get("supplier")
    if "price" in body or body.get("sku"):
        raise ValueError("进货价已改用商品成本价，请刷新页面后在商品中修改成本价")
    if type(supplier) is not int or not any(
        r["id"] == supplier and r["status"] == "active" for r in suppliers
    ):
        raise ValueError("请指定有效的供货商")
    for key in sorted(keys):
        group = [p for p in products.values() if p["key"] == key]
        cur.execute("DELETE FROM supplier_series WHERE series_key=%s", (key,))
        cur.execute(
            "INSERT INTO supplier_series(series_key,supplier_id,updated_at) VALUES (%s,%s,%s)",
            (key, supplier, _now()),
        )
        for spu in sorted({p["spu"] for p in group}):
            cur.execute(
                "UPDATE product_spu SET default_supplier_id=%s,updated_at=%s WHERE id=%s AND deleted_at IS NULL",
                (supplier, _now(), spu),
            )
        _log(cur, user, "series", key, group[0]["supplier"], supplier)


def _post(cur, user, body, products, suppliers):
    lines = {r["id"]: r for r in _lines(cur, body.get("month"), products)}
    seen = set()
    action = body.get("action")
    if action not in ("confirm", "exclude", "restore"):
        raise ValueError("不支持的对账操作")
    for x in _list(body.get("items")):
        if type(x.get("id")) is not int or type(x.get("revision")) is not int:
            raise ValueError("入库明细参数无效")
        r = lines.get(x["id"])
        if not r or r["revision"] != x["revision"] or r["id"] in seen:
            raise ValueError("入库记录已经变化，请刷新后重试")
        seen.add(r["id"])
        supplier, price, amount = r["supplier_id"], r["unit_cost"], r["amount"]
        if action == "exclude" and r["state"] != "excluded":
            status = "excluded"
        elif action == "restore" and r["state"] == "excluded":
            status = "posted" if supplier and price else "pending"
        elif action == "confirm" and r["state"] != "excluded":
            if r["conflict"] and (len(body["items"]) != 1 or body.get("confirm_conflict") is not True):
                raise ValueError("原单厂家与系列绑定不一致，请单独核实")
            supplier = r["supplier"]
            if not supplier or not any(s["id"] == supplier for s in suppliers):
                raise ValueError("请先为商品绑定供货商")
            price = _price(x.get("price"))
            amount = _amount(r["quantity"], price)
            status = "posted"
        else:
            raise ValueError("操作与当前明细状态不一致")
        cur.execute(
            """UPDATE supplier_receipt SET state=%s,supplier_id=%s,unit_cost=%s,amount=%s,
            revision=revision+1,updated_at=%s WHERE item_id=%s AND revision=%s""",
            (status, supplier, price, amount, _now(), r["id"], r["revision"]),
        )
        if cur.rowcount != 1:
            raise ValueError("明细已被修改，请刷新")
        _log(
            cur,
            user,
            "receipt",
            r["id"],
            {k: r[k] for k in ("state", "supplier_id", "unit_cost", "amount")},
            dict(state=status, supplier_id=supplier, unit_cost=price, amount=amount, action=action),
        )


def change(db, user, body):
    if not isinstance(body, dict):
        raise ValueError("参数错误")
    with db.transaction() as cur:
        suppliers, products, token, _ = _begin(cur)
        if body.get("token") != token:
            raise ValueError("价格或供货商资料已更新，请刷新后重新核对")
        if body.get("action") == "configure":
            _configure(cur, user, body, suppliers, products)
            _, products, _, _ = _begin(cur)
            supplier_balances.reconcile(cur, _all_receipts(cur, products))
        else:
            supplier_balances.reconcile(cur, _all_receipts(cur, products))
            _post(cur, user, body, products, suppliers)
            supplier_balances.reconcile(
                cur, _all_receipts(cur, products), user, {r["id"] for r in body["items"]}
            )
        cur.execute("UPDATE supplier_account_state SET revision=revision+1 WHERE id=1")
    return {"saved": len(body["items"])}


def statement(db, month, supplier):
    if type(supplier) is not int or supplier <= 0:
        raise ValueError("请选择供货商")
    data = overview(db, month)
    party = next((p for p in data["suppliers"] if p["id"] == supplier), None)
    if not party:
        raise ValueError("供货商不存在")
    grouped, details = {}, []
    pending = unknown = 0
    total = Decimal("0.00")
    quantities = defaultdict(Decimal)
    for r in reversed(data["lines"]):
        if r["state"] == "excluded":
            continue
        if not r["supplier"]:
            unknown += 1
            continue
        if r["supplier"] != supplier:
            continue
        if r["state"] != "posted":
            pending += 1
            continue
        key = (r["sku_id"], r["title"], r["color"], r["unit_id"], r["unit_cost"], r["case_pack"])
        entry = {k: r[k] for k in ("title", "color", "unit", "unit_cost", "case_pack")}
        line = grouped.setdefault(key, dict(**entry, quantity=Decimal(0), amount=Decimal(0)))
        line["quantity"] += r["quantity"]
        line["amount"] += r["amount"]
        total += r["amount"]
        quantities[r["unit"]] += r["quantity"]
        details.append(
            dict(**entry, **{k: r[k] for k in ("confirmed_at", "doc_no", "warehouse", "quantity", "amount")})
        )
    report = dict(
        month=month,
        name=party["name"],
        summary=list(grouped.values()),
        details=details,
        total=total,
        quantities=dict(quantities),
        pending=pending,
        unknown=unknown,
    )
    report["token"] = hashlib.sha256(_json(report).encode()).hexdigest()
    return report


def excel(report):
    from io import BytesIO
    from xlsxwriter import Workbook

    out = BytesIO()
    with Workbook(out, {"in_memory": True, "strings_to_formulas": False, "strings_to_urls": False}) as book:
        head = book.add_format({"bg_color": "#14685F", "font_color": "#FFFFFF", "bold": True})
        money = book.add_format({"num_format": "#,##0.00"})
        for key, label in (("summary", "商品汇总"), ("details", "进货明细")):
            sheet = book.add_worksheet(label)
            columns = [
                ("title", "商品", 28),
                ("color", "颜色", 12),
                ("case_pack", "件规", 10),
                ("quantity", "数量", 12),
                ("unit", "单位", 8),
                ("unit_cost", "进货价", 14),
                ("amount", "金额", 16),
            ]
            if key == "details":
                columns = [
                    ("confirmed_at", "日期", 23),
                    ("doc_no", "单号", 28),
                    ("warehouse", "仓库", 16),
                ] + columns
            sheet.merge_range(
                0, 0, 0, len(columns) - 1, f"{report['name']}  {report['month']}  进货对账单", head
            )
            sheet.merge_range(
                1,
                0,
                1,
                len(columns) - 1,
                f"仅含已核价明细 · 本厂待核对 {report['pending']} 行 · 全月未分配厂家 {report['unknown']} 行",
            )
            for col, (_, title, width) in enumerate(columns):
                sheet.set_column(col, col, width)
                sheet.write(2, col, title, head)
            for i, row in enumerate(report[key], 3):
                for col, (field, _, _) in enumerate(columns):
                    sheet.write(i, col, row[field], money if field == "amount" else None)
            end = 3 + len(report[key])
            units = "、".join(f"{value.normalize():f}{unit}" for unit, value in report["quantities"].items())
            sheet.merge_range(end, 0, end, len(columns) - 2, "已核价合计  " + units)
            sheet.write(end, len(columns) - 1, report["total"], money)
            sheet.freeze_panes(3, 0)
    return out.getvalue()
