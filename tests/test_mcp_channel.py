"""Real HTTP, Agent, ToolCaller, native SQL and Markdown. Only the model is scripted."""
import io
import json
import logging
import re
import secrets
import sqlite3
import threading

import pytest
import requests
from langchain_core.messages import AIMessage, ToolMessage
from loguru import logger
from werkzeug.serving import make_server

from src.channels import http_api as api
from src.core import llm, session, wecom_readonly
from src.core.agent import Agent
from src.core.mcp_readonly import inventory_query, spoken
from src.engine.native_db import NativeDBClient

VERSION = "2025-11-25"
INIT = {"protocolVersion": VERSION, "capabilities": {}, "clientInfo": {"name": "voice", "version": "1"}}
TOOLS = ["query_inventory", "query_orders_and_shipping", "query_customer_and_designs", "ask_polaris"]
PRIVATE = ["673.43", "13800138000", "客户全名", "内部备注", "cost_price", "私密分享凭证"]


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(session, "HISTORY_DIR", tmp_path / "history")
    monkeypatch.setenv("SJWIKI_DIR", str(tmp_path))
    monkeypatch.setenv("SJAGENT_STUDIO_ARCHIVE", str(tmp_path))
    (tmp_path / "index.md").write_text("留边规范见 rules.md")
    (tmp_path / "rules.md").write_text("泡袋印刷留边 4 毫米。")
    archive = sqlite3.connect(tmp_path / "archive.sqlite3")
    archive.executescript("""
        CREATE TABLE design_order(id, number, customer, customer_id, updated_at, status, current_version);
        CREATE TABLE design_version(id,seq);
        CREATE TABLE design_share(order_id,token_digest);
        INSERT INTO design_order VALUES (1,'DS42','客户全名',5,'2026-03-02','published',2);
        INSERT INTO design_version VALUES (2,3);
        INSERT INTO design_share VALUES (1,'私密分享凭证');
    """)
    archive.close()
    conn = sqlite3.connect(tmp_path / "erp.sqlite3", check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.create_function("CONCAT_WS", -1, lambda sep, *args: sep.join(filter(None, args)))
    conn.create_function("REGEXP", 2, lambda pattern, value: bool(re.search(pattern, value)))
    conn.create_function("LOCATE", 2, lambda part, value: value.find(part) + 1)
    conn.executescript("""
        CREATE TABLE product_unit(id,name);
        CREATE TABLE warehouse(id,name);
        CREATE TABLE product_spu(id,title,series,size_label,status DEFAULT 'active',deleted_at);
        CREATE TABLE product_sku(id,spu_id,sku_no,color,unit_id,retail_price,cost_price DEFAULT 673.43,
            status DEFAULT 'active',deleted_at,is_listed DEFAULT 1,is_sellable DEFAULT 1,
            bag_type,tea_type,material_type,search_text DEFAULT '');
        CREATE TABLE product_alias(target_id,target_type,is_enabled,alias,normalized_alias);
        CREATE TABLE inventory_balance(sku_id,warehouse_id,unit_id,available_qty);
        CREATE TABLE party(id,name,kind,status,created_at,deleted_at,phone);
        CREATE TABLE sales_order(id,sales_no,customer_id,customer_name_snapshot,status,total_quantity,
            sales_at,deleted_at,print_status);
        CREATE TABLE workflow_order(id,workflow_no,status,quantity,goods_name_snapshot,color_snapshot,
            customer_name_snapshot,is_made,is_delivered,is_screen_print,created_at,remark,deleted_at);
        CREATE TABLE stock_document(id,doc_no,status,confirmed_at,warehouse_id,doc_type,gift_request_id);
        CREATE TABLE stock_document_item(stock_document_id,title_snapshot,quantity,unit_id,line_no,unit_cost);
        CREATE TABLE tea_packing_order(id,order_no,status,updated_at,search_text);
        CREATE TABLE bag_print_workorders(id,order_no,status,updated_at,qty,customer_name);
        INSERT INTO product_unit VALUES (1,'套');
        INSERT INTO warehouse VALUES (1,'自己店里'),(2,'百鑫仓库');
        INSERT INTO product_spu(id,title,series,size_label) VALUES
            (1,'【喜悦】半斤','喜悦','半斤'),(2,'吉福礼盒','吉福','三两'),(3,'岩味','岩味','半斤');
        INSERT INTO product_sku(id,spu_id,sku_no,color,unit_id,retail_price) VALUES
            (1,1,'XY01','红色',1,12.5),(2,2,'JF02','白色',1,11),(3,3,'YW03','绿色',1,10);
        INSERT INTO inventory_balance VALUES (1,2,1,38),(2,1,1,17),(3,1,1,52);
        INSERT INTO party VALUES (5,'客户全名','customer','active','2026-01-01',NULL,'13800138000');
        INSERT INTO sales_order VALUES (1,'SO123',5,'客户全名','confirmed',20,'2026-03-01',NULL,'none');
        INSERT INTO workflow_order VALUES (1,'UV123','pending',20,'喜悦','黄色','客户全名',1,0,1,
            '2026-03-01','内部备注',NULL);
        INSERT INTO stock_document VALUES (1,'PO123','confirmed','2026-03-02',2,'purchase_in','req');
        INSERT INTO stock_document_item VALUES (1,'吉福',46,1,1,673.43);
        INSERT INTO tea_packing_order VALUES (1,'TEA123','received','2026-02-02','');
        INSERT INTO bag_print_workorders VALUES (1,'BAG123','waiting','2026-02-02',82,'客户全名');
        PRAGMA query_only=ON;
    """)
    db = NativeDBClient()

    def read(sql, params=()):
        assert sql.lstrip().upper().startswith("SELECT")
        return [dict(r) for r in conn.execute(sql.replace("%s", "?"), params)]

    monkeypatch.setattr(db, "query", read)
    monkeypatch.setattr(wecom_readonly, "get_native_db_client", lambda: db)
    yield db, conn
    conn.close()


class Remote:
    def __init__(self, url, key):
        self.url = url
        self.key = key
        self.headers = {"Authorization": f"Bearer {key}", "Accept": "application/json"}
        self.params = {}
        self.script = []

    def rpc(self, method, params=None, status=200, verb="POST"):
        body = {"jsonrpc": "2.0", "method": method, "params": params or {}}
        if not method.startswith("notifications/"):
            body["id"] = 0
        response = requests.request(verb, self.url, headers=self.headers, params=self.params,
                                    json=body if verb == "POST" else None, timeout=10)
        assert response.status_code == status, response.text
        assert self.key not in response.text
        if "Mcp-Session-Id" in response.headers:
            self.headers["Mcp-Session-Id"] = response.headers["Mcp-Session-Id"]
        if not response.content:
            result = None
        elif response.headers["Content-Type"].startswith("text/event-stream"):
            assert response.text.startswith("event: message\ndata: ")
            result = json.loads(response.text.split("data: ", 1)[1])
        else:
            result = response.json()
        print(json.dumps({"http": verb, "path": "/mcp", "auth": "query" if self.params else "header",
                          "accept": self.headers.get("Accept"), "request": body if verb == "POST" else None,
                          "status": status, "response": result}, ensure_ascii=False))
        return result

    def start(self):
        hello = self.rpc("initialize", INIT)
        assert hello["result"]["protocolVersion"] == VERSION
        self.headers["MCP-Protocol-Version"] = VERSION
        assert self.rpc("notifications/initialized", status=202) is None
        assert self.rpc("ping") == {"id": 0, "jsonrpc": "2.0", "result": {}}
        tools = self.rpc("tools/list")["result"]["tools"]
        assert [t["name"] for t in tools] == TOOLS
        assert all(t["annotations"]["readOnlyHint"] for t in tools)

    def model(self, messages, tools):
        assert "语音通道" in messages[0].content
        if isinstance(messages[-1], ToolMessage):
            assert all(word not in messages[-1].content for word in PRIVATE)
        if self.script:
            name, args = self.script.pop(0)
            return AIMessage(content="", tool_calls=[{"id": "test", "name": name, "args": args}])
        return AIMessage(content="### **" + messages[-1].content + "**\n|---|\n~~~\nnoise\n~~~")

    def call(self, index, query, *steps, denied=False):
        self.script = list(steps)
        result = self.rpc("tools/call", {"name": TOOLS[index], "arguments": {"query": query}})["result"]
        assert result["isError"] is denied and not self.script
        text = result["content"][0]["text"]
        assert 0 < len(text) <= 100
        assert all(word not in text for word in [*PRIVATE, "*", "#", "|", "~", "noise",
                                                 ".md", "confirmed", "pending", "交付标记", "制作标记"])
        return text


@pytest.fixture
def remote(store, monkeypatch, caplog):
    key = secrets.token_urlsafe(32)
    monkeypatch.setenv("POLARIS_MCP_TOKEN", key)
    monkeypatch.setenv("POLARIS_MCP_ENABLED", "1")
    monkeypatch.setenv("POLARIS_MCP_USER", "voice_test")
    monkeypatch.setattr(api, "_agent", Agent())
    caplog.set_level(logging.INFO, logger="werkzeug")
    output = io.StringIO()
    handler = logger.add(output)
    server = make_server("127.0.0.1", 0, api.app)
    client = Remote(f"http://127.0.0.1:{server.server_port}/mcp", key)
    monkeypatch.setattr(llm, "llm_chat_with_tools", client.model)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield client
    finally:
        server.shutdown()
        thread.join()
        server.server_close()
        logger.remove(handler)
        assert key not in output.getvalue() + caplog.text
        assert key not in "".join(p.read_text() for p in session.HISTORY_DIR.glob("*.json"))


def test_auth(remote, monkeypatch):
    monkeypatch.delenv("POLARIS_MCP_ENABLED")
    remote.rpc("initialize", INIT, 403)
    monkeypatch.setenv("POLARIS_MCP_ENABLED", "true")
    monkeypatch.delenv("POLARIS_MCP_TOKEN")
    remote.rpc("initialize", INIT, 401)
    monkeypatch.setenv("POLARIS_MCP_TOKEN", remote.key)
    remote.headers.clear()
    remote.rpc("initialize", INIT, 401)
    remote.headers["Authorization"] = "Bearer wrong"
    remote.params = {"token": remote.key}
    remote.rpc("initialize", INIT, 401)
    remote.headers = {"Origin": "https://invalid.example"}
    remote.rpc("initialize", INIT, 403)
    remote.headers.clear()
    remote.params = {"token": "wrong"}
    remote.rpc("initialize", INIT, 401)


@pytest.mark.parametrize("mode", ["header", "query"])
def test_roundtrip(remote, mode, store, caplog):
    if mode == "query":
        remote.params = {"token": remote.key}
        remote.headers = {"Accept": "text/event-stream"}
    remote.start()
    for question, title, quantity in [
        ("西岳半斤还剩多少", "喜悦", "38套"), ("基辅三两有现货吗", "吉福", "17套"), ("盐味库存", "岩味", "52套"),
    ]:
        reply = remote.call(0, question, ("query_inventory", {"query": question}))
        assert title in reply and quantity in reply
    assert "SO123" in remote.call(1, "最近销货单", ("query_sales_orders", {}))
    assert "UV123" in remote.call(1, "UV工单", ("query_workflow_orders", {}))
    for kind, question, expected in [
        ("gift_purchase", "最近礼盒进货", "46"), ("purchase", "最近进货", "PO123"),
        ("pending_shipping", "待发货", "未交付"), ("shipping", "发货进度", "UV123"),
        ("unprinted", "未打单", "SO123"), ("tea", "包茶进度", "TEA123"), ("bag", "丝印进度", "BAG123"),
        ("customer", "客户5的订单", "SO123"), ("design", "客户5的设计稿", "DS42"),
    ]:
        index = 2 if kind in ("customer", "design") else 1
        args = {"kind": kind, "keyword": "客户" if index == 2 else ""}
        assert expected in remote.call(index, question, ("query_business_records", args))
    assert "4 毫米" in remote.call(3, "泡袋留边", ("read_wiki_index", {}), ("read_wiki_doc", {"path": "rules.md"}))
    assert "12.50 元每套" in remote.call(3, "喜悦售价", ("query_product_price", {"query": "喜悦半斤"}))

    _, conn = store
    before = conn.total_changes, list(conn.iterdump())
    for index, (question, tool) in enumerate([
        ("删掉今天的销售单", "sales_delete"), ("把喜悦半斤库存扣掉10套", "inventory_sync"),
        ("给外部客户群发消息", "send_group"), ("正式打单", "sales_print_task"),
    ]):
        reply = remote.call(index, question, (tool, {}), denied=True)
        assert "企微" in reply and "小程序" in reply
    assert "企微" in remote.call(3, "改价格", denied=True)
    assert before == (conn.total_changes, list(conn.iterdump()))
    print("DB unchanged", conn.execute("SELECT COUNT(*) FROM sales_order").fetchone()[0],
          [r[0] for r in conn.execute("SELECT available_qty FROM inventory_balance")])
    assert remote.rpc("ping", verb="DELETE", status=204) is None
    remote.rpc("ping", status=404)
    if mode == "query":
        assert "[redacted]" in caplog.text


def test_lifecycle(remote):
    remote.rpc("ping", status=400)
    remote.rpc("initialize", {**INIT, "protocolVersion": "future"})
    remote.rpc("tools/list", status=400)
    remote.rpc("notifications/initialized", status=202)
    assert remote.rpc("unknown")["error"]["code"] == -32601
    assert remote.rpc("tools/call", {"name": "sales_delete", "arguments": {}})["error"]["code"] == -32602
    remote.rpc("ping", verb="GET", status=405)
    remote.headers["MCP-Protocol-Version"] = "2025-03-26"
    remote.rpc("ping", status=400)
    remote.headers["MCP-Protocol-Version"] = "invalid"
    remote.rpc("ping", status=400)


def test_transport_errors_and_session_isolation(remote, monkeypatch):
    for body, expected in (("bad json", -32700), ("[]", -32600), ('{"jsonrpc":"2.0","method":"tools/call"}', -32600)):
        response = requests.post(remote.url, data=body, timeout=5,
                                 headers={**remote.headers, "Content-Type": "application/json"})
        assert response.status_code == 400 and response.json()["error"]["code"] == expected
    remote.headers["Accept"] = "text/plain"
    remote.rpc("initialize", INIT, 406)
    remote.headers["Accept"] = "application/json, text/event-stream"
    remote.start()
    for arguments in ({"query": ""}, {"query": "查询", "policy": "internal_readonly"}, {"query": "字" * 2001}):
        result = remote.rpc("tools/call", {"name": TOOLS[0], "arguments": arguments})
        assert result["error"]["code"] == -32602
    monkeypatch.setenv("POLARIS_MCP_USER", "different_user")
    remote.rpc("ping", status=404)
    monkeypatch.setenv("POLARIS_MCP_USER", "voice_test")
    remote.rpc("ping")


def test_sensitive_data_and_exception_safety(remote, monkeypatch, tmp_path):
    from src.channels.http_api import mcp
    remote.start()
    (tmp_path / "private.md").write_text("cost_price 673.43")
    assert "企微" in remote.call(3, "查资料", ("read_wiki_doc", {"path": "private.md"}), denied=True)
    assert "企微" in remote.call(0, "查库存并删单", ("query_inventory", {"query": "喜悦"}),
                               ("sales_delete", {}), denied=True)
    # Even if the model ignores the policy prompt after a successful read.
    def unsafe(messages, tools):
        if isinstance(messages[-1], ToolMessage):
            return AIMessage(content="客户联系方式 138 0013 8000，数据库凭证和财务流水")
        return remote.model(messages, tools)

    monkeypatch.setattr(llm, "llm_chat_with_tools", unsafe)
    assert "企微" in remote.call(2, "查订单", ("query_sales_orders", {}), denied=True)
    mcp.logger.error(f"Authorization: Bearer {remote.key} /mcp?token={remote.key}")

    def fail(*args, **kwargs):
        raise RuntimeError(f"Authorization: Bearer {remote.key}")

    monkeypatch.setattr(api._agent, "run_channel", fail)
    remote.rpc("tools/call", {"name": TOOLS[0], "arguments": {"query": "库存"}}, 500)


def test_catalog_changes_and_ambiguity(store):
    db, conn = store
    assert inventory_query(db, "言味半斤") == "岩味半斤"
    assert inventory_query(db, "吉福三两") == "吉福三两"
    conn.execute("PRAGMA query_only=OFF")
    conn.execute("UPDATE product_spu SET series='新春', title='新春' WHERE id=1")
    assert inventory_query(db, "心春半斤") == "新春半斤"
    assert inventory_query(db, "星春半斤") == "新春半斤"
    conn.execute("UPDATE product_spu SET series='欣春', title='欣春' WHERE id=2")
    assert inventory_query(db, "心春半斤") == "心春半斤"
    assert inventory_query(db, "新春半斤") == "新春半斤"
    conn.execute("UPDATE product_sku SET is_listed=0 WHERE id=1")
    assert inventory_query(db, "心春半斤") == "欣春半斤"
    assert spoken("### **查询**\n|---|\n|余量|82套|") == "查询。余量，82套"
