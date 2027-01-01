import hashlib
import json
from datetime import datetime
from unittest.mock import Mock

import pytest
from langchain_core.messages import AIMessage, ToolMessage

from src.channels.wecom import bot
from src.core import agent_console, channel_policy, llm, session
from src.core.agent import Agent
from src.core.tools import wecom_gateway as gw, wecom_tools as wt
from src.core.tools.registry import ToolRegistry


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setattr(agent_console, "CONSOLE_DATA_DIR", tmp_path / "audit")
    monkeypatch.setattr(session, "HISTORY_DIR", tmp_path / "sessions")
    monkeypatch.setenv("WECOM_TODO_ADMIN_USERID", "boss")
    monkeypatch.delenv("WECOM_TODO_CREATE_USERIDS", raising=False)
    monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", "boss,staff")
    monkeypatch.setenv("WECOM_BOT_ID", "robot")
    monkeypatch.setenv("WECOM_BOT_SECRET", "fixture-secret")
    monkeypatch.setattr(gw, "_status", {"state": "unknown"})
    monkeypatch.setattr(gw.httpx, "post", Mock(side_effect=AssertionError))


def run(name, question="叫小叶和赵六明天跟进", **args):
    with wt.verified_actor("web_admin", "s", "admin"):
        return wt.dispatch("web_admin", "s", question, "wecom_" + name, args).text


def response(data):
    return Mock(json=Mock(return_value=data))


def nested(data):
    return response({"errcode": 0, "results_json": json.dumps({"result": json.dumps(data)})})


YE = {"name": "叶晓", "userid": "wo1", "email": "private@example.com"}
ZHAO = {"name": "赵六", "userid": "wo2"}
OK = {"items": [{"success": True, "todo_id": "td1", "title": "跟进"}]}


def test_signed_http_and_audit():
    gw.httpx.post.side_effect = [response({"token": "fixture-token"}), nested({"users": [YE]}),
                                nested({"users": [ZHAO]}), nested(OK)]
    text = run("todo_create", names=["小叶", "赵六"], title="跟进", deadline="明天下午3点")
    assert "已给【叶晓、赵六】" in text and "15:00:00" in text
    auth, search, _, write = gw.httpx.post.call_args_list
    data = auth.kwargs["json"]
    assert auth.args[0].endswith("/cgi-bin/aibot/cli/get_cli_config")
    assert data["bind_source"] == 1 and "secret" not in data
    assert data["signature"] == hashlib.sha256(
        f"fixture-secretrobot{data['time']}{data['nonce']}".encode()).hexdigest()
    assert search.args[0].endswith("/cli/contact/users/search")
    assert write.args[0].endswith("/cli/todo/create")
    assert write.kwargs["headers"]["Authorization"] == "Bearer fixture-token"
    item = json.loads(write.kwargs["json"]["payload"])["items"][0]
    assert item["follower_ids"] == ["wo1", "wo2"] and item["remind_at_deadline"]
    with agent_console._connect_audit() as db:
        row = db.execute("SELECT * FROM agent_audit_log").fetchone()
        assert row["sender_id"] == "admin" and "跟进" in row["question"]
        assert all(key in row["reply"] for key in ("td1", "叶晓", "15:00:00"))


@pytest.mark.parametrize("users,hint,expected", [
    ([], "", "未找到"), ([YE, {"name": "叶青", "userid": "wo3"}], "", "叶晓、叶青"),
    ([YE], "limited", "不完整"), ([{"name": "赵叶", "userid": "wo4"}], "", "无法唯一确认"),
])
def test_no_guess(monkeypatch, users, hint, expected):
    call = Mock(return_value={"users": users, "hint": hint})
    monkeypatch.setattr(gw.Gateway, "call", call)
    assert expected in run("todo_create", title="跟进", names=["小叶"])
    assert call.call_count == 1


def test_console_mapping_and_conflict(monkeypatch):
    agent_console.set_thread_alias("wecom_dm:wo1", "小叶")
    agent_console.set_thread_alias("wecom_group:wo2", "小叶")
    call = Mock(side_effect=[{"users": []}, OK, {"users": [YE]}])
    monkeypatch.setattr(gw.Gateway, "call", call)
    assert "已给【小叶】" in run("todo_create", title="跟进", names=["小叶"])
    assert call.call_args.args[1] == {"items": [{"title": "跟进", "follower_ids": ["wo1"]}]}
    agent_console.set_thread_alias("wecom_dm:wo3", "小叶")
    assert "无法唯一" in run("todo_create", title="跟进", names=["小叶"])


@pytest.mark.parametrize("value,expected", [
    ("明天下午3点", "2027-01-01 15:00:00"), ("今天下班前", "2026-12-31 18:00:00"),
    ("明天", "2027-01-01"), ("2027-01-02 09:31", "2027-01-02 09:31:00"),
])
def test_deadline(value, expected):
    assert wt.deadline(value, datetime(2026, 12, 31))["value"] == expected


@pytest.mark.parametrize("code", [853004, 850003])
def test_expiry(code):
    gw.httpx.post.side_effect = [response({"token": "tok"}), response(
        {"results_json": json.dumps({"error": {"code": code}})})]
    assert run("todo_list") == gw.EXPIRED
    assert gw.authorization_status()["code"] == str(code)
    assert gw.httpx.post.call_count == 2


def test_lifecycle(monkeypatch):
    call = Mock(side_effect=[OK, OK, {"users": [YE]}, OK, OK])
    monkeypatch.setattr(gw.Gateway, "call", call)
    assert "td1" in run("todo_list", keyword="跟进")
    assert "td1" in run("todo_get", todo_id="td1")
    assert "已修改" in run("todo_update", todo_id="td1", names=["小叶"], title="跟进")
    assert call.call_args.args[1]["items"][0]["followers"] == [{"userid": "wo1"}]
    assert "已标记完成" in run("todo_finish", todo_id="td1")
    assert call.call_args.args == ("todo/finish", {"items": [{"todo_id": "td1"}]})


@pytest.mark.parametrize("user,group,external,allowed", [
    ("boss", False, False, True), ("staff", False, False, False),
    ("boss", True, False, False), ("staff", True, False, False), ("boss", False, True, False),
    ("staff", False, True, False),
])
def test_adapter_double_gate(monkeypatch, user, group, external, allowed):
    if group or external:
        monkeypatch.setenv("WECOM_TODO_CREATE_USERIDS", "staff,boss")
    monkeypatch.setattr(bot, "groups", lambda *a: {"authorized": True})
    adapter = bot.Bot(Mock(bot_id="robot"), Agent())
    body = {"chattype": "group" if group else "single", "aibotid": "robot",
            "from": {"userid": user, "is_external": external}, "msgtype": "text",
            "text": {"content": "叫小叶跟进"}, "chatid": "group" if group else None}
    message = adapter.extract_message({"body": body})
    if external:
        assert message is None
        return
    seen = []
    def model(messages, tools):
        seen.extend(t["function"]["name"] for t in tools)
        return AIMessage(content="", tool_calls=[
            {"name": "wecom_todo_create", "id": str(i), "args": {"names": ["小叶"], "title": "跟进"}}
            for i in range(2)])
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    call = Mock(side_effect=[{"users": [YE]}, OK])
    monkeypatch.setattr(gw.Gateway, "call", call)
    text = adapter.handle_message(message)
    assert ("已给" in text) == allowed
    assert (set(seen) & wt.TOOLS.keys()) == (set(wt.TOOLS) if allowed else set())
    assert call.call_count == (2 if allowed else 0)
    assert not wt.permitted(channel_policy.INTERNAL, message.session_id)


def test_execution_denies_forged_context():
    for name in wt.TOOLS:
        assert "无权" in ToolRegistry.get(name)({"actor": "boss"})
        for policy in ["internal_readonly", "web_admin", "external_admin", "external_customer"]:
            assert wt.dispatch(policy, "s", "", name, {}).text == channel_policy.DENIED
    with wt.verified_actor("internal_readonly", "s", "staff"):
        assert wt.dispatch("internal_readonly", "s", "", "wecom_todo_list", {}).text == channel_policy.DENIED
    gw.httpx.post.assert_not_called()


def test_failure_isolated(monkeypatch):
    gw.httpx.post.side_effect = TimeoutError
    assert "暂不可用" in run("todo_create", names=["小叶"], title="跟进")
    monkeypatch.delenv("WECOM_BOT_SECRET")
    assert "未配置" in run("todo_list")
    monkeypatch.setattr(llm, "llm_chat_with_tools", lambda *a, **kw: AIMessage(content="普通查询正常"))
    assert Agent().run_channel("你好", session_id="s", channel_policy="internal_readonly").reply == "普通查询正常"


@pytest.mark.parametrize("endpoint", ["/api/agent/chat", "/api/agent/chat/stream"])
def test_web_identity_and_followup(endpoint, monkeypatch):
    from src.channels import http_api as api

    user = {"id": 7, "native_user_id": 7, "role": "admin", "is_admin": 1}
    monkeypatch.setattr(api, "_current_web_user", lambda: user)
    monkeypatch.setattr(api, "_agent", Agent())
    call = Mock(side_effect=[{"users": [YE]}, OK, OK])
    monkeypatch.setattr(gw.Gateway, "call", call)
    observed = []

    def model(messages, tools):
        observed.append(([t["function"]["name"] for t in tools],
                         [m.content for m in messages if isinstance(m, ToolMessage)]))
        name, args = ("wecom_todo_create", {"title": "跟进", "names": ["小叶"]}) if len(observed) == 1 else (
            "wecom_todo_finish", {"todo_id": "td1"})
        return AIMessage(content="", tool_calls=[{"name": name, "id": "x", "args": args}])

    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    with api.app.test_client() as client:
        for message in ["叫小叶跟进", "完成刚才那条"]:
            result = client.post(endpoint, json={"message": message, "session_id": "web_test"})
            assert result.status_code == 200 and result.data
        assert "wecom_todo_create" in observed[0][0]
        assert "td1" in str(observed[1][1])
        user.update(id=8, role="staff", is_admin=0, native_user_id=8)
        result = client.post(endpoint, json={"message": "标完成", "user_id": "7", "session_id": "web_test"})
        assert result.data
        if result.status_code == 200:
            assert len(observed) == 3 and not set(observed[-1][0]).intersection(wt.TOOLS)
            assert not observed[-1][1]
        assert call.call_count == 3


def test_private_web_history(monkeypatch):
    manager = session.SessionManager("hidden")
    manager.save_turn("普通查询", "结果")
    manager.save_turn("企微待办", "员工姓名", wecom_admin=True)
    assert len(manager.get_history()) == 2
    assert len(manager.get_history(include_wecom_admin=True)) == 4


def test_alias_and_atomic_multi_target(monkeypatch):
    call = Mock(side_effect=[{"users": [{"userid": "wo9", "name": "王一", "alias": "小叶"}]}, {"users": []}])
    monkeypatch.setattr(gw.Gateway, "call", call)
    assert "赵六" in run("todo_create", title="跟进", names=["小叶", "赵六"])
    assert call.call_count == 2
    assert all(c.args[0] == "contact/users/search" for c in call.call_args_list)


def test_no_replay_or_raw_errors(monkeypatch):
    call = Mock(side_effect=[{"users": [YE]}, TimeoutError("fixture-secret")])
    monkeypatch.setattr(gw.Gateway, "call", call)
    result = run("todo_create", title="跟进", names=["小叶"])
    assert "未确认" in result and "fixture-secret" not in result
    assert call.call_count == 2
    with agent_console._connect_audit() as db:
        assert db.execute("SELECT status FROM agent_audit_log").fetchone()["status"] == "error"


def test_plain_userid_alias_does_not_duplicate_directory_match(monkeypatch):
    agent_console.set_thread_alias("wecom_dm:yexiao", "小叶")
    call = Mock(side_effect=[{"users": [YE]}, OK])
    monkeypatch.setattr(gw.Gateway, "call", call)
    assert "已给【叶晓】创建待办" in run("todo_create", title="跟进", names=["小叶"])
    assert call.call_args.args == ("todo/create", {"items": [{"title": "跟进", "follower_ids": ["wo1"]}]})


@pytest.mark.parametrize("extra", [{}, {"names": []}])
def test_personal_todo_skips_directory_and_followers(monkeypatch, extra):
    call = Mock(return_value=OK)
    monkeypatch.setattr(gw.Gateway, "call", call)
    with wt.verified_actor("internal_readonly", "s", "boss"):
        result = wt.dispatch("internal_readonly", "s", "帮我建个待办，跟进", "wecom_todo_create",
                             {"title": "跟进", **extra})
    assert result.text.startswith("已为你创建待办：跟进")
    call.assert_called_once_with("todo/create", {"items": [{"title": "跟进"}]})


def test_shanghai_prompt_each_turn(monkeypatch):
    from datetime import timezone

    clock = Mock(side_effect=[datetime(2026, 12, 31, 16, 5, tzinfo=timezone.utc),
                              datetime(2027, 1, 2, 9, 15)])
    original = wt.build_prompt
    monkeypatch.setattr(wt, "build_prompt", lambda **kwargs: original(clock(), **kwargs))
    prompts = []

    def model(messages, tools):
        prompts.append(messages[0].content)
        return AIMessage(content="好的")

    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    with wt.verified_actor("internal_readonly", "s", "boss"):
        for question in ("明天", "后天"):
            Agent().run_channel(question, session_id="s", channel_policy="internal_readonly")
    assert "当前上海时间：2027-01-01 00:05（星期五）" in prompts[0]
    assert "当前上海时间：2027-01-02 09:15（星期六）" in prompts[1]
    guide = wt.FIELDS["deadline"]["description"]
    assert guide in prompts[0] and "不要自行换算年份" in guide and "绝不反问" in guide
    assert "优先直接传原文" in prompts[0] and "无需先调 wecom_contact_search" in prompts[0]


@pytest.mark.parametrize("value, expected", [
    ("本周五", "2027-01-01"), ("下周一", "2027-01-04"), ("周三下午3点", "2027-01-06 15:00:00"),
    ("周天", "2027-01-03"), ("下周六", "2027-01-09"), ("下班前", "2027-01-01 18:00:00"),
])
def test_relative_deadline(value, expected):
    assert wt.deadline(value, datetime(2027, 1, 1, 10))["value"] == expected


@pytest.mark.parametrize("value", ["2026-06-17", "今天上午9点", "本周三", "周五 09:59:59", "下班前"])
def test_past_deadline_blocks_write(monkeypatch, value):
    monkeypatch.setattr(wt, "_shanghai_now", lambda now: datetime(2027, 1, 1, 19, tzinfo=wt.SHANGHAI))
    text = run("todo_create", question=f"{value}跟进", title="跟进", deadline=value)
    assert "截止时间不能早于当前时间" in text and "当前上海时间 2027-01-01 19:00" in text
    gw.httpx.post.assert_not_called()


@pytest.mark.parametrize("value, expected", [
    ("明天", {"deadline": {"type": "date", "value": "2027-01-02"}}),
    ("明天下午3点", {"deadline": {"type": "datetime", "value": "2027-01-02 15:00:00"},
                     "remind_at_deadline": True}),
])
def test_create_discovery_payload(monkeypatch, value, expected):
    monkeypatch.setattr(wt, "_shanghai_now", lambda now: datetime(2027, 1, 1, tzinfo=wt.SHANGHAI))
    gw.httpx.post.side_effect = [response({"token": "tok"}), nested(OK)]
    assert "创建待办" in run("todo_create", title="跟进", deadline=value)
    assert json.loads(gw.httpx.post.call_args.kwargs["json"]["payload"]) == {
        "items": [{"title": "跟进", **expected}]}


@pytest.mark.parametrize("layer", ["body", "inner", "result", "items"])
@pytest.mark.parametrize("code", ["40001", 850003, 853004])
def test_gateway_error_layers(caplog, layer, code):
    message = "invalid deadline: 叶晓 private@example.com token=fixture-token secret=fixture-secret"
    error = {"errcode": code, "errmsg": message}
    failure = {
        "body": response(error),
        "inner": response({"results_json": json.dumps({"error": {"code": code, "message": message}})}),
        "result": nested(error),
        "items": nested({"items": [error]}),
    }[layer]
    gw.httpx.post.side_effect = [response({"token": "fixture-token"}), failure]
    text = run("todo_create", title="跟进")
    assert f"path=/cli/todo/create errcode={code} errmsg=invalid deadline" in caplog.text
    assert all(x not in caplog.text + text for x in ("叶晓", "private@", "fixture-token", "fixture-secret"))
    if code == "40001":
        assert "错误码 40001" in text
    else:
        assert text == gw.EXPIRED and gw.authorization_status()["state"] == "expired"


@pytest.mark.parametrize("code", [None, "40001-secret"])
def test_failed_item_without_numeric_code(caplog, code):
    item = {"success": False, "errmsg": "private@example.com", "errcode": code}
    gw.httpx.post.side_effect = [response({"token": "tok"}), nested({"items": [item]})]
    text = run("todo_create", title="跟进")
    assert "企微接口拒绝请求" in text and "错误码" not in text
    assert "errcode=unknown errmsg=[redacted]" in caplog.text
    assert "secret" not in text + caplog.text and "private@" not in text + caplog.text


@pytest.mark.parametrize("action", ["todo_create", "todo_update"])
@pytest.mark.parametrize("question, value, expected", [
    ("让小叶记得明天要早点来", "2026-06-17", "2027-01-02"),
    ("明天早点来", "2026-06-17 09:00", "2027-01-02"),
    ("下周一下午3点半送货", "2028-01-01", "2027-01-04 15:30:00"),
    ("明天下午两点二十五分跟进", "2026-06-17", "2027-01-02 14:25:00"),
    ("星期六早上9点15分跟进", "2026-06-17", "2027-01-02 09:15:00"),
    ("礼拜天下班前提交", "2026-06-17", "2027-01-03 18:00:00"),
    ("大后天提醒我", "2026-06-17", "2027-01-04"),
    ("明天早点来", "明天早点来", "2027-01-02"),
    ("明天早点", "明天早点", "2027-01-02"),
    ("明天上午", "明天上午", "2027-01-02"),
    ("明天早上", "明天早上", "2027-01-02"),
    ("明天晚上", "明天晚上", "2027-01-02"),
    ("后天下午", "后天下午", "2027-01-03"),
    ("大后天", "大后天", "2027-01-04"),
])
def test_relative_write(monkeypatch, action, question, value, expected):
    monkeypatch.setattr(wt, "_shanghai_now", lambda now: datetime(2027, 1, 1, 20, tzinfo=wt.SHANGHAI))
    args = {"title": "跟进"} if action == "todo_create" else {"todo_id": "td1"}
    if "小叶" in question:
        args["names"] = ["小叶"]
    gw.httpx.post.side_effect = [response({"token": "tok"})] + (
        [nested({"users": [YE]})] if "names" in args else []
    ) + [nested(OK)]
    text = run(action, question=question, deadline=value, **args)
    assert ("创建待办" if action == "todo_create" else "已修改") in text
    item = json.loads(gw.httpx.post.call_args.kwargs["json"]["payload"])["items"][0]
    timed = " " in expected
    assert item["deadline"] == {"type": "datetime" if timed else "date", "value": expected}
    assert item.get("remind_at_deadline", False) is timed


@pytest.mark.parametrize("action", ["todo_create", "todo_update"])
@pytest.mark.parametrize("question, value", [
    ("把2026-06-17的事项补上", "2026-06-17"),
    ("把明天的待办改到2026年6月17日", "2026-06-17"),
    ("今天上午9点跟进", "2028-01-01"),
    ("今天上午九点跟进", "2028-01-01"),
    ("今天上午9点跟进", "今天上午9点"),
    ("下班前跟进", "2028-01-01"),
])
def test_explicit_past_blocks_write(monkeypatch, action, question, value):
    monkeypatch.setattr(wt, "_shanghai_now", lambda now: datetime(2027, 1, 1, 20, tzinfo=wt.SHANGHAI))
    args = {"title": "跟进"} if action == "todo_create" else {"todo_id": "td1"}
    assert "截止时间不能早于当前时间" in run(action, question=question, deadline=value, **args)
    gw.httpx.post.assert_not_called()


BOSS = {"name": "吴裕彬", "alias": "肆计包装·设计师:小彬", "userid": "woBoss"}


def test_create_only_dm_schema_assignment_and_audit(monkeypatch):
    monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", "88888,boss")
    monkeypatch.setenv("WECOM_TODO_CREATE_USERIDS", "staff, 88888")
    adapter = bot.Bot(Mock(bot_id="robot"), Agent())
    body = {"chattype": "single", "aibotid": "robot", "from": {"userid": "88888"},
            "msgtype": "text", "text": {"content": "叫小彬跟进打样"}}

    def model(messages, tools):
        visible = {t["function"]["name"]: t["function"]["parameters"] for t in tools}
        assert visible.keys() & wt.TOOLS.keys() == {"wecom_todo_create"}
        schema = visible["wecom_todo_create"]
        assert "names" in schema["required"] and schema["properties"]["names"]["minItems"] == 1
        assert "管理员私聊" not in messages[0].content
        return AIMessage(content="", tool_calls=[{"name": "wecom_todo_create", "id": "1",
                         "args": {"names": ["小彬"], "title": "跟进打样"}}])

    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    call = Mock(side_effect=[{"users": [BOSS]}, OK])
    monkeypatch.setattr(gw.Gateway, "call", call)
    assert "已给【吴裕彬】" in adapter.handle_message(adapter.extract_message({"body": body}))
    assert call.call_args_list[0].args == ("contact/users/search", {"keywords": ["小彬", "彬"], "search_mode": "list"})
    assert call.call_args.args == ("todo/create", {"items": [{"title": "跟进打样", "follower_ids": ["woBoss"]}]})
    with agent_console._connect_audit() as db:
        rows = db.execute("SELECT * FROM agent_audit_log").fetchall()
    assert rows and all(row["sender_id"] == "88888" and row["actor_masked"] ==
                        agent_console.mask_actor("wecom_dm", "88888") for row in rows)


def test_create_only_direct_dispatch_and_registry(monkeypatch):
    monkeypatch.setenv("WECOM_TODO_CREATE_USERIDS", "88888")
    policy = channel_policy.INTERNAL
    with wt.verified_actor(policy, "s", "88888"):
        for name in wt.TOOLS.keys() - {"wecom_todo_create"}:
            assert wt.dispatch(policy, "s", "小彬", name, {}).text == channel_policy.DENIED
            token = wt._execution.set((policy, "s", "小彬"))
            try:
                assert "无权" in ToolRegistry.get(name)({})
            finally:
                wt._execution.reset(token)
        for extra in ({}, {"names": []}, {"names": ["小彬"]}):
            result = wt.dispatch(policy, "s", "跟进", "wecom_todo_create", {"title": "跟进", **extra})
            assert "指派人" in result.text
    gw.httpx.post.assert_not_called()


@pytest.mark.parametrize("config, actor", [
    ("", "88888"), ("*", "88888"), ("*", "*"), ("88888,*", "88888"), ("88888,", "88888"),
    ("wm123", "wm123"), ("wo123", "wo123"), ("Wo123", "Wo123"), ("wr123", "wr123"),
    ("group1", "group1"),
])
def test_create_only_invalid_members(monkeypatch, config, actor):
    monkeypatch.setenv("WECOM_ALLOWED_CHAT_IDS", "group1")
    monkeypatch.setenv("WECOM_TODO_CREATE_USERIDS", config)
    with wt.verified_actor(channel_policy.INTERNAL, "s", actor):
        assert not wt.permitted(channel_policy.INTERNAL, "s")
        assert wt.dispatch(channel_policy.INTERNAL, "s", "小彬", "wecom_todo_create",
                           {"title": "跟进", "names": ["小彬"]}).text == channel_policy.DENIED
    gw.httpx.post.assert_not_called()


@pytest.mark.parametrize("name, user", [
    ("小彬", {**BOSS, "name": "吴裕彬(肆计包装·设计师:小彬)", "alias": None}),
    ("小叶", {**YE, "name": "叶梓颖（肆计包装·设计师：小叶）"}),
    ("小叶", {**YE, "name": "张三", "alias": "肆计包装·设计师：小叶"}),
])
def test_exact_alias_segments(name, user):
    gateway = Mock()
    gateway.call.return_value = {"users": [user]}
    assert wt.resolve(gateway, [name]) == {user["userid"]: user["name"]}


@pytest.mark.parametrize("result, expected", [
    ({"users": [BOSS, {"name": "王彬", "alias": "设计师：小彬", "userid": "wo2"}]}, "吴裕彬、王彬"),
    ({"users": [BOSS], "users_count": 2}, "不完整"),
    ({"users": [{**BOSS, "alias": "设计师:小彬彬"}]}, "无法唯一"),
])
def test_alias_requires_unique_complete_result(monkeypatch, result, expected):
    call = Mock(return_value=result)
    monkeypatch.setattr(gw.Gateway, "call", call)
    assert expected in run("todo_create", question="叫小彬跟进", title="跟进", names=["小彬"])
    assert call.call_count == 1


def test_create_only_cannot_replay_or_invoke_admin_tools(monkeypatch):
    monkeypatch.setenv("WECOM_TODO_CREATE_USERIDS", "88888")
    policy = channel_policy.INTERNAL
    session.SessionManager("s").save_channel_turn(
        policy, "查列表", "私密待办", tool_steps=[[{"tool": "wecom_todo_list", "args": {}, "result": "私密待办"}]]
    )
    prompts = []

    def model(messages, tools):
        prompts.extend(m.content for m in messages)
        return AIMessage(content="", tool_calls=[{"name": "wecom_todo_list", "id": "1", "args": {}}])

    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    with wt.verified_actor(policy, "s", "88888"):
        result = Agent().run_channel("查我的待办", session_id="s", channel_policy=policy)
    assert prompts and "私密待办" not in str(prompts)
    assert "wecom_todo_list" in result.blocked_tools
    gw.httpx.post.assert_not_called()


def test_create_only_requires_verified_single_chat(monkeypatch):
    monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", "88888")
    monkeypatch.setenv("WECOM_TODO_CREATE_USERIDS", "88888")
    adapter = bot.Bot(Mock(bot_id="robot"), Agent())
    body = {"chattype": "single", "aibotid": "robot", "from": {"userid": "88888"},
            "msgtype": "text", "text": {"content": "叫小彬跟进打样"}}
    for override in ({"chatid": "88888"}, {"chattype": "unknown"}, {"external_userid": "wm1"}):
        assert adapter.extract_message({"body": {**body, **override}}) is None
    with wt.verified_actor("external_customer", "s", "88888"):
        assert not wt.permitted("external_customer", "s")
    gw.httpx.post.assert_not_called()


def test_admin_permissions_take_precedence(monkeypatch):
    monkeypatch.setenv("WECOM_TODO_CREATE_USERIDS", "boss,88888")
    for policy, actor in ((channel_policy.INTERNAL, "boss"), ("web_admin", "web")):
        with wt.verified_actor(policy, "s", actor):
            schemas = wt.schemas(wt.permitted(policy, "s"))
            assert {t["function"]["name"] for t in schemas} == set(wt.TOOLS)
