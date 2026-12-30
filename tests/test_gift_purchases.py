"""Run the HTTP handlers, inventory gateway and accounting SQL on one isolated SQLite database."""
from contextlib import contextmanager
from decimal import Decimal
from pathlib import Path
import re
import sqlite3

import pytest

from src.channels.http_api import app
from src.engine.native_db import NativeDBClient
from src.services.business.auth import FIXED_ROLE_PERMISSIONS
from tests.test_supplier_accounts import Cursor


class SqliteCursor(Cursor):
    @property
    def lastrowid(self):
        return self.cur.lastrowid

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()

    def close(self):
        self.cur.close()


class Store(NativeDBClient):
    def __new__(cls):
        return object.__new__(cls)

    def __init__(self):
        if hasattr(self, "conn"):
            return
        self.conn = sqlite3.connect(":memory:", check_same_thread=False, isolation_level=None)
        self.conn.row_factory = sqlite3.Row
        schema = Path(__file__).resolve().parents[1] / "database/schema"
        tables = ("product_unit", "product_spu", "product_sku", "warehouse", "party", "auth_user",
                  "stock_document", "stock_document_item", "inventory_balance", "inventory_ledger")
        for prefix in ("001", "002", "016", "017"):
            sql = next(schema.glob(prefix + "_*.sql")).read_text()
            if prefix in ("001", "002"):
                sql = "\n".join(re.findall(
                    r"CREATE TABLE IF NOT EXISTS (?:" + "|".join(tables) + r") \(.*?ENGINE=.*?;", sql, re.S))
            sql = re.sub(r"\) ENGINE=.*?;", ");", sql)
            sql = re.sub(r"UNIQUE KEY \w+ ", "UNIQUE ", sql)
            sql = re.sub(r"^ +KEY idx.*\n", "", sql, flags=re.M).replace(",\n)", "\n)")
            sql = re.sub(r" COMMENT '[^']*'| COLLATE utf8mb4_bin| UNSIGNED", "", sql)
            sql = sql.replace("BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "INTEGER PRIMARY KEY")
            sql = sql.replace("BIGINT NOT NULL AUTO_INCREMENT", "INTEGER NOT NULL")
            self.conn.executescript(sql.replace("INSERT IGNORE", "INSERT OR IGNORE"))
        # SQLite has dynamic decimal scale and requires one ADD per statement.
        migration = next(schema.glob("026_*.sql")).read_text()
        for col in re.findall(r"ADD COLUMN (\w+ \w+(?:\([0-9,]+\))?)", migration):
            self.conn.execute("ALTER TABLE stock_document ADD COLUMN " + col)
        self.conn.execute("CREATE UNIQUE INDEX uk_gift_split ON stock_document(gift_request_id,related_party_id,warehouse_id)")
        self.conn.executescript("""
        INSERT INTO auth_user(id,username,display_name,role,approval_status,created_at,updated_at)
        VALUES(1,'tester','王晓','admin','approved',0,0);
        INSERT INTO party(id,name,kind,status,created_at,updated_at) VALUES
        (7,'新雅包装','supplier','active',0,0),(8,'锦禾纸品','both','active',0,0),
        (9,'停用厂','supplier','disabled',0,0),(10,'客户','customer','active',0,0);
        INSERT INTO warehouse(id,code,name,created_at,updated_at) VALUES
        (1,'shop','自己店里',0,0),(2,'bx','百鑫仓库',0,0);
        INSERT INTO product_unit(id,name,code,unit_type,created_at,updated_at) VALUES
        (1,'盒','box','base',0,0),(3,'套','set','base',0,0);
        INSERT INTO product_spu(id,title,size_label,product_type,default_supplier_id,case_pack_qty,created_at,updated_at)
        VALUES(1,'【山岚】双罐礼盒','半斤','gift_box',7,24,0,0),
              (2,'【云起】手提礼盒','一斤','gift_box',8,12,0,0),
              (3,'【花间】天地盖','四两','gift_box',NULL,36,0,0),
              (4,'【花间】抽屉盒','半斤','gift_box',NULL,NULL,0,0);
        INSERT INTO product_sku(id,sku_no,spu_id,color,unit_id,cost_price,inventory_policy,is_listed,created_at,updated_at)
        VALUES(1,'A01',1,'松石绿',3,12.5,'strict',1,0,0),(2,'A02',2,'朱砂红',3,16,'weak',1,0,0),
              (3,'A03',3,'月白',3,0,'strict',1,0,0),(4,'A04',4,'深蓝',3,NULL,'none',1,0,0);
        """)

    def ensure_gift_purchase_schema(self):
        # Already installed on this in-memory store.
        pass

    def _get_connection(self):
        return self

    def cursor(self):
        return SqliteCursor(self.conn.cursor())

    @contextmanager
    def transaction(self):
        with self.conn:
            self.conn.execute("BEGIN IMMEDIATE")
            yield self.cursor()

    def one(self, sql):
        return tuple(self.conn.execute(sql).fetchone())


@pytest.fixture
def db(monkeypatch):
    store = Store()
    monkeypatch.setattr(NativeDBClient, "_instance", store)
    monkeypatch.setattr(app, "secret_key", "test-gift-receipts")
    store.client = app.test_client()
    with store.client.session_transaction() as session:
        session["auth_user_id"] = 1
    yield store
    store.conn.close()


root = "/api/inventory/gift-purchases"
accounts = "/api/supplier-accounts/"
month = "2024-01"


def post(db, path, body, status=200):
    resp = db.client.post(path, json=body)
    assert resp.status_code == status, resp.data
    return resp.json["data"] if status == 200 else resp.json["msg"]


def batch(*items):
    return dict(request_id="gift-test-12345678", date="2024-01-31", note="补录", items=list(items))


first = dict(sku_id=1, cases=2, quantity=48, unit_cost="11.1234", supplier_id=7, unit_id=1)
second = dict(sku_id=2, quantity=12, unit_cost="16", supplier_id=8)


def test_split_retry_snapshot_and_real_queries(db):
    body = batch(first, second, dict(second, warehouse_id=1))
    docs = post(db, root, body)
    assert len(docs) == len({d["doc_no"] for d in docs}) == 3
    assert post(db, root, body) == docs
    post(db, root, batch(first), 409)
    assert db.one("SELECT COUNT(*),SUM(quantity) FROM inventory_balance") == (3, 72)
    assert db.one("SELECT COUNT(DISTINCT ledger_no) FROM inventory_ledger WHERE biz_type='stock_in'") == (3,)
    assert db.one("SELECT unit_id,unit_cost,amount FROM stock_document_item WHERE sku_id=1") == (3, 11.1234, 533.92)
    assert db.one("SELECT cost_price FROM product_sku WHERE id=1") == (12.5,)
    db.conn.execute("UPDATE product_sku SET cost_price=777")
    inv = db.client.get("/api/inventory/query?product_id=1").json["data"][0]
    assert (inv["warehouse_id"], inv["unit_id"], Decimal(inv["stock"])) == (2, 3, 48)
    lines = post(db, accounts + "month", dict(month=month))["lines"]
    assert len(lines) == 3 and all(r["state"] == "posted" for r in lines)
    assert post(db, accounts + "month", dict(month="2024-02"))["lines"] == []
    report = post(db, accounts + "statement", dict(month=month, supplier=7))
    assert Decimal(report["total"]) == Decimal("533.92")
    assert Decimal(report["details"][0]["unit_cost"]) == Decimal("11.1234")


@pytest.mark.parametrize("save", [False, True])
def test_missing_values_and_scoped_writeback(db, save):
    item = dict(sku_id=3, supplier_id=8, quantity=3, unit_cost="4.5678", save_supplier=save, save_cost=save)
    for invalid in (dict(unit_cost=0), dict(supplier_id=None), dict(supplier_id=9), dict(supplier_id=10),
                    dict(cases=2), dict(quantity=-1), dict(warehouse_id=99)):
        post(db, root, batch(first, {**item, **invalid}), 400)
    assert db.one("SELECT COUNT(*) FROM stock_document") == (0,)
    post(db, root, batch(item, dict(sku_id=4, quantity=1, supplier_id=8, unit_cost=4)))
    assert db.one("SELECT default_supplier_id FROM product_spu WHERE id=3") == (8 if save else None,)
    assert db.one("SELECT default_supplier_id FROM product_spu WHERE id=4") == (None,)
    assert db.one("SELECT cost_price FROM product_sku WHERE id=3") == (4.5678 if save else 0,)
    assert db.one("SELECT COUNT(*) FROM supplier_series") == (0,)
    assert db.one("SELECT COUNT(*) FROM inventory_balance") == (1,)
    assert db.one("SELECT COUNT(*) FROM supplier_receipt WHERE state='posted'") == (2,)
    db.conn.execute("UPDATE product_sku SET cost_price=88")
    assert Decimal(post(db, accounts + "statement", dict(month=month, supplier=8))["total"]) == Decimal("17.70")


def test_permission(db, monkeypatch):
    db.conn.execute("UPDATE auth_user SET role='staff'")
    post(db, root, batch(first), 403)
    monkeypatch.setitem(FIXED_ROLE_PERMISSIONS, "staff", {"调库存", "供货商对账"})
    for flag in ("save_supplier", "save_cost"):
        post(db, root, batch({**first, flag: True}), 403)
    post(db, root, batch(first))


def test_supplier_priority_and_pack(db):
    def rows():
        return {r["id"]: r for r in db.client.get(root).json["data"]["products"]}
    db.conn.execute("UPDATE product_spu SET default_supplier_id=7 WHERE id=3")
    assert rows()[4]["supplier_id"] == 7
    db.conn.execute("UPDATE product_spu SET default_supplier_id=8 WHERE id=4")
    assert rows()[4]["supplier_id"] == 8
    db.conn.execute("INSERT INTO supplier_series VALUES('gift:花间',7,0)")
    assert rows()[4]["supplier_id"] == 7
    db.conn.execute("UPDATE product_sku SET is_sellable=0 WHERE id=4")
    assert 4 not in rows()


def test_atomic_undo(db):
    account = post(db, accounts + "balances", dict(month=month))["accounts"]
    token = next(a["token"] for a in account if a["id"] == 7)
    post(db, accounts + "record", dict(month=month, supplier=7, token=token, event="opening",
                                       request_id="opening1234567890", note="期初", amount=100, date="2024-01-01"))
    doc, = post(db, root, batch(first, dict(second, supplier_id=7)))
    undo = root + f"/{doc['id']}/undo"
    reason = dict(reason="重复登记")
    assert db.one("SELECT balance_after FROM supplier_balance_entry ORDER BY id DESC") == (825.92,)
    db.conn.execute("UPDATE inventory_balance SET quantity=0 WHERE sku_id=2")
    post(db, undo, reason, 400)
    assert db.one("SELECT COUNT(*) FROM inventory_ledger") == (2,)
    assert db.one("SELECT COUNT(*) FROM supplier_receipt WHERE state='posted'") == (2,)
    db.conn.execute("UPDATE inventory_balance SET quantity=12 WHERE sku_id=2")
    post(db, undo, reason)
    post(db, undo, reason, 409)
    assert db.one("SELECT status,canceled_by_user_id,cancel_reason,canceled_at IS NOT NULL FROM stock_document") == (
        "canceled", 1, "重复登记", 1)
    assert db.one("SELECT SUM(quantity) FROM inventory_balance") == (0,)
    assert db.one("SELECT COUNT(*),SUM(change_qty) FROM inventory_ledger") == (4, 0)
    assert db.one("SELECT COUNT(*) FROM supplier_receipt WHERE state='canceled'") == (2,)
    assert db.one("SELECT balance_after FROM supplier_balance_entry ORDER BY id DESC") == (100,)
    assert post(db, accounts + "month", dict(month=month))["lines"] == []
    recent = db.client.get(root).json["data"]["recent"][0]
    assert all(Decimal(r["stock"]) == Decimal(r["posted"]) == 0 for r in recent["items"])


def test_legacy_and_sales_replenishment(db):
    for qty in ("0.5", 24):
        post(db, "/api/inventory/purchase", dict(product_id=1, quantity=qty, warehouse_id=2, unit_id=1))
    assert db.one("SELECT unit_id,quantity FROM inventory_balance") == (3, 24.5)
    assert db.one("SELECT COUNT(*) FROM stock_document WHERE doc_type='other_enter'") == (2,)


def test_order_shortage_and_ai_purchase_workflows(db):
    from src.core.tools.caller import get_tool_caller
    from src.skills.order_flow.workflow import OrderFlowWorkflow
    from src.skills.purchase.workflow import PurchaseWorkflow

    order = object.__new__(OrderFlowWorkflow)
    order.caller = get_tool_caller()
    row = dict(product_id=1, name="山岚", color="松石绿", unit_id=3, unit="套", qty=7,
               purchase_policy="one_case", simple_desc="1件24套", shortage_qty=7, need_purchase=True)
    assert order._execute_purchase([row])["ok"]
    assert db.one("SELECT warehouse_id,unit_id,quantity FROM inventory_balance") == (2, 3, 24)
    purchase = object.__new__(PurchaseWorkflow)
    purchase.caller = order.caller
    purchase._do_purchase(dict(items=[dict(row, purchase_qty=2, purchase_unit="件", purchase_per_piece=24)]))
    assert db.one("SELECT warehouse_id,unit_id,quantity FROM inventory_balance") == (2, 3, 72)
    assert db.one("SELECT COUNT(*) FROM stock_document WHERE doc_type='other_enter'") == (2,)


def test_abort_in_second_split_rolls_back_every_write(db):
    db.conn.executescript("""
        CREATE TRIGGER reject_second BEFORE INSERT ON supplier_receipt
        WHEN NEW.supplier_id=8 BEGIN SELECT RAISE(ABORT,'forced second split failure'); END;
    """)
    body = batch(dict(first, save_cost=True), dict(second, save_supplier=True))
    post(db, root, body, 503)
    for table in ("stock_document", "stock_document_item", "inventory_balance", "inventory_ledger", "supplier_receipt"):
        assert db.one(f"SELECT COUNT(*) FROM {table}") == (0,)
    assert db.one("SELECT cost_price FROM product_sku WHERE id=1") == (12.5,)
    db.conn.execute("DROP TRIGGER reject_second")
    assert len(post(db, root, body)) == 2


def test_none_policy_undo_and_retry_after_cancellation(db):
    body = batch(dict(sku_id=4, supplier_id=8, quantity=2, unit_cost="10.25"))
    doc, = post(db, root, body)
    db.conn.execute("UPDATE product_sku SET inventory_policy='strict' WHERE id=4")
    post(db, root + f"/{doc['id']}/undo", dict(reason="退回"))
    assert post(db, root, body) == [doc]
    assert db.one("SELECT COUNT(*) FROM inventory_ledger") == (0,)
    assert db.one("SELECT state FROM supplier_receipt") == ("canceled",)
    assert db.one("SELECT COUNT(*) FROM stock_document") == (1,)
