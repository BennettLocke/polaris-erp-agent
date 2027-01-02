"""WeCom internal direct messages over the authenticated callback channel."""

import asyncio
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import AsyncMock, Mock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from src.channels.wecom import bot, pusher, ws_client
from src.core import channel_policy, llm, session, wecom_readonly
from src.core.agent import Agent


def frame(mid="1", user="boss", text="查库存", **fields):
    return {
        "cmd": "aibot_msg_callback",
        "headers": {"req_id": f"req-{mid}"},
        "body": {
            "msgid": mid,
            "aibotid": "robot",
            "chattype": "single",
            "from": {"userid": user},
            "msgtype": "text",
            "text": {"content": text},
            **fields,
        },
    }


@pytest.fixture
def adapter(monkeypatch, tmp_path):
    monkeypatch.delenv("WECOM_ALLOW_INTERNAL_DM", raising=False)
    monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", " boss, staff ")
    monkeypatch.setenv("SJWIKI_DIR", str(tmp_path))
    monkeypatch.setattr(session, "HISTORY_DIR", tmp_path / "sessions")
    monkeypatch.setattr(bot, "groups", Mock(side_effect=AssertionError))
    monkeypatch.setattr(llm, "llm_chat_with_tools", Mock(side_effect=AssertionError))
    return bot.Bot(Mock(bot_id="robot", command=AsyncMock()), Agent())


@pytest.fixture
def all_members(adapter, monkeypatch):
    monkeypatch.setenv("WECOM_ALLOW_INTERNAL_DM", "1")
    monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", "")
    return adapter


@pytest.mark.usefixtures("all_members")
def test_ws_price_then_wiki(adapter, monkeypatch, tmp_path):
    (tmp_path / "index.md").write_text("验收规则见 check.md")
    (tmp_path / "check.md").write_text("先检查封口。")
    db = Mock()
    db.query.return_value = [
        {
            "title": "喜悦",
            "sku_no": "XY",
            "retail_price": 12,
            "unit_name": "套",
            "cost": 99,
        }
    ]
    monkeypatch.setattr(wecom_readonly, "get_native_db_client", lambda: db)

    def model(messages, tools):
        last = messages[-1]
        if isinstance(last, HumanMessage):
            if last.content == "喜悦多少钱":
                tool, args = "query_product_price", {"query": "喜悦"}
            else:
                assert any(
                    isinstance(m, ToolMessage) and "12.00 元/套" in m.content
                    for m in messages
                )
                tool, args = "read_wiki_index", {}
        elif last.name == "read_wiki_index":
            assert "check.md" in last.content
            tool, args = "read_wiki_doc", {"path": "check.md"}
        else:
            return AIMessage(content=last.content)
        return AIMessage(
            content="", tool_calls=[{"id": tool, "name": tool, "args": args}]
        )

    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    client = adapter.client = ws_client.Client("robot", "fixture")
    client.ready = True
    sent = []

    async def scenario():
        inbound, outbound = asyncio.Queue(), asyncio.Queue()

        class WS:
            async def send(self, raw):
                reply = json.loads(raw)
                await inbound.put(
                    json.dumps({"headers": reply["headers"], "errcode": 0})
                )
                await outbound.put(reply)

            async def __aiter__(self):
                while True:
                    yield await inbound.get()

        client.ws = WS()
        receiver = asyncio.create_task(client.receive(adapter.on_frame))
        try:
            for mid, text in [("1", "喜悦多少钱"), ("2", "它怎么验收")]:
                item = frame(
                    mid,
                    user="new_member",
                    text=text,
                    is_at=False,
                    create_time=123,
                    response_url="private-url",
                    quote={"msgtype": "text", "text": {"content": "ignored"}},
                    chatid="",
                )
                item["body"]["from"].update(name="显示名", user_type="internal")
                await inbound.put(json.dumps(item))
                reply = await asyncio.wait_for(outbound.get(), 3)
                assert reply["cmd"] == "aibot_respond_msg"
                assert reply["headers"] == {"req_id": f"req-{mid}"}
                assert reply["body"]["msgtype"] == "stream"
                assert reply["body"]["stream"]["finish"]
                sent.append(reply["body"]["stream"]["content"])
                await asyncio.gather(*client.tasks)
            assert not client.pending
        finally:
            receiver.cancel()
            await asyncio.gather(receiver, return_exceptions=True)

    monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 5)
    asyncio.run(scenario())
    assert "12.00 元/套" in sent[0] and "99" not in sent[0]
    assert "检查封口" in sent[1]
    bot.groups.assert_not_called()


def test_rejected_before_agent_or_reply(adapter, monkeypatch):
    adapter.agent = Mock()
    monkeypatch.setenv("WECOM_ALLOWED_CHAT_IDS", "guest")
    monkeypatch.setenv("WECOM_AUTO_LOCK_FIRST_GROUP", "1")
    event = frame()
    event["cmd"] = "aibot_event_callback"
    cases = [
        event,
        frame(user="guest"),
        frame(user="Boss"),
        frame(user="robot"),
        frame(user=""),
        frame(user=None),
        frame(user=["boss"]),
        frame(is_self=True),
        frame(aibotid="other"),
        frame(aibotid=None),
        frame(chattype="other"),
        frame(chatid="group1"),
        frame(chat_type="external"),
        frame(is_external=True),
        frame(external_userid="guest"),
        frame(user="guest", msgtype="image"),
        frame(**{"from": None}),
        frame(msgid=""),
    ]
    for flag in (
        {"is_external": True},
        {"external_userid": "guest"},
        {"is_bot": True},
        {"corpid": "foreign"},
        {"user_type": "external"},
    ):
        cases.append(frame(**{"from": {"userid": "boss", **flag}}))

    async def scenario():
        for item in cases:
            await adapter.on_frame(item)
        for config in ("", "*", "boss,*", "boss staff"):
            monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", config)
            await adapter.on_frame(frame(config or "blank"))

    asyncio.run(scenario())
    assert not adapter.seen and not adapter.agent.mock_calls
    bot.groups.assert_not_called()
    adapter.client.command.assert_not_awaited()


@pytest.mark.parametrize(
    "fields",
    [
        *[
            {"msgtype": kind}
            for kind in ("image", "voice", "file", "video", "mixed", "emotion")
        ],
        {"text": {"content": "  "}},
        {"text": None},
        {"text": {}},
        {"text": {"content": 3}},
        {"text": {"content": "字" * 2001}},
    ],
)
@pytest.mark.usefixtures("all_members")
def test_unsupported_once_no_agent(adapter, fields):
    adapter.agent = Mock()

    async def scenario():
        for _ in range(2):
            await adapter.on_frame(frame(**fields))

    asyncio.run(scenario())
    assert not adapter.agent.mock_calls
    adapter.client.command.assert_awaited_once()
    cmd, body, req = adapter.client.command.await_args.args
    assert cmd == "aibot_respond_msg" and req == "req-1"
    assert body["stream"]["finish"] and "文字" in body["stream"]["content"]


@pytest.mark.usefixtures("all_members")
def test_isolation_dedup_and_group_push(adapter, monkeypatch):
    def model(messages, tools):
        return AIMessage(
            content="/".join(m.content for m in messages if isinstance(m, HumanMessage))
        )

    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    monkeypatch.setattr(bot, "groups", lambda op, chat: {"authorized": chat == "team"})
    monkeypatch.setattr(pusher, "groups", bot.groups)
    group = frame(text="@北极星 群聊", chattype="group", chatid="team")

    async def scenario():
        await adapter.on_frame(frame(text="@同事 私聊"))
        await adapter.on_frame(frame(text="重复"))
        await adapter.on_frame(frame(user="staff", text="员工"))
        await adapter.on_frame(frame("2", chattype="group", chatid="team", is_at=False))
        await adapter.on_frame(group)
        await adapter.on_frame(frame("2", text="追问"))
        await adapter.on_frame(
            frame("3", text="@北极星 后续", chattype="group", chatid="team")
        )
        with pytest.raises(PermissionError):
            await pusher.push(adapter.client, "boss", "日报", "markdown")
        await pusher.push(adapter.client, "team", "日报", "markdown")

    asyncio.run(scenario())
    *answers, push = adapter.client.command.await_args_list
    assert [call.args[1]["stream"]["content"] for call in answers] == [
        "@同事 私聊",
        "员工",
        "群聊",
        "@同事 私聊/追问",
        "群聊/后续",
    ]
    assert push.args[0] == "aibot_send_msg" and push.args[1]["chatid"] == "team"


@pytest.mark.usefixtures("all_members")
def test_denied_tools_and_sensitive_output(adapter, monkeypatch):
    calls = [
        {"id": name, "name": name, "args": {}}
        for name in ("sales_delete", "send_group")
    ]
    model = Mock(
        side_effect=[
            AIMessage(content="", tool_calls=calls),
            AIMessage(content="已发送"),
            AIMessage(content="成本 99"),
        ]
    )
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    asyncio.run(adapter.on_frame(frame()))
    asyncio.run(adapter.on_frame(frame("2")))
    assert model.call_count == 3
    assert [
        c.args[1]["stream"]["content"] for c in adapter.client.command.await_args_list
    ] == [
        channel_policy.DENIED,
        channel_policy.DENIED,
    ]


def test_timeout_and_revocation(adapter, monkeypatch):
    release = threading.Event()

    def slow(*args, **kwargs):
        release.wait(2)
        return AIMessage(content="内部结果")

    monkeypatch.setattr(llm, "llm_chat_with_tools", slow)
    monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 0)
    monkeypatch.setattr(bot, "AGENT_QUERY_TIMEOUT_SECONDS", 0.05)

    async def scenario():
        try:
            await adapter.on_frame(frame())
        finally:
            release.set()

    asyncio.run(scenario())
    first, last = [c.args[1]["stream"] for c in adapter.client.command.await_args_list]
    assert not first["finish"] and last["finish"] and first["id"] == last["id"]
    assert "稍后再试" in last["content"]

    def revoke(*args, **kwargs):
        monkeypatch.delenv("WECOM_ALLOWED_USER_IDS")
        return AIMessage(content="内部结果")

    monkeypatch.setattr(llm, "llm_chat_with_tools", revoke)
    monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 5)
    adapter.client.command.reset_mock()
    asyncio.run(adapter.on_frame(frame("2")))
    adapter.client.command.assert_not_awaited()


@pytest.mark.usefixtures("all_members")
def test_busy_member_does_not_starve_other_sessions(adapter, monkeypatch):
    release = threading.Event()

    async def scenario():
        loop = asyncio.get_running_loop()
        loop.set_default_executor(ThreadPoolExecutor(max_workers=2))
        started = asyncio.Event()

        def model(messages, tools):
            if messages[-1].content == "first":
                loop.call_soon_threadsafe(started.set)
                release.wait(3)
            return AIMessage(content=messages[-1].content)

        monkeypatch.setattr(llm, "llm_chat_with_tools", model)
        monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 5)
        first = asyncio.create_task(adapter.on_frame(frame(text="first")))
        await asyncio.wait_for(started.wait(), 2)
        second = asyncio.create_task(adapter.on_frame(frame("2", text="second")))
        try:
            await asyncio.wait_for(adapter.on_frame(frame("3", "staff", "third")), 1)
            adapter.client.command.assert_awaited_once()
            assert adapter.client.command.await_args.args[2] == "req-3"
        finally:
            release.set()
            await asyncio.gather(first, second)

    asyncio.run(scenario())
    assert not adapter.direct_locks


@pytest.mark.parametrize("switch", [None, "0", "true", " 1", "2"])
def test_closed_by_default(adapter, monkeypatch, switch):
    monkeypatch.delenv("WECOM_ALLOWED_USER_IDS")
    if switch is not None:
        monkeypatch.setenv("WECOM_ALLOW_INTERNAL_DM", switch)
    adapter.logger = Mock()
    for _ in range(3):
        asyncio.run(adapter.on_frame(frame(text="secret-message")))
    adapter.logger.info.assert_called_once_with(
        "WeCom single blocked reason=disabled keys="
    )
    adapter.client.command.assert_not_awaited()
    assert not adapter.seen


@pytest.mark.parametrize("members", ["boss,*", "boss,", ",", " ", "boss, bad id"])
def test_invalid_list_never_falls_back(all_members, monkeypatch, members):
    monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", members)
    all_members.logger = Mock()
    asyncio.run(all_members.on_frame(frame()))
    assert "reason=invalid_allowlist" in all_members.logger.info.call_args.args[0]
    assert not all_members.seen
    all_members.client.command.assert_not_awaited()


def test_list_precedence_and_revocation(all_members, monkeypatch):
    adapter = all_members
    adapter.logger = Mock()
    monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", " boss, staff ")
    asyncio.run(adapter.on_frame(frame(user="other")))
    assert "reason=not_in_allowlist" in adapter.logger.info.call_args.args[0]
    msg = adapter.extract_message(frame())
    assert msg
    monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", "staff")
    adapter.agent = Mock()
    adapter.handle_message(msg)
    adapter.agent.run_channel.assert_not_called()

    def revoke(*args, **kwargs):
        monkeypatch.setenv("WECOM_ALLOW_INTERNAL_DM", "0")
        return Mock(reply="secret", denied=False, tools_called=[])

    monkeypatch.delenv("WECOM_ALLOWED_USER_IDS")
    adapter.agent.run_channel.side_effect = revoke
    asyncio.run(adapter.on_frame(frame()))
    adapter.agent.run_channel.assert_called_once()
    adapter.client.command.assert_not_awaited()


@pytest.mark.parametrize("location", ["body", "from"])
@pytest.mark.parametrize(
    "flag",
    [
        {"external_userid": "private"},
        {"external_user_id": "private"},
        {"is_external": True},
        {"chat_type": "external"},
        {"user_type": "external"},
        {"user_type": 2},
        {"corpid": "private"},
        {"is_self": True},
        {"is_bot": True},
    ],
)
def test_identity_flags(all_members, location, flag):
    item = frame(
        user="private-member", text="private-message", response_url="private-url"
    )
    target = item["body"] if location == "body" else item["body"]["from"]
    target.update(flag)
    all_members.logger = Mock()
    asyncio.run(all_members.on_frame(item))
    log = all_members.logger.info.call_args.args[0]
    assert "private" not in log and next(iter(flag)) in log
    assert "reason=self" in log or "reason=external" in log
    assert not all_members.seen
    all_members.client.command.assert_not_awaited()


def test_unknown_sender_and_bad_envelope(all_members):
    all_members.logger = Mock()
    item = frame()
    item["body"]["from"].update(unknown="secret", **{"bad\nkey": "secret"})
    asyncio.run(all_members.on_frame(item))
    all_members.logger.info.assert_called_once_with(
        "WeCom single blocked reason=unknown_sender keys=unknown"
    )
    for item in (
        frame(user="robot"),
        frame(user="bad id"),
        frame(aibotid="other"),
        frame(chatid="other"),
        frame(chattype="other"),
        frame(**{"from": None}),
    ):
        asyncio.run(all_members.on_frame(item))
    assert "reason=invalid_envelope" in all_members.logger.info.call_args.args[0]
    assert not all_members.seen
    all_members.client.command.assert_not_awaited()


def test_direct_queue_handoff_and_cancel(all_members, monkeypatch):
    async def scenario():
        gate = asyncio.Event()
        active = set()
        order = {}

        async def run(handler, msg):
            key = msg.user_id
            assert key not in active
            active.add(key)
            order.setdefault(key, []).append(msg.content)
            await gate.wait()
            await asyncio.sleep(0)
            active.remove(key)

        monkeypatch.setattr(asyncio, "to_thread", run)

        def submit(i, j):
            msg = all_members.extract_message(frame(user=str(j), text=str(i)))
            return asyncio.create_task(all_members._query(msg))

        tasks = [submit(i, j) for i in range(20) for j in range(10)]
        await asyncio.sleep(0)
        assert len(active) == len(all_members.direct_locks) == 10
        tasks[10].cancel()
        with pytest.raises(asyncio.CancelledError):
            await tasks.pop(10)
        gate.set()
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        tasks.extend(submit(20, j) for j in range(10))
        await asyncio.gather(*tasks)
        for key, values in order.items():
            assert values == [str(i) for i in range(21) if (key, i) != ("0", 1)]
        assert not all_members.direct_locks

    asyncio.run(scenario())
