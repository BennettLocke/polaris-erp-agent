"""Direct, on-account gift receipts. This module only writes ERP records."""
from collections import defaultdict
from datetime import date
from decimal import Decimal
import hashlib
import re
import uuid

from src.engine.native_db import _now
from . import supplier_accounts as accounts, supplier_balances
from .supplier_accounts import _amount, _price, _rows


class Conflict(ValueError):
    pass


_PRODUCTS = """SELECT s.id,s.sku_no,s.spu_id,s.color,s.unit_id,u.name AS unit,s.cost_price,
    s.inventory_policy,p.title,p.size_label,p.series,p.case_pack_qty AS pack,p.default_supplier_id
    FROM product_sku s JOIN product_spu p ON p.id=s.spu_id JOIN product_unit u ON u.id=s.unit_id
    WHERE p.product_type='gift_box' AND p.deleted_at IS NULL AND p.status='active'
    AND s.deleted_at IS NULL AND s.status='active' AND s.is_sellable=1 AND s.is_listed=1"""


def _catalog(cur):
    suppliers, styles = accounts._catalog(cur)
    active = [r for r in suppliers if r["status"] == "active"]
    known = {r["id"] for r in active}
    rules = {r["series_key"]: r["supplier_id"] for r in _rows(cur, "SELECT * FROM supplier_series")}
    balances = {(r["sku_id"], r["unit_id"]): r["quantity"] for r in _rows(
        cur, "SELECT sku_id,unit_id,quantity FROM inventory_balance WHERE warehouse_id=2")}
    products = _rows(cur, _PRODUCTS + " ORDER BY p.title,s.id")
    for row in products:
        style = styles[(row["spu_id"], row["unit_id"])]
        supplier = rules.get(style["key"]) or row["default_supplier_id"] or style["supplier"]
        row["supplier_id"] = supplier if supplier in known else None
        row["stock"] = balances.get((row["id"], row["unit_id"]), 0)
    return active, products


def overview(db):
    with db.transaction() as cur:
        suppliers, products = _catalog(cur)
        warehouses = _rows(cur, "SELECT id,name FROM warehouse WHERE is_enabled=1 ORDER BY sort_order,id")
        recent = _rows(cur, """SELECT d.id,d.doc_no,d.confirmed_at,d.status,d.total_amount,d.total_quantity,
            d.cancel_reason,w.name AS warehouse,p.name AS supplier FROM stock_document d
            JOIN warehouse w ON w.id=d.warehouse_id JOIN party p ON p.id=d.related_party_id
            WHERE d.doc_type='purchase_in' AND d.gift_request_id IS NOT NULL ORDER BY d.id DESC LIMIT 30""")
        by_id = {}
        for doc in recent:
            doc["date"] = str(doc.pop("confirmed_at"))[:10]
            doc["items"] = []
            by_id[doc["id"]] = doc
        if recent:
            marks = ",".join(["%s"] * len(recent))
            for row in _rows(cur, f"""SELECT i.stock_document_id,i.title_snapshot AS title,r.color,
                     i.quantity,i.unit_cost,CASE WHEN r.state='posted' THEN r.amount ELSE 0 END AS posted,
                     CASE WHEN i.ledger_id IS NOT NULL THEN COALESCE(b.quantity,0) END AS stock
                     FROM stock_document_item i JOIN supplier_receipt r ON r.item_id=i.id
                     JOIN stock_document d ON d.id=i.stock_document_id
                     LEFT JOIN inventory_balance b ON b.sku_id=i.sku_id AND b.unit_id=i.unit_id
                         AND b.warehouse_id=d.warehouse_id
                     WHERE i.stock_document_id IN ({marks}) ORDER BY i.line_no""", tuple(by_id)):
                by_id[row.pop("stock_document_id")]["items"].append(row)
        return dict(products=products, suppliers=suppliers, warehouses=warehouses, recent=recent)


def _lock(cur):
    # Same first lock and transaction boundary as all account mutations, including openings.
    cur.execute("SELECT revision FROM supplier_account_state WHERE id=1 FOR UPDATE")
    if not cur.fetchone():
        raise ValueError("请先初始化供货商对账")


def _finish(cur, user, changed):
    supplier_balances.reconcile(cur, accounts._all_receipts(cur, {}), user, changed)
    cur.execute("UPDATE supplier_account_state SET revision=revision+1 WHERE id=1")


def _id(value):
    if type(value) is not int or not 0 < value < 2**63:
        raise ValueError("请选择有效商品、仓库和厂家")
    return value


def _groups(cur, body, items, can_edit):
    sku_ids = sorted({_id(x.get("sku_id")) for x in items})
    marks = ",".join(["%s"] * len(sku_ids))
    products = {r["id"]: r for r in _rows(cur, _PRODUCTS + f" AND s.id IN ({marks}) ORDER BY s.id FOR UPDATE", sku_ids)}
    groups = defaultdict(list)
    costs, defaults = {}, {}
    seen = set()
    for x in items:
        sku = products.get(x["sku_id"])
        if not sku:
            raise ValueError("礼盒已下架或不可售，请重新选择")
        warehouse = _id(x.get("warehouse_id", body.get("warehouse_id", 2)))
        supplier = _id(x.get("supplier_id"))
        if (sku["id"], warehouse) in seen:
            raise ValueError("同仓库的相同礼盒请合并数量")
        seen.add((sku["id"], warehouse))
        price = _price(x.get("unit_cost"))
        cases = x.get("cases")
        qty = x.get("quantity")
        if cases is not None:
            if type(cases) is not int or not 0 < cases <= 999999999 or not sku["pack"]:
                raise ValueError("请核对件数和装箱数")
            converted = cases * Decimal(str(sku["pack"]))
            if converted != qty:
                raise ValueError("装箱数或套数已变化，请重新换算")
        if type(qty) is not int or not 0 < qty <= 999999999:
            raise ValueError("请填写有效的入库套数")
        amount = _amount(qty, price)
        if not 0 < amount < 10**10:
            raise ValueError("每行小计须在 0.01 至 9,999,999,999.99 元之间")
        for flag, changes, key, value in (
            ("save_supplier", defaults, sku["spu_id"], supplier),
            ("save_cost", costs, sku["id"], price),
        ):
            if type(x.get(flag, False)) is not bool:
                raise ValueError("请核对档案选项")
            if x.get(flag):
                if not can_edit:
                    raise PermissionError("设置")
                if changes.setdefault(key, value) != value:
                    raise ValueError("同一商品的档案回写值不一致")
        groups[supplier, warehouse].append((sku, qty, price, amount))
    for supplier in sorted({key[0] for key in groups}):
        cur.execute("""SELECT id FROM party WHERE id=%s AND kind IN ('supplier','both')
                       AND status='active' AND deleted_at IS NULL FOR UPDATE""", (supplier,))
        if not cur.fetchone():
            raise ValueError("请选择启用的供货商")
    for warehouse in sorted({key[1] for key in groups}):
        cur.execute("SELECT id FROM warehouse WHERE id=%s AND is_enabled=1 FOR UPDATE", (warehouse,))
        if not cur.fetchone():
            raise ValueError("请选择启用的仓库")
    for spu, supplier in defaults.items():
        cur.execute("UPDATE product_spu SET default_supplier_id=%s,updated_at=%s WHERE id=%s", (supplier, _now(), spu))
    for sku, price in costs.items():
        cur.execute("UPDATE product_sku SET cost_price=%s,updated_at=%s WHERE id=%s", (price, _now(), sku))
    return groups


def _documents(cur, key, digest):
    docs = _rows(cur, """SELECT id,doc_no,warehouse_id,related_party_id AS supplier_id,
        total_quantity,total_amount,gift_request_hash FROM stock_document WHERE gift_request_id=%s ORDER BY id""", (key,))
    for doc in docs:
        if doc.pop("gift_request_hash") != digest:
            raise Conflict("请求标识已使用，请核对最近进货记录")
    return docs


def create(db, user, body, can_edit):
    key, items, note = body.get("request_id"), body.get("items"), body.get("note", "")
    if not isinstance(key, str) or not re.fullmatch("[A-Za-z0-9_-]{1,64}", key):
        raise ValueError("缺少有效的进货请求标识")
    if not isinstance(items, list) or not 1 <= len(items) <= 200 or not all(isinstance(i, dict) for i in items):
        raise ValueError("请添加 1 至 200 款礼盒")
    if not isinstance(note, str) or len(note) > 500:
        raise ValueError("备注最多 500 字")
    now = _now()
    day = body.get("date", now[:10])
    if not isinstance(day, str) or not re.fullmatch(r"20\d\d-\d\d-\d\d", day) or day > now[:10]:
        raise ValueError("请选择有效进货日期，不能晚于今天")
    try:
        date.fromisoformat(day)
    except ValueError:
        raise ValueError("进货日期无效") from None
    digest = hashlib.sha256(accounts._json([user, body]).encode()).hexdigest()
    with db.transaction() as cur:
        _lock(cur)
        existing = _documents(cur, key, digest)
        if existing:
            return existing
        groups = _groups(cur, body, items, can_edit)
        changed = set()
        for (supplier, warehouse), lines in groups.items():
            total = sum(line[1] for line in lines)
            if total > 999999999:
                raise ValueError("进货单总数量超限")
            number = f"GP-{day.replace('-', '')}-{uuid.uuid4().hex[:12].upper()}"
            cur.execute("""INSERT INTO stock_document
                (doc_no,doc_type,direction,warehouse_id,related_party_id,status,total_quantity,total_amount,
                 note,created_by_user_id,created_at,confirmed_at,gift_request_id,gift_request_hash)
                VALUES (%s,'purchase_in','in',%s,%s,'confirmed',%s,%s,%s,%s,%s,%s,%s,%s)""",
                (number, warehouse, supplier, total, sum(line[3] for line in lines),
                 note, user, now, day + now[10:], key, digest))
            doc = cur.lastrowid
            for index, (sku, qty, cost, amount) in enumerate(lines, 1):
                unit = sku["unit_id"]
                cur.execute("""INSERT INTO stock_document_item
                    (stock_document_id,line_no,sku_id,sku_no_snapshot,title_snapshot,unit_id,quantity,unit_cost,amount,created_at)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                    (doc, index, sku["id"], sku["sku_no"], sku["title"], unit, qty, cost, amount, now))
                item = cur.lastrowid
                changed.add(item)
                if sku["inventory_policy"] != "none":
                    ledger = db._change_inventory(cur, sku, warehouse, unit, Decimal(qty), "stock_in", doc,
                                                  item, note, allow_negative=True, operator_user_id=user)
                    cur.execute("UPDATE stock_document_item SET ledger_id=%s WHERE id=%s", (ledger, item))
                cur.execute("""INSERT INTO supplier_receipt
                    (item_id,supplier_id,unit_cost,amount,color,case_pack,state,historical,updated_at)
                    VALUES (%s,%s,%s,%s,%s,%s,'posted',0,%s)""",
                    (item, supplier, cost, amount, sku["color"] or "", sku["pack"], now))
        _finish(cur, user, changed)
        return _documents(cur, key, digest)


def undo(db, user, document_id, reason):
    if not isinstance(reason, str) or not reason.strip() or len(reason) > 500:
        raise ValueError("请填写撤销原因，最多 500 字")
    with db.transaction() as cur:
        _lock(cur)
        cur.execute("""SELECT * FROM stock_document WHERE id=%s AND doc_type='purchase_in'
            AND direction='in' AND gift_request_id IS NOT NULL FOR UPDATE""", (document_id,))
        doc = cur.fetchone()
        if not doc or doc["status"] != "confirmed" or doc["canceled_at"]:
            raise Conflict("此进货单已撤销或不可撤销")
        now = _now()
        cur.execute("""UPDATE stock_document SET status='canceled',canceled_at=%s,canceled_by_user_id=%s,
            cancel_reason=%s WHERE id=%s""", (now, user, reason, document_id))
        lines = _rows(cur, """SELECT * FROM stock_document_item WHERE stock_document_id=%s
                              ORDER BY sku_id FOR UPDATE""", (document_id,))
        if not lines:
            raise Conflict("进货明细不存在")
        for row in lines:
            # Reverse only the actual inbound movement, even if the catalog policy changed.
            if row["ledger_id"]:
                sku = dict(id=row["sku_id"], title=row["title_snapshot"], sku_no=row["sku_no_snapshot"])
                db._change_inventory(cur, sku, doc["warehouse_id"], row["unit_id"], -row["quantity"],
                                     "stock_out", document_id, row["id"], "撤销进货 " + doc["doc_no"],
                                     operator_user_id=user)
            cur.execute("""UPDATE supplier_receipt SET state='canceled',revision=revision+1,updated_at=%s
                        WHERE item_id=%s AND state IN ('posted','excluded')""", (now, row["id"]))
            if cur.rowcount != 1:
                raise Conflict("进货对账状态异常，请核对原单")
        _finish(cur, user, {row["id"] for row in lines})
        return dict(doc_no=doc["doc_no"])
