import asyncio
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import AsyncMock, Mock

import pytest

from src.channels.wecom import bot, groups, pusher, ws_client
from src.core import session
from src.core import wecom_readonly as policy
from src.core.agent import Agent
from src.core.skill_engine import SkillEngine
from src.core.tools.caller import ToolCaller


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    monkeypatch.setenv("WECOM_ALLOWED_CHAT_IDS", "")
    monkeypatch.setenv("WECOM_AUTO_LOCK_FIRST_GROUP", "0")
    monkeypatch.setattr(
        policy, "get_native_db_client", Mock(side_effect=AssertionError)
    )
    monkeypatch.setattr("src.core.llm.llm_chat", Mock(side_effect=AssertionError))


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
    "text",
    [
        "开单",
        "删单",
        "帮我修改库存",
        "盘点",
        "调拨",
        "调余额",
        "供货商对账",
        "系统设置",
        "利润",
        "查成本",
        "订单毛 利",
        "管理查询 xx 数据库名",
        "记到知识库",
        "确认",
        "进货",
        "财务报表",
        "取消工作流",
        "开个销售单",
        "查库存并删单",
    ],
)
def test_deny(text, monkeypatch):
    agent = Agent()
    monkeypatch.setattr(
        agent.engine, "_handle_admin_query", Mock(side_effect=AssertionError)
    )
    assert agent.run(text, channel_policy=policy.POLICY) == policy.DENIED
    assert (
        ToolCaller().call("config_update", channel_policy=policy.POLICY, foo="x")
        == policy.DENIED
    )


@pytest.mark.parametrize(
    "question,table",
    [
        ("查销售单60", "sales_order"),
        ("查工单A2", "workflow_order"),
        ("查岩味库存", "inventory_balance"),
    ],
)
def test_projection(monkeypatch, question, table):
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
    result = Agent().run(question, channel_policy=policy.POLICY)
    assert "8" in result and not any(x in result for x in ("99", "98", "private"))
    sql, args = db.query.call_args.args
    assert table in sql and sql.strip().startswith("SELECT") and args
    assert not any(x in sql for x in ("*", "profit", "cost", "phone", "customer"))


def test_kb(monkeypatch):
    from src.core import llm
    from src.knowledge.loader import KnowledgeLoader

    monkeypatch.setattr(
        KnowledgeLoader,
        "load",
        lambda self: {
            "private": {"content": "private"},
            "wecom/public.md": {"content": "烫金工艺\n\n成本 100"},
        },
    )
    model = Mock(return_value="工艺说明")
    monkeypatch.setattr(llm, "llm_chat", model)
    assert Agent().run("知识库烫金", channel_policy=policy.POLICY) == "工艺说明"
    prompt = model.call_args.args[0]
    assert "烫金工艺" in prompt and "private" not in prompt and "100" not in prompt
    model.return_value = "利润 100"
    assert Agent().run("常规问题", channel_policy=policy.POLICY) == policy.DENIED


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
        for kind in ("markdown", "text"):
            await pusher.push(client, "A", "test", kind)
            assert sent[-1]["cmd"] == "aibot_send_msg"
            assert sent[-1]["body"] == {
                "chatid": "A",
                "msgtype": kind,
                kind: {"content": "test"},
            }
        with pytest.raises(PermissionError):
            await pusher.push(client, "B", "test", "text")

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
    send.assert_called_once()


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
