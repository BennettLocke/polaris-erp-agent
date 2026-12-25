import asyncio
import hashlib
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import AsyncMock, Mock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from src.channels import http_api as api
from src.channels.wecom import bot, ws_client
from src.core import llm, session, wecom_readonly
from src.core.agent import Agent
from src.core.channel_policy import DENIED
from src.engine.native_db import NativeDBClient
from src.skills.inventory import InventoryWorkflow

PATH = "/api/channel/inbound"
TOKEN = {"X-SJ-Agent-Token": "fixture"}
BODY = dict(
    channel="wecom_desktop",
    policy="external_admin",
    chat_id="g",
    sender_id="u",
    sender_name="普通昵称",
    content="查一下喜悦库存",
)


@pytest.fixture
def db(monkeypatch, tmp_path):
    monkeypatch.setattr(session, "HISTORY_DIR", tmp_path)
    client = NativeDBClient()
    client.query = Mock()
    client.query.return_value = [
        dict(
            title="喜悦",
            color="红",
            sku_no="A1",
            warehouse="店",
            available_qty=12,
            unit="套",
            cost=987,
            profit=654,
            purchase_price=321,
            bottom_price=123,
        )
    ]
    monkeypatch.setattr(wecom_readonly, "get_native_db_client", lambda: client)
    monkeypatch.setattr(llm, "llm_chat", Mock(side_effect=AssertionError))

    def default_tool_llm(messages, tools=None):
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content=messages[-1].content)
        user_text = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        if any(w in user_text for w in ("开单", "成本", "利润", "修改库存", "进价", "毛利", "扣")):
            return AIMessage(content=DENIED)
        if "喜悦" in user_text or "某某盒" in user_text:
            return AIMessage(
                content="",
                tool_calls=[{"id": "c_inv", "name": "query_inventory", "args": {"query": user_text}}],
            )
        if "库存" in user_text:
            return AIMessage(
                content="",
                tool_calls=[{"id": "c_inv_empty", "name": "query_inventory", "args": {"query": user_text}}],
            )
        return AIMessage(content="您好，我是北极星智能助手。")

    monkeypatch.setattr(llm, "llm_chat_with_tools", default_tool_llm)
    monkeypatch.setattr(api, "_agent", Agent())
    monkeypatch.setenv("SJAGENT_AGENT_READ_TOKEN", "fixture")
    return client


def post(headers=TOKEN, **changes):
    return api.app.test_client().post(PATH, headers=headers, json={**BODY, **changes})


def test_auth_and_validation(db, monkeypatch):
    assert post({}).status_code == post({"X-SJ-Agent-Token": "wrong"}).status_code == 401
    assert post({"Authorization": "Bearer fixture"}).status_code == 200
    assert api.app.test_client().post(PATH + "/extra", headers=TOKEN).status_code == 401
    for changes in [
        dict(policy="admin"),
        dict(policy="wecom_readonly"),
        dict(policy=[]),
        dict(sender_id=" "),
        dict(content="x" * 2001),
        dict(channel="../"),
        dict(channel="qianniu_desktop"),
    ]:
        assert post(**changes).status_code == 400
    monkeypatch.delenv("SJAGENT_AGENT_READ_TOKEN")
    assert post().status_code == 401
    assert db.query.call_count == 1


@pytest.mark.parametrize("policy", ["external_admin", "internal_readonly"])
def test_readonly(policy, db):
    result = post(policy=policy).json
    assert result["ok"] and result["policy"] == policy and result["elapsed_ms"] >= 0
    assert not result["denied"] and result["reason"] == ""
    assert "12套" in result["reply"]
    assert not any(secret in result["reply"] for secret in ("987", "654", "321", "123"))
    assert "%喜悦%" in db.query.call_args.args[1]
    for question in ["开单", "查询成本", "利润", "修改库存", "喜悦半斤进价", "岩味半斤毛利", "扣喜悦半斤库存"]:
        denied_resp = post(policy=policy, content=question).json
        assert denied_resp["denied"] and denied_resp["reason"] == "policy_denied"
    assert db.query.call_count == 1


@pytest.mark.parametrize(
    "policy,channel",
    [("external_customer", "wecom_desktop"), ("qianniu_cs", "qianniu_desktop")],
)
def test_customer_zero_erp_tools(policy, channel, db, monkeypatch):
    from src.knowledge.loader import KnowledgeLoader

    monkeypatch.setattr(
        KnowledgeLoader,
        "load",
        lambda self: {
            "customer/public.md": {"content": "公开说明：支持烫金与UV工艺"},
            "wecom/internal.md": {"content": "内群资料：仓库调拨流程"},
        },
    )
    exposed_tool_names = []
    kb_outputs = []

    def fake_customer_llm(messages, tools=None):
        if tools is not None:
            exposed_tool_names.append([t["function"]["name"] for t in tools])
        if isinstance(messages[-1], ToolMessage):
            if messages[-1].name == "search_knowledge":
                kb_outputs.append(messages[-1].content)
                return AIMessage(content="公开工艺：支持烫金与UV工艺。")
            return AIMessage(content=DENIED)
        last_user = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        if "烫金" in last_user:
            return AIMessage(
                content="",
                tool_calls=[{"id": "c_kb", "name": "search_knowledge", "args": {"query": "烫金工艺"}}],
            )
        # Simulate hallucinated attempt to call internal ERP tool under customer policy!
        return AIMessage(
            content="",
            tool_calls=[{"id": "c_erp", "name": "query_inventory", "args": {"query": last_user}}],
        )

    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_customer_llm)

    for text in ["查喜悦库存", "半斤喜悦红", "主仓岩味", "SJ1097库存", "查订单", "查销售单", "查工单", "工作流", "管理员配置"]:
        data = post(policy=policy, channel=channel, content=text, sender_name="管理员").json
        assert data["denied"] and data["reason"] == "policy_denied"

    # Layer-1 check: customer channels physically expose ONLY search_knowledge, zero ERP tools.
    assert exposed_tool_names and all(names == ["search_knowledge"] for names in exposed_tool_names)
    db.query.assert_not_called()

    kb_resp = post(policy=policy, channel=channel, content="烫金工艺").json
    assert kb_resp["ok"] and not kb_resp["denied"]
    assert "公开工艺" in kb_resp["reply"]
    assert kb_outputs and "公开说明" in kb_outputs[0] and "内群资料" not in kb_outputs[0]
    db.query.assert_not_called()


def test_concurrent(db, monkeypatch):
    barrier = threading.Barrier(4)

    def fake_llm(messages, tools=None):
        barrier.wait(5)
        return AIMessage(content=session.get_current_session_id())

    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_llm)

    def run(pair):
        chat, user = pair
        session.set_current_session_id("outer")
        response = post(chat_id=chat, sender_id=user, content="你好").json
        expected = "_".join(hashlib.sha256(x.encode()).hexdigest()[:12] for x in pair)
        assert response["reply"] == "ch_wecom_desktop_" + expected
        assert session.get_current_session_id() == "outer"

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(run, [("a", "一"), ("b", "一"), ("a", "二"), ("b", "二")]))


@pytest.mark.parametrize(
    "question,key",
    [("查一下喜悦库存", "喜悦"), ("查某某盒库存", "某某盒"), ("还有多少库存", None)],
)
def test_stock_stream(db, monkeypatch, question, key):
    monkeypatch.setattr(bot, "groups", lambda *args: {"authorized": True})
    monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 5)
    logger = Mock()
    monkeypatch.setattr(ws_client, "log", logger)
    skill = Mock(wraps=InventoryWorkflow.execute_readonly)
    monkeypatch.setattr(InventoryWorkflow, "execute_readonly", skill)
    client = ws_client.Client("robot", "private")
    client.ready = True
    sent = []

    async def scenario():
        queue = asyncio.Queue()

        class WS:
            async def send(self, raw):
                frame = json.loads(raw)
                sent.append(frame)
                await queue.put(json.dumps({"headers": frame["headers"], "errcode": 0}))

            async def __aiter__(self):
                while True:
                    yield await queue.get()

        client.ws = WS()
        receiver = asyncio.create_task(client.receive(None))
        try:
            await bot.Bot(client, api._agent).on_frame({
                "cmd": "aibot_msg_callback",
                "headers": {"req_id": "request"},
                "body": {
                    "from": {"userid": "someone"},
                    "chattype": "group",
                    "chatid": "group1",
                    "msgtype": "text",
                    "msgid": "1",
                    "text": {"content": "@北极星 " + question},
                },
            })
        finally:
            receiver.cancel()
            await asyncio.gather(receiver, return_exceptions=True)

    asyncio.run(scenario())
    skill.assert_called_once()
    (frame,) = sent
    assert frame["cmd"] == "aibot_respond_msg" and frame["headers"]["req_id"] == "request"
    stream = frame["body"]["stream"]
    assert stream["id"] and stream["finish"] is True
    if key:
        assert f"%{key}%" in db.query.call_args.args[1]
        assert "12套" in stream["content"] and "654" not in stream["content"]
    else:
        assert "商品名" in stream["content"]
        db.query.assert_not_called()
    info = logger.info.call_args.args[0]
    assert "errcode=0" in info and f"chars={len(stream['content'])}" in info
    assert "喜悦" not in info


@pytest.mark.parametrize(
    "ack,expected",
    [({}, "missing"), (None, "missing"), ({"errcode": 40001, "errmsg": "private"}, "40001")],
)
def test_rejected_ack(monkeypatch, ack, expected):
    logger = Mock()
    monkeypatch.setattr(ws_client, "log", logger)
    client = ws_client.Client("robot", "private")
    client.ready = True

    async def send(raw):
        client.pending["request"].set_result(ack)

    client.ws = Mock(send=send)
    with pytest.raises(ConnectionError):
        asyncio.run(
            client.command(
                "aibot_respond_msg",
                {"stream": {"id": "abc", "finish": True, "content": "private"}},
                "request",
            )
        )
    message = logger.warning.call_args.args[0]
    assert f"errcode={expected}" in message and "chars=7" in message and "private" not in message
    assert not client.pending


def test_slow_agent_keeps_stream_and_checks_authorization(db, monkeypatch):
    release = threading.Event()
    db.query.side_effect = lambda *args: [] if release.wait(3) else pytest.fail("no placeholder")
    monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 0)
    monkeypatch.setattr(bot, "groups", lambda *args: {"authorized": True})

    async def send(cmd, body, req):
        release.set()

    client = Mock(bot_id="robot", command=AsyncMock(side_effect=send))
    adapter = bot.Bot(client, api._agent)
    asyncio.run(
        adapter.on_frame({
            "cmd": "aibot_msg_callback",
            "headers": {"req_id": "r"},
            "body": {
                "from": {"userid": "someone"},
                "chattype": "group",
                "chatid": "group1",
                "msgtype": "text",
                "msgid": "1",
                "text": {"content": "@北极星 查喜悦库存"},
            },
        })
    )
    first, last = [call.args[1]["stream"] for call in client.command.await_args_list]
    assert first["id"] == last["id"] and not first["finish"] and last["finish"]
    assert "未找到匹配" in last["content"]


def test_session_serialization(db, monkeypatch):
    entered = threading.Event()
    release = threading.Event()
    second_attempt = threading.Event()
    real_lock = api.session_operation_lock

    def lock(sid):
        if entered.is_set():
            second_attempt.set()
        return real_lock(sid)

    def fake_llm(messages, tools=None):
        question = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        if question == "first":
            entered.set()
            assert release.wait(5)
        else:
            assert release.is_set()
        return AIMessage(content=question)

    monkeypatch.setattr(api, "session_operation_lock", lock)
    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_llm)
    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(post, content="first")
        assert entered.wait(5)
        second = pool.submit(post, content="second")
        assert second_attempt.wait(5)
        release.set()
        assert first.result().json["reply"] == "first"
        assert second.result().json["reply"] == "second"
