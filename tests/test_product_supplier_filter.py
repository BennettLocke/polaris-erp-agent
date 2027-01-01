"""Exercise the real catalog SQL through the HTTP permission boundary."""
import json
import re
import sqlite3

import pytest

from src.channels import http_api as web
from src.engine.native_db import NativeDBClient
from src.services.business.products import ProductService


class Catalog(NativeDBClient):
    def __new__(cls):
        return object.__new__(cls)  # Isolate the fixture from the production singleton.
    def __init__(self):
        self.sql = []
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.create_function("JSON_CONTAINS", 2, lambda ids, i: int(i) in json.loads(ids))
        self.conn.create_function("CONCAT", 2, lambda a, b: f"{a}{b}")
        self.conn.create_function("JSON_LENGTH", 2, lambda *_: 0)
        self.conn.create_function("JSON_UNQUOTE", 1, lambda value: value)
        self.conn.create_function("REGEXP", 2, lambda pattern, value: bool(re.search(pattern, value)))
        self.conn.executescript("""
            CREATE TABLE product_spu(id INTEGER PRIMARY KEY, title, product_type, default_supplier_id,
                deleted_at, series, size_label, available_colors, case_pack_qty, default_category_id,
                inventory_policy, purchase_policy, length_mm, width_mm);
            CREATE TABLE product_sku(id INTEGER PRIMARY KEY, spu_id, primary_category_id, is_listed,
                status DEFAULT 'active', category_ids DEFAULT '[]', is_stock_item DEFAULT 1,
                deleted_at, sku_no, color, search_text, bag_type, tea_type, material_type, service_type,
                unit_id, min_purchase_qty, min_purchase_unit_id, inventory_policy, purchase_policy,
                default_warehouse_id, retail_price, min_price, max_price, cost_price, price_note,
                is_sellable, main_image_url, detail_image_urls, content_html, created_at, updated_at);
            CREATE TABLE party(id INTEGER PRIMARY KEY, name, status, kind DEFAULT 'supplier', deleted_at);
            CREATE TABLE product_alias(target_type,target_id,alias,normalized_alias,is_enabled);
            CREATE TABLE product_category(id,parent_id,code,name,product_type,inventory_policy,sort_order,
                is_enabled DEFAULT 1,icon,icon_active,realistic_images,big_images);
            CREATE TABLE product_unit(id,name);
            CREATE TABLE inventory_balance(sku_id,quantity);
            CREATE TABLE product_media(spu_id,sku_id,media_type,is_active,url,sort_order,id);
            CREATE TABLE system_setting(setting_key,setting_value);
            CREATE TABLE product_model_binding(spu_id,model_asset_id);
            CREATE TABLE product_model_asset(id,deleted_at);
            INSERT INTO product_category(id,name,product_type) VALUES
                (1,'岩茶泡袋','bag'),(2,'礼盒','gift_box'),(3,'纯色泡袋','bag');
            INSERT INTO party(id,name,status) VALUES (7,'星河包装厂','disabled'),(8,'山海_100%厂','active');
            INSERT INTO product_spu(id,title,product_type,default_supplier_id) VALUES
                (1,'岩茶云雾15cm泡袋','bag',7),(2,'岩茶春晓泡袋','bag',NULL),
                (3,'春晓礼盒','gift_box',7),(4,'纯色泡袋','bag',8),(5,'岩茶晚霞泡袋','bag',7);
            INSERT INTO product_sku(id,spu_id,primary_category_id,is_listed) VALUES
                (1,1,1,1),(2,1,1,0),(3,2,1,1),(4,3,2,1),(5,4,3,1),(6,5,1,0);
            INSERT INTO product_alias VALUES ('sku',1,'长泡袋','长泡袋',1);
        """)

    def query(self, sql, params=()):
        self.sql.append(sql)
        return [dict(row) for row in self.conn.execute(sql.replace("%s", "?"), params)]


@pytest.fixture
def catalog(monkeypatch):
    db = Catalog()
    service = ProductService(db)
    monkeypatch.setattr(web, "get_product_service", lambda: service)
    monkeypatch.setattr(web, "_current_web_user", lambda: dict(id=1, is_admin=1))
    yield db
    db.conn.close()


def listing(**params):
    response = web.app.test_client().get("/api/product/list", query_string={"supplier_counts": 1, **params})
    assert response.status_code == 200, response.json
    return response.json["data"]


def test_grouped_counts_paging_and_disabled_supplier(catalog):
    data = listing(supplier_id=7, page_size=1, page=2, listed_state="listed")
    assert data["total"] == 2 and data["list"][0]["spu_id"] == 1
    assert data["list"][0]["default_supplier_name"] == "星河包装厂"
    assert {r["id"]: r["total"] for r in data["supplier_counts"]} == {7: 2, None: 1, 8: 1}
    assert sum("COUNT(*)" in sql for sql in catalog.sql) == 1
    data = listing(category_id=1, supplier_filter="unset", listed_state="listed", stock_mode="stock")
    assert [r["spu_id"] for r in data["list"]] == [2]
    assert {r["id"]: r["total"] for r in data["supplier_counts"]} == {7: 1, None: 1}
    assert listing(category_id=1, supplier_id=7, listed_state="unlisted")["total"] == 1
    assert listing(product_type="gift_box", supplier_id=8)["total"] == 0
    assert listing(supplier_id=7, supplier_counts=0, category_id=1)["total"] == 2


def test_terms_aliases_and_literal_patterns(catalog):
    for keyword in ("星河  岩茶", "星河　泡袋", "星河 长泡袋", "长泡袋"):
        assert [r["spu_id"] for r in listing(keyword=keyword, listed_state="listed")["list"]] == [1]
    assert listing(keyword="_100%")["total"] == 1
    assert listing(keyword="星河' OR 1=1")["total"] == 0
    assert listing(keyword="星河", category_id=1)["total"] == 2


def test_employee_cannot_probe_supplier(catalog, monkeypatch):
    monkeypatch.setattr(web, "_current_web_user", lambda: dict(id=2, is_admin=0))
    for group in (0, 1):
        baseline = listing(group=group)
        assert "supplier" not in str(baseline) and "manufacturer" not in str(baseline)
        assert listing(group=group, supplier_id=7) == listing(group=group, supplier_filter="unset") == baseline
        assert listing(group=group, keyword="星河 泡袋")["total"] == 0
    assert not any("FROM party" in sql for sql in catalog.sql)
    assert not catalog.product_search("星河")
    assert not catalog.product_list(keyword="星河", listed_only=True, group=True)[1]
