"""Short-term context is isolated from business writes and console audit data."""

import json
import os
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor
from time import time
from unittest.mock import Mock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

from src.core import (
    agent_console,
    channel_agent,
    llm,
    session,
    skill_engine,
    tool_agent,
)
from src.core.agent import Agent
from src.core.channel_policy import INTERNAL, WEB_ADMIN
from src.core.config import get_config
from src.core.session import SessionManager, session_operation_lock


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setattr(session, "HISTORY_DIR", tmp_path)
    monkeypatch.setenv("POLARIS_CONSOLE_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(tool_agent, "record_example", Mock())
    monkeypatch.setattr(skill_engine, "match_learned", lambda _: None)
    monkeypatch.setattr(tool_agent, "match_learned", lambda _: None)


def users(messages):
    return [m.content for m in messages if isinstance(m, HumanMessage)]


def audit_snapshot():
    with sqlite3.connect(agent_console.audit_db_path()) as db:
        return db.execute("SELECT * FROM agent_audit_log ORDER BY id").fetchall()


def test_defaults_and_template(monkeypatch):
    config = get_config()
    for _ in range(2):
        assert config.max_history_turns == 20
        assert config.idle_reset_hours == 12
        assert config.session_retention_days == 30
        monkeypatch.setitem(config._data, "history", {})


@pytest.mark.parametrize("limit", [20, 3, 23])
def test_both_windows_reach_model_and_disk(monkeypatch, limit):
    monkeypatch.setitem(get_config()._data["history"], "max_turns", limit)
    s = SessionManager()
    for i in range(limit + 1):
        s.save_turn(str(i), "答")
        s.save_channel_turn(INTERNAL, str(i), "答")
    s = SessionManager()
    expected = [str(i) for i in range(1, limit + 1)]
    assert len(s.data["history"]) == 2 * limit
    assert len(s.data["meta"]["channel_history"][INTERNAL]) == limit
    assert [t["user"] for t in s.get_channel_history(INTERNAL)] == expected
    assert [t["content"] for t in s.get_history()[::2]] == expected
    current = "随便聊聊吧"
    model = Mock()
    model.invoke.side_effect = [AIMessage(content='{"intent":"chat"}'), AIMessage(content="回答")]
    monkeypatch.setattr(llm, "get_llm", lambda: model)
    agent = Agent()
    assert agent.run(current) == "回答"
    assert [users(call.args[0]) for call in model.invoke.call_args_list] == [expected + [current]] * 2
    channel = Mock(return_value=AIMessage(content="回答"))
    monkeypatch.setattr(llm, "llm_chat_with_tools", channel)
    assert agent.run(current, channel_policy=INTERNAL) == "回答"
    assert users(channel.call_args.args[0]) == expected + [current]


@pytest.mark.parametrize(("hours", "idle", "keep"), [
    (11, 12, True), (12, 12, True), (13, 12, False), (13, 0, True), (13, -1, True),
])
def test_idle_by_session_and_policy(monkeypatch, hours, idle, keep):
    monkeypatch.setitem(get_config()._data["history"], "idle_reset_hours", idle)
    now = time()
    monkeypatch.setattr(session, "time", lambda: now)
    s = SessionManager()
    s.save_turn("旧客户", "答")
    s.save_channel_turn(INTERNAL, "旧商品", "答")
    now += hours * 3600
    SessionManager().save_channel_turn("external_customer", "另一个策略", "答")
    SessionManager("other").save_channel_turn(INTERNAL, "其他会话", "答")
    model = Mock(return_value=AIMessage(content="回复"))
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    agent = Agent()
    for _ in range(2):
        agent.run("新问题", channel_policy=INTERNAL)
        assert ("旧商品" in users(model.call_args.args[0])) is keep
    s = SessionManager()
    assert s.get_channel_history("external_customer")[0]["user"] == "另一个策略"
    assert SessionManager("other").get_channel_history(INTERNAL)[0]["user"] == "其他会话"
    classify = Mock(return_value={"intent": "chat"})
    monkeypatch.setattr(skill_engine, "classify_and_extract", classify)
    monkeypatch.setattr(llm, "llm_chat", Mock(return_value="回复"))
    agent.run("随便聊聊吧")
    assert bool(classify.call_args.args[1]) is keep


@pytest.mark.parametrize(("policy", "text"), [(WEB_ADMIN, "好的"), (None, "确认")])
def test_stale_pending_never_resumes_and_audit_survives(monkeypatch, policy, text):
    now = time()
    monkeypatch.setattr(session, "time", lambda: now)
    assert agent_console.record_audit_event(channel="web_chat", question="昨天", reply="已创建工单")
    before = audit_snapshot()
    s = SessionManager()
    s.save_channel_turn(WEB_ADMIN, "昨天", "请确认")
    s.save_turn("昨天", "请确认")
    for key in ("last_order", "last_sales_query_customer", "last_extraction", "image_upload_batches"):
        s.set_meta(key, {"id": 1})
    s.save_pending("order", {"pending_action": "confirm_create_order"})
    now += 13 * 3600
    SessionManager().save_channel_turn(INTERNAL, "查询", "答")
    agent = Agent()
    resume = Mock(return_value={"reply": "已写入"})
    monkeypatch.setattr(agent.engine, "_resume_pending", resume)
    monkeypatch.setattr(llm, "llm_chat_with_tools", lambda *a, **kw: pytest.fail("unexpected model"))
    monkeypatch.setattr(llm, "llm_json", lambda *a, **kw: pytest.fail("unexpected classifier"))
    assert "过期" in agent.run(text, channel_policy=policy)
    resume.assert_not_called()
    s = SessionManager()
    assert not s.has_pending() and s.data["pending"] is None
    assert not any(s.get_meta(k) for k in ("last_order", "last_extraction", "last_sales_query_customer"))
    assert s.get_meta("image_upload_batches") == {"id": 1}
    assert "昨天" not in str(s.get_history()) + str(s.get_channel_history(WEB_ADMIN))
    assert s.get_channel_history(INTERNAL)
    assert before == audit_snapshot()


def test_legacy_mtime_not_refreshed_by_another_policy(tmp_path, monkeypatch):
    path = tmp_path / "old.json"
    path.write_text(json.dumps({
        "history": [{"role": "user", "content": "old"}],
        "pending": {"intent": "order", "state": {"pending_action": "confirm_create_order"}},
        "meta": {"channel_history": {INTERNAL: [{"user": "old", "assistant": "答"}]}},
    }))
    old = time() - 13 * 3600
    os.utime(path, (old, old))
    monkeypatch.setattr(llm, "llm_chat_with_tools", Mock(return_value=AIMessage(content="答")))
    Agent().run("新问题", session_id="old", channel_policy="external_customer")
    assert json.loads(path.read_text())["pending"]  # No cross-policy mutation.
    s = SessionManager("old")
    assert not s.has_pending()
    assert not s.get_channel_history(INTERNAL) and not s.get_history()


@pytest.mark.parametrize("idle", [0, -1])
def test_idle_disabled_preserves_pending(monkeypatch, idle):
    monkeypatch.setitem(get_config()._data["history"], "idle_reset_hours", idle)
    now = time()
    monkeypatch.setattr(session, "time", lambda: now)
    SessionManager().save_pending("order", {"pending_action": "confirm_create_order"})
    now += 15 * 3600
    assert SessionManager().has_pending()


def seed_history(count=4):
    s = SessionManager()
    for i in range(count):
        steps = [[{"tool": "query_inventory", "args": {}, "result": str(i)}] * 2]
        s.save_channel_turn(WEB_ADMIN, str(i), "答", tool_steps=steps)
        s.save_turn(str(i), "答")


def assert_paired(messages):
    assert isinstance(messages[0], SystemMessage)
    pending = set()
    for msg in messages:
        if isinstance(msg, ToolMessage):
            pending.remove(msg.tool_call_id)
        else:
            assert not pending
            if isinstance(msg, AIMessage):
                pending = {call["id"] for call in msg.tool_calls}
    assert not pending


def model_error(message, status=400, body=None):
    error = RuntimeError(message)
    error.status_code = status
    error.body = body
    return error


def test_retry_after_tool_keeps_current_results_and_does_not_replay(monkeypatch):
    seed_history()
    calls = []
    read = {"id": "now", "name": "query_inventory", "args": {}}
    write = {"id": "prepare", "name": "prepare_erp_write_action", "args": {}}
    responses = Mock(side_effect=[
        AIMessage(content="", tool_calls=[read]),
        model_error("prompt is too long: 250000 tokens > 200000 maximum"),
        model_error("Bad Request", body={"error": {"code": "context_length_exceeded"}}),
        AIMessage(content="", tool_calls=[write, write]),
    ])

    def model(messages, tools):
        assert_paired(messages)
        calls.append(list(messages))
        return responses()

    # The controlled write terminates the loop immediately, even with sibling calls.
    bridge = Mock(side_effect=[("库存结果", False), ("请核对待办", False)])
    monkeypatch.setattr(channel_agent, "dispatch_web_admin_tool", bridge)
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    result = Agent().run_channel("新问题", channel_policy=WEB_ADMIN)
    assert result.reply == "请核对待办"
    assert [c.args[0] for c in bridge.call_args_list] == [read["name"], write["name"]]
    assert [users(messages) for messages in calls] == [
        ["0", "1", "2", "3", "新问题"], ["0", "1", "2", "3", "新问题"],
        ["2", "3", "新问题"], ["新问题"],
    ]
    assert all(m[-1].content == "库存结果" and m[-1].tool_call_id == "now" for m in calls[1:])
    assert len(SessionManager().get_channel_history(WEB_ADMIN)) == 5


@pytest.mark.parametrize(("count", "attempts"), [(0, 1), (1, 2), (3, 3), (20, 3)])
def test_exhaustion_returns_actionable_reply_without_poisoning_history(monkeypatch, count, attempts):
    seed_history(count)
    model = Mock(side_effect=RuntimeError("Error code: 400 - maximum context length exceeded"))
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    reply = Agent().run("超长输入", channel_policy=WEB_ADMIN)
    assert "过长" in reply and "缩小" in reply and "会话" in reply
    assert model.call_count == attempts
    assert len(SessionManager().get_channel_history(WEB_ADMIN)) == count


@pytest.mark.parametrize("error", [
    TimeoutError("prompt too long"), model_error("maximum context length", 429),
    model_error("context_length_exceeded", 401), model_error("prompt is too long", 503),
    model_error("invalid tool_result"), RuntimeError("Error code: 500 - prompt too long"),
    RuntimeError("rate limit exceeded"), RuntimeError("network timeout"),
])
def test_other_errors_are_not_retried(monkeypatch, error):
    seed_history()
    model = Mock(side_effect=error)
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    with pytest.raises(type(error)):
        channel_agent.ChannelAgent().run("新问题", policy=WEB_ADMIN)
    assert model.call_count == 1


def test_legacy_model_shrinks_and_stops_before_regex_fallback(monkeypatch):
    seed_history()
    model = Mock()
    model.invoke.side_effect = model_error("This model's maximum context length is 8192 tokens")
    monkeypatch.setattr(llm, "get_llm", lambda: model)
    reply = Agent().run("随便聊聊吧")
    assert "过长" in reply and "缩小" in reply
    assert [users(c.args[0]) for c in model.invoke.call_args_list] == [
        ["0", "1", "2", "3", "随便聊聊吧"], ["2", "3", "随便聊聊吧"], ["随便聊聊吧"],
    ]


def test_legacy_pending_model_overflow_does_not_resume_write(monkeypatch):
    seed_history()
    SessionManager().save_pending("order", {"pending_action": "confirm_create_order"})
    model = Mock()
    model.invoke.side_effect = RuntimeError("prompt too long")
    monkeypatch.setattr(llm, "get_llm", lambda: model)
    agent = Agent()
    resume = Mock(return_value={"reply": "已写入"})
    monkeypatch.setattr(agent.engine, "_resume_pending", resume)
    assert "过长" in agent.run("随便聊聊吧？")
    resume.assert_not_called()
    assert SessionManager().has_pending()


def test_cleanup_limits_candidates_and_skips_locked_files(tmp_path):
    assert agent_console.record_audit_event(channel="web_chat", question="旧记录", reply="原样保留")
    before = audit_snapshot()
    now = time()
    cutoff = now - 30 * 86400
    default = {"history": [], "pending": None}

    def write(name, payload=default, modified=cutoff - 1):
        path = tmp_path / name
        path.write_text(json.dumps(payload))
        os.utime(path, (modified, modified))
        return path

    expired = write("expired.json")
    legacy = write("legacy.json", [{"role": "user", "content": "old"}])
    broken = write("broken.json")
    broken.write_text("{")
    os.utime(broken, (cutoff - 1, cutoff - 1))
    write("pending.json", {**default, "pending": {"intent": "order", "state": {}}})
    write("incomplete.json", {**default, "pending": {}})
    write("today.json", modified=now)
    write("boundary.json", modified=cutoff)
    write("recent.json", {**default, "activity": {INTERNAL: now}})
    write("current.json")
    write("locked.json")
    write("notes.json", {"unrelated": 1})
    write("unrelated.json", [1])
    write("ignore.me.json")
    write("keep.lock")
    write("keep.tmp")
    (tmp_path / "folder.json").mkdir()
    (tmp_path / "symlink.json").symlink_to(tmp_path / "keep.lock")
    expected = set(tmp_path.iterdir()) - {expired, legacy}
    with ThreadPoolExecutor(max_workers=1) as pool, session_operation_lock("locked"):
        pool.submit(session._cleanup_sessions, tmp_path, "current", cutoff).result(timeout=3)
    assert set(tmp_path.iterdir()) == expected
    assert audit_snapshot() == before


def test_cleanup_runs_off_request_thread_and_throttles(monkeypatch):
    started = threading.Event()
    finish = threading.Event()
    runs = []

    def scan(*args):
        runs.append(threading.get_ident())
        started.set()
        finish.wait(timeout=3)

    monkeypatch.setattr(session, "_cleanup_sessions", scan)
    monkeypatch.setattr(session, "_next_cleanup", 0)
    monkeypatch.setattr(session, "monotonic", lambda: 5)
    try:
        SessionManager()
        assert started.wait(timeout=2)
        assert runs[0] != threading.get_ident()
        monkeypatch.setattr(session, "monotonic", lambda: 3604)
        SessionManager("other")
        assert len(runs) == 1
    finally:
        finish.set()


@pytest.mark.parametrize("days", [0, -2, float("nan")])
def test_cleanup_can_be_disabled(monkeypatch, days):
    monkeypatch.setitem(get_config()._data["history"], "session_retention_days", days)
    monkeypatch.setattr(session, "_next_cleanup", 0)
    start = Mock()
    monkeypatch.setattr(threading.Thread, "start", start)
    SessionManager().save_turn("问", "答")
    start.assert_not_called()


def test_cleanup_errors_are_safe(monkeypatch, tmp_path):
    monkeypatch.setattr(session, "_next_cleanup", 0)
    monkeypatch.setattr(threading.Thread, "start", Mock(side_effect=RuntimeError("no threads")))
    SessionManager().save_turn("问", "答")
    session._cleanup_sessions(tmp_path / "missing", "other", time())
    assert SessionManager().get_history()[0]["content"] == "问"


def test_stream_only_retries_before_first_chunk(monkeypatch):
    seed_history()
    seen = []

    def stream(messages):
        seen.append(users(messages))
        if len(seen) == 1:
            raise RuntimeError("prompt too long")
        yield AIMessage(content="部分回复")
        raise RuntimeError("prompt too long")

    model = Mock(stream=stream)
    monkeypatch.setattr(llm, "get_llm", lambda: model)
    chunks = llm.llm_stream("system", "问题", SessionManager().get_history())
    assert next(chunks) == "部分回复"
    with pytest.raises(RuntimeError, match="prompt too long"):
        next(chunks)
    assert seen == [["0", "1", "2", "3", "问题"], ["2", "3", "问题"]]


def test_direct_admin_agent_rejects_stale_confirmation_without_prior_turn(monkeypatch):
    now = time()
    monkeypatch.setattr(session, "time", lambda: now)
    s = SessionManager()
    s.set_meta("last_extraction", {"customer": "旧客户"})
    s.save_pending("order", {"pending_action": "confirm_create_order"})
    now += 13 * 3600
    assert SessionManager().get_meta("last_extraction") is None
    model = Mock(return_value=AIMessage(content="不应进入模型"))
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    result = channel_agent.ChannelAgent().run("确认", policy=WEB_ADMIN)
    assert result.reason == "pending_expired"
    model.assert_not_called()


def test_expired_pending_cannot_be_reactivated_via_image_correction(monkeypatch):
    from src.channels import http_api

    now = time()
    monkeypatch.setattr(session, "time", lambda: now)
    monkeypatch.setattr(http_api, "_current_web_user", lambda: {"id": 1})
    monkeypatch.setattr(http_api, "_has_permission", lambda *_: True)
    state = {"pending_action": "confirm_image_workflow_correction", "correction_batch_id": "batch"}
    SessionManager().save_pending("workflow", state)
    now += 13 * 3600
    with http_api.app.test_client() as client:
        response = client.post("/api/session/pending", json={
            "session_id": "default", "state": state, "execute": "confirm",
        })
    assert response.status_code == 400 and "no pending" in response.json["msg"]
    assert json.loads(SessionManager().file.read_text())["pending"] is None


def test_cleanup_preserves_file_replaced_during_read(monkeypatch, tmp_path):
    path = tmp_path / "concurrent.json"
    path.write_text('{"history": [], "pending": null}')
    os.utime(path, (1, 1))
    load = json.load

    def replace(stream):
        data = load(stream)
        replacement = tmp_path / "replacement.tmp"
        replacement.write_text(json.dumps({"history": [], "pending": {"intent": "order", "state": {"id": 9}}}))
        replacement.replace(path)
        return data

    with monkeypatch.context() as patch:
        patch.setattr(json, "load", replace)
        patch.setattr(session, "_next_cleanup", float("inf"))
        session._cleanup_sessions(tmp_path, "other", time() - 30 * 86400)
    assert SessionManager("concurrent").get_state() == {"id": 9}


@pytest.mark.parametrize("message", [
    "rate limit exceeded: maximum context length", "authentication failed: prompt too long",
    "upstream timeout: prompt too long", "HTTP 502: context_length_exceeded",
])
def test_wrapped_non_context_errors_do_not_trigger_shrink(message):
    assert not llm._is_context_limit(RuntimeError(message))


def test_retry_budget_is_shared_across_model_steps(monkeypatch):
    seed_history(8)
    read = {"id": "query", "name": "query_inventory", "args": {}}
    model = Mock(side_effect=[
        RuntimeError("context_length_exceeded"), AIMessage(content="", tool_calls=[read]),
        RuntimeError("prompt too long"), RuntimeError("prompt too long"),
    ])
    bridge = Mock(return_value=("库存", False))
    monkeypatch.setattr(channel_agent, "dispatch_web_admin_tool", bridge)
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    result = Agent().run_channel("继续", channel_policy=WEB_ADMIN)
    assert "过长" in result.reply
    assert result.tools_called == ("query_inventory",)
    assert [len(users(call.args[0])) for call in model.call_args_list] == [9, 7, 7, 5]
    bridge.assert_called_once()


def test_partial_activity_from_old_writer_cannot_revive_pending(tmp_path):
    path = tmp_path / "old.json"
    path.write_text(json.dumps({
        "activity": {INTERNAL: time()}, "history": [],
        "pending": {"intent": "order", "state": {"pending_action": "confirm_create_order"}},
    }))
    old = time() - 13 * 3600
    os.utime(path, (old, old))
    assert not SessionManager("old").has_pending()


def test_side_query_cannot_extend_draft_lifetime(monkeypatch):
    now = time()
    monkeypatch.setattr(session, "time", lambda: now)
    SessionManager().save_pending("order", {"pending_action": "confirm_create_order"})
    now += 11 * 3600
    model = Mock(return_value=AIMessage(content="查询结果"))
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    agent = Agent()
    assert agent.run("帮我查库存", channel_policy=WEB_ADMIN) == "查询结果"
    assert SessionManager().has_pending()
    now += 2 * 3600
    assert "过期" in agent.run("确认", channel_policy=WEB_ADMIN)
    assert not SessionManager().has_pending()
    model.assert_called_once()
