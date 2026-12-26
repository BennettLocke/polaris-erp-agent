from unittest.mock import MagicMock
from decimal import Decimal

import pytest

from src.channels import http_api
from src.services.business.sales import SalesService
from tests.test_pouch_config import store, client, config
from src.services.business import making_projects as mp, model_proof
from src.engine.native_db import NativeDBClient

URL = "/api/making/projects"
QUOTE = "/api/making/quote"
SMALL = dict(project_code=mp.SMALL, bag_style="center_seal", color_name="朱红", qty=500, sides=2)
FACTORY = dict(project_code=mp.FACTORY, bag_style="side_seal", color_name="松针绿", qty=5000, sides=2)


def test_projects(client, config, store):
    items = client.get(URL).get_json()["data"]
    assert items == model_proof.catalog(store, workspace=True)["makingProjects"]
    small, factory = items
    assert small["models"] == factory["models"]
    assert small["models"]["center_seal"]["asset_id"] == 3
    assert small["bag_styles"] == ["center_seal", "side_seal"]
    body = dict(config=small["config"], bag_styles=["center_seal"])
    body["config"]["colors"][0]["name"] = "火红"
    body["config"]["tiers"][1]["single_side_price"] = .71
    path = URL + "/" + mp.SMALL
    assert client.put(path, json=body).status_code == 200
    saved, other = client.get(URL).get_json()["data"]
    assert saved["config"] == body["config"] and other == factory
    assert client.get("/api/pouch/config/9").get_json()["data"] == config
    order = dict(SMALL, color_name="火红", sides=1)
    assert client.post(QUOTE, json=order).get_json()["data"]["total_price"] == 355
    assert client.post(QUOTE, json=SMALL).status_code == 400
    assert client.post(QUOTE, json=dict(order, bag_style="side_seal")).status_code == 400
    body["config"]["colors"][0]["hex"] = "#xyz"
    assert client.put(path, json=body).status_code == 400
    assert client.put(path, json=dict(config=factory["config"], bag_styles=["side_seal"])).status_code == 400


def test_factory(client, config):
    order = dict(FACTORY, color_name="自定蓝")
    data = client.post(QUOTE, json=order).get_json()["data"]
    assert data["total_price"] == 1600 and data["sku_id"] is None
    assert client.post(QUOTE, json=dict(order,qty=2999)).get_json()["data"]["min_qty_warning"]
    factory = client.get(URL).get_json()["data"][1]
    factory["config"]["allow_custom_color"] = False
    assert client.put(URL+"/"+mp.FACTORY, json=dict(config=factory["config"], bag_styles=factory["bag_styles"])).status_code == 200
    assert client.post(QUOTE, json=order).status_code == 400


def test_side_seal_model_auto_binding(client, config, store):
    import json
    from src.services.business import pouch

    side_meta = pouch.metadata("side_seal")
    side_mats = json.dumps(pouch.pack([], side_meta))
    # 1. Bound by seal_style in materials_json even when SPU title has no "侧封"
    store.conn.execute(
        "INSERT INTO product_spu(id,title,status,product_type) VALUES(19,'15CM 武夷岩茶泡袋','active','bag')"
    )
    store.conn.execute(
        "INSERT INTO product_sku(id,spu_id,sku_no,color,status,is_listed) VALUES(16,19,'SJ919','墨绿','active',1)"
    )
    store.conn.execute(
        "INSERT INTO product_model_asset(id,sha256,byte_size,url,materials_json) VALUES(13,?,200,'https://oss.example/side.glb',?)",
        ("s" * 64, side_mats),
    )
    store.conn.execute(
        "INSERT INTO product_model_binding(spu_id,model_asset_id,model_config) VALUES(19,13,?)",
        (json.dumps(dict(sku_colors={"16": "#29594C"})),),
    )
    items = client.get(URL).get_json()["data"]
    small = items[0]
    assert small["models"]["center_seal"]["asset_id"] == 3
    assert small["models"]["side_seal"] == dict(asset_id=13, spu_id=19, url="https://oss.example/side.glb")
    sku_styles = {s["id"]: s["bag_style"] for s in small["skus"]}
    assert sku_styles[6] == "center_seal" and sku_styles[16] == "side_seal"

    # 2. Bound by "侧封" in title even when legacy materials_json omits seal_style
    store.conn.execute("UPDATE product_spu SET title='15CM 侧封泡袋' WHERE id=19")
    store.conn.execute(
        "UPDATE product_model_asset SET materials_json=? WHERE id=13",
        (json.dumps(dict(model_family="pouch", materials=[])),),
    )
    items_by_title = client.get(URL).get_json()["data"]
    assert items_by_title[0]["models"]["side_seal"]["asset_id"] == 13


def test_mixed_sales_transaction(client, config, store, monkeypatch):
    store.conn.executescript("""
        CREATE TABLE party(id,name,is_monthly_customer,deleted_at);
        INSERT INTO party VALUES(1,'客户',0,NULL);
        CREATE TABLE sales_order(id INTEGER PRIMARY KEY,sales_no,customer_id,customer_name_snapshot,status,
            pay_type,pay_status,total_quantity,goods_amount,receivable_amount,source,created_by_user_id,
            sales_at,created_at,updated_at);
        CREATE TABLE sales_order_item(id INTEGER PRIMARY KEY,sales_order_id,line_no,sku_id,sku_no_snapshot,
            title_snapshot,color_snapshot,warehouse_id,unit_id,quantity,unit_price,amount,price_source,
            remember_price,created_at,cost_price_snapshot,price_reference_item_id);
    """)
    execute = store.execute

    def adapter(sql,args):
        execute(sql,[float(x) if isinstance(x,Decimal) else x for x in args])
        store.lastrowid = store.cursor.lastrowid

    store.execute = adapter
    db = MagicMock()
    db.transaction = store.transaction
    db._ledger_no.return_value = "SO1"
    db._operator_user_id.return_value = 1
    db._get_sku_for_update.return_value = dict(unit_id=1,title="礼盒",sku_no="BOX")
    db.resolve_sku_id.return_value = 99
    db._sku_tracks_inventory.return_value = False
    db.create_sales_order.side_effect = lambda **kw: NativeDBClient.create_sales_order(db, **kw)
    service = SalesService(db)
    monkeypatch.setattr(service, "price_preview", lambda **kw: dict(policy="off", price=50))
    monkeypatch.setattr(http_api, "get_sales_service", lambda: service)
    lines = [
        dict(making=SMALL,buy_number=500,price=.75,product_id=6,making_total=375),
        dict(making=FACTORY,buy_number=5000,price=.28,product_id=0,making_total=1600),
        dict(product_id=99,buy_number=1,price=50,price_policy="off"),
    ]
    def submit():
        return NativeDBClient.create_sales_order(db, customer_id=1, warehouse_id=2, products=lines)
    assert submit()["code"] == 0
    rows = store.conn.execute("SELECT * FROM sales_order_item ORDER BY line_no").fetchall()
    assert [r["sku_id"] for r in rows] == [6,0,99]
    assert "版费" in rows[1]["title_snapshot"] and rows[1]["amount"] == 1600
    assert store.conn.execute("SELECT goods_amount FROM sales_order").fetchone()[0] == 2025
    assert db._change_inventory.call_count == 1 and db._change_inventory.call_args.args[4] == -500
    lines[0]["price"] = .01
    with pytest.raises(ValueError):
        submit()
    assert store.conn.execute("SELECT COUNT(*) FROM sales_order").fetchone()[0] == 1

    # Start with a regular gift box and append both projects through the manual sales API.
    lines[0]["price"] = .75
    result = client.post("/api/sales/add", json=dict(customer_id=1, warehouse_id=2,
                                                     products=[lines[2], lines[0], lines[1]]))
    assert result.status_code == 200 and result.json["code"] == 0
    sale = result.json["data"]["sales_id"]
    mixed = store.conn.execute("SELECT * FROM sales_order_item WHERE sales_order_id=? ORDER BY line_no", (sale,)).fetchall()
    assert [r["sku_id"] for r in mixed] == [99, 6, 0]
    assert [r["amount"] for r in mixed] == [50, 375, 1600]
    assert store.conn.execute("SELECT goods_amount FROM sales_order WHERE id=?", (sale,)).fetchone()[0] == 2025