import asyncio
from unittest.mock import AsyncMock, Mock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from src.channels.wecom import bot
from src.core import agent_console, channel_policy, llm, session, wecom_readonly
from src.core import wecom_voice as voice
from src.core.agent import Agent
from src.core.tools.wecom_gateway import Gateway


def frame(transcript, mid="1", **fields):
    return {
        "cmd": "aibot_msg_callback",
        "headers": {"req_id": mid},
        "body": {
            "msgid": mid,
            "msgtype": "voice",
            "voice": {"content": transcript},
            "chattype": "single",
            "aibotid": "robot",
            "from": {"userid": "boss"},
            **fields,
        },
    }


@pytest.fixture
def adapter(monkeypatch, tmp_path):
    monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", "boss")
    monkeypatch.setenv("WECOM_TODO_ADMIN_USERID", "boss")
    monkeypatch.setattr(session, "HISTORY_DIR", tmp_path / "sessions")
    monkeypatch.setattr(agent_console, "audit_db_path", lambda: tmp_path / "audit.db")
    monkeypatch.setattr(voice, "_expires", 0)
    monkeypatch.setattr(voice, "_snapshot", None)
    monkeypatch.setattr(voice, "_contacts", {})
    monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 0)
    monkeypatch.setattr(bot, "groups", Mock(return_value={"authorized": True}))
    monkeypatch.setattr(llm, "llm_chat_with_tools", Mock(return_value=AIMessage(content="**已查**")))
    db = Mock()
    db.query.side_effect = [
        [{"series": "喜悦", "title": "喜悦礼盒"}],
        [{"kind": "customer", "name": "华兴"}, {"kind": "supplier", "name": "华南"}],
    ]
    monkeypatch.setattr(wecom_readonly, "get_native_db_client", lambda: db)
    return bot.Bot(Mock(bot_id="robot", command=AsyncMock()), Agent())


@pytest.mark.parametrize("mode", ["single", "quote", "group"])
def test_stream_and_history(adapter, mode):
    text = "查一下洗月礼盒还有多少"
    msg = frame(text)
    group = mode == "group"
    if mode != "single":
        msg["body"].update(
            msgtype="text",
            text={"content": "@机器人 帮我查" if group else "帮我查"},
            quote={"msgtype": "voice", "voice": {"content": text}},
        )
        del msg["body"]["voice"]
    if group:
        msg["body"].update(chattype="group", chatid="group1", is_at=True)
    asyncio.run(adapter.on_frame(msg))
    asyncio.run(adapter.on_frame(msg))
    first, last = [call.args[1]["stream"] for call in adapter.client.command.await_args_list]
    assert first["id"] == last["id"] and not first["finish"] and last["finish"]
    assert "🎙" not in first["content"]
    assert last["content"] == f"🎙️ 识别为：「{text}」\n\n**已查**"
    messages = llm.llm_chat_with_tools.call_args.args[0]
    assert "喜悦" in messages[0].content
    assert isinstance(messages[-1], HumanMessage) and messages[-1].content.endswith(text)
    if mode != "single":
        assert "帮我查" in messages[-1].content
    key = bot.session_key("boss", "group1" if group else None)
    (turn,) = session.SessionManager(key).get_channel_history(channel_policy.INTERNAL)
    marker = "voice" if mode == "single" else "quote.voice"
    assert turn["input_type"] == marker and text in turn["user"]
    audit = agent_console.thread_messages("wecom_group:group1" if group else "wecom_dm:boss")
    assert audit["items"][-1]["question"].startswith(f"[{marker}]")
    assert text in audit["items"][-1]["question"]


def test_rejections_and_text_isolation(adapter, monkeypatch):
    lookup = Mock(side_effect=AssertionError)
    monkeypatch.setattr(voice, "vocabulary", lookup)
    for i, fields in enumerate(({"is_external": True}, {"from": {"userid": "other"}}, {"aibotid": "other"})):
        asyncio.run(adapter.on_frame(frame("查库存", str(i), **fields)))
    adapter.client.command.assert_not_awaited()
    for i, (text, hint) in enumerate((("   ", bot.VOICE_HINT), ("字" * 2001, bot.TEXT_HINT))):
        asyncio.run(adapter.on_frame(frame(text, str(i))))
        assert adapter.client.command.await_args.args[1]["stream"]["content"] == hint
    llm.llm_chat_with_tools.assert_not_called()
    asyncio.run(adapter.on_frame(frame("", "text", msgtype="text", text={"content": "洗月"})))
    assert "语音转写" not in llm.llm_chat_with_tools.call_args.args[0][0].content
    assert adapter.client.command.await_args.args[1]["stream"]["content"] == "**已查**"
    lookup.assert_not_called()


def test_dynamic_ttl_and_sounds(adapter, monkeypatch):
    agent_console.set_thread_alias("wecom_dm:wo1", "小叶")
    voice.remember_contacts([{"name": "吴彬", "alias": "设计师:小彬"}])
    index, complete = voice.vocabulary()
    assert complete and voice.vocabulary()[0] is index
    assert wecom_readonly.get_native_db_client().query.call_count == 2
    for text, expected in [
        ("查一下洗月礼盒还有多少", "喜悦"),
        ("查炮带库存", "泡袋"),
        ("让小夜明天早点来", "小叶"),
        ("让小兵明天早点来", "小彬"),
        ("华星", "华兴"),
        ("华楠", "华南"),
    ]:
        assert expected in [name for _, _, name in voice.recall(text, index)]
    for a, b in [("zhang", "zan"), ("chen", "ceng"), ("shan", "san"), ("lin", "ning"), ("fu", "hu")]:
        assert voice.near(a) == voice.near(b)
    index = voice.build_index([("商品", name) for name in ("铭天", "邦我", "看衣下", "早典")])
    assert not voice.recall("明天帮我看一下，早点", index)


def test_ambiguous_write_is_terminal(adapter, monkeypatch):
    for i, alias in enumerate(("小叶", "小烨")):
        agent_console.set_thread_alias(f"wecom_dm:wo{i}", alias)
    gateway = Mock(side_effect=AssertionError)
    monkeypatch.setattr(Gateway, "call", gateway)
    llm.llm_chat_with_tools.return_value = AIMessage(
        content="",
        tool_calls=[
            {"id": str(i), "name": "wecom_todo_create", "args": {"title": "早点来", "names": [name]}}
            for i, name in enumerate(("小叶", "小夜"))
        ],
    )
    asyncio.run(adapter.on_frame(frame("让小夜明天早点来")))
    reply = adapter.client.command.await_args.args[1]["stream"]["content"]
    assert all(s in reply for s in ("小叶", "小烨", "确认", "尚未写入"))
    gateway.assert_not_called()


def test_miss_then_agent_retries(adapter, monkeypatch):
    inventory = Mock(side_effect=["未找到匹配的商品", "喜悦 12 套"])
    monkeypatch.setattr(wecom_readonly, "query_inventory", inventory)

    def model(messages, tools):
        if isinstance(messages[-1], ToolMessage):
            if "12 套" in messages[-1].content:
                return AIMessage(content=messages[-1].content)
            assert "音近候选" in messages[-1].content
            query = "喜悦"
        else:
            query = "洗月"
        return AIMessage(
            content="", tool_calls=[{"id": query, "name": "query_inventory", "args": {"query": query}}]
        )

    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    asyncio.run(adapter.on_frame(frame("洗月库存")))
    assert [call.kwargs["query"] for call in inventory.call_args_list] == ["洗月", "喜悦"]
    assert "喜悦 12 套" in adapter.client.command.await_args.args[1]["stream"]["content"]


def test_customer_retry_is_exact_and_projected(adapter):
    db = wecom_readonly.get_native_db_client()
    db.query.side_effect = [
        [],
        [{"kind": "customer", "name": "华兴"}],
        [],
        [{"number": "S123", "customer_name_snapshot": "华兴", "cost": 55, "customer_phone": "12345678900"}],
    ]
    with voice.voice_turn("查华星销售单", False, direct=True):
        miss = channel_policy.dispatch_tool(channel_policy.INTERNAL, "query_sales_orders", keyword="华星")
        assert "音近候选" in miss and "华兴" in miss
        result = channel_policy.dispatch_tool(channel_policy.INTERNAL, "query_sales_orders", keyword="华兴")
        sql, params = db.query.call_args.args
        assert "customer_name_snapshot=%s" in sql and params == ("华兴", 10)
        assert "S123" in result and "华兴" not in result and "12345678900" not in result
    assert voice.current.get() is None


def test_exact_assignment_preserves_date_and_permissions(adapter, monkeypatch):
    monkeypatch.setenv("WECOM_TODO_CREATE_USERIDS", "boss")
    monkeypatch.delenv("WECOM_TODO_ADMIN_USERID")
    gateway = Mock(
        side_effect=[
            {"users": [{"name": "小叶", "userid": "wo1"}]},
            {"items": [{"success": True, "todo_id": "1"}]},
        ]
    )
    monkeypatch.setattr(Gateway, "call", gateway)
    llm.llm_chat_with_tools.return_value = AIMessage(
        content="",
        tool_calls=[
            {
                "id": "1",
                "name": "wecom_todo_create",
                "args": {"names": ["小叶"], "title": "早点来", "deadline": "2001-02-03"},
            }
        ],
    )
    asyncio.run(adapter.on_frame(frame("让小叶明天早点来")))
    from src.core.tools import wecom_tools

    action, data = gateway.call_args.args
    assert action == "todo/create"
    assert data["items"][0]["deadline"] == wecom_tools.deadline("明天")
    assert data["items"][0]["follower_ids"] == ["wo1"]


def test_sensitive_echo_and_top_k():
    assert "12345678901" not in bot.echo("电话12345678901")
    choices = [("甲乙", "商品", str(i)) for i in range(15)]
    prompt = voice.Turn("甲乙", False, choices, True, True).prompt(False)
    assert prompt.count("甲乙") == 8
