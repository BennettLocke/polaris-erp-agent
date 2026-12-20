"""Exercise the billing queries against an isolated store; no live ERP connection."""

from contextlib import contextmanager
from decimal import Decimal
from io import BytesIO
from pathlib import Path
import re
import sqlite3
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from src.services.business import supplier_accounts as accounts


class Cursor:
    def __init__(self, cursor):
        self.cur = cursor

    @staticmethod
    def params(values):
        return tuple(str(v) if isinstance(v, Decimal) else v for v in values)

    def execute(self, sql, args=()):
        self.cur.execute(sql.replace(" FOR UPDATE", "").replace("%s", "?"), self.params(args))

    def executemany(self, sql, rows):
        self.cur.executemany(sql.replace("%s", "?"), map(self.params, rows))

    @staticmethod
    def convert(row):
        result = dict(row)
        for key in ("amount", "quantity", "price", "unit_cost", "source_cost"):
            if result.get(key) is not None:
                result[key] = Decimal(str(result[key]))
        return result

    def fetchone(self):
        row = self.cur.fetchone()
        return self.convert(row) if row is not None else None

    def fetchall(self):
        return [self.convert(row) for row in self.cur.fetchall()]

    @property
    def rowcount(self):
        return self.cur.rowcount


class Store:
    def __init__(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript("""
        CREATE TABLE party(id,name,status,kind,deleted_at);
        INSERT INTO party VALUES(7,'鑫创艺','active','supplier',NULL),(8,'测试厂','active','supplier',NULL);
        CREATE TABLE product_spu(id,title,product_type,series,default_supplier_id,case_pack_qty,deleted_at,updated_at);
        INSERT INTO product_spu VALUES
        (1,'【喜悦】半斤','gift_box',NULL,7,24,NULL,NULL),
        (2,'【喜悦】三小盒','gift_box',NULL,NULL,48,NULL,NULL),
        (3,'泡袋','bag',NULL,NULL,100,NULL,NULL);
        CREATE TABLE product_sku(id,spu_id,color,unit_id,retail_price,cost_price,deleted_at);
        INSERT INTO product_sku VALUES
        (1,1,'黄色',1,22,4,NULL),(2,1,'红色',1,22,4,NULL),(3,2,'咖色',1,25,5,NULL),(4,3,'绿色',2,18,8,NULL);
        CREATE TABLE product_unit(id,name);
        INSERT INTO product_unit VALUES (1,'套'),(2,'个');
        CREATE TABLE warehouse(id,name);
        INSERT INTO warehouse VALUES(1,'百鑫仓库');
        CREATE TABLE auth_user(id,display_name,username);
        INSERT INTO auth_user VALUES(1,'内部人员','test');
        CREATE TABLE stock_document(id,doc_no,doc_type,confirmed_at,related_party_id,note,warehouse_id,
            created_by_user_id,direction,status,canceled_at);
        CREATE TABLE stock_document_item(id,stock_document_id,sku_id,unit_id,quantity,unit_cost,
            title_snapshot,sku_no_snapshot,line_no);
        """)
        self.receive(1)
        migration = (
            Path(__file__).resolve().parents[1] / "database/schema/016_supplier_accounts.sql"
        ).read_text(encoding="utf-8")
        migration += (
            Path(__file__).resolve().parents[1] / "database/schema/017_supplier_balances.sql"
        ).read_text(encoding="utf-8")
        migration = re.sub(r"\) ENGINE=.*?;", ");", migration)
        migration = re.sub(r"UNIQUE KEY \w+ ", "UNIQUE ", migration)
        migration = re.sub(r"(,\s*KEY idx[^\n]*?)+(?=\n\))", "", migration)
        migration = re.sub(r" COMMENT '[^']*'| COLLATE utf8mb4_bin| UNSIGNED", "", migration)
        migration = migration.replace("BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "INTEGER PRIMARY KEY")
        migration = migration.replace("INSERT IGNORE", "INSERT OR IGNORE")
        self.conn.executescript(migration)

    def receive(self, i, sku=1, qty=24, day="2026-12-10", kind="other_enter", cost=None):
        self.conn.execute(
            "INSERT INTO stock_document VALUES(?,?,?,?,NULL,'保密备注',1,1,'in','confirmed',NULL)",
            (i, f"IN20261210150500{i:03}", kind, day + " 12:00:00"),
        )
        self.conn.execute(
            """INSERT INTO stock_document_item SELECT ?,?,s.id,s.unit_id,?,?,p.title,'SKU',1
            FROM product_sku s JOIN product_spu p ON p.id=s.spu_id WHERE s.id=?""",
            (i, i, qty, cost, sku),
        )
        self.conn.commit()

    @contextmanager
    def transaction(self):
        with self.conn:
            self.conn.execute("BEGIN")
            yield Cursor(self.conn.cursor())


class SupplierTests(unittest.TestCase):
    def setUp(self):
        clock = patch("src.services.business.supplier_balances._now", return_value="2026-12-18 12:00:00")
        clock.start()
        self.addCleanup(clock.stop)
        self.db = Store()
        self.addCleanup(self.db.conn.close)
        self.month = "2026-12"
        self.spu = dict(spu=1, unit_id=1)

    def view(self):
        return accounts.overview(self.db, self.month)

    def change(self, action="configure", items=None, **params):
        body = dict(month=self.month, token=self.view()["token"], action=action, items=items or [self.spu])
        accounts.change(self.db, 1, {**body, **params})

    def cost(self, value, sku=1):
        self.db.conn.execute("UPDATE product_sku SET cost_price=? WHERE id=?", (value, sku))
        self.db.conn.commit()

    def test_auto_cost_and_balance(self):
        self.db.conn.execute("UPDATE stock_document_item SET quantity=20 WHERE id=1")
        self.db.conn.execute("INSERT INTO supplier_price VALUES(1,1,0,7,99,'2026-01-01')")
        self.cost(0)
        self.ledger(self.entry("opening", "100"))
        self.assertEqual(self.ledger()["due"], 100)
        self.assertEqual(self.view()["lines"][0]["state"], "pending")
        self.cost(15)
        self.assertEqual(accounts.sync(self.db), 1)
        self.assertEqual(accounts.sync(self.db), 0)
        line = self.view()["lines"][0]
        self.assertEqual((line["state"], line["unit_cost"], line["amount"], line["revision"]), ("posted", 15, 300, 2))
        self.assertEqual(self.ledger()["due"], 400)
        self.assertEqual(self.ledger()["events"][0]["actor_name"], "系统同步")
        self.assertEqual(self.db.conn.execute("SELECT operator_id FROM supplier_account_log").fetchall()[0][0], 0)
        self.cost(18)
        self.assertEqual(self.ledger()["due"], 400)
        self.assertEqual(self.view()["lines"][0]["unit_cost"], 15)
        self.assertIsNone(self.view()["lines"][0]["suggested_price"])
        with self.assertRaises(ValueError):
            self.change("confirm_cost", [dict(id=1, revision=2)])
        self.db.receive(2, qty=20)
        self.assertEqual(self.ledger()["due"], 760)
        self.assertEqual(self.ledger()["events"][0]["delta"], 360)

    def test_missing_cost_no_fallback_or_stale_price(self):
        self.cost(0, 2)
        self.db.receive(2, 2)
        self.db.receive(3)
        self.db.conn.execute("UPDATE stock_document_item SET unit_id=2 WHERE id=3")
        self.db.conn.commit()
        view = self.view()
        self.assertEqual([r["state"] for r in view["lines"]], ["pending","pending","posted"])
        self.assertTrue(all(r["suggested_price"] is None for r in view["lines"][:2]))
        self.cost(15, 2)
        with self.assertRaises(ValueError):
            self.change("confirm", [dict(id=2, revision=1, price=999)], token=view["token"])
        self.assertEqual(self.view()["lines"][1]["unit_cost"],15)
        report = accounts.statement(self.db, self.month, 7)
        self.assertEqual(report["total"], 456)
        self.assertEqual(len(report["summary"]), 2)

    def test_prices_and_old_receipts(self):
        old = self.view()
        self.assertEqual([p["supplier"] for p in old["products"]], [7, 7, None])
        self.assertEqual(old["lines"][0]["state"], "posted")
        self.assertEqual(old["lines"][0]["unit_cost"], 4)
        self.cost(10)
        self.cost(12.125, 2)
        self.cost(None, 3)
        self.db.receive(2)
        self.db.receive(3, 2)
        self.db.receive(4, 3)
        accounts.sync(self.db)
        self.cost(11)
        self.db.receive(5)
        current = self.view()
        rows = {r["id"]: r for r in current["lines"]}
        self.assertEqual(rows[1]["unit_cost"], 4)
        self.assertEqual(rows[1]["amount"], 96)
        self.assertEqual(rows[2]["amount"], 240)
        self.assertEqual(rows[3]["amount"], 291)
        self.assertEqual(rows[4]["state"], "pending")
        self.assertEqual(rows[5]["amount"], 264)
        self.assertEqual(accounts.sync(self.db), 0)
        self.change("confirm", [dict(id=1, revision=1, price="9.99")])
        report = accounts.statement(self.db, self.month, 7)
        self.assertEqual(report["total"], Decimal("1034.76"))
        self.assertEqual(len(report["summary"]), 4)
        self.assertEqual(report["pending"], 1)
        self.assertEqual(report["quantities"], {"套": 96})
        self.assertNotIn("note", report["details"][0])
        with ZipFile(BytesIO(accounts.excel(report))) as f:
            strings = f.read("xl/sharedStrings.xml").decode()
            self.assertIn("喜悦", strings)
            self.assertNotIn("内部人员", strings)
            self.assertNotIn("保密备注", strings)
        self.assertIsNone(
            self.db.conn.execute("SELECT unit_cost FROM stock_document_item WHERE id=1").fetchone()[0]
        )

    def test_series_conflict_and_rebind(self):
        self.db.conn.execute("UPDATE product_spu SET default_supplier_id=8 WHERE id=2")
        self.db.conn.commit()
        self.assertTrue(self.view()["products"][0]["conflict"])
        self.change(supplier=7)
        self.cost(8)
        self.db.receive(2)
        self.change(items=[dict(spu=2, unit_id=1)], supplier=8)
        view = self.view()
        self.assertEqual([p["supplier"] for p in view["products"]], [8, 8, None])
        self.assertEqual(view["lines"][0]["supplier"], 7)
        self.assertEqual(view["products"][0]["skus"][0]["cost"], 8)
        self.assertEqual(view["products"][1]["skus"][0]["cost"], 5)
        self.assertEqual(accounts.statement(self.db, self.month, 7)["total"], 288)
        self.change(supplier=7)
        self.assertNotIn("price", self.view()["products"][0])
        self.assertEqual(accounts.statement(self.db, self.month, 7)["total"], 288)

    def test_no_silent_party_override_or_unrecognized_source(self):
        self.cost(0)
        self.db.receive(2, cost=8.45)
        self.db.receive(3, cost=8.45)
        self.db.conn.execute("UPDATE stock_document SET related_party_id=8 WHERE id=2")
        self.db.conn.execute("UPDATE stock_document SET doc_no='UNKNOWN' WHERE id=3")
        self.db.conn.commit()
        self.assertTrue(all(r["state"] == "pending" for r in self.view()["lines"]))
        items = [dict(id=2, revision=1, price="9.99")]
        with self.assertRaises(ValueError):
            self.change("confirm", items)
        self.change("confirm", items, confirm_conflict=True)
        self.assertEqual(accounts.statement(self.db, self.month, 7)["total"], Decimal("239.76"))

    def test_no_post_for_excluded_or_cancelled_and_late_binding(self):
        self.cost(0)
        self.db.receive(2)
        self.db.receive(3, 4)
        self.change("exclude", [dict(id=1,revision=1)])
        self.db.conn.execute("UPDATE stock_document SET canceled_at='2026-12-11' WHERE id=2")
        self.cost(10)
        self.assertEqual(accounts.sync(self.db), 0)
        self.assertEqual([r["state"] for r in self.view()["lines"]], ["pending","excluded"])
        self.change(items=[dict(spu=3, unit_id=2)], supplier=8)
        self.assertEqual(accounts.statement(self.db,self.month,8)["total"],192)
        self.assertEqual(accounts.statement(self.db,self.month,7)["total"],0)

    def test_month_and_exclusions(self):
        self.cost(12)
        self.db.receive(2, kind="purchase_in", cost=7)
        self.db.receive(3, kind="transfer_in")
        self.db.receive(4, day="2027-01-01")
        self.db.receive(5, kind="stocktake")
        self.db.receive(6)
        self.db.conn.execute("UPDATE stock_document SET canceled_at='2026-12-11' WHERE id=6")
        self.db.conn.commit()
        self.assertEqual([r["id"] for r in self.view()["lines"]], [2, 1])
        self.assertEqual(accounts.statement(self.db, "2027-01", 7)["total"], 288)
        self.change("exclude", [dict(id=2, revision=1)])
        self.assertEqual(accounts.statement(self.db, self.month, 7)["total"], 288)
        self.change("restore", [dict(id=2, revision=2)])
        self.assertEqual(accounts.statement(self.db, self.month, 7)["total"], 456)
        self.change("confirm", [dict(id=2, revision=3, price="0.1111")])
        self.assertEqual(accounts.statement(self.db, self.month, 7)["total"], Decimal("290.67"))
        self.assertEqual(self.db.conn.execute("SELECT COUNT(*) FROM supplier_account_log").fetchone()[0], 3)

    def test_invalid_changes_rollback(self):
        self.cost(0)
        initial = self.view()["token"]
        for values in (
            dict(sku=4, price=1),
            dict(price=0),
            dict(price="1.00001"),
            dict(supplier=35),
            dict(price=2, supplier=8, items=[self.spu, dict(spu=3, unit_id=2)]),
        ):
            with self.assertRaises(ValueError):
                self.change(**values)
        self.assertEqual(self.view()["token"], initial)
        self.cost(10)
        with self.assertRaises(ValueError):
            accounts.change(self.db, 1, dict(token=initial, action="configure", items=[self.spu], supplier=8))
        self.cost(0)
        row = dict(id=1, revision=1, price=10)
        with self.assertRaises(ValueError):
            self.change("confirm", [row, row])
        self.assertEqual(self.view()["lines"][0]["state"], "pending")
        self.change("confirm", [row])
        with self.assertRaises(ValueError):
            self.change("confirm", [row])

    def ledger(self, body=None, sid=7):
        report = accounts.balances(self.db, self.month, 1, body)
        return next(a for a in report["accounts"] if a["id"] == sid)

    def entry(self, event, amount, **extra):
        import uuid

        return dict(
            token=self.ledger()["token"],
            supplier=7,
            request_id=uuid.uuid4().hex,
            note="对账凭证 123",
            event=event,
            amount=amount,
            date="2026-12-01",
            **extra,
        )

    def test_debt_cutoff_payment_and_reversal(self):
        self.cost(10)
        self.db.receive(2, day="2026-11-30")
        self.db.receive(3)
        self.assertIsNone(self.ledger()["due"])
        opening = self.entry("opening", "100")
        a = self.ledger(opening)
        self.assertEqual((a["due"], a["pending"]), (580, 0))
        self.assertEqual(len(self.ledger(opening)["events"]), 3)
        with self.assertRaises(ValueError):
            self.ledger(self.entry("opening", "50"))
        stale = self.entry("increase", "10")
        pay = self.entry("payment", "125.01", method="微信")
        a = self.ledger(pay)
        self.assertEqual(a["paid"], Decimal("125.01"))
        self.assertEqual(a["month_paid"], a["paid"])
        self.assertEqual(a["due"], Decimal("454.99"))
        self.assertEqual(a["events"][0]["balance_before"], 580)
        self.assertEqual(a["events"][0]["actor_name"], "内部人员")
        self.assertEqual(len(self.ledger(pay)["events"]), 4)
        with self.assertRaises(ValueError):
            self.ledger(stale)
        entry = a["events"][0]["id"]
        a = self.ledger(self.entry("reverse", "", entry=entry))
        self.assertEqual((a["due"], a["paid"]), (580, 0))
        self.assertTrue(a["events"][1]["reversed"])
        with self.assertRaises(ValueError):
            self.ledger(self.entry("reverse", "", entry=entry))
        self.assertIsNone(self.ledger(sid=8)["due"])

    def test_debt_tracks_price_changes_and_removals(self):
        self.ledger(self.entry("opening", "0"))

        def change(action, revision, price=1):
            self.change(action, [dict(id=1, revision=revision, price=price)])
            return self.ledger()

        self.assertEqual(change("confirm", 1, 10)["due"], 240)
        a = change("confirm", 2, 12)
        self.assertEqual(a["due"], 288)
        self.assertEqual(a["events"][0]["delta"], 48)
        self.assertEqual(a["events"][0]["actor_id"], 1)
        self.assertEqual(change("exclude", 3)["due"], 0)
        self.assertEqual(change("restore", 4)["due"], 288)
        self.db.conn.execute("UPDATE stock_document SET canceled_at='2026-12-13' WHERE id=1")
        self.db.conn.commit()
        self.assertEqual(self.ledger()["due"], 0)
        self.assertEqual(self.ledger()["events"][0]["actor_name"], "系统同步")

    def test_adjustment_controls(self):
        self.cost(0)
        self.ledger(self.entry("opening", "50"))
        self.assertEqual(self.ledger(self.entry("increase", "30"))["due"], 80)
        for invalid in (
            dict(amount="90"),
            dict(amount="0"),
            dict(amount="-10"),
            dict(amount="1.001"),
            dict(amount="100", note=""),
            dict(amount="20", date="2026-11-30"),
        ):
            with self.assertRaises(ValueError):
                self.ledger({**self.entry("payment", "10", method="现金"), **invalid})
        a = self.ledger(self.entry("decrease", "90", confirm_credit=True, actor_id=99))
        self.assertEqual((a["due"], a["paid"], a["adjustments"]), (-10, 0, -60))
        self.assertEqual(a["events"][0]["actor_id"], 1)
        a = self.ledger(self.entry("reverse", "", entry=a["events"][0]["id"]))
        self.assertEqual((a["due"], a["adjustments"]), (80, 30))

    def test_http(self):
        from flask import Flask
        from src.channels import http_api
        from src.channels.http_api import supplier_accounts as api

        app = Flask(__name__)
        api.register_supplier_accounts(app)
        client = app.test_client()
        base = "/api/supplier-accounts/"
        with (
            patch.object(api, "get_native_db_client", return_value=self.db),
            patch.object(http_api, "_current_web_user") as user,
        ):
            user.return_value = {"id": 1, "role": "staff"}
            for action in ("month", "change", "statement", "excel", "balances", "record"):
                self.assertEqual(client.post(base + action, json={}).status_code, 403)
            user.return_value = {"id": 1, "role": "admin", "is_admin": 1}
            params = dict(month=self.month, supplier=7)
            self.assertEqual(client.post(base + "month", json=params).status_code, 200)
            self.assertEqual(client.post(base + "excel", json=params).status_code, 409)
            token = client.post(base + "statement", json=params).json["data"]["token"]
            self.assertEqual(client.post(base + "excel", json=dict(**params, token=token)).status_code, 200)
            self.assertEqual(client.post(base + "balances", json=params).status_code, 200)
            opening = self.entry("opening", "100", actor_id=99)
            result = client.post(base + "record", json={**opening, "month": self.month})
            self.assertEqual(result.status_code, 200)
            party = next(p for p in result.json["data"]["accounts"] if p["id"] == 7)
            self.assertEqual(party["events"][-1]["actor_id"], 1)
            self.assertEqual(party["due"], "196.00")
