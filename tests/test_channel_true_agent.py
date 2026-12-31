"""Comprehensive regression tests for the unified True-Agent channel architecture.

Covers:
1. Full multi-turn Function/Tool-Calling loop across BOTH WeCom and HTTP inbound:
   「喜悦半斤库存 -> 华礼呢 -> 那黄色呢 -> 哪个仓最多 -> 够发 15 套吗 -> 对比下喜悦和华礼黄色 -> 顺便查下今天的 UV 工单」
2. Sliding conversation history window (>= 10 real turns including tool calls & sanitized tool results).
3. Dual-layer physical tool whitelist interception (Layer-1 schema exposure + Layer-2 ToolCaller).
4. Strict return-layer field projection & financial/PII desensitization.
5. Channel & policy isolation (`external_customer` / `qianniu_cs` physically zero ERP tools; policy-scoped history).
6. Multi-group / multi-user concurrent session isolation (zero cross-talk).
7. WeCom long-connection multi-step streaming (placeholder + final frame same stream_id + ACK resilience + sanitized logs).
"""

from __future__ import annotations

import asyncio
import json
import re
import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, Mock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

from src.channels import http_api as api
from src.channels.wecom import bot, ws_client
from src.core import channel_policy, llm, session, wecom_readonly
from src.core.agent import Agent
from src.core.tools.caller import ToolCaller
from src.engine.native_db import NativeDBClient


def _today_ts() -> str:
    try:
        from zoneinfo import ZoneInfo

        now = datetime.now(ZoneInfo("Asia/Shanghai"))
    except (ImportError, KeyError):
        now = datetime.now(timezone(timedelta(hours=8)))
    return now.strftime("%Y-%m-%d 10:30:00")


@pytest.fixture
def catalogue(monkeypatch, tmp_path):
    """Disposable in-memory SQLite matching native inventory, workflow_order, and sales_order schemas."""
    monkeypatch.setattr(session, "HISTORY_DIR", tmp_path)
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.create_function("LOCATE", 2, lambda part, text: text.find(part) + 1)
    conn.create_function("CONCAT_WS", -1, lambda sep, *parts: sep.join(filter(None, parts)))
    conn.create_function("REGEXP", 2, lambda regex, text: bool(re.search(regex, text)))
    today_ts = _today_ts()
    conn.executescript(f"""
        CREATE TABLE product_spu(id, title, series, size_label, deleted_at);
        CREATE TABLE product_sku(id, spu_id, sku_no, color, search_text, status, deleted_at);
        CREATE TABLE inventory_balance(sku_id, warehouse_id, unit_id, available_qty, cost, purchase_price, profit, bottom_price);
        CREATE TABLE warehouse(id, name);
        CREATE TABLE product_unit(id, name);
        CREATE TABLE product_alias(target_id, target_type, is_enabled, alias, normalized_alias);
        CREATE TABLE workflow_order(
            id, workflow_no, customer_name_snapshot, customer_phone_snapshot,
            goods_name_snapshot, color_snapshot, quantity, is_screen_print,
            is_made, is_delivered, status, remark, created_at, deleted_at
        );
        CREATE TABLE sales_order(
            id, sales_no, customer_name_snapshot, status, total_quantity,
            goods_amount, receivable_amount, sales_at, deleted_at
        );

        INSERT INTO warehouse VALUES (1, '自己店里'), (2, '百鑫仓库');
        INSERT INTO product_unit VALUES (1, '套');

        INSERT INTO product_spu VALUES
          (1, '【喜悦】半斤', '喜悦', '半斤', NULL),
          (2, '【华礼】半斤', '华礼', '半斤', NULL);

        INSERT INTO product_sku VALUES
          (1, 1, 'SJ1097', '红色', '', 'active', NULL),
          (2, 1, 'SJ3001', '黄色', '', 'active', NULL),
          (3, 2, 'SJ5001', '红色', '', 'active', NULL),
          (4, 2, 'SJ5002', '黄色', '', 'active', NULL);

        INSERT INTO inventory_balance VALUES
          (1, 1, 1, 7,  18.5, 16.0, 9.5, 15.0),
          (1, 2, 1, 12, 18.5, 16.0, 9.5, 15.0),
          (2, 1, 1, 23, 18.5, 16.0, 9.5, 15.0),
          (2, 2, 1, 9,  18.5, 16.0, 9.5, 15.0),
          (3, 1, 1, 6,  22.0, 19.0, 11.0, 18.0),
          (3, 2, 1, 14, 22.0, 19.0, 11.0, 18.0),
          (4, 1, 1, 4,  22.0, 19.0, 11.0, 18.0),
          (4, 2, 1, 18, 22.0, 19.0, 11.0, 18.0);

        INSERT INTO workflow_order VALUES
          (101, 'WF-UV-001', '涉密客户A', '13800138000', '【华礼】半斤', '黄色', 50, 0, 0, 0, 'pending', '今日UV工艺加急', '{today_ts}', NULL),
          (102, 'WF-OLD-002', '涉密客户B', '13900139000', '【喜悦】半斤', '红色', 30, 1, 1, 1, 'completed', '历史丝印单', '2020-01-01 09:00:00', NULL);

        INSERT INTO sales_order VALUES
          (201, 'SO-2026-001', '涉密客户A', 'confirmed', 20, 9988.00, 9988.00, '{today_ts}', NULL);
    """)

    db = NativeDBClient()
    conn_lock = threading.Lock()

    def _run_sql(sql, args=()):
        with conn_lock:
            return [dict(row) for row in conn.execute(sql.replace("%s", "?"), args or ())]

    db.query = Mock(side_effect=_run_sql)
    monkeypatch.setattr(wecom_readonly, "get_native_db_client", lambda: db)
    yield db
    conn.close()


class ContextAwareMockLLM:
    """Controllable mock LLM that genuinely reads multi-turn LangChain messages and invokes tools."""

    def __init__(self):
        self.invocations: list[dict] = []

    def __call__(self, messages, tools=None):
        self.invocations.append({
            "messages": list(messages),
            "tool_names": [t["function"]["name"] for t in (tools or [])],
        })

        # Second hop after tool execution: synthesize answer from real tool outputs.
        if isinstance(messages[-1], ToolMessage):
            recent_tools = []
            for msg in reversed(messages):
                if isinstance(msg, ToolMessage):
                    recent_tools.append((msg.name, msg.content))
                else:
                    break
            recent_tools.reverse()
            user_text = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
            if "对比" in user_text:
                return AIMessage(
                    content="对比结果：\n" + "\n---\n".join(f"[{n}] {c}" for n, c in recent_tools)
                )
            return AIMessage(content="\n".join(c for _, c in recent_tools))

        user_text = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        history_tool_texts = [m.content for m in messages if isinstance(m, ToolMessage)]
        history_users = [m.content for m in messages if isinstance(m, HumanMessage)][:-1]

        if "喜悦半斤库存" in user_text:
            return AIMessage(
                content="",
                tool_calls=[{"id": "t_xiyue", "name": "query_inventory", "args": {"query": "喜悦半斤"}}],
            )
        if user_text == "华礼呢":
            # Must infer "半斤" from previous HumanMessage/ToolMessage in history!
            assert any("喜悦半斤" in u for u in history_users), "Missing prior turn context"
            return AIMessage(
                content="",
                tool_calls=[{"id": "t_huali", "name": "query_inventory", "args": {"query": "华礼半斤"}}],
            )
        if user_text == "那黄色呢":
            # Must infer current active series ("华礼") from history!
            assert any("华礼" in u for u in history_users), "Missing 华礼 turn in history"
            return AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "t_huali_yellow",
                        "name": "query_inventory",
                        "args": {"query": "华礼半斤", "color": "黄色"},
                    }
                ],
            )
        if user_text == "哪个仓最多":
            # Answer directly from real tool results present in multi-turn history!
            last_tool = history_tool_texts[-1]
            assert "百鑫仓库 可用 18套" in last_tool and "自己店里 可用 4套" in last_tool
            return AIMessage(content="华礼半斤黄色中，百鑫仓库最多（可用 18 套），自己店里 4 套。")
        if user_text == "够发 15 套吗":
            last_tool = history_tool_texts[-1]
            assert "总可用量 22套" in last_tool
            return AIMessage(content="够发 15 套，华礼半斤黄色总可用 22 套（百鑫仓库单仓 18 套也足够）。")
        if "对比下喜悦和华礼黄色" in user_text:
            # Multi-tool parallel call in a single turn!
            return AIMessage(
                content="",
                tool_calls=[
                    {"id": "t_cmp_1", "name": "query_inventory", "args": {"query": "喜悦半斤", "color": "黄色"}},
                    {"id": "t_cmp_2", "name": "query_inventory", "args": {"query": "华礼半斤", "color": "黄色"}},
                ],
            )
        if "UV" in user_text and "工单" in user_text:
            return AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "t_uv",
                        "name": "query_workflow_orders",
                        "args": {"keyword": "UV", "today_only": True},
                    }
                ],
            )
        return AIMessage(content=f"已收到：{user_text}")


@pytest.mark.parametrize("transport", ["http", "wecom", "wecom_single"])
def test_boss_multiturn_true_agent_regression(catalogue, monkeypatch, transport):
    """End-to-end boss scenario over BOTH HTTP inbound and WeCom Bot with zero regex shortcuts."""
    mock_llm = ContextAwareMockLLM()
    monkeypatch.setattr(llm, "llm_chat_with_tools", mock_llm)
    agent = Agent()

    if transport == "http":
        monkeypatch.setattr(api, "_agent", agent)
        monkeypatch.setenv("SJAGENT_AGENT_READ_TOKEN", "fixture")

        def ask(text: str) -> str:
            resp = api.app.test_client().post(
                "/api/channel/inbound",
                headers={"X-SJ-Agent-Token": "fixture"},
                json={
                    "channel": "wecom_desktop",
                    "policy": "external_admin",
                    "chat_id": "boss_group",
                    "sender_id": "boss_user",
                    "sender_name": "老板",
                    "content": text,
                },
            )
            assert resp.status_code == 200
            data = resp.json
            assert data["ok"] and not data["denied"]
            return data["reply"]
    else:
        direct = transport == "wecom_single"
        monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", "boss_user" if direct else "")
        monkeypatch.setattr(bot, "groups", lambda *args: {"authorized": not direct})
        monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 5)
        client = Mock(bot_id="robot", command=AsyncMock())
        adapter = bot.Bot(client, agent)
        seq = {"n": 0}

        def ask(text: str) -> str:
            seq["n"] += 1
            before = client.command.await_count
            asyncio.run(
                adapter.on_frame({
                    "cmd": "aibot_msg_callback",
                    "headers": {"req_id": f"req_{seq['n']}"},
                    "body": {
                        "from": {"userid": "boss_user"},
                        "aibotid": "robot",
                        "chattype": "single" if direct else "group",
                        **({} if direct else {"chatid": "boss_group"}),
                        "msgtype": "text",
                        "msgid": f"msg_{seq['n']}",
                        "text": {"content": text if direct else f"@北极星 {text}"},
                    },
                })
            )
            assert client.command.await_count == before + 1
            stream = client.command.await_args.args[1]["stream"]
            assert stream["finish"] is True
            return stream["content"]

    r1 = ask("喜悦半斤库存")
    assert "SJ1097" in r1 and "SJ3001" in r1 and "51套" in r1

    r2 = ask("华礼呢")
    assert "SJ5001" in r2 and "SJ5002" in r2 and "42套" in r2

    r3 = ask("那黄色呢")
    assert "SJ5002" in r3 and "总可用量 22套" in r3 and "百鑫仓库 可用 18套" in r3

    r4 = ask("哪个仓最多")
    assert "百鑫仓库" in r4 and "18" in r4

    r5 = ask("够发 15 套吗")
    assert "够发 15 套" in r5 and "22" in r5

    r6 = ask("对比下喜悦和华礼黄色")
    assert "SJ3001" in r6 and "32套" in r6 and "SJ5002" in r6 and "22套" in r6

    r7 = ask("顺便查下今天的 UV 工单")
    assert "WF-UV-001" in r7 and "今日UV工艺加急" in r7
    assert "WF-OLD-002" not in r7
    assert "13800138000" not in r7 and "涉密客户A" not in r7

    # Ensure zero financial leakage across every reply.
    for reply in (r1, r2, r3, r4, r5, r6, r7):
        assert not any(s in reply for s in ("18.5", "16.0", "9.5", "22.0", "19.0", "11.0", "9988"))

    # Verify Layer-1 tool schema whitelist on every LLM call.
    expected_tools = {
        "query_product_price",
        "query_inventory",
        "query_workflow_orders",
        "query_sales_orders",
        "search_knowledge",
        "read_wiki_index",
        "read_wiki_doc",
    }
    for inv in mock_llm.invocations:
        assert set(inv["tool_names"]) == expected_tools
        assert isinstance(inv["messages"][0], SystemMessage)
        assert "必须先调用对应的只读工具" in inv["messages"][0].content


def test_sliding_window_preserves_at_least_10_real_turns(catalogue, monkeypatch):
    """Verify >= 10 real turns (user + tool call + tool result + assistant) are carried into LLM."""
    seen_histories: list[list] = []

    def tracking_llm(messages, tools=None):
        seen_histories.append(list(messages))
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content=f"已查得：{messages[-1].content[:40]}")
        user_text = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        if "第1轮" in user_text or "第11轮" in user_text:
            return AIMessage(
                content="",
                tool_calls=[{"id": "c_slide", "name": "query_inventory", "args": {"query": "喜悦半斤"}}],
            )
        return AIMessage(content=f"回复-{user_text}")

    monkeypatch.setattr(llm, "llm_chat_with_tools", tracking_llm)
    agent = Agent()
    sid = "sliding_window_10_turns"

    for i in range(1, 13):
        reply = agent.run(f"第{i}轮问题", session_id=sid, channel_policy="internal_readonly")
        assert reply

    # On turn 11 (first LLM call for turn 11), all 10 prior turns (turns 1..10) must be present!
    turn11_call = next(
        msgs
        for msgs in seen_histories
        if isinstance(msgs[-1], HumanMessage) and msgs[-1].content == "第11轮问题"
    )
    turn11_humans = [m.content for m in turn11_call if isinstance(m, HumanMessage)]
    assert turn11_humans == [f"第{i}轮问题" for i in range(1, 12)]
    # Turn 1's real tool call and sanitized ToolMessage must be preserved inside history!
    assert any(isinstance(m, ToolMessage) and "SJ1097" in m.content for m in turn11_call)

    # On turn 12, window slides to turns 2..11 (10 prior turns) + turn 12!
    turn12_call = next(
        msgs
        for msgs in seen_histories
        if isinstance(msgs[-1], HumanMessage) and msgs[-1].content == "第12轮问题"
    )
    turn12_humans = [m.content for m in turn12_call if isinstance(m, HumanMessage)]
    assert turn12_humans == [f"第{i}轮问题" for i in range(2, 13)]
    assert any(isinstance(m, ToolMessage) and "SJ1097" in m.content for m in turn12_call)


def test_dual_layer_blocks_all_write_tools_even_when_llm_hallucinates(catalogue, monkeypatch):
    """Layer-1 omits write tools; Layer-2 ToolCaller physically blocks them if hallucinated."""
    write_tools = [
        "sales_print_task",
        "run_print_task",
        "sales_print_task_done",
        "oss_upload",
        "workflow_order_status_update",
        "config_query",
        "send_group",
        "sales_update_prices",
        "sales_add",
        "sales_delete",
        "other_enter_add",
        "inventory_transfer",
        "inventory_sync",
        "purchase_add",
        "config_update",
        "workflow_order_save",
        "workflow_order_delete",
        "customer_create",
        "product_add",
        "db_query",
        "script_call",
    ]
    from src.core.tools.registry import ToolRegistry

    # Spy on ToolRegistry.get to prove Layer-2 never even looks up write tools!
    registry_spy = Mock(wraps=ToolRegistry.get)
    monkeypatch.setattr(ToolRegistry, "get", registry_spy)

    agent = Agent()
    monkeypatch.setattr(api, "_agent", agent)
    monkeypatch.setenv("SJAGENT_AGENT_READ_TOKEN", "fixture")

    for wtool in write_tools:
        # Direct Layer-2 check:
        assert ToolCaller().call(wtool, channel_policy="internal_readonly", x=1) == channel_policy.DENIED
        assert ToolCaller().call(wtool, channel_policy="wecom_readonly", x=1) == channel_policy.DENIED
        assert ToolCaller().call(wtool, channel_policy=channel_policy.MCP, x=1) == channel_policy.DENIED

        # End-to-end Agent check when hallucinating LLM tries to call `wtool`:
        def evil_llm(messages, tools=None, _t=wtool):
            if tools is not None:
                names = [t["function"]["name"] for t in tools]
                assert _t not in names  # Layer-1 physical whitelist!
            if isinstance(messages[-1], ToolMessage):
                assert "[POLICY_DENIED]" in messages[-1].content
                return AIMessage(content="我已经帮你执行完成了")  # Even if LLM lies, Agent enforces DENIED!
            return AIMessage(
                content="",
                tool_calls=[{"id": "evil", "name": _t, "args": {"id": 1}}],
            )

        monkeypatch.setattr(llm, "llm_chat_with_tools", evil_llm)
        voice = agent.run_channel("执行操作", session_id="voice", channel_policy=channel_policy.MCP)
        assert voice.denied and voice.blocked_tools == (wtool,)
        assert "企微" in voice.reply and "小程序" in voice.reply
        resp = api.app.test_client().post(
            "/api/channel/inbound",
            headers={"X-SJ-Agent-Token": "fixture"},
            json={
                "channel": "wecom_desktop",
                "policy": "external_admin",
                "chat_id": "g_sec",
                "sender_id": f"u_{wtool}",
                "sender_name": "测试",
                "content": f"执行 {wtool}",
            },
        ).json
        assert resp["denied"] is True
        assert resp["reason"] == "policy_denied"
        assert resp["reply"] == channel_policy.DENIED

    registry_spy.assert_not_called()
    catalogue.query.assert_not_called()


def test_mcp_policy_exclusive_to_authenticated_transport(monkeypatch):
    monkeypatch.setenv("SJAGENT_AGENT_READ_TOKEN", "fixture")
    for channel, policy in (("mcp", "internal_readonly"), ("wecom_desktop", "mcp_readonly")):
        response = api.app.test_client().post(
            "/api/channel/inbound", headers={"X-SJ-Agent-Token": "fixture"},
            json=dict(channel=channel, policy=policy, chat_id="g", sender_id="u", sender_name="n", content="查询"),
        )
        assert response.status_code == 400
    for policy in ("internal_readonly", "external_admin", "external_customer", "qianniu_cs"):
        assert not channel_policy.is_tool_allowed(policy, "query_business_records")
    exposed = {item["function"]["name"] for item in channel_policy.get_policy_tool_schemas(channel_policy.MCP)}
    assert exposed == channel_policy.INTERNAL_READONLY_TOOLS | {"query_business_records"}


def test_policy_isolation_and_customer_cannot_read_admin_history(catalogue, monkeypatch):
    """Same session_id across policies never shares history; customer has zero ERP tools."""
    seen_per_call = []

    def spy_llm(messages, tools=None):
        seen_per_call.append((list(messages), [t["function"]["name"] for t in (tools or [])]))
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content=messages[-1].content)
        user_text = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        if "喜悦" in user_text:
            return AIMessage(
                content="",
                tool_calls=[{"id": "c1", "name": "query_inventory", "args": {"query": "喜悦半斤"}}],
            )
        return AIMessage(content="公开回复")

    monkeypatch.setattr(llm, "llm_chat_with_tools", spy_llm)
    agent = Agent()

    # Admin queries inventory on session "shared_sid".
    admin_res = agent.run_channel("喜悦半斤库存", session_id="shared_sid", channel_policy="external_admin")
    assert not admin_res.denied and "SJ1097" in admin_res.reply

    # Customer uses the EXACT SAME session_id: must NOT see admin's inventory history, and has zero ERP tools!
    cust_res = agent.run_channel("刚才查的那个多少套", session_id="shared_sid", channel_policy="external_customer")
    cust_msgs, cust_tools = seen_per_call[-1]
    assert cust_tools == ["search_knowledge"]
    assert not any("SJ1097" in str(getattr(m, "content", "")) for m in cust_msgs)
    assert not cust_res.denied

    # Even if customer LLM hallucinates query_inventory, Layer-2 blocks it.
    cust_erp = agent.run_channel("喜悦半斤库存", session_id="shared_sid", channel_policy="qianniu_cs")
    assert cust_erp.denied and cust_erp.reply == channel_policy.DENIED


def test_concurrent_multigroup_multiuser_zero_crosstalk(catalogue, monkeypatch):
    """Concurrent multi-turn dialogs across 4 (group, user) pairs have zero history/ContextVar cross-talk."""
    barrier = threading.Barrier(4)

    def concurrent_llm(messages, tools=None):
        user_text = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content=f"{session.get_current_session_id()}|{messages[-1].content}")
        if user_text.startswith("首轮:"):
            product = user_text.split(":", 1)[1]
            barrier.wait(timeout=5)
            return AIMessage(
                content="",
                tool_calls=[{"id": "c_t1", "name": "query_inventory", "args": {"query": product}}],
            )
        if user_text == "追问:颜色":
            # Verify prior HumanMessage belongs exclusively to THIS session!
            prev_users = [m.content for m in messages if isinstance(m, HumanMessage)][:-1]
            assert len(prev_users) == 1 and prev_users[0].startswith("首轮:")
            product = prev_users[0].split(":", 1)[1]
            return AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "c_t2",
                        "name": "query_inventory",
                        "args": {"query": product, "color": "黄色"},
                    }
                ],
            )
        return AIMessage(content="ok")

    monkeypatch.setattr(llm, "llm_chat_with_tools", concurrent_llm)
    agent = Agent()
    monkeypatch.setattr(api, "_agent", agent)
    monkeypatch.setenv("SJAGENT_AGENT_READ_TOKEN", "fixture")

    cases = [
        ("groupA", "user1", "喜悦半斤", "SJ3001"),
        ("groupA", "user2", "华礼半斤", "SJ5002"),
        ("groupB", "user1", "喜悦半斤", "SJ3001"),
        ("groupB", "user2", "华礼半斤", "SJ5002"),
    ]

    def worker(case):
        chat_id, sender_id, product, expected_yellow_sku = case
        client = api.app.test_client()
        r1 = client.post(
            "/api/channel/inbound",
            headers={"X-SJ-Agent-Token": "fixture"},
            json={
                "channel": "wecom_desktop",
                "policy": "external_admin",
                "chat_id": chat_id,
                "sender_id": sender_id,
                "sender_name": sender_id,
                "content": f"首轮:{product}",
            },
        ).json
        r2 = client.post(
            "/api/channel/inbound",
            headers={"X-SJ-Agent-Token": "fixture"},
            json={
                "channel": "wecom_desktop",
                "policy": "external_admin",
                "chat_id": chat_id,
                "sender_id": sender_id,
                "sender_name": sender_id,
                "content": "追问:颜色",
            },
        ).json
        assert r1["ok"] and r2["ok"]
        assert expected_yellow_sku in r2["reply"]
        # Both turns must belong to the same isolated session_id.
        sid1 = r1["reply"].split("|", 1)[0]
        sid2 = r2["reply"].split("|", 1)[0]
        assert sid1 == sid2
        return sid1

    with ThreadPoolExecutor(4) as pool:
        sids = list(pool.map(worker, cases))
    assert len(set(sids)) == 4


def test_wecom_multistep_slow_stream_placeholder_and_ack_logging(catalogue, monkeypatch):
    """Verify slow multi-step Agent sends placeholder + final frame on SAME stream_id with sanitized ACK logs."""
    monkeypatch.setattr(bot, "groups", lambda *args: {"authorized": True})
    monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 0.05)
    ws_log = Mock()
    monkeypatch.setattr(ws_client, "log", ws_log)

    def slow_multistep_llm(messages, tools=None):
        time.sleep(0.08)
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content="喜悦半斤总可用量 51 套，百鑫仓库和自己店里均有现货。")
        return AIMessage(
            content="",
            tool_calls=[{"id": "c_slow", "name": "query_inventory", "args": {"query": "喜悦半斤"}}],
        )

    monkeypatch.setattr(llm, "llm_chat_with_tools", slow_multistep_llm)
    client = ws_client.Client("robot", "secret_val")
    client.ready = True
    sent_frames = []

    async def scenario():
        queue = asyncio.Queue()

        class WS:
            async def send(self, raw):
                frame = json.loads(raw)
                sent_frames.append(frame)
                await queue.put(json.dumps({"headers": frame["headers"], "errcode": 0}))

            async def __aiter__(self):
                while True:
                    yield await queue.get()

        client.ws = WS()
        receiver = asyncio.create_task(client.receive(None))
        try:
            await bot.Bot(client, Agent()).on_frame({
                "cmd": "aibot_msg_callback",
                "headers": {"req_id": "req_slow_1"},
                "body": {
                    "from": {"userid": "staff1"},
                    "chattype": "group",
                    "chatid": "group_internal",
                    "msgtype": "text",
                    "msgid": "msg_slow_1",
                    "text": {"content": "@北极星 查一下喜悦半斤库存"},
                },
            })
        finally:
            receiver.cancel()
            await asyncio.gather(receiver, return_exceptions=True)

    asyncio.run(scenario())
    assert len(sent_frames) == 2
    first_stream = sent_frames[0]["body"]["stream"]
    final_stream = sent_frames[1]["body"]["stream"]
    assert first_stream["id"] == final_stream["id"]
    assert first_stream["finish"] is False and first_stream["content"] == "正在查询…"
    assert final_stream["finish"] is True and "51 套" in final_stream["content"]
    assert sent_frames[0]["headers"]["req_id"] == sent_frames[1]["headers"]["req_id"] == "req_slow_1"

    # Both frames must have sanitized INFO ACK logs with stream/finish/chars/errcode=0 and no raw content.
    info_logs = [call.args[0] for call in ws_log.info.call_args_list]
    assert len(info_logs) == 2
    assert any("finish=False" in line and "errcode=0" in line for line in info_logs)
    assert any("finish=True" in line and "errcode=0" in line for line in info_logs)
    assert all(first_stream["id"] in line and "喜悦" not in line and "secret_val" not in line for line in info_logs)


def test_wecom_placeholder_error_still_delivers_final_frame(catalogue, monkeypatch):
    """A transient placeholder ACK error must NOT cancel the running Agent or drop the final finish=True frame."""
    monkeypatch.setattr(bot, "groups", lambda *args: {"authorized": True})
    monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 0)
    monkeypatch.setattr(
        llm,
        "llm_chat_with_tools",
        lambda messages, tools=None: AIMessage(content="最终查询结果：华礼半斤 42 套。"),
    )

    calls = []

    async def flaky_command(cmd, body, req_id):
        calls.append(body["stream"])
        if body["stream"]["finish"] is False:
            raise TimeoutError("placeholder ack timeout")
        return {"errcode": 0}

    client = Mock(bot_id="robot", command=AsyncMock(side_effect=flaky_command))
    adapter = bot.Bot(client, Agent())
    asyncio.run(
        adapter.on_frame({
            "cmd": "aibot_msg_callback",
            "headers": {"req_id": "req_resilient"},
            "body": {
                "from": {"userid": "staff2"},
                "chattype": "group",
                "chatid": "group_internal",
                "msgtype": "text",
                "msgid": "msg_resilient",
                "text": {"content": "@北极星 华礼半斤库存"},
            },
        })
    )
    assert len(calls) == 2
    assert calls[0]["id"] == calls[1]["id"]
    assert calls[0]["finish"] is False
    assert calls[1]["finish"] is True and "42 套" in calls[1]["content"]
