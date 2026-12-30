"""Exercise Flask → SalesService → NativeDBClient using a temporary SQLite database."""
from contextlib import contextmanager
from decimal import Decimal
from html import escape
import sqlite3

from src.channels import http_api
from src.engine.native_db import NativeDBClient
from src.services.business.sales import SalesService


class SalesDatabase(NativeDBClient):
    """Adapt MySQL placeholders and row locks. Keep the actual sales reads and writes."""

    def __new__(cls, path):
        return object.__new__(cls)

    def __init__(self, path):
        self.conn = sqlite3.connect(path)
        self.conn.row_factory = lambda cursor, row: dict(zip([c[0] for c in cursor.description], row))
        self.conn.executescript("""
            CREATE TABLE party(id, name, is_monthly_customer, deleted_at, phone, address, contact_name);
            INSERT INTO party VALUES (1,'春山茶业',0,NULL,'','','');
            CREATE TABLE auth_user(id, display_name, username);
            CREATE TABLE warehouse(id, name);
            CREATE TABLE product_sku(id, spu_id, main_image_url, title, inventory_policy, unit_id);
            INSERT INTO product_sku VALUES (1,1,'','春山茶礼盒','none',1);
            CREATE TABLE sales_order(id INTEGER PRIMARY KEY, sales_no, customer_id, customer_name_snapshot,
                status, pay_type, pay_status, total_quantity, goods_amount, receivable_amount, source,
                created_by_user_id, sales_at, created_at, updated_at, note, canceled_by_user_id,
                deleted_by_user_id, discount_amount DEFAULT 0, settlement_ledger_id);
            CREATE TABLE sales_order_item(id INTEGER PRIMARY KEY, sales_order_id, line_no, sku_id,
                sku_no_snapshot, title_snapshot, color_snapshot, warehouse_id, unit_id, quantity,
                unit_price, amount, cost_price_snapshot, price_source, remember_price,
                price_reference_item_id, created_at);
            CREATE TABLE inventory_ledger(id, ledger_no, biz_type, change_qty, before_qty, after_qty,
                note, occurred_at, warehouse_id, operator_user_id, biz_id);
            CREATE TABLE sales_order_price_log(id INTEGER PRIMARY KEY, sales_order_id, sales_order_item_id,
                sku_id, old_unit_price, new_unit_price, quantity, old_amount, new_amount, operator_user_id,
                note, created_at);
            CREATE TABLE print_template(id, document_type, is_enabled, is_default);
            INSERT INTO print_template VALUES (1,'sales_order',1,1);
        """)

    @contextmanager
    def transaction(self):
        with self.conn:
            yield self

    def execute(self, sql, args=()):
        sql = sql.replace("%s", "?").replace("FOR UPDATE", "")
        self.cursor = self.conn.execute(sql, [str(x) if isinstance(x, Decimal) else x for x in args])
        self.lastrowid = self.cursor.lastrowid

    def fetchone(self):
        return self.cursor.fetchone()

    def fetchall(self):
        return self.cursor.fetchall()

    def query(self, sql, args=()):
        self.execute(sql, args)
        return self.fetchall()

    def product_info(self, pid):
        return self.query("SELECT * FROM product_sku WHERE id=?", (pid,))[0]

    def _ensure_operator_columns(self):
        pass

    _ensure_party_columns = _ensure_sales_delete_columns = _ensure_operator_columns
    _ensure_system_settings_tables = _ensure_sales_price_columns = _ensure_print_tables = _ensure_operator_columns
    _allow_negative_stock = lambda self, cursor: False
    _default_out_warehouse_id = lambda self, cursor: 1
    resolve_sku_id = lambda self, pid, cursor: pid
    _get_sku_for_update = lambda self, cursor, pid, **kwargs: self.product_info(pid)


def test_sales_note_round_trip(tmp_path, monkeypatch):
    db = SalesDatabase(tmp_path / "sales.db")
    service = SalesService(db)
    monkeypatch.setattr(service, "price_preview", lambda **kwargs: {"policy": "off"})
    monkeypatch.setattr(http_api, "get_sales_service", lambda: service)
    monkeypatch.setattr(http_api, "_current_web_user", lambda: {"id": 7})
    monkeypatch.setattr(http_api.app, "before_request_funcs", {})
    client = http_api.app.test_client()
    original = "周五送达\n请附 <>&\"' 礼卡"
    response = client.post("/api/sales/add", json={
        "customer_id": 1, "warehouse_id": 1, "note": original,
        "products": [{"product_id": 1, "buy_number": 2, "price": 20}],
    })
    assert response.status_code == 200, response.json
    url = f"/api/sales/{response.json['data']['id']}"

    def check(note):
        assert db.query("SELECT note FROM sales_order")[0]["note"] == note
        assert db.sales_cards()[0][0]["note"] == note
        assert client.get(url + "/detail").json["data"]["note"] == note
        preview = client.get(url + "/print-html?auto=0")
        assert preview.status_code == 200 and preview.cache_control.no_store
        assert f'<b>备注：</b><span>{escape(note)}</span>' in preview.get_data(as_text=True)
        assert client.get(url + "/merge-candidates").json["data"]["orders"][0]["note"] == note

    def save(price, **changes):
        items = [{"item_id": 1, "unit_price": price}] if price else []
        result = client.patch(url + "/prices", json={"items": items, **changes})
        assert result.status_code == 200, result.json
        return result.json["data"]["changed_count"]

    check(original)
    updated = "改送仓库\n纸箱 <>&\"'"
    rejected = client.patch(url + "/prices", json={
        "items": [{"item_id": 999, "unit_price": 25}], "note": "不能写入",
    })
    assert rejected.status_code == 400
    check(original)
    assert save(25, note=updated) == 1
    check(updated)
    assert save(26) == 1
    check(updated)
    assert save(26, note="自提") == 0
    check("自提")
    assert save(None, note="") == 0
    check("")
    assert db.query("SELECT note, operator_user_id FROM sales_order_price_log ORDER BY id") == [
        {"note": updated, "operator_user_id": 7}, {"note": None, "operator_user_id": 7},
    ]
    db.conn.close()
