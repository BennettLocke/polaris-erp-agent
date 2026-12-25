import asyncio
import hashlib
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import AsyncMock, Mock

import pytest

from src.channels import http_api as api
from src.channels.wecom import bot, ws_client
from src.core import session, wecom_readonly
from src.core.agent import Agent
from src.skills.inventory import InventoryWorkflow
from src.engine.native_db import NativeDBClient

PATH = "/api/channel/inbound"
TOKEN = {"X-SJ-Agent-Token": "fixture"}
BODY = dict(channel="wecom_desktop", policy="external_admin", chat_id="g",
            sender_id="u", sender_name="普通昵称", content="查一下喜悦库存")


@pytest.fixture
def db(monkeypatch):
    db = NativeDBClient()
    db.query = Mock()
    db.query.return_value = [dict(title="喜悦", color="红", sku_no="A1", warehouse="店",
                                  available_qty=12, unit="套", cost=987, profit=654)]
    monkeypatch.setattr(wecom_readonly, "get_native_db_client", lambda: db)
    monkeypatch.setattr("src.core.llm.llm_chat", Mock(side_effect=AssertionError))
    monkeypatch.setattr(api, "_agent", Agent())
    monkeypatch.setenv("SJAGENT_AGENT_READ_TOKEN", "fixture")
    return db


def post(headers=TOKEN, **changes):
    return api.app.test_client().post(PATH, headers=headers, json={**BODY, **changes})


def test_auth_and_validation(db, monkeypatch):
    assert post({}).status_code == post({"X-SJ-Agent-Token": "wrong"}).status_code == 401
    assert post({"Authorization": "Bearer fixture"}).status_code == 200
    assert api.app.test_client().post(PATH + "/extra", headers=TOKEN).status_code == 401
    for changes in [dict(policy="admin"), dict(policy="wecom_readonly"), dict(policy=[]),
                    dict(sender_id=" "), dict(content="x"*2001), dict(channel="../"),
                    dict(channel="qianniu_desktop")]:
        assert post(**changes).status_code == 400
    monkeypatch.delenv("SJAGENT_AGENT_READ_TOKEN")
    assert post().status_code == 401
    assert db.query.call_count == 1


@pytest.mark.parametrize("policy", ["external_admin", "internal_readonly"])
def test_readonly(policy, db):
    result = post(policy=policy).json
    assert result["ok"] and result["policy"] == policy and result["elapsed_ms"] >= 0
    assert not result["denied"] and result["reason"] == ""
    assert "12套" in result["reply"] and "987" not in result["reply"]
    assert "%喜悦%" in db.query.call_args.args[1]
    for question in ["开单", "查询成本", "利润", "修改库存", "喜悦半斤进价", "岩味半斤毛利", "扣喜悦半斤库存"]:
        assert post(policy=policy, content=question).json["denied"]
    assert db.query.call_count == 1


@pytest.mark.parametrize("policy,channel", [("external_customer", "wecom_desktop"),
                                            ("qianniu_cs", "qianniu_desktop")])
def test_customer(policy, channel, db, monkeypatch):
    from src.knowledge.loader import KnowledgeLoader

    model = Mock(return_value="公开工艺")
    monkeypatch.setattr("src.core.llm.llm_chat", model)
    monkeypatch.setattr(KnowledgeLoader, "load", lambda self: {
        "customer/public.md": {"content": "公开说明"},
        "wecom/internal.md": {"content": "内群资料"},
    })
    for text in ["查喜悦库存", "半斤喜悦红", "主仓岩味", "SJ1097库存", "查订单", "查销售单", "查工单", "工作流", "管理员配置"]:
        data = post(policy=policy, channel=channel, content=text, sender_name="管理员").json
        assert data["denied"] and data["reason"] == "policy_denied"
    model.assert_not_called()
    assert post(policy=policy, channel=channel, content="烫金工艺").json["reply"] == "公开工艺"
    prompt = model.call_args.args[0]
    assert "公开说明" in prompt and "内群资料" not in prompt
    db.query.assert_not_called()


def test_concurrent(db, monkeypatch):
    barrier = threading.Barrier(4)

    def answer(*args, **kwargs):
        barrier.wait(5)
        return session.get_current_session_id()

    monkeypatch.setattr(wecom_readonly, "answer", answer)

    def run(pair):
        chat, user = pair
        session.set_current_session_id("outer")
        response = post(chat_id=chat, sender_id=user, content="你好").json
        expected = "_".join(hashlib.sha256(x.encode()).hexdigest()[:12] for x in pair)
        assert response["reply"] == "ch_wecom_desktop_" + expected
        assert session.get_current_session_id() == "outer"

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(run, [("a", "一"), ("b", "一"), ("a", "二"), ("b", "二")]))


@pytest.mark.parametrize("question,key", [("查一下喜悦库存", "喜悦"), ("查某某盒库存", "某某盒"),
                                          ("还有多少库存", None)])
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
                "cmd": "aibot_msg_callback", "headers": {"req_id": "request"},
                "body": {"from": {"userid": "someone"}, "chattype": "group",
                         "chatid": "group1", "msgtype": "text", "msgid": "1",
                         "text": {"content": "@北极星 " + question}},
            })
        finally:
            receiver.cancel()
            await asyncio.gather(receiver, return_exceptions=True)

    asyncio.run(scenario())
    skill.assert_called_once()
    frame, = sent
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


@pytest.mark.parametrize("ack,expected", [({}, "missing"), (None, "missing"),
                                          ({"errcode": 40001, "errmsg": "private"}, "40001")])
def test_rejected_ack(monkeypatch, ack, expected):
    logger = Mock()
    monkeypatch.setattr(ws_client, "log", logger)
    client = ws_client.Client("robot", "private")
    client.ready = True

    async def send(raw):
        client.pending["request"].set_result(ack)

    client.ws = Mock(send=send)
    with pytest.raises(ConnectionError):
        asyncio.run(client.command("aibot_respond_msg", {
            "stream": {"id": "abc", "finish": True, "content": "private"}}, "request"))
    message = logger.warning.call_args.args[0]
    assert f"errcode={expected}" in message and "chars=7" in message and "private" not in message
    assert not client.pending


def test_slow_inventory_keeps_stream_and_checks_authorization(db, monkeypatch):
    release = threading.Event()
    db.query.side_effect = lambda *args: [] if release.wait(3) else pytest.fail("no placeholder")
    monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 0)
    monkeypatch.setattr(bot, "groups", lambda *args: {"authorized": True})

    async def send(cmd, body, req):
        release.set()

    client = Mock(bot_id="robot", command=AsyncMock(side_effect=send))
    adapter = bot.Bot(client, api._agent)
    asyncio.run(adapter.on_frame({
        "cmd": "aibot_msg_callback", "headers": {"req_id": "r"},
        "body": {"from": {"userid": "someone"}, "chattype": "group",
                 "chatid": "group1", "msgtype": "text", "msgid": "1",
                 "text": {"content": "@北极星 查喜悦库存"}},
    }))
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

    def answer(question, *args, **kwargs):
        if question == "first":
            entered.set()
            assert release.wait(5)
        else:
            assert release.is_set()
        return question

    monkeypatch.setattr(api, "session_operation_lock", lock)
    monkeypatch.setattr(wecom_readonly, "answer", answer)
    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(post, content="first")
        assert entered.wait(5)
        second = pool.submit(post, content="second")
        assert second_attempt.wait(5)
        release.set()
        assert first.result().json["reply"] == "first"
        assert second.result().json["reply"] == "second"


def test_followup_isolation(db, monkeypatch):
    from collections import OrderedDict
    from src.core import inventory_context

    monkeypatch.setattr(inventory_context, "_recent", OrderedDict())
    barrier = threading.Barrier(4)
    seen = {}

    def search(query, **kwargs):
        seen.setdefault(session.get_current_session_id(), []).append((query.name, query.color))
        return db.query.return_value

    monkeypatch.setattr(db, "search_available_inventory", search)

    def run(i):
        ids = dict(chat_id=str(i // 2), sender_id=str(i % 2))
        assert "12套" in post(**ids, content=f"款式{i}半斤红色库存").json["reply"]
        barrier.wait(5)
        assert "12套" in post(**ids, content="那黄色呢").json["reply"]
        assert "哪款商品" in post(**ids, policy="internal_readonly", content="那黄色呢").json["reply"]
        for policy in ("external_customer", "qianniu_cs"):
            assert post(**ids, policy=policy, content="那黄色呢").json["denied"]

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(run, range(4)))
    assert sorted(seen.values()) == [
        [(f"款式{i}", "红色"), (f"款式{i}", "黄色")] for i in range(4)
    ]
    token = session.set_current_session_id("ch_wecom_desktop_a_b")
    try:
        assert inventory_context.session_key("external_customer") is None
        assert inventory_context.session_key("qianniu_cs") is None
    finally:
        session.CURRENT_SESSION_ID.reset(token)


def test_wecom_concurrent_followup_isolation(db, monkeypatch):
    from collections import OrderedDict
    from src.core import inventory_context

    monkeypatch.setattr(inventory_context, "_recent", OrderedDict())
    monkeypatch.setattr(bot, "groups", lambda *args: {"authorized": True})
    barrier = threading.Barrier(2)
    seen = {}

    def search(query, **kwargs):
        seen.setdefault(session.get_current_session_id(), []).append((query.name, query.color))
        return db.query.return_value

    monkeypatch.setattr(db, "search_available_inventory", search)
    adapter = bot.Bot(Mock(bot_id="robot"), api._agent)

    def run(user):
        first = adapter.extract_message({
            "body": {"from": {"userid": user}, "chattype": "group", "chatid": "shared_group",
                     "msgtype": "text", "text": {"content": f"@北极星 款式{user}半斤红色库存"}},
        })
        second = adapter.extract_message({
            "body": {"from": {"userid": user}, "chattype": "group", "chatid": "shared_group",
                     "msgtype": "text", "text": {"content": "@北极星 那黄色呢"}},
        })
        assert "12套" in adapter.handle_message(first)
        barrier.wait(5)
        assert "12套" in adapter.handle_message(second)

    with ThreadPoolExecutor(2) as pool:
        list(pool.map(run, ["alice", "bob"]))
    assert sorted(seen.values()) == [
        [("款式alice", "红色"), ("款式alice", "黄色")],
        [("款式bob", "红色"), ("款式bob", "黄色")],
    ]


def test_followup_chat(db, monkeypatch):
    model = Mock(return_value="是个好天气")
    monkeypatch.setattr("src.core.llm.llm_chat", model)
    post(content="喜悦半斤红色库存")
    assert "你好" in post(content="你好").json["reply"]
    for chat in ("今天天气不错", "红色预警怎么处理", "我喜欢黄色"):
        assert post(content=chat).json["reply"] == "是个好天气"
    assert model.call_count == 3
    assert db.query.call_count == 1
