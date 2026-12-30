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
            "params": {"name": "query_inventory", "arguments": {"query": "喜悦半斤库存"}},
        },
    )
    assert resumed_call.status_code == 200
    assert len(stub.calls) == 2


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

    # 4 primary console sections & legacy hashes preserved
    for label in ("渠道与终端", "大脑能力与权限", "对话回放与审计", "急停与用量"):
        assert label in polaris_src
    for legacy_hash in ("#purchase", "#uv", "#bag-silkscreen", "#qianniu-print", "#devices", "#knowledge"):
        assert legacy_hash in polaris_src
    for preserved_symbol in ("PurchaseContent", "DeviceManagement", "KnowledgePage"):
        assert preserved_symbol in polaris_src

    # Secondary confirmation dialog on kill switches
    assert "AlertDialog" in controls_src
    assert "确认紧急暂停" in controls_src
    assert "确认恢复通道" in controls_src
