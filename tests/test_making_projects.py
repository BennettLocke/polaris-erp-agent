import json
from unittest.mock import MagicMock
from decimal import Decimal

import pytest

from src.channels import http_api
from src.services.business.sales import SalesService
from tests.test_pouch_config import store, client, config
from tests.test_studio import client as studio_client, login
from src.services.business import making_projects as mp, model_proof
from src.engine.native_db import NativeDBClient

URL = "/api/making/projects"
QUOTE = "/api/making/quote"
SMALL = dict(project_code=mp.SMALL, bag_style="center_seal", color_name="朱红", qty=500, sides=2)
FACTORY = dict(project_code=mp.FACTORY, bag_style="side_seal", color_name="松针绿", qty=5000, sides=2)


@pytest.mark.parametrize("order,qty,sides,price", [
    (SMALL, 1, 1, .25), (SMALL, 499, 2, .30), (SMALL, 500, 1, .20), (SMALL, 10000, 2, .25),
    (FACTORY, 1000, 2, .56), (FACTORY, 1999, 2, .56), (FACTORY, 2000, 2, .38),
    (FACTORY, 2999, 2, .38), (FACTORY, 3000, 2, .30), (FACTORY, 4999, 2, .30),
    (FACTORY, 5000, 2, .23), (FACTORY, 9999, 2, .23), (FACTORY, 10000, 2, .18),
    (FACTORY, 12500, 2, .18),
])
def test_default_quote_without_service_products(client, config, order, qty, sides, price):
    data = client.post(QUOTE, json=dict(order, qty=qty, sides=sides)).json["data"]
    assert data["sku_id"] == (6 if order is SMALL else 0)
    assert data["is_stock_item"] == int(order is SMALL)
    assert "pricing_sku_id" not in data and data["unit_price"] == price
    assert data["total_price"] == round(price * qty, 2) and data["plate_fee"] == 0


def test_existing_palette_without_prices(client, config, store):
    import json

    old = dict(bag_styles=["center_seal"], config=dict(enabled=True, colors=config["small_machine"]["colors"]))
    store.conn.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES(?,?)",
                       (mp.PREFIX + mp.SMALL, json.dumps(old)))
    quote = client.post(QUOTE, json=SMALL).json["data"]
    assert quote["unit_price"] == .25 and quote["sku_id"] == 6


@pytest.mark.parametrize("tiers", [
    [], [dict(min_qty=n, unit_price=.1) for n in (1, 1)],
    *[[dict(min_qty=n, unit_price=.1)] for n in (0, -1, True, 1.5)],
    *[[dict(min_qty=1, unit_price=p)] for p in (-1, None, "bad", .123, True, float("inf"))],
])
def test_invalid_tiers(client, config, tiers):
    factory = client.get(URL).json["data"][1]
    body = dict(config=dict(factory["config"], tiers=tiers), bag_styles=factory["bag_styles"])
    assert client.put(URL+"/"+mp.FACTORY, json=body).status_code == 400
    assert client.get(URL).json["data"][1] == factory


def test_factory_tiers(client, config):
    factory = client.get(URL).json["data"][1]
    tiers = [dict(min_qty=3500, unit_price=0), dict(min_qty=1250, unit_price=.41)]
    body = dict(config=dict(factory["config"], tiers=tiers), bag_styles=factory["bag_styles"])
    assert client.put(URL+"/"+mp.FACTORY, json=body).status_code == 200
    saved = client.get(URL).json["data"][1]["config"]
    assert saved["min_qty"] == 1250
    assert saved["tiers"] == [
        dict(t, max_qty=end, double_color_price=0, triple_color_price=0)
        for t, end in [(tiers[1], 3499), (tiers[0], None)]
    ]
    assert client.post(QUOTE, json=dict(FACTORY, qty=1249)).json["data"]["min_qty_warning"]
    assert client.post(QUOTE, json=dict(FACTORY, qty=3499)).json["data"]["unit_price"] == .41
    assert client.post(QUOTE, json=FACTORY).status_code == 400


def test_tea(client):
    tea = client.get(URL).json["data"][2]
    assert set(tea) == {"code", "name", "config", "tiers", "saved"}
    assert tea["config"] == dict(enabled=True, unit="斤", note="", tiers=[dict(min_qty=0, unit_price=3)])
    order = dict(project_code=mp.TEA_MACHINE, qty=.5)
    assert client.post(QUOTE, json=order).json["data"]["total_price"] == 1.5
    for qty in (0, -1, .0001, True, "3"):
        assert client.post(QUOTE, json=dict(order, qty=qty)).status_code == 400
    tiers = [dict(min_qty=2.5, unit_price=2.01), dict(min_qty=0, unit_price=4)]
    body = dict(config=dict(enabled=True, unit="公斤", note="分装", tiers=tiers))
    path = URL+"/"+mp.TEA_MACHINE
    assert client.put(path, json=body).status_code == 200
    assert client.get(URL).json["data"][2]["config"] == dict(body["config"], tiers=tiers[::-1])
    assert client.post(QUOTE, json=dict(order, qty=2.499)).json["data"]["total_price"] == 10
    assert client.post(QUOTE, json=dict(order, qty=2.5)).json["data"]["total_price"] == 5.03
    assert client.post(QUOTE, json=dict(order, unit="斤")).status_code == 400
    tiers.pop()
    assert client.put(path, json=body).status_code == 200
    assert client.post(QUOTE, json=order).json["data"]["min_qty_warning"]
    body["config"]["enabled"] = False
    assert client.put(path, json=body).status_code == 200
    assert client.post(QUOTE, json=dict(order, qty=3)).status_code == 400


@pytest.mark.parametrize("legacy", ["tea", "tea_packing"])
def test_old_tea_settings_only_apply_to_machine(client, store, legacy):
    import json

    cfg = dict(enabled=True, unit="公斤", note="旧配置", tiers=[dict(min_qty=0, unit_price=7)])
    store.conn.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES(?,?)",
                       (mp.PREFIX + legacy, json.dumps(dict(config=cfg))))
    machine, manual = client.get(URL).json["data"][2:4]
    assert machine["config"] == cfg
    assert manual["config"]["unit"] == "斤" and manual["tiers"][0]["unit_price"] == 0
    cfg["unit"] = "袋"
    assert client.put(URL+"/"+mp.TEA_MACHINE, json=dict(config=cfg)).status_code == 200
    assert client.get(URL).json["data"][2]["config"] == cfg


def test_zero_tea_tiers_block_quotes(client):
    machine, manual = client.get(URL).json["data"][2:4]
    assert [machine["name"], manual["name"]] == ["机器包茶", "手工包茶"]
    assert manual["config"] == dict(enabled=True, unit="斤", note="", tiers=[dict(min_qty=0, unit_price=0)])
    for project in (machine, manual):
        order = dict(project_code=project["code"], qty=.5)
        cfg = dict(project["config"], tiers=[dict(min_qty=0, unit_price=0), dict(min_qty=1.5, unit_price=4)])
        assert client.put(URL+"/"+project["code"], json=dict(config=cfg)).status_code == 200
        blocked = client.post(QUOTE, json=order)
        assert blocked.status_code == 400 and project["name"]+"暂未设置单价" in blocked.json["msg"]
        assert client.post(QUOTE, json=dict(order, qty=1.5)).json["data"]["total_price"] == 6


def test_wrap_settings_and_quote(client, store):
    path = URL + "/" + mp.WRAP
    wrap = client.get(URL).json["data"][4]
    assert wrap["name"] == "烫膜" and "tiers" not in wrap
    cfg = wrap["config"]
    specs = cfg["specs"]
    assert cfg["enabled"] and cfg["unit"] == "个"
    assert [s["name"] for s in specs] == ["3小盒", "6小盒", "半斤", "单独小盒子"]
    assert all(s["unit_price"] == 0 for s in specs)
    assert len({s["code"] for s in specs}) == 4
    order = dict(project_code=mp.WRAP, spec_code=specs[0]["code"], qty=10)
    blocked = client.post(QUOTE, json=order)
    assert blocked.status_code == 400 and "该规格暂未设置单价" in blocked.json["msg"]
    for invalid in ([], [dict(specs[0], name="  ")], [dict(specs[0], unit_price=-1)],
                    [specs[0], dict(specs[1], name=" 3小盒 ")], [specs[0], dict(specs[1], code=specs[0]["code"])]):
        assert client.put(path, json=dict(config=dict(cfg, specs=invalid))).status_code == 400
    removed = specs.pop()
    specs[0].update(name="三盒装", unit_price=.29)
    specs.append(dict(code="gift", name="礼盒", unit_price=1.21))
    cfg.update(unit="套", note="热缩膜")
    assert client.put(path, json=dict(config=cfg)).status_code == 200
    assert client.get(URL).json["data"][4]["config"] == cfg
    assert store.conn.execute("SELECT setting_key FROM system_setting_log").fetchone()[0] == mp.PREFIX + mp.WRAP
    assert client.post(QUOTE, json=order).json["data"]["total_price"] == 2.9
    for change in [dict(qty=0), dict(qty=1.5), dict(qty=True), dict(spec_code=removed["code"]),
                   dict(spec_name="3小盒"), dict(unit="个")]:
        assert client.post(QUOTE, json=dict(order, **change)).status_code == 400
    cfg["enabled"] = False
    assert client.put(path, json=dict(config=cfg)).status_code == 200
    assert client.post(QUOTE, json=order).status_code == 400


def test_bag_uv_specs(client, store):
    wrap, uv = client.get(URL).json["data"][4:6]
    assert uv["code"] == mp.BAG_UV and uv["name"] == "提袋UV"
    cfg = uv["config"]
    assert cfg["enabled"] and cfg["unit"] == "个"
    assert [(s["name"], s["unit_price"]) for s in cfg["specs"]] == [("单面UV", 0), ("双面UV", 0)]
    for spec in cfg["specs"]:
        order = dict(project_code=mp.BAG_UV, spec_code=spec["code"], qty=1)
        blocked = client.post(QUOTE, json=order)
        assert blocked.status_code == 400 and "该规格暂未设置单价" in blocked.json["msg"]
    cfg["specs"][1]["unit_price"] = .51
    cfg.update(unit="套", note="提袋")
    assert client.put(URL+"/"+mp.BAG_UV, json=dict(config=cfg)).status_code == 200
    items = client.get(URL).json["data"]
    assert items[4] == wrap and items[5]["config"] == cfg
    assert store.conn.execute("SELECT setting_key FROM system_setting_log").fetchone()[0] == mp.PREFIX + mp.BAG_UV
    assert client.post(QUOTE, json=dict(order, qty=3)).json["data"]["total_price"] == 1.53
    for qty in (0, .5, True):
        assert client.post(QUOTE, json=dict(order, qty=qty)).status_code == 400


def test_label_tiers(client, store):
    path = URL+"/"+mp.LABEL
    label = client.get(URL).json["data"][6]
    assert label["code"] == mp.LABEL and label["name"] == "标签"
    cfg = label["config"]
    assert cfg["enabled"] and cfg["unit"] == "张"
    assert cfg["tiers"] == [dict(min_qty=1, max_qty=19, unit_price=5), dict(min_qty=20, max_qty=None, unit_price=4)]

    def quote(qty):
        return client.post(QUOTE, json=dict(project_code=mp.LABEL, qty=qty))

    for qty, price, total in [(1, 5, 5), (19, 5, 95), (20, 4, 80), (25, 4, 100)]:
        data = quote(qty).json["data"]
        assert data["unit_price"] == price and data["total_price"] == total and data["title"] == "标签"
    for qty in (0, -1, 2.5, True):
        assert quote(qty).status_code == 400
        assert client.put(path, json=dict(config=dict(cfg, tiers=[dict(min_qty=qty, unit_price=2)]))).status_code == 400
    cfg["tiers"].append(dict(min_qty=10, unit_price=0))
    assert client.put(path, json=dict(config=cfg)).status_code == 200
    saved = client.get(URL).json["data"][6]["config"]
    assert [t["max_qty"] for t in saved["tiers"]] == [9, 19, None]
    assert quote(10).status_code == 400 and "标签暂未设置单价" in quote(19).json["msg"]
    saved.update(unit="份", note="定制", tiers=[dict(min_qty=2, unit_price=3.25)])
    assert client.put(path, json=dict(config=saved)).status_code == 200
    assert quote(1).json["data"]["min_qty_warning"]
    assert quote(20).json["data"]["total_price"] == 65
    assert store.conn.execute("SELECT COUNT(*) FROM system_setting_log WHERE setting_key=?",
                              (mp.PREFIX + mp.LABEL,)).fetchone()[0] == 2


def test_projects(client, config, store):
    items = client.get(URL).get_json()["data"]
    assert items == model_proof.catalog(store, workspace=True)["makingProjects"]
    small, factory, *tea = items
    assert small["models"] == factory["models"]
    assert small["models"]["center_seal"]["asset_id"] == 3
    assert small["bag_styles"] == ["center_seal", "side_seal"]
    body = dict(config=small["config"], bag_styles=["center_seal"])
    body["config"]["colors"][0]["name"] = "火红"
    body["config"]["tiers"].append(dict(min_qty=400, single_side_price=.71, double_side_price=.75))
    path = URL + "/" + mp.SMALL
    assert client.put(path, json=body).status_code == 200
    saved, other, *third = client.get(URL).get_json()["data"]
    assert saved["config"]["tiers"][1]["max_qty"] == 499
    assert other == dict(factory, bag_styles=["center_seal"])
    assert third == [dict(t, bag_styles=["center_seal"]) if "bag_styles" in t else t for t in tea]
    assert client.get("/api/pouch/config/9").get_json()["data"] == config
    order = dict(SMALL, color_name="火红", sides=1, qty=450)
    assert client.post(QUOTE, json=order).get_json()["data"]["total_price"] == 319.5
    store.conn.execute("UPDATE product_sku SET retail_price=999 WHERE id=6")
    assert client.post(QUOTE, json=order).json["data"]["total_price"] == 319.5
    assert client.post(QUOTE, json=SMALL).status_code == 400
    assert client.post(QUOTE, json=dict(order, bag_style="side_seal")).status_code == 400
    body["config"]["colors"][0]["hex"] = "#xyz"
    assert client.put(path, json=body).status_code == 400
    assert client.put(path, json=dict(config=factory["config"], bag_styles=["side_seal"])).status_code == 400


def test_no_stock_policy_and_unbound_color(client, config, store):
    store.conn.execute("UPDATE product_sku SET inventory_policy='none' WHERE id=6")
    data = client.post(QUOTE, json=SMALL).json["data"]
    assert data["sku_id"] == 6 and data["is_stock_item"] == 0
    items = client.get(URL).json["data"]
    with pytest.raises(ValueError, match="关联空白袋"):
        mp.sales_line(items, dict(making=dict(SMALL, color_name="原色（未关联）"), product_id=0,
                                  buy_number=500, price=.75, making_total=375))


def test_factory(client, config):
    order = dict(FACTORY, color_name="自定蓝")
    data = client.post(QUOTE, json=order).get_json()["data"]
    assert data["total_price"] == 1150 and data["sku_id"] == 0
    assert client.post(QUOTE, json=dict(order,qty=999)).get_json()["data"]["min_qty_warning"]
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
    assert small["models"]["side_seal"] == dict(asset_id=13, spu_id=19, url="https://oss.example/side.glb",
        model_asset_id=13, style_code="side_seal", seal_style="side_seal", label="15CM 侧封泡袋",
        sku_ids=[16], sku_colors={"16": "#29594C"})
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


def add_model(store, spu, seal, title):
    from src.services.business import pouch, product_models
    from tests.test_packaging_v3 import package, glb

    doc = package("pouch")
    doc["asset"]["extras"]["sealStyle"] = seal
    meta = product_models.validate_model_bytes(glb(doc))
    asset, sku = spu + 100, spu + 200
    store.conn.execute("INSERT INTO product_spu(id,title,status,product_type) VALUES(?,?,'active','bag')", (spu, title))
    store.conn.execute("INSERT INTO product_sku(id,spu_id,sku_no,color) VALUES(?,?,?,'湖蓝')", (sku, spu, f"S{sku}"))
    store.conn.execute("INSERT INTO product_model_asset(id,sha256,byte_size,url,materials_json) VALUES(?,?,200,?,?)",
                       (asset, "b"*64, f"https://example.org/{asset}.glb", json.dumps(pouch.pack(meta["materials"], meta))))
    store.conn.execute("INSERT INTO product_model_binding(spu_id,model_asset_id,model_config) VALUES(?,?,?)",
                       (spu, asset, json.dumps(dict(sku_colors={str(sku): "#1133aa", "9999": "#FFFFFF"}))))


def test_dynamic_models_settings_and_quotes(client, store, config):
    old = dict(bag_styles=["center_seal", "side_seal"], safe_inset_mm=6, colors=[], allow_custom_color=True)
    store.conn.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES(?,?)",
                       (mp.PREFIX+"pouch_common", json.dumps(old)))
    add_model(store, 19, "side_seal", "15CM 侧封泡袋")
    add_model(store, 29, "center_seal", "18CM 中封泡袋")
    add_model(store, 39, "quad_seal", "四边封泡袋")
    add_model(store, 49, "side_seal", "未上架")
    store.conn.execute("UPDATE product_sku SET is_listed=0 WHERE spu_id=49")
    projects = model_proof.catalog(store, workspace=True)["makingProjects"]
    assert projects == client.get(URL).json["data"]
    assert not store.conn.execute("SELECT * FROM system_setting_log").fetchall()
    styles = ["center_seal", "side_seal", "pouch_spu_29", "pouch_spu_39"]
    for p in projects:
        if p["code"] not in mp.POUCH_FINISH:
            continue
        assert p["bag_styles"] == styles and set(p["models"]) == set(styles)
        assert p["config"]["safe_inset_mm"] == 6
        assert p["models"]["center_seal"]["spu_id"] == 9
        assert p["models"]["pouch_spu_29"]["seal_style"] == "center_seal"
        model = p["models"]["pouch_spu_39"]
        assert model == dict(style_code="pouch_spu_39", seal_style="quad_seal", label="四边封泡袋",
                             model_asset_id=139, asset_id=139, spu_id=39, url="https://example.org/139.glb",
                             sku_ids=[239], sku_colors={"239":"#1133AA"})
        assert {s["id"]: s["spu_id"] for s in p["skus"]} == {6:9, 219:19, 229:29, 239:39}
    assert client.get("/api/pouch/config/39").json["data"]["seal_style"] == "quad_seal"
    body = dict(config=projects[0]["config"], bag_styles=styles[:-1])
    body["config"]["colors"].append(dict(name="湖蓝", hex="#1133AA", sku_id=229))
    assert client.put(URL+"/"+mp.SMALL, json=body).status_code == 200
    assert client.put(URL+"/"+mp.SMALL, json=dict(body, bag_styles=["pouch_spu_49"])).status_code == 400
    order = dict(SMALL, bag_style="pouch_spu_29", color_name="湖蓝")
    assert client.post(QUOTE, json=order).json["data"]["bag_style"] == "18CM 中封泡袋"
    assert client.post(QUOTE, json=dict(order, bag_style="center_seal")).status_code == 400
    add_model(store, 59, "quad_seal", "大号四边封")
    store.conn.execute("UPDATE product_model_asset SET id=999 WHERE id=129")
    store.conn.execute("UPDATE product_model_binding SET model_asset_id=999 WHERE spu_id=29")
    updated = client.get(URL).json["data"][0]
    assert updated["bag_styles"] == styles[:-1] + ["pouch_spu_59"]
    assert updated["models"]["pouch_spu_29"]["model_asset_id"] == 999
    store.conn.execute("UPDATE product_sku SET is_listed=0 WHERE id=229")
    assert "pouch_spu_29" not in client.get(URL).json["data"][0]["bag_styles"]
    assert client.post(QUOTE, json=order).status_code == 400


def test_delisting_original_skus_does_not_reassign_duplicate_style(client, store, config):
    add_model(store, 29, "center_seal", "15CM 中封泡袋加厚款")
    assert client.get(URL).json["data"][0]["models"]["pouch_spu_29"]["spu_id"] == 29
    store.conn.execute("UPDATE product_sku SET is_listed=0 WHERE spu_id=9")
    models = client.get(URL).json["data"][0]["models"]
    assert list(models) == ["pouch_spu_29"]


def test_studio_products_with_seventeen_blank_colors(client, config, store, studio_client, monkeypatch):
    add_model(store, 19, "side_seal", "15CM 侧封泡袋")
    add_model(store, 39, "quad_seal", "四边封泡袋")
    colors = []
    for i in range(17):
        spu, sku, color = 400+i, 500+i, f"纯色{i}"
        store.conn.execute("INSERT INTO product_spu(id,title,status,product_type) VALUES(?,?,'active',?)",
                           (spu, "纯色泡袋-"+color, "bag" if i else "bubble_bag"))
        store.conn.execute("INSERT INTO product_sku(id,spu_id,sku_no,color) VALUES(?,?,?,?)",
                           (sku, spu, f"SJ{sku}", color))
        colors.append(dict(name=color, hex=f"#{i:06X}", sku_id=sku, stock_hint=""))
    small = client.get(URL).json["data"][0]
    body = dict(config=dict(small["config"], colors=colors), bag_styles=small["bag_styles"])
    assert client.put(URL+"/"+mp.SMALL, json=body).status_code == 200
    # Keep Studio's real auth and thumbnail queries, using the model fixture for the catalog.
    _, post = studio_client
    catalog = model_proof.catalog
    monkeypatch.setattr(model_proof, "catalog", lambda db, *, workspace: catalog(store, workspace=workspace))
    data = post("products", login(post).json["data"]["access"]).json["data"]
    assert data["profile"] == {} and data["renderRevision"] == 1
    assert {item["spuId"] for item in data["items"]} == {9, 19, 39}
    assert data["makingProjects"] == client.get(URL).json["data"]
    pouches = {p["code"]: p for p in data["makingProjects"] if p.get("category") == "pouch"}
    assert {code:p["name"] for code,p in pouches.items()} == {
        mp.SMALL:"店里烫金", mp.UV:"UV泡袋", mp.BATCH:"小批量烫金", mp.FACTORY:"大批量烫金"}
    for code, project in pouches.items():
        assert project["models"]["pouch_spu_39"]["sku_colors"] == {"239":"#1133AA"}
        assert project["craft_finish"] == mp.POUCH_FINISH[code]
        assert project["allows_side"] == (code != mp.SMALL)
        assert project["uses_store_blank_bag"] == (code == mp.SMALL)
        assert project["supports_sides_pricing"] == (code in (mp.SMALL, mp.BATCH))
        assert project["config"]["safe_inset_mm"] == 5
        if code != mp.SMALL:
            assert project["config"]["colors"] == config["factory_print"]["colors"]
    saved = pouches[mp.SMALL]
    assert saved["config"]["colors"] == colors
    assert [(s["spu_id"], s["id"], s["color"]) for s in saved["skus"] if not s["bag_style"]] == [
        (400+i, 500+i, f"纯色{i}") for i in range(17)]


@pytest.fixture
def blanks(store, config):
    store.conn.executescript("""
        INSERT INTO product_spu(id,title,status,product_type) VALUES
            (401,'【SJ0401】纯色泡袋-水泥灰','active','bag'),
            (402,'空白泡袋-雪白','active','bag');
        INSERT INTO product_sku(id,spu_id,sku_no,color) VALUES
            (401,401,'SJ0401','默认颜色'), (402,402,'SJ0402',''), (403,402,'SJ0403','珍珠白');
    """)


def test_blank_candidates(client, store, blanks):
    store.conn.execute("UPDATE product_spu SET title='纯色泡袋-朱红' WHERE id=9")
    small = client.get(URL).json["data"][0]
    assert [(s["id"], s["color"], s["bag_style"]) for s in small["skus"]] == [
        (6, "朱红", "center_seal"), (401, "纯色泡袋-水泥灰", ""),
        (402, "空白泡袋-雪白", ""), (403, "珍珠白", ""),
    ]


@pytest.mark.parametrize("change", [
    "product_spu SET status='inactive'", "product_spu SET deleted_at=1",
    "product_spu SET product_type='gift_box'", "product_spu SET title='泡袋'",
    "product_sku SET status='inactive'", "product_sku SET deleted_at=1", "product_sku SET is_listed=0",
    "product_sku SET is_sellable=0",
])
def test_invalid_blank_excluded(client, store, blanks, change):
    store.conn.execute(f"UPDATE {change} WHERE id=401")
    assert 401 not in [s["id"] for s in client.get(URL).json["data"][0]["skus"]]


@pytest.mark.parametrize("style", ["center_seal", "side_seal"])
@pytest.mark.parametrize("stock,policy", [(1, "strict"), (1, "none"), (0, "strict")])
def test_blank_sale(client, store, blanks, sales_db, style, stock, policy):
    store.conn.execute("UPDATE product_sku SET is_stock_item=?,inventory_policy=? WHERE id=401", (stock, policy))
    tracks = stock and policy == "strict"
    small = client.get(URL).json["data"][0]
    small["config"]["colors"] = [dict(name="水泥灰", hex="#888888", sku_id=401)]
    body = dict(config=small["config"], bag_styles=small["bag_styles"])
    assert client.put(URL+"/"+mp.SMALL, json=body).status_code == 200
    order = dict(SMALL, color_name="水泥灰", bag_style=style)
    quote = client.post(QUOTE, json=order).json["data"]
    assert (quote["sku_id"], quote["is_stock_item"], quote["total_price"]) == (401, int(tracks), 125)
    sales_db._get_sku_for_update.side_effect = lambda cur, i, **kw: dict(
        store.conn.execute("SELECT * FROM product_sku WHERE id=?", (i,)).fetchone())
    sales_db._sku_tracks_inventory.side_effect = NativeDBClient._sku_tracks_inventory
    line = dict(making=order, buy_number=500, price=.25, product_id=401, making_total=125)
    assert sales_db.create_sales_order(customer_id=1, warehouse_id=2, products=[line])["code"] == 0
    assert tuple(store.conn.execute("SELECT sku_id,amount FROM sales_order_item").fetchone()) == (401, 125)
    if tracks:
        args = sales_db._change_inventory.call_args.args
        assert (args[1]["id"], args[4]) == (401, -500)
    else:
        sales_db._change_inventory.assert_not_called()


@pytest.fixture
def sales_db(store):
    store.conn.executescript("""
        CREATE TABLE party(id,name,is_monthly_customer,deleted_at);
        INSERT INTO party VALUES(1,'客户',0,NULL);
        CREATE TABLE sales_order(id INTEGER PRIMARY KEY,sales_no,customer_id,customer_name_snapshot,status,
            pay_type,pay_status,total_quantity,goods_amount,receivable_amount,source,created_by_user_id,
            sales_at,created_at,updated_at,note,deleted_at);
        CREATE TABLE sales_order_item(id INTEGER PRIMARY KEY,sales_order_id,line_no,sku_id,sku_no_snapshot,
            title_snapshot,color_snapshot,warehouse_id,unit_id,quantity,unit_price,amount,price_source,
            remember_price,note,created_at,cost_price_snapshot,price_reference_item_id,project_code);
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
    db.resolve_sku_id.return_value = 99
    db._sku_tracks_inventory.side_effect = lambda sku: sku["sku_no"] != "BOX"
    db._get_sku_for_update.side_effect = lambda cur, i, **kw: dict(unit_id=1, is_stock_item=1, title="商品", sku_no={6:"SJ",99:"BOX"}[i])
    db.create_sales_order.side_effect = lambda **kw: NativeDBClient.create_sales_order(db, **kw)
    return db


def test_mixed_sales_transaction(client, config, store, monkeypatch, sales_db):
    db = sales_db
    service = SalesService(db)
    monkeypatch.setattr(service, "price_preview", lambda **kw: dict(policy="off", price=50))
    monkeypatch.setattr(http_api, "get_sales_service", lambda: service)
    small, factory, *_ = client.get(URL).json["data"]
    for project, tiers in [
        (small, [dict(min_qty=1, single_side_price=.55, double_side_price=.75)]),
        (factory, [dict(min_qty=3000, unit_price=.32, triple_color_price=.36)]),
    ]:
        body = dict(config=dict(project["config"], tiers=tiers), bag_styles=project["bag_styles"])
        assert client.put(URL+"/"+project["code"], json=body).status_code == 200
    tea = dict(project_code=mp.TEA_MACHINE, qty=2.5, unit="斤", note="分两袋")
    lines = [
        dict(making=SMALL,buy_number=500,price=.75,product_id=6,making_total=375),
        dict(making=dict(FACTORY, color_count=3),buy_number=5000,price=.36,product_id=0,making_total=1800),
        dict(product_id=99,buy_number=1,price=50,price_policy="off"),
        dict(making=tea, buy_number=2.5, price=3, product_id=0, making_total=7.5),
    ]
    def submit():
        return NativeDBClient.create_sales_order(db, customer_id=1, warehouse_id=2, products=lines)
    assert submit()["code"] == 0
    rows = store.conn.execute("SELECT * FROM sales_order_item ORDER BY line_no").fetchall()
    assert [r["sku_id"] for r in rows] == [6,0,99,0]
    assert rows[1]["title_snapshot"] == "定制泡袋（大批量烫金·三色·松针绿）"
    assert rows[1]["price_source"] == "making"
    assert rows[1]["sku_no_snapshot"] == "" and rows[1]["amount"] == 1800
    assert store.conn.execute("SELECT goods_amount FROM sales_order").fetchone()[0] == 2232.5
    assert db._change_inventory.call_count == 1 and db._change_inventory.call_args.args[4] == -500
    lines[0]["price"] = .01
    with pytest.raises(ValueError):
        submit()
    assert store.conn.execute("SELECT COUNT(*) FROM sales_order").fetchone()[0] == 1

    # Start with a regular gift box and append both projects through the manual sales API.
    lines[0]["price"] = .75
    result = client.post("/api/sales/add", json=dict(customer_id=1, warehouse_id=2,
                                                     products=[lines[2], lines[0], lines[1], lines[3]]))
    assert result.status_code == 200 and result.json["code"] == 0
    sale = result.json["data"]["sales_id"]
    mixed = store.conn.execute("SELECT * FROM sales_order_item WHERE sales_order_id=? ORDER BY line_no", (sale,)).fetchall()
    assert [r["sku_id"] for r in mixed] == [99, 6, 0, 0]
    assert [r["amount"] for r in mixed] == [50, 375, 1800, 7.5]
    assert store.conn.execute("SELECT goods_amount FROM sales_order WHERE id=?", (sale,)).fetchone()[0] == 2232.5

    db._sku_tracks_inventory.side_effect = None
    db._sku_tracks_inventory.return_value = False
    db._change_inventory.reset_mock()
    assert submit()["code"] == 0
    db._change_inventory.assert_not_called()
    assert mixed[3]["quantity"] == 2.5 and mixed[3]["note"] == tea["note"]
    assert [r["price_source"] for r in mixed[1:]] == ["making"] * 3
    assert mixed[3]["title_snapshot"] == "机器包茶 · 按斤计价"
    manual = dict(making=dict(tea, project_code=mp.TEA_MANUAL), buy_number=2.5,
                  price=0, product_id=0, making_total=0)
    payload = dict(customer_id=1, warehouse_id=2, products=[manual])
    blocked = client.post("/api/sales/add", json=payload)
    assert blocked.status_code == 400 and "手工包茶暂未设置单价" in blocked.json["msg"]
    cfg = dict(enabled=True, unit="斤", tiers=[dict(min_qty=0, unit_price=4.5)])
    assert client.put(URL+"/"+mp.TEA_MANUAL, json=dict(config=cfg)).status_code == 200
    assert client.post(QUOTE, json=tea).json["data"]["unit_price"] == 3
    manual.update(price=4.5, making_total=11.25)
    result = client.post("/api/sales/add", json=payload)
    assert result.status_code == 200 and result.json["code"] == 0
    row = store.conn.execute("SELECT * FROM sales_order_item WHERE sales_order_id=?",
                             (result.json["data"]["sales_id"],)).fetchone()
    assert row["title_snapshot"] == "手工包茶 · 按斤计价" and row["amount"] == 11.25
    assert row["price_source"] == "making" and row["sku_id"] == 0
    db._change_inventory.assert_not_called()
    wrap = client.get(URL).json["data"][4]["config"]
    spec = wrap["specs"][0]
    selection = dict(project_code=mp.WRAP, spec_code=spec["code"], qty=10, unit="个", note="分装")
    line = dict(making=selection, buy_number=10, product_id=0, price=0, making_total=0)
    payload["products"] = [line]
    assert all(call.args[1] in (6, 99) for call in db._get_sku_for_update.call_args_list)
    db._get_sku_for_update.reset_mock()
    assert client.post("/api/sales/add", json=payload).status_code == 400
    spec["unit_price"] = 2
    assert client.put(URL+"/"+mp.WRAP, json=dict(config=wrap)).status_code == 200
    line.update(price=2, making_total=20)
    result = client.post("/api/sales/add", json=payload)
    assert result.status_code == 200 and result.json["code"] == 0
    row = store.conn.execute("SELECT * FROM sales_order_item WHERE sales_order_id=?",
                             (result.json["data"]["sales_id"],)).fetchone()
    assert "烫膜（3小盒）" in row["title_snapshot"] and row["note"] == "分装"
    assert row["amount"] == 20 and row["sku_id"] == 0 and row["price_source"] == "making"
    db._change_inventory.assert_not_called()
    uv = client.get(URL).json["data"][5]["config"]
    face = uv["specs"][0]
    uv_line = dict(making=dict(project_code=mp.BAG_UV, spec_code=face["code"], qty=3, unit="个"),
                   buy_number=3, price=0, making_total=0, product_id=0)
    payload["products"] = [uv_line]
    assert client.post("/api/sales/add", json=payload).status_code == 400
    face["unit_price"] = 2
    assert client.put(URL+"/"+mp.BAG_UV, json=dict(config=uv)).status_code == 200
    uv_line.update(price=2, making_total=6)
    payload["products"].append(dict(making=dict(project_code=mp.LABEL, qty=25, unit="张", note="圆形"),
                                    product_id=0, price=4, buy_number=25, making_total=100))
    result = client.post("/api/sales/add", json=payload)
    assert result.status_code == 200 and result.json["code"] == 0
    rows = store.conn.execute("SELECT * FROM sales_order_item WHERE sales_order_id=? ORDER BY line_no",
                              (result.json["data"]["sales_id"],)).fetchall()
    assert "提袋UV（单面UV）" in rows[0]["title_snapshot"] and rows[0]["amount"] == 6
    assert rows[1]["title_snapshot"] == "标签" and rows[1]["amount"] == 100 and rows[1]["note"] == "圆形"
    assert all(r["price_source"] == "making" and r["sku_id"] == 0 for r in rows)
    db._change_inventory.assert_not_called()
    db._get_sku_for_update.assert_not_called()
    db.link_workflow_sales_order.assert_not_called()
    assert not any("workorder" in call[0] or "tea_order" in call[0] for call in db.mock_calls)
    db.query.side_effect = lambda sql, args: store.conn.execute(sql.replace("%s", "?"), args).fetchall()
    db.label_history_price.side_effect = lambda cid: NativeDBClient.label_history_price(db, cid)

    def preview(cid):
        url = f"/api/sales/price-preview?customer_id={cid}&project_code=label_print"
        return client.get(url).json["data"]["price"]

    assert preview(1) == 4 and preview(2) is None
    label = payload["products"][1]
    label["making"]["unit_price"] = 3.51
    assert client.post("/api/sales/add", json=payload).status_code == 400
    label.update(price=3.51, making_total=87.75)
    result = client.post("/api/sales/add", json=payload)
    assert result.status_code == 200 and preview(1) == 3.51
    row = store.conn.execute("SELECT * FROM sales_order_item WHERE sales_order_id=? AND project_code=?",
                             (result.json["data"]["sales_id"], mp.LABEL)).fetchone()
    assert row["amount"] == 87.75 and row["unit_price"] == 3.51 and row["sku_id"] == 0
    assert row["price_source"] == "making" and row["note"] == "圆形"
    outsourced = []
    for code in (mp.UV, mp.BATCH):
        cfg = next(p["config"] for p in client.get(URL).json["data"] if p["code"] == code)
        cfg["tiers"] = [dict(min_qty=1, **({"unit_price": .4} if code == mp.UV else
                                            {"single_side_price": .3, "double_side_price": .4}))]
        assert client.put(URL+"/"+code, json=dict(config=cfg, bag_styles=list(mp.STYLES))).status_code == 200
        outsourced.append(dict(making=dict(FACTORY, project_code=code, qty=10, color_name=""),
                               product_id=0, price=.4, buy_number=10, making_total=4))
    result = client.post("/api/sales/add", json=dict(payload, products=outsourced))
    rows = store.conn.execute("SELECT * FROM sales_order_item WHERE sales_order_id=? ORDER BY line_no",
                              (result.json["data"]["sales_id"],)).fetchall()
    assert [r["title_snapshot"] for r in rows] == ["定制泡袋（UV泡袋）", "定制泡袋（小批量烫金·双面）"]
    assert all(r["sku_id"] == 0 and r["color_snapshot"] == "15CM 侧封泡袋" for r in rows)
    db._change_inventory.assert_not_called()
    db._get_sku_for_update.assert_not_called()
    body["config"]["tiers"][0]["triple_color_price"] = .99
    assert client.put(URL+"/"+mp.FACTORY, json=body).status_code == 200
    with pytest.raises(ValueError, match="重新加入订单"):
        submit()


@pytest.mark.parametrize("code", [mp.UV, mp.BATCH])
def test_outsourced_pouch_pricing(client, config, code):
    project = next(p for p in client.get(URL).json["data"] if p["code"] == code)
    order = dict(FACTORY, project_code=code, qty=20)
    blocked = client.post(QUOTE, json=order)
    assert blocked.status_code == 400 and "暂未设置单价" in blocked.json["msg"]
    cfg = project["config"]
    cfg["tiers"].append(dict(min_qty=20, **({"unit_price": .6} if code == mp.UV else
                                           {"single_side_price": .4, "double_side_price": .6})))
    assert client.put(URL+"/"+code, json=dict(config=cfg, bag_styles=list(mp.STYLES))).status_code == 200
    assert client.post(QUOTE, json=dict(order, qty=19)).status_code == 400
    for sides in (1, 2):
        quote = client.post(QUOTE, json=dict(order, sides=sides)).json["data"]
        assert quote["total_price"] == (8 if code == mp.BATCH and sides == 1 else 12)
        assert quote["sku_id"] == quote["is_stock_item"] == quote["plate_fee"] == 0
        face = "单面" if sides == 1 else "双面"
        assert quote["title"] == ("定制泡袋（UV泡袋·松针绿）" if code == mp.UV else f"定制泡袋（小批量烫金·{face}·松针绿）")


def test_pouch_common_legacy_and_workspace(client, config, store):
    import json

    old = dict(bag_styles=["side_seal"], config=dict(enabled=True, colors=[dict(name="蓝", hex="#1111FF", note="旧色")],
               allow_custom_color=False, tiers=[dict(min_qty=5000, unit_price=.25, plate_fee=200)]))
    store.conn.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES(?,?)",
                       (mp.PREFIX + mp.FACTORY, json.dumps(old)))
    items = {p["code"]: p for p in client.get(URL).json["data"]}
    assert client.post(QUOTE, json=dict(FACTORY, color_name="")).json["data"]["title"] == "定制泡袋（大批量烫金·单色）"
    for code in (mp.UV, mp.BATCH, mp.FACTORY):
        assert items[code]["config"]["colors"] == old["config"]["colors"]
        assert not items[code]["config"]["allow_custom_color"]
    cfg = dict(items[mp.UV]["config"], safe_inset_mm=8, allow_custom_color=True,
               colors=[dict(name="金", hex="#AABB00", note="新色")])
    assert client.put(URL+"/"+mp.UV, json=dict(config=cfg, bag_styles=["center_seal"])).status_code == 200
    projects = client.get(URL).json["data"]
    assert projects == model_proof.catalog(store, workspace=True)["makingProjects"]
    for p in projects:
        code = p["code"]
        if code not in mp.POUCH_FINISH:
            continue
        assert p["bag_styles"] == ["center_seal"] and p["config"]["safe_inset_mm"] == 8
        assert p["category"] == "pouch" and p["allows_side"] == (code != mp.SMALL)
        assert p["uses_store_blank_bag"] == (code == mp.SMALL)
        assert p["supports_sides_pricing"] == (code in (mp.SMALL, mp.BATCH))
        assert p["craft_finish"] == {mp.SMALL:"flat", mp.UV:"uv_color"}.get(code, "hotstamp_foil")
        if code != mp.SMALL:
            assert p["config"]["colors"] == cfg["colors"] and p["config"]["allow_custom_color"]
    assert projects[1]["tiers"] == [dict(min_qty=5000, max_qty=None, unit_price=.25, double_color_price=0, triple_color_price=0)]
    assert client.post(QUOTE, json=SMALL).json["data"]["title"] == "定制泡袋（店里烫金·双面·朱红）"
    zero = dict(projects[0]["config"], tiers=[dict(min_qty=1, single_side_price=.2, double_side_price=0)])
    assert client.put(URL+"/"+mp.SMALL, json=dict(config=zero, bag_styles=["center_seal"])).status_code == 200
    assert client.post(QUOTE, json=SMALL).status_code == 400
    assert client.post(QUOTE, json=dict(SMALL, sides=1)).json["data"]["total_price"] == 100


def test_legacy_pouch_styles_union_and_factory_without_inset(client, store, config):
    import json

    small, factory, *_ = client.get(URL).json["data"]
    small["config"]["safe_inset_mm"] = 9
    factory["config"].pop("safe_inset_mm")
    for item, style in ((small, "center_seal"), (factory, "side_seal")):
        raw = dict(config=item["config"], bag_styles=[style])
        store.conn.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES(?,?)",
                           (mp.PREFIX + item["code"], json.dumps(raw)))
    projects = client.get(URL).json["data"]
    assert all(p["bag_styles"] == list(mp.STYLES) for p in projects if "bag_styles" in p)
    assert client.put(URL+"/"+mp.FACTORY, json=raw).status_code == 200
    projects = client.get(URL).json["data"]
    for p in projects:
        if "bag_styles" in p:
            assert p["config"]["safe_inset_mm"] == 9 and p["bag_styles"] == ["side_seal"]


@pytest.mark.parametrize("count", [0, 4, True, 1.5, "2", None])
def test_invalid_factory_color_count(client, config, count):
    assert client.post(QUOTE, json=dict(FACTORY, color_count=count)).status_code == 400


def test_factory_color_prices(client, config):
    items = client.get(URL).json["data"]
    factory = items[1]
    for tier in factory["config"]["tiers"]:
        order = dict(FACTORY, qty=tier["min_qty"])
        single = client.post(QUOTE, json=order).json["data"]
        assert single == client.post(QUOTE, json=dict(order, color_count=1)).json["data"]
        assert single["title"] == "定制泡袋（大批量烫金·单色·松针绿）"
        assert single["unit_price"] == tier["unit_price"]
        for count, label in [(2, "双色"), (3, "三色")]:
            multi = dict(order, color_count=count)
            response = client.post(QUOTE, json=multi)
            assert response.status_code == 400 and label in response.json["msg"]
            with pytest.raises(ValueError, match=label):
                mp.sales_line(items, dict(making=multi, price=single["unit_price"]))
    factory["config"]["tiers"][3].update(double_color_price=.42, triple_color_price=.61)
    body = dict(config=factory["config"], bag_styles=factory["bag_styles"])
    assert client.put(URL+"/"+mp.FACTORY, json=body).status_code == 200
    for count, label, price in [(1, "单色", .23), (2, "双色", .42), (3, "三色", .61)]:
        quote = client.post(QUOTE, json=dict(FACTORY, color_count=count, color_name="")).json["data"]
        assert quote["title"] == f"定制泡袋（大批量烫金·{label}）"
        assert quote["total_price"] == price * 5000
        assert quote["sku_id"] == quote["is_stock_item"] == 0


@pytest.mark.parametrize("price", [0, -1, 3.501, 1.00000001, True, None, "3.50", "NaN", [], {}])
def test_invalid_label_price(client, price):
    order = dict(project_code=mp.LABEL, qty=10, unit_price=price)
    assert client.post(QUOTE, json=order).status_code == 400
    with pytest.raises(ValueError):
        mp.sales_line([], dict(making=order))


def test_label_only_price_override(client):
    order = dict(project_code=mp.LABEL, qty=25, unit_price=3.5)
    data = client.post(QUOTE, json=order).json["data"]
    assert (data["unit_price"], data["total_price"], data["matched_tier"]["unit_price"]) == (3.5, 87.5, 4)
    for other in [SMALL, FACTORY, dict(project_code=mp.TEA_MACHINE, qty=10)]:
        assert client.post(QUOTE, json=dict(other, unit_price=3.5)).status_code == 400


def test_label_history_priority_and_isolation(store):
    store.conn.executescript("""
        CREATE TABLE sales_order(id INTEGER PRIMARY KEY,customer_id,status,deleted_at,sales_at);
        CREATE TABLE sales_order_item(id INTEGER PRIMARY KEY,sales_order_id,sku_id,sku_no_snapshot,
            title_snapshot,price_source,project_code,unit_price);
    """)
    db = MagicMock()
    db.query.side_effect = lambda sql, args: store.conn.execute(sql.replace("%s", "?"), args).fetchall()

    def sale(price, code=None, title="标签", sku="", customer=1, status="normal", deleted=None, date=1):
        order = store.conn.execute("INSERT INTO sales_order VALUES(NULL,?,?,?,?)",
                                   (customer, status, deleted, date)).lastrowid
        store.conn.execute("INSERT INTO sales_order_item VALUES(NULL,?,?,?,?,?,?,?)",
                           (order, 11 if sku else 0, sku, title, "manual" if sku else "making", code, price))

    def history():
        return NativeDBClient.label_history_price(db, 1)

    for code in mp.PROJECTS:
        if code != mp.LABEL:
            sale(99, code)
    sale(77, mp.LABEL, customer=2)
    assert history() is None
    sale(2, sku="SJ1518", title="曾用名")
    assert history() == 2
    sale(3, sku="OTHER", date=2)
    assert history() == 3
    sale(4)  # Before project_code was persisted.
    assert history() == 4
    sale(3.25, mp.LABEL)
    sale(99, mp.LABEL, status="canceled")
    sale(99, mp.LABEL, status="deleted")
    sale(99, mp.LABEL, deleted=1)
    sale(99, mp.BAG_UV)
    sale(0, mp.LABEL)
    assert history() == 3.25
