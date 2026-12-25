"""Run the actual native inventory predicates against a disposable catalogue."""
import re
import sqlite3
from unittest.mock import Mock

import pytest

from src.core.channel_policy import route
from src.core.inventory_query import parse_inventory
from src.core.skill_engine import SkillEngine
from src.engine.native_db import NativeDBClient
from src.skills.inventory import workflow


@pytest.fixture
def catalogue(monkeypatch):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.create_function("LOCATE", 2, lambda part, text: text.find(part) + 1)
    conn.create_function("CONCAT_WS", -1, lambda sep, *parts: sep.join(filter(None, parts)))
    conn.create_function("REGEXP", 2, lambda regex, text: bool(re.search(regex, text)))
    conn.executescript("""
        CREATE TABLE product_spu(id, title, series, size_label, deleted_at);
        CREATE TABLE product_sku(id, spu_id, sku_no, color, search_text, status, deleted_at);
        CREATE TABLE inventory_balance(sku_id, warehouse_id, unit_id, available_qty, cost, profit);
        CREATE TABLE warehouse(id, name);
        CREATE TABLE product_unit(id, name);
        CREATE TABLE product_alias(target_id, target_type, is_enabled, alias, normalized_alias);
        INSERT INTO warehouse VALUES (1,'自己店里'), (2,'百鑫仓库');
        INSERT INTO product_unit VALUES (1,'套'),(2,'个');
        INSERT INTO product_spu VALUES
          (1,'【喜悦】半斤 红色 SJ1097','喜悦','半斤',NULL),
          (2,'【喜悦】 500G','喜悦','',NULL),
          (3,'岩味','岩味','250 克',NULL),
          (4,'【大红袍】 泡袋','大红袍','',NULL),
          (5,'【喜悦】150g','喜悦','',NULL);
        INSERT INTO product_sku VALUES
          (1,1,'SJ1097','红色','','active',NULL),
          (2,2,'SJ10970','墨绿','','active',NULL),
          (3,3,'SJ2001','红','','active',NULL),
          (4,4,'SJ2002','黑色','','active',NULL),
          (5,5,'SJ1098','紫色','','active',NULL),
          (6,1,'SJ1099','红色','','inactive',NULL);
        INSERT INTO product_alias VALUES (1,'spu',1,'喜月','喜月');
        INSERT INTO inventory_balance VALUES
          (1,1,1,7,987,654),(1,2,1,12,987,654),(2,2,1,35,987,654),
          (3,1,1,5,987,654),(4,2,2,9,987,654),(5,1,2,1.5,987,654),(6,1,1,90,987,654);
    """)
    db = NativeDBClient()
    db.query = Mock(side_effect=lambda sql, args: [
        dict(row) for row in conn.execute(sql.replace("%s", "?"), args)
    ])
    monkeypatch.setattr(workflow, "get_native_db_client", lambda: db)
    yield db
    conn.close()


def mobile(db, text):
    return workflow.InventoryWorkflow.execute_readonly(text, lambda: db)


@pytest.mark.parametrize("question,sku,total", [
    ("喜悦半斤库存", "SJ1097", "19套"),
    ("喜悦半斤红色库存", "SJ1097", "19套"),
    ("喜悦红半斤", "SJ1097", "19套"),
    ("半斤喜悦红", "SJ1097", "19套"),
    ("岩味红色半斤还有多少", "SJ2001", "5套"),
    ("大红袍泡袋库存", "SJ2002", "9个"),
    ("百鑫仓库喜悦半斤", "SJ1097", "12套"),
    ("主仓岩味", "SJ2001", "5套"),
    ("SJ1097库存", "SJ1097", "19套"),
    ("请问帮我看看喜悦250G红还有多少套呢", "SJ1097", "19套"),
    ("喜悦绿色一斤有货吗", "SJ10970", "35套"),
    ("查下喜月250克存货", "SJ1097", "19套"),
    ("喜悦三两库存", "SJ1098", "1.5个"),
])
def test_both_projections(catalogue, question, sku, total):
    assert route(question) == "stock"
    params = object.__new__(SkillEngine)._fast_extract(question)
    assert params["intent"] == "inventory"
    for reply in (mobile(catalogue, question), workflow.InventoryWorkflow().execute(question, params)["reply"]):
        assert sku in reply and f"总可用量 {total}" in reply
        assert not any(word in reply for word in ("相近", "987", "654", "SJ1099"))
    assert catalogue.query.call_count == 2


@pytest.mark.parametrize("size,grams", [
    ("一两", 50), ("二两", 100), ("三两", 150), ("四两", 200), ("半斤", 250), ("一斤", 500),
])
def test_weights(size, grams):
    for suffix in ("克", "g", "G"):
        assert parse_inventory(f"喜悦{grams}{suffix}") == parse_inventory("喜悦" + size)


@pytest.mark.parametrize("color", list("红蓝绿黄黑白金棕橙紫"))
def test_colors(color):
    assert parse_inventory("喜悦" + color).colors == parse_inventory("喜悦" + color + "色").colors
    assert parse_inventory("喜悦" + color).name == "喜悦"


def test_similar_keeps_warehouse_and_marks_mismatch(catalogue):
    reply = mobile(catalogue, "百鑫仓喜悦半斤蓝色库存")
    assert "未精确匹配" in reply and "相近商品" in reply and "蓝" in reply
    assert "百鑫仓库" in reply and "自己店里" not in reply and "岩味" not in reply
    assert catalogue.query.call_count == 2
    assert "相近商品" in mobile(catalogue, "喜悦50g库存")
    exact = mobile(catalogue, "SJ1097绿色库存")
    assert "相近商品" in exact and "SJ10970" not in exact
    assert "未找到匹配" in mobile(catalogue, "SJ9999喜悦半斤库存")


@pytest.mark.parametrize("question", ["喜悦半斤红色12套", "喜悦半斤多少钱", "喜悦半斤开单"])
def test_short_queries_do_not_capture_orders_or_prices(question):
    params = object.__new__(SkillEngine)._fast_extract(question)
    assert not params or params["intent"] != "inventory"


def test_prefix_totals_and_bounded_output(catalogue):
    reply = mobile(catalogue, "sj109库存")
    assert "共匹配4项" in reply and "54套" in reply and "1.5个" in reply
    catalogue.query.side_effect = None
    catalogue.query.return_value = [
        dict(title="喜悦半斤", color="红", sku_no=f"SJ{i}", warehouse="主仓", unit="套",
             available_qty=1, cost=987654, purchase_price=987654, profit=987654)
        for i in range(150)
    ]
    reply = mobile(catalogue, "喜悦库存")
    assert "总可用量 150套" in reply and "仅展示前" in reply and "SJ11" in reply
    assert "987654" not in reply and len(reply) <= 1200
