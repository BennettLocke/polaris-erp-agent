"""Phase 2 tests for Polaris Agent Console:
1. Website dialog (/api/agent/chat & /api/agent/chat/stream) unified true Agent (web_admin)
   - Multi-tool combo queries (inventory + price + workflow orders + sjwiki rules)
   - Multi-turn context & /api/agent/history synchronization
   - Controlled write confirmation guard (zero unconfirmed DB writes) & legacy skill bridge
   - Real tool_called + elapsed_ms audit & today usage recording
   - Security isolation (/api/channel/inbound rejects web_admin; zero secret leakage)
2. Design-image order closed loop (zero writes on upload -> natural edit + stock check -> explicit confirm commit -> cancel)
3. WeCom zero-secret heartbeat file (atomic 0600 write, fresh online / timeout / disconnected / paused / zero secrets)
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import io
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import stat
import threading
import types
from unittest.mock import AsyncMock, Mock, patch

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

    # 2. LLM attempts confirm_design_order_draft on a non-confirmation user turn -> physically blocked
    sess = session_mod.SessionManager("guard_s2")
    sess.save_pending("workflow", {
        "pending_action": "confirm_image_workflow_orders",
        "parsed_list": [{"customer": "齐唯", "goods_name": "【喜悦】半斤", "color": "红色", "quantity": 2}],
    })
    commit_spy = Mock()
    monkeypatch.setattr("src.services.design_order_draft.confirm_design_order_draft", commit_spy)

    def premature_confirm(messages, tools=None):
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content="需要您明确回复确认后才会落库。")
        return AIMessage(content="", tool_calls=[{"id": "bad2", "name": "confirm_design_order_draft", "args": {}}])

    monkeypatch.setattr(llm, "llm_chat_with_tools", premature_confirm)
    res2 = phase2_env.client.post(
        "/api/agent/chat",
        json={"session_id": "guard_s2", "message": "帮我看看数量对不对？"},
    )
    assert res2.status_code == 200
    commit_spy.assert_not_called()
    assert session_mod.SessionManager("guard_s2").has_pending() is True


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
# Goal 2: Design-Image Order Closed Loop (Zero Write -> Modify + Stock -> Confirm)
# ---------------------------------------------------------------------------

def test_design_image_full_closed_loop_zero_write_edit_stock_confirm(phase2_env, monkeypatch):
    """Upload -> draft (0 DB writes) -> edit qty/color + check stock (0 DB writes) -> confirm -> DB commit."""
    db_writes: list[dict] = []

    class FakeWorkflowOrderFlow:
        def _create_many(self, rows, **kwargs):
            for idx, row in enumerate(rows, start=900):
                db_writes.append(dict(row))
            ids = list(range(900, 900 + len(rows)))
            return {
                "status": "reply",
                "reply": f"已创建 {len(ids)} 个工作流订单：{'、'.join(map(str, ids))}",
                "workflow_order_ids": ids,
            }

    class FakeOrderFlow:
        def execute(self, user_input, params=None):
            return {
                "status": "ask",
                "intent": "order",
                "question": "请确认是否继续开销售单（当前销售单尚未写入）：",
                "state": {
                    "pending_action": "confirm_create_order",
                    "customer_name": (params or {}).get("customer", ""),
                    "products": list((params or {}).get("products") or []),
                },
            }

    ocr_result = {
        "parsed": {
            "product_id": 88,
            "customer_name": "齐唯茶业",
            "goods_name": "【喜悦】半斤",
            "color": "红色",
            "quantity": 2,
            "unit": "套",
            "craft": "UV",
        },
        "workflow_order_payload": {
            "customer": "齐唯茶业",
            "goods_name": "【喜悦】半斤",
            "color": "红色",
            "quantity": 2,
            "order_images": ["https://img.example.test/design-1.png"],
            "is_screen_print": False,
            "remark": "UV",
        },
        "product_warning": [],
        "workflow_order": None,
    }

    monkeypatch.setattr("src.core.nodes.image_workflow.process_single_image", lambda *_a, **_kw: dict(ocr_result))
    monkeypatch.setattr("src.skills.workflow_order.workflow.WorkflowOrderWorkflow", FakeWorkflowOrderFlow)
    monkeypatch.setattr("src.skills.order_flow.workflow.OrderFlowWorkflow", FakeOrderFlow)
    monkeypatch.setattr(
        "src.core.nodes.image_workflow.find_product_by_goods_name",
        lambda goods, caller, color="": {"id": 89 if "黄" in color else 88, "title": "【喜悦】半斤"},
    )

    # Step 1: Upload design image -> MUST stage draft with ZERO DB writes
    up_res = phase2_env.client.post(
        "/api/images/upload",
        data={
            "session_id": "design_loop_1",
            "image": (io.BytesIO(b"\x89PNG\r\n\x1a\nfake"), "design_order.png"),
        },
        content_type="multipart/form-data",
    )
    assert up_res.status_code == 200
    up_data = up_res.get_json()["data"]
    assert db_writes == [], "Upload MUST NOT write workflow orders before user confirmation!"
    assert up_data["session"]["has_pending"] is True
    assert up_data["session"]["pending_action"] == "confirm_image_workflow_orders"
    assert "齐唯茶业" in up_data["response"]
    assert "尚未写入系统" in up_data["response"]

    # Step 2: Natural conversation to modify quantity + color AND check inventory in ONE turn
    def llm_edit_and_stock(messages, tools=None):
        if isinstance(messages[-1], ToolMessage):
            recent = []
            for m in reversed(messages):
                if isinstance(m, ToolMessage):
                    recent.append(m.content)
                else:
                    break
            recent.reverse()
            return AIMessage(content="\n\n".join(recent))
        user_text = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        if "改成" in user_text:
            return AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "e1",
                        "name": "update_design_order_draft",
                        "args": {"item_index": 0, "quantity": 5, "color": "黄色"},
                    },
                    {
                        "id": "e2",
                        "name": "query_inventory",
                        "args": {"query": "喜悦半斤", "color": "黄色"},
                    },
                ],
            )
        if user_text == "确认":
            return AIMessage(
                content="",
                tool_calls=[{"id": "cf1", "name": "confirm_design_order_draft", "args": {}}],
            )
        return AIMessage(content="收到")

    monkeypatch.setattr(llm, "llm_chat_with_tools", llm_edit_and_stock)

    edit_res = phase2_env.client.post(
        "/api/agent/chat",
        json={"session_id": "design_loop_1", "message": "把数量改成 5 套、颜色改成黄色，顺便查一下喜悦半斤黄色库存"},
    )
    assert edit_res.status_code == 200
    edit_data = edit_res.get_json()["data"]
    assert db_writes == [], "Editing draft MUST NOT write to DB!"
    assert "5" in edit_data["response"] and "黄色" in edit_data["response"]
    assert "31" in edit_data["response"] or "40" in edit_data["response"]  # stock queried
    assert edit_data["session"]["pending_action"] == "confirm_image_workflow_orders"
    row = edit_data["session"]["state"]["parsed_list"][0]
    assert row["quantity"] == 5
    assert row["color"] == "黄色"
    assert row["product_id"] == 89

    # Step 3: Explicit confirmation -> commits real workflow order with updated qty=5 & color=黄色
    confirm_res = phase2_env.client.post(
        "/api/agent/chat",
        json={"session_id": "design_loop_1", "message": "确认"},
    )
    assert confirm_res.status_code == 200
    confirm_data = confirm_res.get_json()["data"]
    assert len(db_writes) == 1
    assert db_writes[0]["customer"] == "齐唯茶业"
    assert db_writes[0]["quantity"] == 5
    assert db_writes[0]["color"] == "黄色"
    assert "已创建 1 个工作流订单：900" in confirm_data["response"]
    assert confirm_data["session"]["pending_action"] == "confirm_create_order"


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


def test_design_draft_allows_unrelated_query_and_clean_cancel_zero_writes(phase2_env, monkeypatch):
    """While draft is pending, user can query UV orders without losing draft, and cancel with 0 DB writes."""
    sess = session_mod.SessionManager("draft_side_query")
    sess.save_pending("workflow", {
        "pending_action": "confirm_image_workflow_orders",
        "correction_batch_id": "batch-side-1",
        "parsed_list": [{
            "customer": "齐唯茶业",
            "customer_name": "齐唯茶业",
            "goods_name": "【喜悦】半斤",
            "color": "红色",
            "quantity": 3,
            "unit": "套",
            "product_id": 88,
        }],
        "allow_sales": True,
    })

    commit_spy = Mock()
    monkeypatch.setattr("src.skills.workflow_order.workflow.WorkflowOrderWorkflow._create_many", commit_spy)

    def fake_llm(messages, tools=None):
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content=messages[-1].content)
        user_text = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        if "UV" in user_text:
            return AIMessage(content="", tool_calls=[{
                "id": "q_uv",
                "name": "query_workflow_orders",
                "args": {"keyword": "UV", "today_only": True},
            }])
        if "取消" in user_text:
            return AIMessage(content="", tool_calls=[{
                "id": "cancel_1",
                "name": "cancel_design_order_draft",
                "args": {},
            }])
        return AIMessage(content="ok")

    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_llm)

    # Side query does NOT clear or break the pending draft
    side = phase2_env.client.post(
        "/api/agent/chat",
        json={"session_id": "draft_side_query", "message": "顺便查下今天的 UV 工单"},
    )
    assert side.status_code == 200
    assert "WF-UV-501" in side.get_json()["data"]["response"]
    assert side.get_json()["data"]["session"]["pending_action"] == "confirm_image_workflow_orders"
    commit_spy.assert_not_called()

    # Cancel clears pending draft with ZERO DB writes
    cancel = phase2_env.client.post(
        "/api/agent/chat",
        json={"session_id": "draft_side_query", "message": "取消"},
    )
    assert cancel.status_code == 200
    assert cancel.get_json()["data"]["session"]["has_pending"] is False
    commit_spy.assert_not_called()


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

    monkeypatch.setattr(llm, "llm_chat_with_tools", fake_llm)

    # Turn 1: prepare -> stages pending confirmation, ZERO DB writes
    r1 = phase2_env.client.post(
        "/api/agent/chat",
        json={"session_id": "bridge_s1", "message": "帮我创建工作流订单 客户：老王 商品喜悦半斤 红色 6套"},
    )
    assert r1.status_code == 200
    assert created_calls == []
    assert r1.get_json()["data"]["session"]["pending_action"] == "confirm_create_workflow_order"

    # Turn 2: explicit confirmation -> executes workflow_order_save once
    r2 = phase2_env.client.post(
        "/api/agent/chat",
        json={"session_id": "bridge_s1", "message": "确认"},
    )
    assert r2.status_code == 200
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

