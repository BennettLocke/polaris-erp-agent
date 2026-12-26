import json
import os
import sqlite3
from contextlib import nullcontext
from pathlib import Path

import pytest

from src.channels import http_api
from src.engine.native_db import NativeDBClient
from src.services.business import flat_design, pouch, product_models
from src.services.business.products import ProductService


def test_blank_category_save_and_filter(monkeypatch):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.create_function("JSON_CONTAINS", 2, lambda raw, value: json.loads(value) in json.loads(raw))
    conn.executescript("""
        CREATE TABLE product_category(id,code,name,product_type);
        INSERT INTO product_category VALUES(9,'bag_blank','空白泡袋','bag');
        CREATE TABLE product_spu(id INTEGER PRIMARY KEY,title,product_type,default_category_id,default_supplier_id,
            case_pack_qty,purchase_policy,source,created_at,updated_at,available_colors,deleted_at);
        CREATE TABLE product_model_binding(spu_id,model_asset_id,model_config);
        CREATE TABLE product_sku(id INTEGER PRIMARY KEY,spu_id,sku_no,primary_category_id,category_ids,color,
            bag_type,unit_id,retail_price,min_price,max_price,cost_price,status,is_stock_item,purchase_policy,
            main_image_url,detail_image_urls,content_html,search_text,source,created_at,updated_at,deleted_at);
    """)

    class Cursor:
        def execute(self, sql, args):
            self.cursor = conn.execute(sql.replace("%s", "?").replace(" FOR UPDATE", ""), args)
            self.lastrowid = self.cursor.lastrowid

        def fetchone(self):
            row = self.cursor.fetchone()
            return dict(row) if row else None

    db = object.__new__(NativeDBClient)
    db.cursor = db.transaction = lambda: nullcontext(Cursor())
    db.product_sku_number_lock = lambda _: nullcontext()
    db._ensure_number_sequence_tables = lambda: None
    db._next_sku_no = lambda *a, **kw: "SJ106"
    db._default_is_stock_item_for_product = lambda *a: 1
    db._replace_product_media = lambda *a, **kw: None
    db.resolve_sku_id = lambda sku_id, **kw: sku_id
    monkeypatch.setattr(http_api, "get_product_service", lambda: ProductService(db))
    body = dict(title="V5", product_type="other", product_category_id=[9])
    for edit in ({}, {"id": 1, "base": {"1": {"spec": "红"}}}):
        with http_api.app.test_request_context("/api/product/save", method="POST", json={**body, **edit}):
            assert http_api.product_save_api().get_json()["code"] == 0
        assert conn.execute("SELECT product_type FROM product_spu").fetchone()[0] == "bag"
        where, args = db._sku_where(product_type="bag,bubble_bag", category_id=9)
        sql = "SELECT sp.id FROM product_spu sp JOIN product_sku s ON s.spu_id=sp.id WHERE " + where
        assert [r[0] for r in conn.execute(sql.replace("%s", "?"), args)] == [1]
    with pytest.raises(ValueError, match="泡袋"):
        db.save_product(dict(body, flat_design={"faces": []}))
    conn.close()


@pytest.mark.parametrize("kind", ["bag", "bubble_bag"])
def test_no_legacy_bag_faces(kind):
    assert flat_design.resolve(dict(product_type=kind, length_mm=55, width_mm=150), {"faces":[{}]}) is None


@pytest.mark.skipif(not os.getenv("POUCH_GLB"), reason="Set POUCH_GLB to the V5 reference file")
def test_pouch_v5():
    path = Path(os.environ["POUCH_GLB"])
    data = product_models.validate_model_file(path)
    assert data["sha256"] == "741de8da521bda187321362330298d89e102cea3e9688078316dc4317ce23e89"
    assert data["animation_count"] == 0 and data["modelFamily"] == "pouch"
    assert data["linkedMaterialIndices"] == list(range(6))
    assert [r["widthMm"] for r in data["designRegions"]] == [55, 22.5, 27.5, 25, 25]
    assert all(r["heightMm"] == 150 and r["insetMm"] == r["bleedMm"] == 0 for r in data["designRegions"])
    doc, _ = product_models._parse_glb(path.read_bytes())
    doc["nodes"][1]["extras"]["width_mm"] = 54
    with pytest.raises(ValueError, match="正面"):
        pouch.identify(doc)
