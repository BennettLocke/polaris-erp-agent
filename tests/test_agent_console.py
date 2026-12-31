"""Tests for Polaris Agent Console: dynamic metadata, redaction, audit, kill-switch & UI contract."""

from __future__ import annotations

import json
from pathlib import Path
import secrets
import types

import pytest

from src.channels import http_api as api
from src.channels.base import ChannelMessage
from src.channels.wecom import bot as wecom_bot
from src.core import agent_console
from src.core.channel_agent import ChannelRunResult
from src.core.channel_policy import POLICIES
from src.core.tools.registry import ToolRegistry

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def isolated_console(tmp_path, monkeypatch):
    data_dir = tmp_path / "agent_console"
    monkeypatch.setenv("POLARIS_CONSOLE_DATA_DIR", str(data_dir))
    monkeypatch.setattr(agent_console, "CONSOLE_DATA_DIR", data_dir)
    return data_dir


@pytest.fixture
def admin_client(isolated_console, monkeypatch):
    admin_user = {
        "id": 1,
        "native_user_id": 1,
        "username": "boss",
        "display_name": "老板测试",
        "role": "admin",
        "is_admin": 1,
    }
    monkeypatch.setattr(api, "_current_web_user", lambda: admin_user)
    monkeypatch.setattr(api, "_current_web_user_is_admin", lambda: True)
    api.app.config["TESTING"] = True
    with api.app.test_client() as client:
        yield client


class _StubAgent:
    def __init__(self, reply: str = "喜悦半斤红色现有库存 38 套。", tools=("query_inventory",)):
        self.calls: list[dict] = []
        self._reply = reply
        self._tools = tuple(tools)

    def run_channel(self, user_input, user_id="default", session_id="default", *, channel_policy):
        self.calls.append({
            "user_input": user_input,
            "user_id": user_id,
            "session_id": session_id,
            "channel_policy": channel_policy,
        })
        return ChannelRunResult(
            reply=self._reply,
            denied=False,
            reason="",
            tools_called=self._tools,
            blocked_tools=(),
        )

    def run(self, user_input, user_id="default", session_id="default", *, channel_policy=None):
        self.calls.append({
            "user_input": user_input,
            "user_id": user_id,
            "session_id": session_id,
            "channel_policy": channel_policy,
        })
        return self._reply


def test_admin_only_guards(isolated_console, monkeypatch):
    api.app.config["TESTING"] = True
    # 1. Unauthenticated -> 401
    monkeypatch.setattr(api, "_current_web_user", lambda: None)
    monkeypatch.setattr(api, "_current_web_user_is_admin", lambda: False)
    with api.app.test_client() as client:
        for path in (
            "/api/agent-console/overview",
            "/api/agent-console/capabilities",
            "/api/agent-console/audit",
            "/api/agent-console/controls",
            "/api/agent-console/usage",
        ):
            res = client.get(path)
            assert res.status_code == 401, path

    # 2. Authenticated non-admin -> 403
    staff_user = {"id": 2, "native_user_id": 2, "username": "staff", "role": "staff", "is_admin": 0}
    monkeypatch.setattr(api, "_current_web_user", lambda: staff_user)
    monkeypatch.setattr(api, "_current_web_user_is_admin", lambda: False)
    with api.app.test_client() as client:
        res = client.get("/api/agent-console/overview")
        assert res.status_code == 403
        res_post = client.post("/api/agent-console/controls", json={"channel": "mcp", "paused": True})
        assert res_post.status_code == 403


def test_dynamic_capabilities_introspection_and_policy_matrix(admin_client, monkeypatch):
    # Register a temporary dynamic tool at runtime and confirm the API reflects it automatically.
    temp_tool = "temp_dynamic_readonly_probe"
    ToolRegistry.register(temp_tool, lambda: "ok", "临时动态只读探针工具")
    try:
        res = admin_client.get("/api/agent-console/capabilities")
        assert res.status_code == 200
        assert res.headers.get("Cache-Control") == "no-store"
        body = res.get_json()
        assert body["code"] == 0
        data = body["data"]

        tool_map = {t["name"]: t for t in data["tools"]}
        stats = data["tool_stats"]
        assert set(tool_map) == set(ToolRegistry.list_tools())
        assert len(data["tools"]) == len(tool_map) == stats["total"] == stats["core_registered"]
        assert stats["readonly"] + stats["controlled_write"] == stats["total"]
        assert {
            "run_print_task", "get_simple_desc", "db_query", "config_query", "config_update",
            "product_add", "workflow_order_status_update", "sales_print", "sales_print_task_list",
            "sales_print_task_done", "oss_upload", "get_warehouse_list", "inventory_query_format",
            "find_product_by_name", "purchase_add",
        }.isdisjoint(tool_map)
        assert temp_tool in tool_map
        assert tool_map[temp_tool]["description"] == "临时动态只读探针工具"
        assert tool_map[temp_tool]["access"] == "readonly"
        assert "sales_add" in tool_map and tool_map["sales_add"]["access"] == "controlled_write"
        assert "query_product_price" in tool_map and tool_map["query_product_price"]["access"] == "readonly"

        # Skills dynamically introspected from SkillEngine
        skill_keys = {s["key"] for s in data["skills"]}
        assert {"order", "inventory", "product_price", "purchase", "knowledge", "chat"}.issubset(skill_keys)

        # Policy matrix matches live channel_policy.POLICIES
        matrix = data["policy_matrix"]
        policy_keys = {p["key"] for p in matrix["policies"]}
        assert policy_keys == set(POLICIES.keys())
        assert {"internal_readonly", "external_admin", "external_customer", "qianniu_cs", "mcp_readonly"}.issubset(
            policy_keys
        )

        rows_by_tool = {row["tool"]: row for row in matrix["rows"]}
        assert stats["channel_facade"] == len(rows_by_tool.keys() - tool_map.keys())
        for policy in matrix["policies"]:
            assert policy["allowed_count"] + policy["blocked_count"] == len(tool_map.keys() | rows_by_tool.keys())
        assert rows_by_tool["search_knowledge"]["allowed_by"]["external_customer"] is True
        assert rows_by_tool["query_inventory"]["allowed_by"]["external_customer"] is False
        assert rows_by_tool["query_inventory"]["allowed_by"]["internal_readonly"] is True
        assert rows_by_tool["query_business_records"]["allowed_by"]["mcp_readonly"] is True
        assert rows_by_tool["query_business_records"]["allowed_by"]["internal_readonly"] is False

        # All write tools physically blocked across every restricted policy
        write_blocked = matrix["write_tools_blocked"]
        assert write_blocked["count"] > 0
        assert all(allowed is False for allowed in write_blocked["allowed_by"].values())
    finally:
        ToolRegistry._tools.pop(temp_tool, None)
        ToolRegistry._descriptions.pop(temp_tool, None)
        ToolRegistry._access_modes.pop(temp_tool, None)


def test_secret_redaction_in_overview_and_audit(admin_client, monkeypatch):
    mcp_token = "mcp_super_secret_" + secrets.token_hex(20)
    wecom_secret = "wecom_super_secret_987654321"
    read_token = "agent_read_super_secret_123456"

    monkeypatch.setenv("POLARIS_MCP_ENABLED", "1")
    monkeypatch.setenv("POLARIS_MCP_TOKEN", mcp_token)
    monkeypatch.setenv("WECOM_BOT_ID", "bot_test_id")
    monkeypatch.setenv("WECOM_BOT_SECRET", wecom_secret)
    monkeypatch.setenv("SJAGENT_AGENT_READ_TOKEN", read_token)

    # 1. Overview must NEVER return plaintext secrets
    overview_res = admin_client.get("/api/agent-console/overview")
    assert overview_res.status_code == 200
    raw_overview = overview_res.get_data(as_text=True)
    for secret in (mcp_token, wecom_secret, read_token):
        assert secret not in raw_overview

    mcp_ch = next(c for c in overview_res.get_json()["data"]["channels"] if c["key"] == "mcp")
    assert mcp_ch["meta"]["token_configured"] is True
    assert mcp_ch["meta"]["token_valid"] is True
    assert mcp_ch["meta"]["endpoint"] == "/mcp"

    # 2. Audit log must strictly redact credentials, tokens, and phone numbers
    ok = agent_console.record_audit_event(
        channel="mcp",
        sub_channel="ask_polaris",
        policy="mcp_readonly",
        actor_id="owner_13812345678",
        question=f"查库存 token={mcp_token} 手机 13812345678 Bearer abcdefgh123456",
        reply=f"回复包含密钥 {wecom_secret} 与 password=topsecret 与 sk_live1234567890",
        tools_called=("query_inventory",),
        elapsed_ms=128,
    )
    assert ok is True

    audit_res = admin_client.get("/api/agent-console/audit?channel=mcp")
    assert audit_res.status_code == 200
    raw_audit = audit_res.get_data(as_text=True)
    for forbidden in (mcp_token, wecom_secret, "13812345678", "topsecret", "sk_live1234567890", "abcdefgh123456"):
        assert forbidden not in raw_audit
    item = audit_res.get_json()["data"]["items"][0]
    assert "138****5678" in item["question_summary"]
    assert "[redacted]" in item["question_summary"]
    assert "[redacted]" in item["reply_summary"]
    assert item["actor_masked"].startswith("ask_polaris:")


def test_audit_retention_cap_and_fail_safe_degradation(isolated_console, monkeypatch):
    monkeypatch.setattr(agent_console, "MAX_AUDIT_ROWS", 5)
    for i in range(8):
        assert agent_console.record_audit_event(
            channel="web_chat",
            question=f"问题 {i}",
            reply=f"回复 {i}",
            elapsed_ms=10 + i,
        ) is True
    data = agent_console.query_audit_logs(limit=20)
    assert data["total"] == 5
    assert data["items"][0]["question_summary"] == "问题 7"

    # Simulate SQLite write error -> must degrade cleanly and return False without raising
    def broken_connect():
        raise RuntimeError("disk full")

    monkeypatch.setattr(agent_console, "_connect_audit", broken_connect)
    assert agent_console.record_audit_event(channel="mcp", question="q", reply="r") is False


def test_mcp_kill_switch_persists_blocks_and_recovers(admin_client, monkeypatch):
    token = "mcp_token_" + secrets.token_hex(24)
    monkeypatch.setenv("POLARIS_MCP_ENABLED", "1")
    monkeypatch.setenv("POLARIS_MCP_TOKEN", token)
    stub = _StubAgent(reply="百鑫仓喜悦半斤红色有 38 套。", tools=("query_inventory",))
    monkeypatch.setattr(api, "_agent", stub)

    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
        "Content-Type": "application/json",
    }

    # Initialize MCP session normally
    init_res = admin_client.post(
        "/mcp",
        headers=headers,
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-11-25"}},
    )
    assert init_res.status_code == 200
    session_id = init_res.headers["Mcp-Session-Id"]
    headers["Mcp-Session-Id"] = session_id

    noti_res = admin_client.post(
        "/mcp",
        headers=headers,
        json={"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}},
    )
    assert noti_res.status_code == 202

    # 1. Normal call works and writes audit + usage
    ok_call = admin_client.post(
        "/mcp",
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": "query_inventory", "arguments": {"query": "喜悦半斤库存"}},
        },
    )
    assert ok_call.status_code == 200
    assert len(stub.calls) == 1

    # 2. Pause MCP via admin control API -> persists to disk
    pause_res = admin_client.post(
        "/api/agent-console/controls",
        json={"channel": "mcp", "paused": True, "reason": "演练急停"},
    )
    assert pause_res.status_code == 200
    assert agent_console.controls_file().exists()
    persisted = json.loads(agent_console.controls_file().read_text(encoding="utf-8"))
    assert persisted["mcp"]["paused"] is True
    assert agent_console.is_channel_paused("mcp") is True

    # 3. MCP call is immediately blocked with 503 BEFORE invoking Agent
    blocked_call = admin_client.post(
        "/mcp",
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "query_inventory", "arguments": {"query": "华礼半斤库存"}},
        },
    )
    assert blocked_call.status_code == 503
    assert blocked_call.get_json()["error"]["code"] == -32001
    assert len(stub.calls) == 1  # Agent was NOT invoked!

    # 4. Observable in audit log and today usage
    audit = admin_client.get("/api/agent-console/audit?channel=mcp").get_json()["data"]
    assert audit["total"] == 2
    assert audit["items"][0]["status"] == "blocked"
    assert audit["items"][0]["reason"] == "kill_switch"
    assert audit["items"][0]["denied"] is True
    assert audit["items"][1]["status"] == "ok"
    assert audit["items"][1]["tools_called"] == ["query_inventory"]

    usage = admin_client.get("/api/agent-console/usage").get_json()["data"]
    assert usage["summary"]["total_calls"] == 2
    assert usage["summary"]["blocked_count"] == 1
    assert usage["summary"]["denied_or_failed"] == 1

    # 5. Resume MCP -> next call succeeds again
    resume_res = admin_client.post(
        "/api/agent-console/controls",
        json={"channel": "mcp", "paused": False},
    )
    assert resume_res.status_code == 200
    assert agent_console.is_channel_paused("mcp") is False

    resumed_call = admin_client.post(
        "/mcp",
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "ask_polaris", "arguments": {"query": "喜悦半斤库存"}},
        },
    )
    assert resumed_call.status_code == 200
    assert len(stub.calls) == 2
    threads = agent_console.query_threads("mcp")
    assert threads["total"] == 1
    thread = threads["items"][0]
    assert thread["message_count"] == 3
    assert session_id not in thread["thread_key"]
    assert [m["status"] for m in agent_console.thread_messages(thread["thread_key"])["items"]] == [
        "ok", "blocked", "ok"
    ]


def test_external_inbound_and_wecom_kill_switch_and_web_chat_audit(admin_client, monkeypatch):
    read_token = "inbound_secret_" + secrets.token_hex(12)
    monkeypatch.setenv("SJAGENT_AGENT_READ_TOKEN", read_token)
    stub = _StubAgent(reply="标准回复内容", tools=("search_knowledge",))
    monkeypatch.setattr(api, "_agent", stub)

    # --- External Inbound (/api/channel/inbound) ---
    inbound_payload = {
        "channel": "qianniu_desktop",
        "policy": "qianniu_cs",
        "chat_id": "chat_qn_1",
        "sender_id": "buyer_01",
        "sender_name": "买家甲",
        "content": "请问礼盒材质是什么？",
    }
    inbound_headers = {"Authorization": f"Bearer {read_token}"}

    # Pause external_inbound
    assert admin_client.post(
        "/api/agent-console/controls",
        json={"channel": "external_inbound", "paused": True},
    ).status_code == 200

    blocked = admin_client.post("/api/channel/inbound", headers=inbound_headers, json=inbound_payload)
    assert blocked.status_code == 503
    assert blocked.get_json()["reason"] == "kill_switch"
    assert len(stub.calls) == 0

    # Resume external_inbound
    assert admin_client.post(
        "/api/agent-console/controls",
        json={"channel": "external_inbound", "paused": False},
    ).status_code == 200

    allowed = admin_client.post("/api/channel/inbound", headers=inbound_headers, json=inbound_payload)
    assert allowed.status_code == 200
    assert allowed.get_json()["ok"] is True
    assert len(stub.calls) == 1

    # --- WeCom Bot ---
    monkeypatch.setenv("WECOM_ALLOW_INTERNAL_DM", "1")
    fake_client = types.SimpleNamespace(bot_id="aibot_1")
    bot = wecom_bot.Bot(fake_client, stub)
    msg = ChannelMessage(
        "zhangsan",
        wecom_bot.session_key("zhangsan"),
        "查一下喜悦半斤库存",
        [],
        "wecom",
        {
            "body": {
                "chattype": "single",
                "aibotid": "aibot_1",
                "from": {"userid": "zhangsan"},
            }
        },
        None,
        False,
    )

    assert admin_client.post(
        "/api/agent-console/controls",
        json={"channel": "wecom", "paused": True},
    ).status_code == 200
    paused_reply = bot.handle_message(msg)
    assert "暂停" in paused_reply
    assert len(stub.calls) == 1

    assert admin_client.post(
        "/api/agent-console/controls",
        json={"channel": "wecom", "paused": False},
    ).status_code == 200
    ok_reply = bot.handle_message(msg)
    assert ok_reply == "标准回复内容"
    assert len(stub.calls) == 2

    # --- Web Chat (/api/agent/chat) ---
    chat_res = admin_client.post(
        "/api/agent/chat",
        json={"message": "你好北极星", "session_id": "web_test_1"},
    )
    assert chat_res.status_code == 200

    # Verify all channels appear in today usage
    usage = admin_client.get("/api/agent-console/usage").get_json()["data"]
    by_ch = {row["channel"]: row for row in usage["by_channel"]}
    assert by_ch["external_inbound"]["total_calls"] == 2
    assert by_ch["external_inbound"]["blocked_count"] == 1
    assert by_ch["wecom"]["total_calls"] == 2
    assert by_ch["wecom"]["blocked_count"] == 1
    assert by_ch["web_chat"]["total_calls"] == 1
    assert agent_console.query_threads("external_inbound")["items"][0]["message_count"] == 2
    assert agent_console.query_threads("wecom_dm")["items"][0]["thread_key"] == "wecom_dm:zhangsan"


def test_polaris_console_frontend_contract():
    app_src = (ROOT / "apps" / "admin" / "src" / "App.tsx").read_text(encoding="utf-8")
    polaris_src = (ROOT / "apps" / "admin" / "src" / "PolarisPage.tsx").read_text(encoding="utf-8")
    controls_src = (
        ROOT / "apps" / "admin" / "src" / "components" / "business" / "polaris" / "controls-usage-panel.tsx"
    ).read_text(encoding="utf-8")

    # Navigation & title renamed to 北极星智能体, preserving /admin/purchase alias
    assert 'label: "北极星智能体"' in app_src
    assert 'title: "北极星智能体"' in app_src
    assert 'if (route === "purchase") return "polaris";' in app_src

    # Three sections, preserving existing operating views and deep links
    for label in ("总览与开关", "对话记录", "权限与知识库"):
        assert label in polaris_src
    purchase_src = (ROOT / "apps/admin/src/PurchasePage.tsx").read_text(encoding="utf-8")
    for legacy_hash in ("#audit", "#controls", "#brain", "#purchase", "#uv", "#bag-silkscreen", "#qianniu-print", "#devices", "#knowledge"):
        assert legacy_hash in polaris_src + purchase_src
    for preserved_symbol in ("PurchaseContent", "DeviceManagement", "KnowledgePage"):
        assert preserved_symbol in polaris_src

    # Secondary confirmation dialog on kill switches
    assert "AlertDialog" in controls_src
    assert "确认紧急暂停" in controls_src
    assert "确认恢复通道" in controls_src


def test_client_display_names():
    import re

    assert agent_console.CHANNEL_LABELS["external_inbound"] == "智能体客户端"
    assert agent_console.THREAD_LABELS["external_inbound"] == "智能体客户端"
    sources = [ROOT / "src/core/agent_console.py", *(ROOT / "apps/admin/src").rglob("*.ts*")]
    for source in sources:
        assert not re.search(r"\bB\s*(?:机|工位|端|电脑|心跳|已同步|暂无回执)", source.read_text(encoding="utf-8")), source


THREADS = "/api/agent-console/threads"


def test_threads_upgrade_legacy_rows_in_place(isolated_console):
    import sqlite3
    from concurrent.futures import ThreadPoolExecutor
    from contextlib import closing

    with closing(sqlite3.connect(agent_console.audit_db_path())) as db, db:
        db.execute("""CREATE TABLE agent_audit_log(
            id INTEGER PRIMARY KEY, created_at TEXT, biz_date TEXT, channel TEXT, sub_channel TEXT,
            policy TEXT, actor_masked TEXT, question_summary TEXT, tools_called_json TEXT,
            blocked_tools_json TEXT, denied INTEGER, status TEXT, reason TEXT, elapsed_ms INTEGER,
            reply_summary TEXT)""")
        db.execute("""INSERT INTO agent_audit_log VALUES
            (41,'2026-01-01','2026-01-01','wecom','wecom_group','','wecom_group:aaa',
            '旧记录 13812345678','broken','[]',0,'ok','',3,'早上好')""")
    with ThreadPoolExecutor(4) as pool:
        groups = list(pool.map(lambda _: agent_console.query_threads(), range(8)))
    assert all(g["total"] == 1 for g in groups)
    item = groups[0]["items"][0]
    assert item["channel"] == "wecom_group" and "历史" in item["display_name"]
    old = agent_console.thread_messages(item["thread_key"])["items"][0]
    assert old["question"] == "旧记录 138****5678" and old["tools_called"] == []
    assert old["reply"] == "早上好" and old["id"] == 41
    assert agent_console.record_audit_event(channel="mcp", actor_id="one", question="新记录")
    assert agent_console.query_threads()["total"] == 2


@pytest.mark.parametrize("user,expected", [(None, 401), ({"id": 5, "role": "staff"}, 403)])
def test_thread_admin_only(isolated_console, monkeypatch, user, expected):
    monkeypatch.setattr(api, "_current_web_user", lambda: user)
    monkeypatch.setattr(api, "_current_web_user_is_admin", lambda: False)
    client = api.app.test_client()
    for response in (client.get(THREADS), client.get(THREADS + "/wecom_dm:someone/messages"),
                     client.post(THREADS + "/alias", json={"thread_key": "wecom_dm:someone", "alias": "甲"})):
        assert response.status_code == expected
        assert response.headers["Cache-Control"] == "no-store"


def test_wecom_real_identity_group_and_alias(admin_client, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from urllib.parse import quote
    from src.channels.wecom import groups

    monkeypatch.setenv("WECOM_ALLOW_INTERNAL_DM", "1")
    monkeypatch.delenv("WECOM_ALLOWED_USER_IDS", raising=False)
    monkeypatch.setenv("WECOM_ALLOWED_CHAT_IDS", "room/1")
    state = {}
    groups.apply(state, "event", "room/1", "排产群")
    monkeypatch.setattr(wecom_bot, "groups", lambda action, chat: groups.apply(state, action, chat))
    bot = wecom_bot.Bot(types.SimpleNamespace(bot_id="test"), _StubAgent())
    for room in (None, "room/1"):
        for user, name in (("a", "张工"), ("b", "李工"), ("a", "")):
            body = {"aibotid": "test", "chatid": room, "chattype": "group" if room else "single",
                    "from": {"userid": user, "name": name}, "msgtype": "text", "text": {"content": user + "提问"}}
            bot.handle_message(bot.extract_message({"body": body}))

    def get(path=""):
        r = admin_client.get(THREADS + path)
        assert r.status_code == 200 and r.headers["Cache-Control"] == "no-store"
        return r.get_json()["data"]

    def alias(key, value):
        r = admin_client.post(THREADS + "/alias", json={"thread_key": key, "alias": value})
        assert r.status_code == 200 and r.headers["Cache-Control"] == "no-store"

    assert get()["total"] == 3
    assert get("?channel=wecom_dm&limit=1&page=2")["items"][0]["display_name"] == "李工"
    assert get("?q=张工")["items"][0]["message_count"] == 2
    assert get("?channel=wecom_group")["items"][0]["display_name"] == "排产群"
    group_path = "/" + quote("wecom_group:room/1", safe="") + "/messages"
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(lambda n: agent_console.set_thread_alias("wecom_dm:" + n, "成员" + n), ["a", "b"]))
    alias("wecom_dm:a", "小张")
    alias("wecom_group:room/1", "生产一组")
    assert get("?q=小张")["items"][0]["target_id"] == "a"
    assert get("?q=生产一组")["items"][0]["message_count"] == 3
    turns = get(group_path)["items"]
    assert [m["sender_display_name"] for m in turns] == ["小张", "成员b", "小张"]
    assert [m["sender_id"] for m in turns] == ["a", "b", "a"]
    alias("wecom_dm:a", "")
    assert get(group_path)["items"][0]["sender_display_name"] == "张工"
    assert admin_client.post(THREADS + "/alias", json={"thread_key": "wecom_dm:b"}).status_code == 400


def test_web_stream_and_normal_share_thread_and_pause(admin_client, monkeypatch):
    stub = _StubAgent()
    monkeypatch.setattr(api, "_agent", stub)
    for pause in [False, True]:
        agent_console.set_channel_control("web_chat", pause)
        for endpoint in ("/api/agent/chat", "/api/agent/chat/stream"):
            r = admin_client.post(endpoint, json={"message": "查库存", "session_id": "shared"}, buffered=True)
            assert r.status_code == (503 if pause else 200)
    assert len(stub.calls) == 2
    thread, = agent_console.query_threads()["items"]
    assert thread["message_count"] == 4
    assert [m["reason"] for m in agent_console.thread_messages(thread["thread_key"])["items"]] == [
        "", "", "kill_switch", "kill_switch"
    ]


def test_threads_full_context_redacted_and_independent(admin_client, monkeypatch):
    forbidden = ["13812345678", "inline_credential"]
    for var in ("POLARIS_MCP_TOKEN", "WECOM_BOT_SECRET", "SJAGENT_AGENT_READ_TOKEN"):
        secret = secrets.token_hex(20)
        forbidden.append(secret)
        monkeypatch.setenv(var, secret)
    sensitive = "13812345678 WECOM_BOT_SECRET=inline_credential " + " ".join(forbidden[2:])
    for channel in ("web_chat", "mcp", "external_inbound"):
        for target in ("one", "two"):
            for i in range(2):
                assert agent_console.record_audit_event(
                    channel=channel, sub_channel=("ask_polaris", "query_inventory")[i],
                    actor_id=target, sender_name=sensitive, sender_id=sensitive, chat_title=sensitive,
                    question=f"{target} 第{i}轮 " + sensitive, reply="说明" * 200 + "\n末尾 " + sensitive,
                    tools_called=["query_inventory", forbidden[-1]], blocked_tools=["sales_add"],
                    denied=True, elapsed_ms=211,
                )
    res = admin_client.get(THREADS)
    assert res.json["data"]["total"] == 6
    for entry in res.json["data"]["items"]:
        key = entry["thread_key"]
        saved = admin_client.post(THREADS + "/alias", json={"thread_key": key, "alias": forbidden[-1]})
        turns = admin_client.get(f"{THREADS}/{key}/messages")
        for r in (res, saved, turns):
            assert r.status_code == 200
            assert not any(value in r.get_data(as_text=True) for value in forbidden)
        first, second = turns.json["data"]["items"]
        assert first["question"].startswith(entry["target_id"] + " 第0轮")
        assert second["question"].startswith(entry["target_id"] + " 第1轮")
        assert "\n末尾" in first["reply"] and first["elapsed_ms"] == 211
        assert first["denied"] and first["blocked_tools"] == ["sales_add"]
    assert all(x.encode() not in agent_console.audit_db_path().read_bytes() for x in forbidden)


def test_wecom_failed_turn_preserves_error_and_redacts(isolated_console, monkeypatch):
    monkeypatch.setenv("WECOM_ALLOW_INTERNAL_DM", "1")
    monkeypatch.delenv("WECOM_ALLOWED_USER_IDS", raising=False)

    def fail(*args, **kwargs):
        raise RuntimeError("private details")

    bot = wecom_bot.Bot(types.SimpleNamespace(bot_id="bot"), types.SimpleNamespace(run_channel=fail))
    msg = bot.extract_message({"body": {
        "aibotid": "bot", "chattype": "single", "from": {"userid": "test"},
        "msgtype": "text", "text": {"content": "查 13812345678"},
    }})
    with pytest.raises(RuntimeError):
        bot.handle_message(msg)
    turn, = agent_console.thread_messages("wecom_dm:test")["items"]
    assert turn["status"] == "error"
    assert turn["question"] == "查 138****5678" and "private details" not in str(turn)
