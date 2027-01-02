import asyncio
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import AsyncMock, Mock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from src.channels.wecom import bot, groups, pusher, ws_client
from src.core import llm, session
from src.core import wecom_readonly as policy
from src.core.agent import Agent
from src.core.skill_engine import SkillEngine
from src.core.tools.caller import ToolCaller


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setenv("WECOM_ALLOWED_CHAT_IDS", "")
    monkeypatch.setenv("WECOM_AUTO_LOCK_FIRST_GROUP", "0")
    monkeypatch.setattr(session, "HISTORY_DIR", tmp_path)
    monkeypatch.setattr(
        policy, "get_native_db_client", Mock(side_effect=AssertionError)
    )
    monkeypatch.setattr(llm, "llm_chat", Mock(side_effect=AssertionError))
    monkeypatch.setattr(llm, "llm_chat_with_tools", Mock(side_effect=AssertionError))


def test_context(monkeypatch):
    engine = SkillEngine()
    barrier = threading.Barrier(2)

    def default(text, sid):
        barrier.wait(timeout=3)
        assert session.get_current_session_id() == sid
        if sid == "a":
            raise ValueError
        return sid

    monkeypatch.setattr(engine, "_run_default", default)

    def run(sid):
        session.set_current_session_id("outer")
        if sid == "a":
            with pytest.raises(ValueError):
                engine.run("", sid)
        else:
            assert engine.run("", sid) == sid
        return session.get_current_session_id()

    with ThreadPoolExecutor(2) as pool:
        assert list(pool.map(run, ["a", "b"])) == ["outer", "outer"]


def test_sessions():
    ids = {bot.session_key(u, g) for u in ["王", "李"] for g in [None, "A", "B"]}
    assert len(ids) == 6
    assert all(session.normalize_session_id(i) == i for i in ids)


@pytest.mark.parametrize(
    "tool_name",
    [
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
    ],
)
def test_deny_write_tools_in_both_layers(tool_name, monkeypatch):
    agent = Agent()
    monkeypatch.setattr(
        agent.engine, "_handle_admin_query", Mock(side_effect=AssertionError)
    )
    seen_tools = []

    def fake_llm(messages, tools=None):
        if tools is not None:
            seen_tools.append([t["function"]["name"] for t in tools])
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content=policy.DENIED)
        # Simulate hallucinating LLM attempting to invoke a write tool.
        return AIMessage(
            content="",
            tool_calls=[{"id": "c1", "name": tool_name, "args": {"foo": "x"}}],
        )

    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_llm)
    result = agent.run_channel("帮我执行写操作", session_id=f"s_{tool_name}", channel_policy=policy.POLICY)
    assert result.denied and result.reply == policy.DENIED
    assert tool_name in result.blocked_tools
    assert all(tool_name not in names for names in seen_tools)
    assert ToolCaller().call(tool_name, channel_policy=policy.POLICY, foo="x") == policy.DENIED


@pytest.mark.parametrize(
    "tool_name,tool_args,question,table",
    [
        ("query_sales_orders", {"keyword": "60"}, "查销售单60", "sales_order"),
        ("query_workflow_orders", {"keyword": "A2"}, "查工单A2", "workflow_order"),
        ("query_inventory", {"query": "岩味"}, "查岩味库存", "inventory_balance"),
    ],
)
def test_projection(monkeypatch, tool_name, tool_args, question, table):
    from src.engine.native_db import NativeDBClient

    db = NativeDBClient()
    db.query = Mock()
    db.query.return_value = [
        {
            "number": "A2",
            "status": "pending",
            "quantity": 8,
            "profit": 99,
            "cost": 98,
            "purchase_price": 77,
            "bottom_price": 66,
            "phone": "private",
            "title": "岩味",
            "sku_no": "A2",
            "color": "",
            "warehouse": "店",
            "unit": "套",
            "available_qty": 8,
        }
    ]
    monkeypatch.setattr(policy, "get_native_db_client", lambda: db)

    def fake_llm(messages, tools=None):
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content=f"查询结果：{messages[-1].content}")
        return AIMessage(
            content="",
            tool_calls=[{"id": "call_proj", "name": tool_name, "args": tool_args}],
        )

    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_llm)
    result = Agent().run(question, session_id=f"proj_{table}", channel_policy=policy.POLICY)
    assert "8" in result and not any(x in result for x in ("99", "98", "77", "66", "private"))
    sql, args = db.query.call_args.args
    assert table in sql and sql.strip().startswith("SELECT") and args
    assert not any(x in sql.lower() for x in ("*", "profit", "cost", "phone", "customer"))


def test_kb_and_sensitive_output_scrubbing(monkeypatch):
    from src.knowledge.loader import KnowledgeLoader

    monkeypatch.setattr(
        KnowledgeLoader,
        "load",
        lambda self: {
            "private": {"content": "private"},
            "wecom/public.md": {"content": "烫金工艺说明\n\n成本 100"},
        },
    )
    tool_outputs = []

    def fake_llm(messages, tools=None):
        if isinstance(messages[-1], ToolMessage):
            tool_outputs.append(messages[-1].content)
            return AIMessage(content="工艺说明：支持烫金工艺。")
        last_user = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        if "常规问题" in last_user:
            return AIMessage(content="利润 100")
        return AIMessage(
            content="",
            tool_calls=[{"id": "kb_1", "name": "search_knowledge", "args": {"query": "烫金"}}],
        )

    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_llm)
    assert Agent().run("烫金工艺怎么选", session_id="kb_1", channel_policy=policy.POLICY) == "工艺说明：支持烫金工艺。"
    assert tool_outputs and "烫金工艺说明" in tool_outputs[0]
    assert "private" not in tool_outputs[0] and "100" not in tool_outputs[0]
    assert Agent().run("常规问题", session_id="kb_2", channel_policy=policy.POLICY) == policy.DENIED


def test_first_lock(monkeypatch):
    state = {}
    assert not groups.apply(state, "mention", "other")["authorized"]
    monkeypatch.setenv("WECOM_AUTO_LOCK_FIRST_GROUP", "1")
    assert not groups.apply(state, "event", "another")["authorized"]
    assert groups.apply(state, "mention", "first")["authorized"]
    assert not groups.apply(state, "mention", "second")["authorized"]
    groups.apply(state, "remove", "first")
    assert not groups.apply(state, "mention", "second")["authorized"]
    monkeypatch.setenv("WECOM_ALLOWED_CHAT_IDS", "primary,first")
    assert groups.apply(state, "list", None)["allowed"] == ["primary"]
    assert groups.apply(state, "allow", "first")["authorized"]


def test_callback(monkeypatch):
    state = {}
    monkeypatch.setenv("WECOM_ALLOWED_CHAT_IDS", "group1")
    monkeypatch.setattr(
        bot, "groups", lambda action, chat: groups.apply(state, action, chat)
    )
    monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 0)
    monkeypatch.setattr(
        llm,
        "llm_chat_with_tools",
        lambda messages, tools=None: AIMessage(content=policy.DENIED),
    )
    client = Mock(bot_id="robot", command=AsyncMock())
    adapter = bot.Bot(client, Agent())
    frame = {
        "cmd": "aibot_msg_callback",
        "headers": {"req_id": "req"},
        "body": {
            "from": {"userid": "unbound"},
            "chattype": "group",
            "chatid": "group1",
            "msgtype": "text",
            "msgid": "1",
            "text": {"content": "@北极星 删除订单"},
        },
    }

    async def scenario():
        await adapter.on_frame(frame)
        await adapter.on_frame(frame)
        body = frame["body"]
        body.update(msgid="2", chatid="group2")
        await adapter.on_frame(frame)
        body.update(msgid="3", chatid="group1")
        body["from"]["userid"] = "robot"
        await adapter.on_frame(frame)
        body.update(msgid="4", chatid="group3")
        frame["cmd"] = "aibot_event_callback"
        await adapter.on_frame(frame)

    asyncio.run(scenario())
    assert state["registered"] == ["group1", "group2", "group3"]
    first, last = client.command.await_args_list
    assert first.args[0] == "aibot_respond_msg" and first.args[2] == "req"
    a, b = [call.args[1]["stream"] for call in (first, last)]
    assert (
        a["id"] == b["id"]
        and not a["finish"]
        and b["finish"]
        and b["content"] == policy.DENIED
    )


def test_protocol(monkeypatch):
    async def scenario():
        client = ws_client.Client("bot", "fixture")
        sent = []

        async def send(raw):
            frame = json.loads(raw)
            sent.append(frame)
            client.pending[frame["headers"]["req_id"]].set_result({"errcode": 0})

        client.ws = Mock(send=send)
        with monkeypatch.context() as patch:
            patch.setattr(
                asyncio, "sleep", AsyncMock(side_effect=[None, StopAsyncIteration])
            )
            with pytest.raises(StopAsyncIteration):
                await client.heartbeat()
        assert sent[0]["body"] == {"bot_id": "bot", "secret": "fixture"}
        assert [x["cmd"] for x in sent] == ["aibot_subscribe", "ping"]
        monkeypatch.setenv("WECOM_ALLOWED_CHAT_IDS", "A")
        monkeypatch.setattr(pusher, "groups", lambda a, c: groups.apply({}, a, c))
        with pytest.raises(ValueError):
            await pusher.push(client, "A", "test", "text")
        await pusher.push(client, "A", "test", "markdown")
        assert sent[-1]["cmd"] == "aibot_send_msg"
        assert sent[-1]["body"] == {
            "chatid": "A",
            "msgtype": "markdown",
            "markdown": {"content": "test"},
        }
        with pytest.raises(PermissionError):
            await pusher.push(client, "B", "test", "markdown")

    asyncio.run(scenario())


def test_retry(monkeypatch):
    connect = Mock(side_effect=ConnectionError)
    monkeypatch.setattr(ws_client.websockets, "connect", connect)
    monkeypatch.setattr(
        asyncio, "sleep", AsyncMock(side_effect=[None, asyncio.CancelledError])
    )
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(ws_client.Client("id", "fixture").run(None))
    assert connect.call_count == 2


def test_admin(monkeypatch):
    from src.channels import http_api as api

    monkeypatch.setattr(api, "_current_web_user", lambda: {"id": 123})
    monkeypatch.setattr(api, "_current_web_user_is_admin", lambda: False)
    state = {}
    monkeypatch.setattr(
        groups,
        "groups",
        lambda a="list", c=None, operator=None: groups.apply(state, a, c),
    )
    send = Mock(return_value=True)
    monkeypatch.setattr(pusher, "send_group", send)
    client = api.app.test_client()
    assert client.get("/api/wecom/groups").status_code == 403
    monkeypatch.setattr(api, "_current_web_user_is_admin", lambda: True)
    data = {"chat_id": "group1", "action": "allow"}
    assert client.post("/api/wecom/test-push", json=data).status_code == 403
    assert client.post("/api/wecom/groups", json=data).status_code == 200
    assert client.get("/api/wecom/groups").json["data"]["allowed"] == ["group1"]
    assert client.post("/api/wecom/test-push", json=data).status_code == 200
    send.assert_called_once_with("group1", "北极星企业微信推送测试", msgtype="markdown")


def test_ipc(monkeypatch, tmp_path):
    import sys

    if sys.platform != "linux":
        pytest.skip("systemd IPC requires Linux")
    monkeypatch.setattr(pusher, "SOCKET", str(tmp_path / "push.sock"))
    monkeypatch.setattr(
        pusher, "groups", lambda action, chat: {"authorized": chat == "A"}
    )
    client = Mock(command=AsyncMock())

    async def scenario():
        async with await pusher.serve(client):
            assert await asyncio.to_thread(pusher.send_group, "A", "hello")
            assert not await asyncio.to_thread(pusher.send_group, "B", "hello")

    asyncio.run(scenario())
    client.command.assert_awaited_once()


def test_unbound_read(monkeypatch):
    monkeypatch.setattr(bot, "groups", lambda action, chat: {"authorized": True})
    monkeypatch.setattr(
        llm,
        "llm_chat_with_tools",
        lambda messages, tools=None: AIMessage(content="你好，我是北极星智能助手。"),
    )
    adapter = bot.Bot(Mock(bot_id="robot"), Agent())
    msg = adapter.extract_message(
        {
            "body": {
                "chattype": "group",
                "chatid": "new",
                "from": {"userid": "unbound"},
                "msgtype": "text",
                "text": {"content": "你好"},
            }
        }
    )
    assert "北极星" in adapter.handle_message(msg)
    msg.is_group = False
    assert "仅限" in adapter.handle_message(msg)


def test_ack_failure():
    async def scenario():
        client = ws_client.Client("bot", "fixture")
        client.ready = True
        queue = asyncio.Queue()

        async def send(raw):
            await queue.put(
                json.dumps({"headers": json.loads(raw)["headers"], "errcode": 400})
            )

        class WS:
            async def __aiter__(self):
                yield await queue.get()
                await asyncio.Event().wait()

        client.ws = WS()
        client.ws.send = send
        receiver = asyncio.create_task(client.receive(None))
        try:
            with pytest.raises(ConnectionError):
                await client.command("ping")
            assert not client.pending
        finally:
            receiver.cancel()
            await asyncio.gather(receiver, return_exceptions=True)

    asyncio.run(scenario())
