"""Phase 2 tests for Polaris Agent Console:
1. Website dialog (/api/agent/chat & /api/agent/chat/stream) unified true Agent (web_admin)
   - Multi-tool combo queries (inventory + price + workflow orders + sjwiki rules)
   - Multi-turn context & /api/agent/history synchronization
   - Controlled write confirmation guard (zero unconfirmed DB writes) & legacy skill bridge
   - Real tool_called + elapsed_ms audit & today usage recording
   - Security isolation (/api/channel/inbound rejects web_admin; zero secret leakage)
2. Design-image order closed loop (atomic creation or correction -> sales confirmation)
3. WeCom zero-secret heartbeat file (atomic 0600 write, fresh online / timeout / disconnected / paused / zero secrets)
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import stat
import threading
import types
from unittest.mock import AsyncMock, Mock

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
import pytest

from src.channels import http_api as api
from src.channels.wecom import bot as wecom_bot
from src.channels.wecom import ws_client
from src.core import agent_console, channel_policy, llm, session as session_mod, wecom_readonly
from src.core.agent import Agent
from src.engine.native_db import NativeDBClient


def _today_ts() -> str:
    try:
        from zoneinfo import ZoneInfo

        now = datetime.now(ZoneInfo("Asia/Shanghai"))
    except Exception:
        now = datetime.now(timezone(timedelta(hours=8)))
    return now.strftime("%Y-%m-%d 10:15:00")


@pytest.fixture
def phase2_env(tmp_path, monkeypatch):
    """Isolated sessions, console data dir, wiki dir, admin auth, and in-memory SQLite ERP DB."""
    console_dir = tmp_path / "agent_console"
    session_dir = tmp_path / "sessions"
    upload_dir = tmp_path / "uploads"
    wiki_dir = tmp_path / "sjwiki"
    (wiki_dir / "rules").mkdir(parents=True, exist_ok=True)
    (wiki_dir / "index.md").write_text(
        "# 肆计包装知识库总目录\n- `rules/delivery.md`: 定制礼盒与UV工单交期规则\n",
        encoding="utf-8",
    )
    (wiki_dir / "rules" / "delivery.md").write_text(
        "# 定制交期规则\n普通现货礼盒当日可发；UV 与丝印定制工单常规 2-3 个工作日交付，加急需厂长确认。\n",
        encoding="utf-8",
    )

    monkeypatch.setenv("POLARIS_CONSOLE_DATA_DIR", str(console_dir))
    monkeypatch.setenv("SJWIKI_DIR", str(wiki_dir))
    monkeypatch.delenv("POLARIS_WECOM_STATUS_FILE", raising=False)
    monkeypatch.delenv("WECOM_STATUS_FILE", raising=False)
    monkeypatch.setattr(agent_console, "CONSOLE_DATA_DIR", console_dir)
    monkeypatch.setattr(session_mod, "HISTORY_DIR", session_dir)
    monkeypatch.setattr(api, "UPLOAD_DIR", upload_dir)

    admin_user = {
        "id": 1,
        "native_user_id": 1,
        "username": "boss",
        "display_name": "老板",
        "role": "admin",
        "is_admin": 1,
    }
    monkeypatch.setattr(api, "_current_web_user", lambda: admin_user)
    monkeypatch.setattr(api, "_current_web_user_is_admin", lambda: True)
    monkeypatch.setattr(api, "_has_permission", lambda *_a, **_kw: True)
    monkeypatch.setattr(api, "_validate_saved_image", lambda *_a, **_kw: None)

    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.create_function("LOCATE", 2, lambda part, text: text.find(part) + 1)
    conn.create_function("CONCAT_WS", -1, lambda sep, *parts: sep.join(filter(None, parts)))
    conn.create_function("REGEXP", 2, lambda regex, text: bool(re.search(regex, text)))
    today_ts = _today_ts()
    conn.executescript(
        f"""
        CREATE TABLE product_spu(id, title, series, size_label, status, deleted_at, note);
        CREATE TABLE product_sku(
            id, spu_id, sku_no, color, unit_id, retail_price, search_text,
            status, is_listed, is_sellable, case_pack_qty, bag_type, tea_type, material_type, deleted_at
        );
        CREATE TABLE inventory_balance(sku_id, warehouse_id, unit_id, available_qty);
        CREATE TABLE warehouse(id, name);
        CREATE TABLE product_unit(id, name);
        CREATE TABLE product_alias(target_id, target_type, is_enabled, alias, normalized_alias);
        CREATE TABLE workflow_order(
            id, workflow_no, customer_name_snapshot, customer_phone_snapshot,
            goods_name_snapshot, color_snapshot, quantity, is_screen_print,
            is_made, is_delivered, status, remark, created_at, deleted_at
        );
        CREATE TABLE sales_order(
            id, sales_no, customer_name_snapshot, status, total_quantity,
            goods_amount, receivable_amount, sales_at, deleted_at
        );

        INSERT INTO warehouse VALUES (1, '自己店里'), (2, '百鑫仓库');
        INSERT INTO product_unit VALUES (1, '套');

        INSERT INTO product_spu VALUES (1, '【喜悦】半斤', '喜悦', '半斤', 'active', NULL, NULL);
        INSERT INTO product_sku VALUES
          (88, 1, 'SJ1097', '红色', 1, 12.50, '喜悦半斤红色', 'active', 1, 1, 20, NULL, NULL, NULL, NULL),
          (89, 1, 'SJ1098', '黄色', 1, 13.00, '喜悦半斤黄色', 'active', 1, 1, 20, NULL, NULL, NULL, NULL);
        INSERT INTO inventory_balance VALUES
          (88, 1, 1, 14),
          (88, 2, 1, 24),
          (89, 1, 1, 9),
          (89, 2, 1, 31);
        INSERT INTO workflow_order VALUES
          (501, 'WF-UV-501', '茶缘茶业', '13800001111', '【喜悦】半斤', '红色', 30, 0, 0, 0, 'pending', 'UV工艺加急', '{today_ts}', NULL);
        INSERT INTO sales_order VALUES
          (601, 'SO-2026-601', '茶缘茶业', 'confirmed', 20, 260.00, 260.00, '{today_ts}', NULL);
        """
    )

    db = NativeDBClient()
    lock = threading.Lock()

    def _query(sql, args=()):
        with lock:
            return [dict(r) for r in conn.execute(sql.replace("%s", "?"), args or ())]

    db.query = Mock(side_effect=_query)
    monkeypatch.setattr(wecom_readonly, "get_native_db_client", lambda: db)
    monkeypatch.setattr(api, "_agent", Agent())
    api.app.config["TESTING"] = True

    with api.app.test_client() as client:
        yield types.SimpleNamespace(
            client=client,
            db=db,
            conn=conn,
            tmp_path=tmp_path,
            console_dir=console_dir,
            session_dir=session_dir,
        )
    conn.close()


# ---------------------------------------------------------------------------
# Goal 1: Website Dialog Unified New Brain (ChannelAgent / web_admin)
# ---------------------------------------------------------------------------

def test_web_chat_combo_query_multi_tool_and_audit_usage(phase2_env, monkeypatch):
    """Single message queries inventory + catalog price + today UV orders + sjwiki rules via unified brain."""
    seen_rounds = []

    def fake_llm(messages, tools=None):
        seen_rounds.append([t["function"]["name"] for t in (tools or [])])
        tool_msgs = [m for m in messages if isinstance(m, ToolMessage)]
        if not tool_msgs:
            return AIMessage(
                content="",
                tool_calls=[
                    {"id": "c1", "name": "query_inventory", "args": {"query": "喜悦半斤"}},
                    {"id": "c2", "name": "query_product_price", "args": {"query": "喜悦半斤"}},
                    {"id": "c3", "name": "query_workflow_orders", "args": {"keyword": "UV", "today_only": True}},
                    {"id": "c4", "name": "read_wiki_index", "args": {}},
                ],
            )
        if not any(m.name == "read_wiki_doc" for m in tool_msgs):
            return AIMessage(
                content="",
                tool_calls=[{"id": "c5", "name": "read_wiki_doc", "args": {"path": "rules/delivery.md"}}],
            )
        # Synthesize all real tool outputs
        by_name = {m.name: m.content for m in tool_msgs}
        return AIMessage(
            content=(
                f"库存：{by_name['query_inventory']}\n"
                f"售价：{by_name['query_product_price']}\n"
                f"今日UV工单：{by_name['query_workflow_orders']}\n"
                f"交期规则：{by_name['read_wiki_doc']}"
            )
        )

    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_llm)

    res = phase2_env.client.post(
        "/api/agent/chat",
        json={
            "session_id": "combo_s1",
            "message": "帮我一次查下喜悦半斤库存、标准售价、今天的 UV 工单，还有知识库里的定制交期规则",
        },
    )
    assert res.status_code == 200
    body = res.get_json()
    assert body["code"] == 0
    reply = body["data"]["response"]
    assert "38" in reply or "24" in reply  # inventory
    assert "12.50" in reply  # price
    assert "WF-UV-501" in reply  # workflow order
    assert "2-3 个工作日" in reply  # sjwiki rule
    assert set(body["data"]["tools_called"]) == {
        "query_inventory",
        "query_product_price",
        "query_workflow_orders",
        "read_wiki_index",
        "read_wiki_doc",
    }

    # Verify audit log & today usage record real tools_called and elapsed_ms
    audit = phase2_env.client.get("/api/agent-console/audit?channel=web_chat").get_json()["data"]
    assert audit["total"] == 1
    item = audit["items"][0]
    assert item["policy"] == "web_admin"
    assert set(item["tools_called"]) == {
        "query_inventory",
        "query_product_price",
        "query_workflow_orders",
        "read_wiki_index",
        "read_wiki_doc",
    }
    assert item["status"] == "ok"

    # Verify /api/agent/history stays synchronized
    hist = phase2_env.client.get("/api/agent/history?session_id=combo_s1").get_json()["data"]["history"]
    assert len(hist) == 2
    assert hist[0]["role"] == "user"
    assert "2-3 个工作日" in hist[1]["content"]

    # Verify overview card reflects ChannelAgent & web_admin
    overview = phase2_env.client.get("/api/agent-console/overview").get_json()["data"]
    web_card = next(c for c in overview["channels"] if c["key"] == "web_chat")
    assert web_card["policy"] == "web_admin"
    assert web_card["meta"]["engine"] == "ChannelAgent"
    assert web_card["meta"]["tool_count"] == len(channel_policy.WEB_ADMIN_TOOLS)


def test_web_chat_stream_uses_unified_brain_and_records_audit(phase2_env, monkeypatch):
    def fake_llm(messages, tools=None):
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content=f"流式回复：\n{messages[-1].content}")
        return AIMessage(
            content="",
            tool_calls=[{"id": "s1", "name": "query_inventory", "args": {"query": "喜悦半斤"}}],
        )

    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_llm)
    res = phase2_env.client.post(
        "/api/agent/chat/stream",
        json={"session_id": "stream_s1", "message": "查下喜悦半斤库存"},
    )
    assert res.status_code == 200
    raw = res.get_data(as_text=True)
    assert '"type": "token"' in raw
    assert '"type": "done"' in raw
    assert "query_inventory" in raw

    audit = phase2_env.client.get("/api/agent-console/audit?channel=web_chat").get_json()["data"]
    assert audit["items"][0]["sub_channel"] == "web_stream"
    assert audit["items"][0]["policy"] == "web_admin"
    assert audit["items"][0]["tools_called"] == ["query_inventory"]


def test_web_admin_blocks_raw_write_tools_and_unconfirmed_commits(phase2_env, monkeypatch):
    """Defense-in-depth: raw DB write tools and premature commits are physically blocked."""
    # 1. LLM attempts raw sales_add -> physically blocked
    def hallucinate_raw_write(messages, tools=None):
        assert "sales_add" not in [t["function"]["name"] for t in (tools or [])]
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content="无法直接写入，需走确认流程。")
        return AIMessage(content="", tool_calls=[{"id": "bad1", "name": "sales_add", "args": {"customer_id": 1}}])

    monkeypatch.setattr(llm, "llm_chat_with_tools", hallucinate_raw_write)
    res = phase2_env.client.post(
        "/api/agent/chat",
        json={"session_id": "guard_s1", "message": "直接帮我改库扣库存"},
    )
    assert res.status_code == 200
    audit = phase2_env.client.get("/api/agent-console/audit?channel=web_chat").get_json()["data"]
    assert "sales_add" in audit["items"][0]["blocked_tools"]

    names = {schema["function"]["name"] for schema in channel_policy.get_web_admin_tool_schemas()}
    assert names == channel_policy.WEB_ADMIN_TOOLS
    assert not any("design_order_draft" in name for name in names)


def test_inbound_gateway_physically_rejects_web_admin_policy(phase2_env, monkeypatch):
    token = "read_tok_" + secrets.token_hex(12)
    monkeypatch.setenv("SJAGENT_AGENT_READ_TOKEN", token)
    res = phase2_env.client.post(
        "/api/channel/inbound",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "channel": "external_bot",
            "policy": "web_admin",
            "chat_id": "c1",
            "sender_id": "u1",
            "sender_name": "External",
            "content": "查库存",
        },
    )
    assert res.status_code == 400
    assert res.get_json()["error"] == "invalid_channel_or_policy"


# ---------------------------------------------------------------------------
# Goal 3: WeCom Zero-Secret Heartbeat Status Sync
# ---------------------------------------------------------------------------

def test_wecom_heartbeat_atomic_0600_zero_secret_and_states(phase2_env, monkeypatch):
    """Independent WeCom process writes 0600 zero-secret heartbeat; main process reads online/timeout/offline."""
    status_path = phase2_env.tmp_path / "custom_wecom" / "wecom_status.json"
    monkeypatch.setenv("POLARIS_WECOM_STATUS_FILE", str(status_path))

    # Main process intentionally has ZERO WeCom secrets in its env!
    secret_val = "wecom_top_secret_" + secrets.token_hex(16)
    bot_id_val = "wecom_bot_id_secret_99"
    monkeypatch.delenv("WECOM_BOT_SECRET", raising=False)
    monkeypatch.delenv("WECOM_BOT_ID", raising=False)
    monkeypatch.setenv("WECOM_ALLOW_INTERNAL_DM", "1")
    monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", "alice_uid,bob_uid")

    # 1. WeCom bot publishes fresh connected heartbeat
    fake_client = types.SimpleNamespace(bot_id=bot_id_val, secret=secret_val)
    monkeypatch.setattr(
        wecom_bot,
        "groups",
        lambda action="list": {"allowed": ["grp_1", "grp_2", "grp_3"], "registered": ["grp_1", "grp_2", "grp_3", "grp_4"]},
    )
    bot_instance = wecom_bot.Bot(fake_client, object())
    written = bot_instance.report_status(ws_connected=True, status="online")
    assert written == status_path
    assert status_path.exists()

    # Verify 0600 permissions and 0 plaintext secrets/IDs on disk
    mode = stat.S_IMODE(status_path.stat().st_mode)
    assert mode == 0o600
    raw_file = status_path.read_text(encoding="utf-8")
    for forbidden in (secret_val, bot_id_val, "alice_uid", "bob_uid"):
        assert forbidden not in raw_file
    parsed_file = json.loads(raw_file)
    assert parsed_file["ws_connected"] is True
    assert parsed_file["authorized_groups_count"] == 3
    assert parsed_file["allow_internal_dm"] is True
    assert parsed_file["secret_configured"] is True

    # 2. Main process overview reads fresh heartbeat -> online (NOT unconfigured!) and 0 secrets in HTTP JSON
    res = phase2_env.client.get("/api/agent-console/overview")
    assert res.status_code == 200
    raw_http = res.get_data(as_text=True)
    for forbidden in (secret_val, bot_id_val, "alice_uid", "bob_uid"):
        assert forbidden not in raw_http
    wecom_card = next(c for c in res.get_json()["data"]["channels"] if c["key"] == "wecom")
    assert wecom_card["status"] == "online"
    assert wecom_card["meta"]["authorized_groups"] == 3
    assert wecom_card["meta"]["registered_groups"] == 4
    assert wecom_card["meta"]["dm_enabled"] is True
    assert "2 人" in wecom_card["meta"]["dm_mode"]
    assert wecom_card["meta"]["heartbeat_state"] == "fresh"
    assert "隔离" in wecom_card["meta"]["secret_mask"]

    # 3. Disconnected (ws_connected=False, fresh timestamp) -> offline (NOT unconfigured!)
    bot_instance.report_status(ws_connected=False, status="reconnecting")
    res_off = phase2_env.client.get("/api/agent-console/overview")
    wecom_off = next(c for c in res_off.get_json()["data"]["channels"] if c["key"] == "wecom")
    assert wecom_off["status"] == "offline"
    assert wecom_off["meta"]["heartbeat_state"] == "disconnected"

    # 4. Stale heartbeat (> 180s) -> heartbeat_timeout (NOT unconfigured!)
    stale_payload = json.loads(status_path.read_text(encoding="utf-8"))
    stale_ts = int(stale_payload["updated_ts"]) - 300
    stale_payload["ws_connected"] = True
    stale_payload["updated_ts"] = stale_ts
    stale_payload["updated_at"] = "2026-01-01T00:00:00+08:00"
    status_path.write_text(json.dumps(stale_payload), encoding="utf-8")

    res_stale = phase2_env.client.get("/api/agent-console/overview")
    wecom_stale = next(c for c in res_stale.get_json()["data"]["channels"] if c["key"] == "wecom")
    assert wecom_stale["status"] == "heartbeat_timeout"
    assert wecom_stale["meta"]["heartbeat_state"] == "timeout"

    # 5. Paused kill-switch overrides status to paused while keeping heartbeat info
    phase2_env.client.post("/api/agent-console/controls", json={"channel": "wecom", "paused": True})
    res_paused = phase2_env.client.get("/api/agent-console/overview")
    wecom_paused = next(c for c in res_paused.get_json()["data"]["channels"] if c["key"] == "wecom")
    assert wecom_paused["status"] == "paused"
    assert wecom_paused["paused"] is True


def test_ws_client_publishes_status_on_subscribe_and_ping(monkeypatch):
    """ws_client.Client notifies on_status after subscribe and periodic ping."""
    events: list[tuple[bool, str]] = []

    def on_status(*, ws_connected: bool, status: str):
        events.append((ws_connected, status))

    client = ws_client.Client("bot_id_1", "bot_secret_1", on_status=on_status)
    calls = []

    async def fake_command(cmd, body=None, req_id=None):
        calls.append(cmd)
        return {"errcode": 0}

    sleep_count = 0

    async def fake_sleep(_sec):
        nonlocal sleep_count
        sleep_count += 1
        if sleep_count >= 2:
            raise asyncio.CancelledError()

    monkeypatch.setattr(client, "command", fake_command)
    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(client.heartbeat())

    assert calls == ["aibot_subscribe", "ping"]
    assert events == [(True, "online"), (True, "online")]


def test_legacy_write_skill_bridge_requires_explicit_confirmation(phase2_env, monkeypatch):
    """prepare_erp_write_action stages confirmation (0 writes); execute_pending_write_action requires confirm."""
    created_calls = []

    def fake_save_tool(self, tool_name, **kwargs):
        created_calls.append((tool_name, kwargs))
        return {"code": 0, "data": 777}

    monkeypatch.setattr("src.core.tools.caller.ToolCaller.call", fake_save_tool)

    def fake_llm(messages, tools=None):
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content=messages[-1].content)
        user_text = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        if user_text == "确认":
            return AIMessage(content="", tool_calls=[{
                "id": "exec_1",
                "name": "execute_pending_write_action",
                "args": {"decision": "confirm"},
            }])
        return AIMessage(content="", tool_calls=[{
            "id": "prep_1",
            "name": "prepare_erp_write_action",
            "args": {"action_type": "workflow", "request_text": "创建工作流订单 客户：老王 商品喜悦半斤 红色 6套"},
        }])

    model = Mock(side_effect=fake_llm)
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)

    # Turn 1: prepare -> stages pending confirmation, ZERO DB writes
    r1 = phase2_env.client.post(
        "/api/agent/chat",
        json={"session_id": "bridge_s1", "message": "帮我创建工作流订单 客户：老王 商品喜悦半斤 红色 6套"},
    )
    assert r1.status_code == 200
    assert model.call_count == 1
    assert created_calls == []
    assert r1.get_json()["data"]["session"]["pending_action"] == "confirm_create_workflow_order"

    # Turn 2: explicit confirmation -> executes workflow_order_save once
    r2 = phase2_env.client.post(
        "/api/agent/chat",
        json={"session_id": "bridge_s1", "message": "确认"},
    )
    assert r2.status_code == 200
    assert model.call_count == 1
    assert len(created_calls) == 1
    assert created_calls[0][0] == "workflow_order_save"
    assert created_calls[0][1]["customer_name"] == "老王"
    assert created_calls[0][1]["order_quantity"] == 6
    assert r2.get_json()["data"]["session"]["has_pending"] is False


def test_web_admin_scrubs_secrets_but_preserves_business_prices(phase2_env, monkeypatch):
    secret = "wecom_secret_must_never_leak_99999"
    monkeypatch.setenv("WECOM_BOT_SECRET", secret)

    def fake_llm(messages, tools=None):
        return AIMessage(content=f"喜悦半斤标准售价 12.50 元/套，测试防泄露 {secret}")

    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_llm)
    res = phase2_env.client.post(
        "/api/agent/chat",
        json={"session_id": "scrub_s1", "message": "查下售价"},
    )
    assert res.status_code == 200
    reply = res.get_json()["data"]["response"]
    assert "12.50 元/套" in reply
    assert secret not in reply
    assert "[redacted]" in reply


@pytest.fixture
def web_http(phase2_env):
    """Exercise actual multipart, JSON and SSE on an ephemeral loopback server."""
    import requests
    from werkzeug.serving import make_server

    server = make_server("127.0.0.1", 0, api.app)
    thread = threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True)
    thread.start()
    with requests.Session() as client:
        client.trust_env = False

        def post(path, **kwargs):
            response = client.post(f"http://127.0.0.1:{server.server_port}/api/{path}", timeout=5, **kwargs)
            assert response.status_code == 200, response.text
            if path.endswith("/stream"):
                events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
                assert events[-1]["type"] == "done"
                return {**events[-1], "response": "".join(e.get("text", "") for e in events)}
            assert response.json()["code"] == 0
            return response.json()["data"]

        try:
            yield post
        finally:
            server.shutdown()
            thread.join()
            server.server_close()


@pytest.fixture
def image_erp(monkeypatch):
    """Keep both real workflows and ToolCaller, replace only recognition and ERP I/O."""
    from src.core.tools.registry import ToolRegistry
    from src.services.business import workflow

    sku = {"id": 1208, "title": "【测试】3小盒", "color": "黑色", "spec": "黑色", "unit_id": 1,
           "is_stock_item": 1, "purchase_policy": "order_qty", "base": [{"unit_id": 1, "unit_name": "套"}]}
    erp = types.SimpleNamespace(sku=sku, stock=40, qty=30, missing="", writes=[], inventory=[])

    def recognize(*args):
        parsed = {"product_id": sku["id"], "customer_name": "测试客户", "goods_name": sku["title"],
                  "color": sku["color"], "quantity": erp.qty, "unit": "套"}
        parsed.pop(erp.missing, None)
        return {"parsed": parsed, "workflow_order_payload": {
            "customer": parsed["customer_name"], "goods_name": sku["title"], "color": parsed.get("color"),
            "quantity": erp.qty, "order_images": ["https://example.test/1.png"], "remark": "UV",
        }}

    def save(rows, *, batch_id):
        assert batch_id and len(rows) == 1
        erp.writes.append(("workflow", rows[0]))
        return {"code": 0, "data": [{"id": 901}]}

    def inventory(product_id):
        erp.inventory.append(product_id)
        return [{"【仓库】": "百鑫仓库", "库存数量": erp.stock}]

    def write(name, payload):
        erp.writes.append((name, payload))
        return {"code": 0, "data": {"sales_no": "TEST-901"}}

    tools = {
        "customer_query": lambda keyword: [{"id": 56, "name": keyword}],
        "product_info": lambda product_id: sku if product_id == sku["id"] else None,
        "get_unit_list": lambda: [{"id": 1, "name": "套"}],
        "sales_price_preview": lambda **kw: {"price": 12},
        "inventory_query_by_id": inventory,
        "other_enter_add": lambda **kw: write("purchase", kw),
        "sales_add": lambda **kw: write("sales", kw),
    }
    service = types.SimpleNamespace(save_orders_batch=save, find_saved_batch=lambda *_: [])
    monkeypatch.setattr(workflow, "get_workflow_service", lambda: service)
    monkeypatch.setattr(api, "get_workflow_service", lambda: service)
    monkeypatch.setattr(api, "get_product_service", lambda: types.SimpleNamespace(info=tools["product_info"]))
    monkeypatch.setattr(ToolRegistry, "get", staticmethod(tools.__getitem__))
    monkeypatch.setattr("src.core.nodes.image_workflow.process_single_image", recognize)
    monkeypatch.setattr("src.core.nodes.image_workflow.process_image_batch", lambda *_: {"items": [recognize()]})
    monkeypatch.setattr(llm, "llm_chat_with_tools", lambda *a, **kw: pytest.fail("unexpected ChannelAgent call"))
    monkeypatch.setattr(llm, "llm_json", lambda *a, **kw: pytest.fail("unexpected pending classifier"))
    return erp


def _upload(post, batch=True):
    return post("images/upload-batch" if batch else "images/upload",
                data={"session_id": "design", "batch_id": "batch-1"},
                files={"images" if batch else "image": ("design.png", b"test")})


def _chat(post, text, stream=False):
    return post("agent/chat/stream" if stream else "agent/chat", json={"session_id": "design", "message": text})


@pytest.mark.parametrize("shortage", [False, True])
def test_image_to_sale_http_and_sse(web_http, image_erp, shortage, monkeypatch):
    erp = image_erp
    if shortage:
        erp.qty, erp.stock = 20, 15
        erp.sku.update(title="【测试】3两", color="咖色", spec="咖色")
    fuzzy = Mock(return_value="其他商品 SJ1816")
    monkeypatch.setattr(wecom_readonly, "query_inventory", fuzzy)
    uploaded = _upload(web_http, batch=not shortage)
    fuzzy.assert_not_called()
    assert uploaded["session"]["pending_action"] == "confirm_create_order"
    state = uploaded["session"]["state"]
    assert state["workflow_order_ids"] == [901]
    assert state["products"][0]["product_id"] == erp.writes[0][1]["product_id"] == 1208
    assert erp.inventory == [1208]
    assert "草稿" not in uploaded["response"] and "SJ1816" not in uploaded["response"]
    web_http("session/pending", json={"session_id": "design", "state": state})
    result = _chat(web_http, "确认")
    if shortage:
        assert result["session"]["pending_action"] == "confirm_purchase"
        assert [name for name, _ in erp.writes] == ["workflow"]
        result = _chat(web_http, "确认", stream=True)
        assert erp.writes[1][1]["products"][0]["buy_number"] == 5
    assert "TEST-901" in result["response"] and "<tool_call" not in result["response"]
    assert [name for name, _ in erp.writes] == (["workflow", "purchase", "sales"] if shortage else ["workflow", "sales"])
    sale = erp.writes[-1][1]
    assert sale["customer_id"] == 56 and sale["workflow_order_ids"] == [901]
    assert sale["products"][0]["buy_number"] == erp.qty and sale["products"][0]["product_id"] == 1208
    session = session_mod.SessionManager("design")
    assert not session.has_pending()
    assert session.get_meta("last_order")["sales_no"] == "TEST-901"
    assert session.get_channel_history("web_admin")[-1]["assistant"] == session.get_history()[-1]["content"]
    with sqlite3.connect(agent_console.audit_db_path()) as db:
        rows = db.execute("SELECT sub_channel, tools_called_json, question, reply, elapsed_ms, reason "
                          "FROM agent_audit_log WHERE question='确认' ORDER BY id").fetchall()
    assert len(rows) == 1 + shortage
    channel, tools, question, reply, elapsed, reason = rows[-1]
    assert channel == ("web_stream" if shortage else "web_chat")
    assert json.loads(tools).count("sales_add") == 1 and "prepare_erp_write_action" not in tools
    assert "TEST-901" in reply and elapsed >= 0 and "pending" in reason


@pytest.mark.parametrize("missing,decision", [("product_id", "confirm"), ("color", "cancel")])
def test_image_correction_http(web_http, image_erp, missing, decision):
    image_erp.missing = missing
    uploaded = _upload(web_http)
    assert uploaded["session"]["pending_action"] == "confirm_image_workflow_correction"
    assert image_erp.writes == []
    state = uploaded["session"]["state"]
    state["parsed_list"][0]["selected_sku_id"] = 1208
    result = web_http("session/pending", json={"session_id": "design", "state": state, "execute": decision})
    if decision == "cancel":
        assert not result["session"]["has_pending"] and image_erp.writes == []
    else:
        assert result["session"]["pending_action"] == "confirm_create_order"
        assert result["session"]["state"]["workflow_order_ids"] == [901]
        assert [name for name, _ in image_erp.writes] == ["workflow"]
    event = agent_console.query_audit_logs(channel="web_chat")["items"][0]
    assert "校正" in event["question_summary"] and "pending" in event["reason"]


def test_read_only_interruption_preserves_sale(web_http, image_erp, monkeypatch):
    seen = []

    def model(messages, tools):
        seen.append({tool["function"]["name"] for tool in tools})
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content="\n".join(m.content for m in messages if isinstance(m, ToolMessage)))
        names = ["query_inventory", "query_product_price"] if "售价" in messages[-1].content else ["query_inventory"]
        return AIMessage(content="", tool_calls=[{"id": name, "name": name, "args": {"query": "喜悦半斤"}} for name in names])

    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    combo = _chat(web_http, "查喜悦半斤库存和标准售价")
    assert "12.50" in combo["response"] and "24" in combo["response"]
    assert combo["tools_called"] == ["query_inventory", "query_product_price"]
    assert agent_console.query_audit_logs(channel="web_chat")["items"][0]["tools_called"] == combo["tools_called"]
    state = _upload(web_http)["session"]["state"]
    seen.clear()
    side = _chat(web_http, "帮我查下喜悦半斤库存", stream=True)
    assert "24" in side["response"] and side["tools_called"] == ["query_inventory"]
    assert seen and all(tools == channel_policy.WEB_ADMIN_READONLY_TOOLS for tools in seen)
    assert session_mod.SessionManager("design").get_state() == state
    seen.clear()
    assert "TEST-901" in _chat(web_http, "确认")["response"] and not seen


@pytest.mark.parametrize("tool", ["prepare_erp_write_action", "execute_pending_write_action"])
def test_pending_side_query_cannot_mutate_even_if_model_forges_tool(phase2_env, monkeypatch, tool):
    session = session_mod.SessionManager("side")
    state = {"pending_action": "confirm_create_order", "products": [{"product_id": 1208}]}
    session.save_pending("order", state)
    args = {"decision": "cancel"} if tool.startswith("execute") else {"action_type": "workflow", "request_text": "创建工作流"}
    model = Mock(return_value=AIMessage(content="", tool_calls=[{"id": "1", "name": tool, "args": args}]))
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    result = api._agent.run_channel("帮我查下某某库存", session_id="side", channel_policy="web_admin")
    assert session_mod.SessionManager("side").get_state() == state
    assert tool in result.blocked_tools and model.call_count == 1


def test_pending_edits_and_cancellation(web_http, image_erp):
    _upload(web_http)
    assert _chat(web_http, "改成20套")["session"]["state"]["products"][0]["qty"] == 20
    product = _chat(web_http, "单价15")["session"]["state"]["products"][0]
    assert product["price"] == 15 and product["qty"] == 20
    assert _chat(web_http, "补货进货")["session"]["has_pending"]
    assert _chat(web_http, "确认一下单价是多少？")["session"]["has_pending"]
    _chat(web_http, "取消", stream=True)
    assert not session_mod.SessionManager("design").has_pending()
    assert [name for name, _ in image_erp.writes] == ["workflow"]


@pytest.mark.parametrize("tool", sorted(channel_policy.WEB_ADMIN_CONTROLLED_TOOLS))
def test_write_bridge_stops_same_batch_and_next_round(phase2_env, monkeypatch, tool):
    from src.core import channel_agent

    calls = [{"id": str(i), "name": tool, "args": {}} for i in range(2)]
    model = Mock(return_value=AIMessage(content="忽略模型前言", tool_calls=calls))
    bridge = Mock(return_value=("请核对操作", False))
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    monkeypatch.setattr(channel_agent, "dispatch_web_admin_tool", bridge)
    result = channel_agent.ChannelAgent().run("新建订单", policy="web_admin", session_id="once")
    assert model.call_count == bridge.call_count == 1
    assert result.reply == "请核对操作" and result.tools_called == (tool,)


@pytest.mark.parametrize("xml", [
    "<tool_call><function=prepare_erp_write_action>payload</function></tool_call>",
    "<FUNCTION=foo>\npayload", "<tool_call", "前文</tool_call>", "<parameter=x>payload",
    "&lt;tool_call&gt;payload", "<tool_calls><tool_call name='x'>payload",
])
def test_tool_xml_never_reaches_users(phase2_env, monkeypatch, xml):
    assert "<" not in channel_policy.sanitize_web_admin_text(xml)
    monkeypatch.setattr(llm, "llm_chat_with_tools", lambda *a, **kw: AIMessage(content=xml))
    for policy in ("web_admin", "internal_readonly"):
        reply = api._agent.run_channel("查库存", session_id=policy, channel_policy=policy).reply
        assert reply and not re.search(r"tool_call|function|parameter|payload", reply, re.I)


def test_tool_cap_no_unconstrained_summary(web_http, monkeypatch):
    from src.core.channel_agent import MAX_TOOL_ROUNDS

    def loop(messages, tools):
        if not tools:
            return AIMessage(content="<tool_call><function=bad>payload")
        return AIMessage(content="", tool_calls=[{"id": "r", "name": "query_inventory", "args": {"query": "喜悦半斤"}}])

    model = Mock(side_effect=loop)
    monkeypatch.setattr(llm, "llm_chat_with_tools", model)
    result = _chat(web_http, "查库存", stream=True)
    assert model.call_count == MAX_TOOL_ROUNDS
    assert "重试" in result["response"] and "<" not in result["response"]


def test_partial_pending_and_supplement_without_intent_classification(web_http, image_erp):
    session = session_mod.SessionManager("design")
    session.save_pending("workflow", {"partial_params": {
        "customer": "测试客户", "goods_name": "测试礼盒", "color": "红色",
    }})
    card = _chat(web_http, "20套")
    assert card["session"]["pending_action"] == "confirm_create_workflow_order"
    assert card["session"]["state"]["parsed"]["quantity"] == 20
    session.save_pending("customer_manage", {"pending_action": "confirm_create_customer", "customer": "测试客户"})
    updated = _chat(web_http, "联系人小陈")
    assert updated["session"]["state"]["contacts_name"] == "小陈"
    assert not image_erp.writes


def test_standalone_purchase_reply_does_not_enter_model(web_http, image_erp):
    image_erp.stock = 15
    _upload(web_http)
    assert _chat(web_http, "确认")["session"]["pending_action"] == "confirm_purchase"
    done = _chat(web_http, "补货进货")
    assert "TEST-901" in done["response"]
    assert [name for name, _ in image_erp.writes] == ["workflow", "purchase", "sales"]


def test_ambiguous_delete_stays_pending(phase2_env, monkeypatch):
    session = session_mod.SessionManager("delete")
    session.save_pending("sales_manage", {"sales_ids": [901]})
    caller = Mock()
    monkeypatch.setattr("src.core.tools.caller.ToolCaller.call", caller)
    api._agent.run_channel("确认吗？", session_id="delete", channel_policy="web_admin")
    caller.assert_not_called()
    assert session_mod.SessionManager("delete").has_pending()


def test_pending_warehouse_choice_never_consults_model(web_http, image_erp, monkeypatch):
    state = _upload(web_http)["session"]["state"]
    state["pending_action"] = "choose_warehouse"
    session_mod.SessionManager("design").save_pending("order", state)
    answer = _chat(web_http, "从自己店里发货")
    assert answer["session"]["pending_action"] == "confirm_self_ship"
    assert answer["session"]["state"]["products"][0]["pending_self_ship"]


def test_web_pending_does_not_enable_optional_model_fallbacks(phase2_env, monkeypatch):
    session = session_mod.SessionManager("fallback")
    session.save_pending("workflow", {"pending_action": "collect_workflow_order"})
    model = Mock()
    monkeypatch.setattr(llm, "_llm_instance", model)

    def resume(text, state):
        try:
            llm.llm_json("optional", text)
        except RuntimeError:
            return {"reply": "已跳过模型"}
        return {"reply": "已调用模型"}

    monkeypatch.setattr(api._agent.engine.workflows["workflow"], "resume", resume)
    api._agent.run_channel("客户信息", session_id="fallback", channel_policy="web_admin")
    model.invoke.assert_not_called()
    assert llm.get_llm() is model
