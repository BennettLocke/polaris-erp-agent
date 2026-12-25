"""Run the actual native inventory predicates against a disposable catalogue."""
import asyncio
import re
import sqlite3
from unittest.mock import AsyncMock, Mock

import pytest

from src.core.channel_policy import route
from src.core.inventory_query import parse_inventory
from src.core.skill_engine import SkillEngine
from src.engine.native_db import NativeDBClient
from src.skills.inventory import workflow


@pytest.fixture
def catalogue(monkeypatch, request):
    conn = sqlite3.connect(":memory:", check_same_thread=False)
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
    if "turns" in request.fixturenames:
        conn.executescript("""
            INSERT INTO product_sku VALUES
              (7,1,'SJ3001','黄色','','active',NULL),
              (8,2,'SJ3002','黄色','','active',NULL);
            INSERT INTO inventory_balance VALUES
              (7,1,1,23,987,654),(8,1,1,31,987,654),(8,2,1,17,987,654);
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


@pytest.fixture(params=["wecom", "http"])
def turns(request, catalogue, monkeypatch):
    from src.channels import http_api
    from src.channels.wecom import bot
    from src.core import inventory_context, wecom_readonly
    from src.core.agent import Agent
    from collections import OrderedDict

    monkeypatch.setattr(inventory_context, "_recent", OrderedDict())
    monkeypatch.setattr(wecom_readonly, "get_native_db_client", lambda: catalogue)
    monkeypatch.setattr("src.core.llm.llm_chat", Mock(side_effect=AssertionError))
    agent = Agent()
    if request.param == "http":
        monkeypatch.setattr(http_api, "_agent", agent)
        monkeypatch.setenv("SJAGENT_AGENT_READ_TOKEN", "fixture")

        def ask(text):
            response = http_api.app.test_client().post(
                "/api/channel/inbound", headers={"X-SJ-Agent-Token": "fixture"},
                json=dict(channel="wecom_desktop", policy="external_admin", chat_id="group",
                          sender_id="sender", sender_name="测试", content=text))
            return response.json["reply"]
    else:
        monkeypatch.setattr(bot, "groups", lambda *args: {"authorized": True})
        monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 5)
        client = Mock(bot_id="robot", command=AsyncMock())
        adapter = bot.Bot(client, agent)

        def ask(text):
            before = client.command.await_count
            asyncio.run(adapter.on_frame({
                "cmd": "aibot_msg_callback", "headers": {"req_id": str(before)},
                "body": {"from": {"userid": "sender"}, "chattype": "group",
                         "chatid": "group", "msgtype": "text", "msgid": str(before),
                         "text": {"content": "@北极星 " + text}},
            }))
            assert client.command.await_count == before + 1
            stream = client.command.await_args.args[1]["stream"]
            assert stream["finish"]
            return stream["content"]
    return ask


def test_inventory_turns(turns, catalogue, monkeypatch):
    from src.core import inventory_context, llm

    clock = Mock(return_value=100)
    monkeypatch.setattr(inventory_context, "monotonic", clock)
    for text, expected in [
        ("那黄色呢", "黄色库存"),
        ("黄色的呢", "黄色库存"),
        ("蓝色的呢", "蓝色库存"),
        ("红色呢", "红色库存"),
        ("墨绿呢", "墨绿库存"),
        ("二两的呢", "二两库存"),
        ("500g呢", "一斤库存"),
        ("主仓呢", "主仓库存"),
        ("百鑫仓呢", "百鑫仓库存"),
        ("还有别的颜色吗", "其他颜色库存"),
        ("其他规格呢", "其他规格库存"),
    ]:
        reply = turns(text)
        assert "哪款商品" in reply and expected in reply
    catalogue.query.assert_not_called()
    for text, total, sku in [
        ("喜悦半斤红色库存", 19, "SJ1097"),
        ("那黄色呢", 23, "SJ3001"),
        ("一斤呢", 48, "SJ3002"),
        ("其他颜色呢", 83, "SJ10970"),
        ("百鑫仓呢", 52, "SJ3002"),
        ("黄色的呢", 17, "SJ3002"),
        ("还有别的规格吗", 17, "SJ3002"),
        ("主仓呢", 54, "SJ3001"),
        ("全部仓库呢", 71, "SJ3001"),
        ("SJ1097库存", 19, "SJ1097"),
        ("那黄色还有吗", 23, "SJ3001"),
        ("百鑫仓一斤黄色呢", 17, "SJ3002"),
    ]:
        reply = turns(text)
        assert f"总可用量 {total}套" in reply and sku in reply
        assert not any(word in reply for word in ("相近", "987", "654", "成本", "利润", "进价"))
    assert catalogue.query.call_count == 12

    # Missing color followup falls back to similar rows without wiping the product context.
    assert "总可用量 19套" in turns("喜悦半斤红色库存")
    assert "相近商品" in turns("蓝色的呢")
    assert "总可用量 23套" in turns("那黄色呢") and "SJ3001" in turns("@北极星 那黄色呢")

    # Missing warehouse followup does not wipe prior product context.
    assert "总可用量 5套" in turns("岩味红色半斤还有多少")
    assert "未找到匹配" in turns("百鑫仓呢")
    assert "总可用量 5套" in turns("主仓呢")

    # A fresh non-existent product query clears stale context instead of reusing an earlier product.
    assert "未找到匹配" in turns("火星礼盒库存")
    assert "哪款商品的黄色库存" in turns("那黄色呢")

    # Verify 15-minute TTL boundary: valid at 899s, expired at 900s.
    assert "总可用量 19套" in turns("喜悦半斤红色库存")
    clock.return_value += 899
    assert "总可用量 23套" in turns("那黄色呢")
    before_expiry_calls = catalogue.query.call_count
    clock.return_value += 900
    assert "哪款商品的黄色库存" in turns("那黄色呢")
    assert catalogue.query.call_count == before_expiry_calls
    llm.llm_chat.assert_not_called()
