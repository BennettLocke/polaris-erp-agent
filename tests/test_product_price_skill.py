"""Exercise live SQL and real Agent loops with a local catalog and deterministic LLM."""

import re
import sqlite3
from unittest.mock import Mock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from src.channels import http_api as api
from src.channels.wecom import bot
from src.core import channel_policy, llm, session, wecom_readonly
from src.core.agent import Agent
from src.core.tools.caller import ToolCaller
from src.skills.product_price import format_prices, lookup, query_prices

TOOL = "query_product_price"
PRIVATE = ("cost_price", "purchase_price", "profit", "margin", "673.43", "994.86", "内部备注")


@pytest.fixture
def catalog(monkeypatch, tmp_path):
    monkeypatch.setattr(session, "HISTORY_DIR", tmp_path)
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.create_function("REGEXP", 2, lambda pattern, value: bool(re.search(pattern, value)))
    conn.create_function("CONCAT_WS", -1, lambda sep, *items: sep.join(filter(None, items)))
    conn.executescript("""
        CREATE TABLE product_unit(id, name);
        CREATE TABLE product_spu(id, title, series, size_label, status DEFAULT 'active', deleted_at, note);
        CREATE TABLE product_sku(id INTEGER PRIMARY KEY, spu_id, sku_no, color, unit_id, retail_price,
            cost_price DEFAULT 673.43, purchase_price DEFAULT 994.86, status DEFAULT 'active',
            deleted_at, is_listed DEFAULT 1, is_sellable DEFAULT 1, bag_type, tea_type, material_type);
        INSERT INTO product_unit VALUES (1,'套'), (2,'个'), (3,'包'), (4,'箱');
        INSERT INTO product_spu(id,title,series,size_label,note) VALUES
            (1,'【喜悦】半斤','喜悦','半斤','内部备注'), (2,'吉福礼盒','吉福','三两',NULL),
            (3,'岩味礼盒','岩味','三小盒',NULL), (4,'纯色泡袋','纯色','13CM',NULL),
            (831,'旧15CM泡袋','泡袋','15CM',NULL), (841,'老15CM泡袋','泡袋','15CM',NULL);
        INSERT INTO product_sku(spu_id,sku_no,color,unit_id,retail_price) VALUES
            (1,'SJ01','红色',1,12.5), (1,'SJ02','黄色',1,13), (2,'JF03','白色',2,7),
            (3,'YW03','绿色',4,86), (4,'P13','蓝色',3,9), (831,'OLD831','黑色',3,567),
            (841,'OLD841','黑色',3,568);
        UPDATE product_spu SET deleted_at='2026-01-01' WHERE id IN (831,841);
    """)

    def run(sql, params=()):
        assert sql.strip().upper().startswith("SELECT")
        assert not any(word in sql.lower() for word in (*PRIVATE, "min_price", "price_note", "p.note"))
        if "information_schema" in sql:
            return [dict(r) for r in conn.execute("SELECT 1 FROM pragma_table_info('product_spu') WHERE name='spu_code'")]
        return [dict(r) for r in conn.execute(sql.replace("%s", "?"), params)]

    db = Mock(query=Mock(side_effect=run), conn=conn)
    monkeypatch.setattr(wecom_readonly, "get_native_db_client", lambda: db)
    yield db
    conn.close()


@pytest.mark.parametrize("query,expected", [
    ("sj01", "SJ01 / 12.50 元/套"), ("【喜悦】半斤", "SJ02 / 13.00 元/套"),
    ("黄色 喜悦半斤", "SJ02 / 13.00 元/套"), ("吉福 3 两", "JF03 / 7.00 元/个"),
    ("岩味 3 小盒", "YW03 / 86.00 元/箱"), ("13CM 泡袋", "P13 / 9.00 元/包"),
    ("纯色泡袋", "P13 / 9.00 元/包"),
])
def test_lookup(catalog, query, expected):
    assert expected in ToolCaller().call(TOOL, query=query)


def test_projection_groups_and_limit(catalog):
    catalog.conn.executescript("ALTER TABLE product_spu ADD COLUMN spu_code; UPDATE product_spu SET spu_code='XY' WHERE id=1;")
    rows, candidates = lookup(catalog, "XY")
    text = format_prices(rows, candidates)
    assert text.count("【喜悦】半斤") == 2 and "12.50 元/套" in text and "13.00 元/套" in text
    assert not any(word in str(rows) + text for word in PRIVATE)
    raw = dict(rows[0], cost_price=673.43, purchase_price=994.86, profit=77, margin=44)
    assert lookup(Mock(query=lambda *args: [raw]), "喜悦")[0] == rows[:1]
    catalog.conn.executemany("INSERT INTO product_sku(spu_id, sku_no, unit_id, retail_price) VALUES (1,?,1,20)",
                             [(f"extra{i}",) for i in range(15)])
    text = query_prices(catalog, "喜悦")
    assert text.count("元/套") == 12 and "请缩小关键词" in text
    assert "extra" not in query_prices(catalog, "SJ01")


def test_same_price_colors_and_precise_lookup(catalog):
    catalog.conn.execute("UPDATE product_sku SET retail_price=22 WHERE spu_id=1")
    assert query_prices(catalog, "喜悦") == "标准售价\n【喜悦】半斤：22.00 元/套"
    for query in ("喜悦半斤红色", "SJ01"):
        assert query_prices(catalog, query) == "标准售价\n【喜悦】半斤：红色 / SJ01 / 22.00 元/套"


@pytest.mark.parametrize("change,expected", [
    ("retail_price=13", "13.00 元/套"),
    ("unit_id=2", "12.50 元/个"),
    ("retail_price=NULL", "售价未设置（按套计）"),
    ("unit_id=NULL", "计价单位缺失，暂无法提供售价"),
])
def test_mixed_colors_keep_every_variant(catalog, change, expected):
    catalog.conn.execute("UPDATE product_sku SET retail_price=12.5 WHERE spu_id=1")
    catalog.conn.execute(f"UPDATE product_sku SET {change} WHERE sku_no='SJ02'")
    catalog.conn.execute("INSERT INTO product_sku(spu_id,sku_no,color,unit_id,retail_price) VALUES (1,'SJ03','蓝色',1,12.5)")
    assert query_prices(catalog, "喜悦").splitlines() == [
        "标准售价", "【喜悦】半斤：红色 / SJ01 / 12.50 元/套",
        f"【喜悦】半斤：黄色 / SJ02 / {expected}", "【喜悦】半斤：蓝色 / SJ03 / 12.50 元/套",
    ]


@pytest.mark.parametrize("field", ["bag_type", "tea_type", "material_type"])
def test_distinct_specs_do_not_merge(catalog, field):
    catalog.conn.execute(f"UPDATE product_sku SET retail_price=12.5, {field}='特制' WHERE sku_no='SJ02'")
    text = query_prices(catalog, "喜悦")
    assert "特制" in text and text.count("12.50 元/套") == 2


@pytest.mark.parametrize("styles,colors,truncated", [
    (5, 5, False), (12, 5, False), (13, 5, True), (5, 24, False), (11, 11, True), (5, 25, True),
])
def test_series_limits_after_merging(catalog, styles, colors, truncated):
    for i in range(styles):
        catalog.conn.execute("INSERT INTO product_spu(id,title,series,size_label) VALUES (?,?,'春礼','半斤')",
                             (10 + i, f"春礼款{i}"))
        catalog.conn.executemany("INSERT INTO product_sku(spu_id,sku_no,color,unit_id,retail_price) VALUES (?,?,?,1,22)",
                                 [(10 + i, f"CL{i}-{j}", f"颜色{j}") for j in range(colors)])
    lines = query_prices(catalog, "春礼").splitlines()
    if truncated:
        assert "请缩小关键词" in lines.pop()
    assert lines == ["标准售价"] + [f"春礼款{i} / 半斤：22.00 元/套" for i in range(min(styles, 12))]


@pytest.mark.parametrize("table,change", [
    ("product_spu", "status='inactive'"), ("product_spu", "deleted_at='x'"),
    ("product_sku", "status='inactive'"), ("product_sku", "deleted_at='x'"),
    ("product_sku", "is_listed=0"), ("product_sku", "is_sellable=0"),
])
def test_unavailable_never_quoted_or_suggested(catalog, table, change):
    catalog.conn.execute(f"UPDATE {table} SET {change}")
    assert query_prices(catalog, "喜悦半斤") == "未在商品库查到对应商品。"


def test_requeries_and_preserves_specifications(catalog):
    assert "12.50 元/套" in query_prices(catalog, "SJ01")
    catalog.conn.execute("UPDATE product_sku SET retail_price=22, material_type='磨砂' WHERE sku_no='SJ01'")
    text = query_prices(catalog, "磨砂 喜悦")
    assert "磨砂" in text and "22.00 元/套" in text and "12.50" not in text
    catalog.conn.execute("UPDATE product_spu SET title='采购价 673.43' WHERE id=1")
    assert query_prices(catalog, "SJ01") == channel_policy.DENIED


def test_near_matches_and_incomplete_prices(catalog):
    text = query_prices(catalog, "15CM泡袋")
    assert "未在商品库查到对应商品" in text and "纯色泡袋" in text
    assert all(word not in text for word in ("旧", "老", "元/", "567", "568"))
    assert "元/" not in query_prices(catalog, "3CM泡袋")
    catalog.conn.execute("UPDATE product_sku SET retail_price=NULL WHERE sku_no='SJ01'")
    catalog.conn.execute("UPDATE product_sku SET unit_id=NULL WHERE sku_no='SJ02'")
    text = query_prices(catalog, "喜悦")
    assert "售价未设置" in text and "单位缺失" in text and "元/" not in text


@pytest.mark.parametrize("policy", ["internal_readonly", "external_admin", "wecom_readonly",
                                     "external_customer", "qianniu_cs"])
def test_channel_agent(catalog, monkeypatch, policy):
    public = policy in ("external_customer", "qianniu_cs")
    seen = []

    def model(messages, tools):
        names = {item["function"]["name"] for item in tools}
        seen.append((names, list(messages)))
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content="|商品|错误价格|")
        query = "喜悦半斤黄色" if any(isinstance(m, ToolMessage) for m in messages) else "喜悦半斤"
        return AIMessage(content="", tool_calls=[dict(id="t1", name=TOOL, args={"query": query})])

    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    agent = Agent()
    assert ToolCaller().call(TOOL, channel_policy=policy, query="喜悦", customer_id=1) == channel_policy.DENIED
    if policy == "internal_readonly":
        monkeypatch.setattr(bot, "groups", lambda *args: {"authorized": True})
        adapter = bot.Bot(Mock(bot_id="robot"), agent)

        def ask(text):
            message = adapter.extract_message({"body": {
                "from": {"userid": "boss"}, "chattype": "group", "chatid": "boss_group",
                "msgtype": "text", "text": {"content": "@北极星 " + text},
            }})
            return adapter.handle_message(message)
    else:
        def ask(text):
            return agent.run_channel(text, session_id="price", channel_policy=policy).reply

    first = ask("喜悦半斤多少钱")
    second = ask("黄色呢")
    assert len(seen) == 4
    if public:
        assert all(names == {"search_knowledge"} for names, _ in seen)
        assert first == second == channel_policy.DENIED
        catalog.query.assert_not_called()
    else:
        assert all(TOOL in names for names, _ in seen)
        assert "12.50 元/套" in first and "13.00 元/套" in first
        assert "黄色" in second and "红色" not in second and "13.00 元/套" in second
        assert "|" not in first + second and "\n" in first
        assert not any(word in str(seen) + first + second for word in PRIVATE)


@pytest.mark.parametrize("client_type", ["web", "miniapp", "customer"])
def test_internal_chat_api(catalog, monkeypatch, client_type):
    user = {"id": 7, "role": "customer" if client_type == "customer" else "admin"}
    monkeypatch.setattr(api, "_current_web_user", lambda: user)
    monkeypatch.setattr(api, "_verify_native_token", lambda token: user)
    monkeypatch.setattr(api, "_native_user_can_access_miniapp", lambda user: True)
    monkeypatch.setattr(api, "_agent", Agent())
    seen_messages = []

    def fake_llm(messages, tools=None):
        seen_messages.append((messages, [t["function"]["name"] for t in (tools or [])]))
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content=messages[-1].content)
        user_text = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        query = "喜悦半斤黄色" if "黄色" in user_text else "喜悦半斤"
        return AIMessage(content="", tool_calls=[{
            "id": f"call_{len(seen_messages)}",
            "name": TOOL,
            "args": {"query": query},
        }])

    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_llm)
    headers = {} if client_type == "web" else {"X-SJ-Client": "miniapp", "Authorization": "Bearer fixture"}

    def ask(text):
        return api.app.test_client().post("/api/agent/chat", headers=headers,
                                          json={"session_id": client_type, "message": text})

    first = ask("查下喜悦半斤多少钱")
    if client_type == "customer":
        assert first.status_code == 403
        catalog.query.assert_not_called()
        return
    assert "12.50 元/套" in first.json["data"]["response"]
    second = ask("黄色呢").json["data"]["response"]
    assert "13.00 元/套" in second and "红色" not in second
    assert len(seen_messages) == 4 and "喜悦半斤多少钱" in str(seen_messages[2][0])
