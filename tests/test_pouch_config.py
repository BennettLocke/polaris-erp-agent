import json
from types import SimpleNamespace

import pytest

from src.channels import http_api
from src.channels.http_api import product_models
from tests.test_studio_design import store, read

URL = "/api/pouch/config/9"


@pytest.fixture
def client(store, monkeypatch):
    monkeypatch.setattr(http_api, "_current_web_user", lambda: {"id": 42})
    monkeypatch.setattr(http_api, "_has_permission", lambda *args: True)
    monkeypatch.setattr(product_models, "get_product_service", lambda: SimpleNamespace(db=store))
    return http_api.app.test_client()


def bind(store):
    store.conn.execute("UPDATE product_model_asset SET materials_json=?",
                       (json.dumps(dict(model_family="pouch", materials=[])),))
    store.conn.execute("UPDATE product_spu SET product_type='bag',title='15CM 中封泡袋'")
    store.conn.execute("UPDATE product_sku SET color='朱红'")
    store.conn.execute("UPDATE product_model_binding SET model_config=?",
                       (json.dumps(dict(sku_colors={"6": "#BD3031"})),))


@pytest.fixture
def config(client, store):
    bind(store)
    return client.get(URL).get_json()["data"]


def test_isolation(client, store, monkeypatch):
    assert "pouchConfig" not in read(store)
    assert client.get(URL).status_code == 400
    store.conn.execute("UPDATE product_spu SET product_type='bubble_bag'")
    assert client.get(URL).status_code == 400
    assert client.get("/api/pouch/config/88").status_code == 400
    monkeypatch.setattr(http_api, "_current_web_user", lambda: None)
    assert client.get(URL).status_code == 401


def test_save_and_workspace(client, store, config):
    assert config["seal_style"] == "center_seal"
    assert config["small_machine"]["colors"][0] == dict(name="朱红", hex="#BD3031", sku_id=6, stock_hint="")
    assert read(store)["pouchConfig"]["smallMachine"] == config["small_machine"]
    config["seal_style"] = "side_seal"
    config["small_machine"]["colors"][0]["hex"] = "#FF0011"
    config["factory_print"]["colors"] = [dict(name="蓝", hex="#0055FF", note="专色")]
    assert client.put(URL, json=config).get_json()["data"] == config
    assert client.get(URL).get_json()["data"] == config
    assert read(store)["pouchConfig"] == dict(sealStyle="side_seal", smallMachine=config["small_machine"],
                                              factoryPrint=config["factory_print"])
    assert store.conn.execute("SELECT setting_key FROM system_setting_log").fetchone()[0] == "pouch_config_v1_9"


@pytest.mark.parametrize("section,key,patch", [
    ("small_machine", "colors", dict(hex="#bad")), ("small_machine", "colors", dict(sku_id=7)),
    ("factory_print", "colors", dict(hex="red")), ("factory_print", "tiers", dict(plate_fee=-1)),
    ("small_machine", "tiers", dict(max_qty=500)), ("small_machine", "tiers", dict(max_qty=None)),
    ("small_machine", "tiers", dict(double_side_price=-.01)), ("factory_print", "tiers", dict(min_qty=True)),
    ("factory_print", "tiers", dict(max_qty=29)), ("factory_print", "tiers", dict(unit_price=-2)),
])
def test_invalid(client, config, section, key, patch):
    config[section][key][0].update(patch)
    assert client.put(URL, json=config).status_code == 400
    assert client.get(URL).get_json()["data"] != config


def post(client, qty, sides=1, channel="small_machine", **extra):
    return client.post("/api/pouch/quote", json=dict(spu_id=9, channel=channel, qty=qty, sides=sides, **extra))


@pytest.mark.parametrize("qty,sides,unit,total", [
    (1, 1, .65, .65), (499, 2, .85, 424.15), (500, 1, .55, 275), (999, 2, .75, 749.25),
    (1000, 1, .45, 450), (1001, 2, .60, 600.6),
])
def test_machine(client, config, qty, sides, unit, total):
    result = post(client, qty, sides).get_json()["data"]
    assert (result["unit_price"], result["plate_fee"], result["total_price"]) == (unit, 0, total)


def test_factory_and_preview(client, config):
    factory = "factory_print"
    assert post(client, 2999, 2, factory).get_json()["data"]["min_qty_warning"]
    for qty, fee, total in [(3000, 300, 1260), (5000, 200, 1600), (10000, 0, 2300)]:
        for sides in (1, 2):
            result = post(client, qty, sides, factory).get_json()["data"]
            assert result["matched_tier"]["min_qty"] == qty
            assert (result["plate_fee"], result["total_price"]) == (fee, total)
    for args in [(False,), (0,), (1, True), (1, 3), (1, 1, "gift_box")]:
        assert post(client, *args).status_code == 400
    config["small_machine"]["tiers"][0]["single_side_price"] = .375
    assert post(client, 3, draft=config).get_json()["data"]["total_price"] == 1.13
    assert post(client, 3).get_json()["data"]["total_price"] == 1.95
    config["small_machine"]["enabled"] = False
    assert client.put(URL, json=config).status_code == 200
    assert post(client, 3).status_code == 400