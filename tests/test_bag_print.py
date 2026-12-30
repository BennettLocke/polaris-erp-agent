"""Exercise scoped Flask routes against a disposable database."""
import re
import sqlite3
import json
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import Mock

import pytest

from src.channels import http_api as http
from src.channels.http_api import bag_print as routes
from src.services.business import bag_print as bag
from src.services.business.auth import AuthService, workorder_scopes
from src.services.business.miniapp import MiniAppService


class Cursor(sqlite3.Cursor):
    def execute(self, sql, params=()):
        return super().execute(sql.replace("%s", "?").replace(" FOR UPDATE", ""), params)


class Store:
    def __init__(self):
        db = self.db = sqlite3.connect(":memory:")
        db.row_factory = lambda c, r: dict(zip([d[0] for d in c.description], r))
        db.create_function("CONCAT_WS", -1, lambda sep, *args: sep.join(str(x) for x in args if x is not None))
        db.create_function("JSON_LENGTH", 1, lambda value: len(json.loads(value)) if value else None)
        db.create_function("JSON_UNQUOTE", 1, lambda value: value)
        sql = (Path(__file__).parents[1] / "database/schema/024_bag_print_workorders.sql").read_text(encoding="utf8")
        sql = sql.replace("BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT", "INTEGER PRIMARY KEY AUTOINCREMENT")
        sql = re.sub(r",\s*INDEX queue_idx.*", "", sql)
        sql = re.sub(r" ENGINE=.*?;", ";", sql)
        db.executescript(sql + sql)
        # SQLite requires a separate unique index when adding a nullable column.
        db.executescript("""
            ALTER TABLE bag_print_workorders ADD COLUMN source_workflow_order_id BIGINT NULL;
            CREATE UNIQUE INDEX bag_source ON bag_print_workorders(source_workflow_order_id);
        """)

    @contextmanager
    def transaction(self):
        with self.db:
            yield self.db.cursor(factory=Cursor)

    def query(self, sql, params=()):
        with self.transaction() as cur:
            return cur.execute(sql, params).fetchall()


@pytest.mark.parametrize("role,lines", [
    ("admin", ["uv","tea","bag"]), ("designer", ["uv","tea","bag"]),
    ("staff", ["uv","tea","bag"]), ("tea_staff", ["tea"]),
    ("uv_staff", ["uv"]), ("screen_staff", ["bag"]), ("customer", []), ("guest", []),
])
def test_public_roles(role, lines):
    auth = AuthService(db=Mock())
    user = auth.user_public(dict(role=role, id=1))
    for payload in (user, auth.web_user_payload(user), MiniAppService(db=Mock()).user_center_payload(user)):
        assert payload["role"] == role
        assert payload["workorder_scopes"] == lines
        assert payload["role_text"]
    assert auth.has_permission("设计发布", user) == (role in ("admin", "designer"))


@pytest.fixture
def session(monkeypatch):
    db = Store()
    user = {"id": 1, "role": "designer", "miniapp_allowed": True}
    monkeypatch.setattr(http, "_current_web_user", lambda: user)
    monkeypatch.setattr(http, "_verify_native_token", lambda *a, **kw: user)
    monkeypatch.setattr(routes, "get_native_db_client", lambda: db)
    return http.app.test_client(), user, db


@pytest.mark.parametrize("role", ["screen_staff", "tea_staff", "uv_staff"])
def test_denied(session, role):
    client, user, _ = session
    user["role"] = role
    paths = dict(uv="/api/workflow/orders", tea="/api/tea-orders", bag="/api/bag-print-orders")
    for line, path in paths.items():
        if line not in workorder_scopes(user):
            assert client.get(path).status_code == 403
        assert client.post(path, json={}).status_code == 403
    assert client.get("/api/orders/recent").status_code == 403
    assert client.delete("/api/bag-print-orders/1", json={"revision":1}).status_code == 403
    assert client.get("/api/mini/orderflow/list").status_code == 403


def test_lifecycle(session):
    client, user, db = session
    path = "/api/bag-print-orders"
    data = dict(customer_name="林茶庄", bag_spec="春茶礼盒", qty=30, urgent=1)
    assert client.post(path,json={**data,"qty":-1}).status_code == 400
    created = client.post(path,json=data).json["data"]
    assert re.fullmatch("TD-[0-9]{8}-01", created["order_no"])
    assert client.patch(path+"/1",json={"revision":1,"qty":40}).json["data"]["qty"] == 40
    assert client.get(path+"?status=waiting&keyword=林&urgent=1").json["data"]["counts"]["urgent"] == 1
    user["role"] = "screen_staff"
    queue = client.get("/api/mini/workorders/summary").json["data"]
    assert queue["items"][0]["qty"] == 40
    assert queue["counts"] == [dict(line="bag",pending=1,urgent=1)]
    assert client.patch(path+"/1",json=data).status_code == 403
    assert client.post(path+"/1/action",json=dict(action="start",revision=1)).status_code == 409
    for rev, (action, status) in enumerate([("start","printing"),("complete","done"),("withdraw","waiting")],2):
        assert client.post(path+"/1/action",json=dict(action=action,revision=rev)).json["data"]["status"] == status
    assert client.post(path+"/1/action",json=dict(action="cancel",revision=5)).status_code == 403
    user["role"]="designer"
    assert client.post(path+"/1/action",json=dict(action="cancel",revision=5)).json["data"]["status"] == "canceled"
    assert client.delete(path+"/1",json=dict(revision=6)).status_code == 403
    user["role"]="admin"
    assert client.delete(path+"/1",json=dict(revision=6)).status_code == 200
    assert not bag.list_orders(db,{})["items"]


@pytest.mark.parametrize("role", ["admin", "designer"])
def test_combined_queue(session, role):
    client, user, db = session
    user["role"] = role
    db.db.executescript("""
    CREATE TABLE workflow_order(id,workflow_no,created_at,status,is_made,is_delivered,remark,deleted_at,
       customer_name_snapshot,goods_name_snapshot,color_snapshot,quantity,order_image_urls,is_screen_print,updated_at);
    INSERT INTO workflow_order VALUES(1,'W1','2026','pending',0,0,'【加急】',NULL,'客户','礼盒','红',12,'[]',1,'2026');
    CREATE TABLE tea_packing_order(id,order_no,created_at,status,revision,search_text,details);
    INSERT INTO tea_packing_order VALUES(1,'T1','2026','received',1,'甲茶',
      '{"customer":{"name":"甲"},"tea":"茶","total":3,"total_unit":"斤","grams":8,"note":""}');
    """)
    bag.change(db,None,dict(customer_name="甲",bag_spec="盒",qty=3),1,"create")
    path = "/api/mini/workorders/summary?phase=all&line="
    result = client.get(path + "all").json["data"]
    assert [r["line"] for r in result["items"]] == ["uv", "bag", "tea"]
    assert result["total"] == 3
    assert result["items"][0]["lines"][1]["phase"] == "missing"
    assert result["items"][1]["standalone"]
    assert result["items"][2]["phase"] == "waiting"
    assert dict(line="bag", pending=1, urgent=0) in result["counts"]
    bags = client.get(path + "bag").json["data"]
    assert bags["total"] == 1 and [r["line"] for r in bags["items"]] == ["bag"]
    assert bag.summary(db, ["uv", "tea", "bag"], {"keyword": "TD-"})["total"] == 1
    assert bag.summary(db, ["uv", "tea", "bag"], {"line": "bag", "page": 2})["total"] == 1
    assert bag.summary(db, ["uv", "tea", "bag"], {"phase": "done"})["total"] == 0
    assert result["items"][0]["order_no"] == "W1"
    db.db.execute("UPDATE workflow_order SET status='completed', is_delivered=1")
    waiting = client.get("/api/mini/workorders/summary?line=all&phase=waiting").json["data"]
    assert waiting["total"] == 2 and [r["line"] for r in waiting["items"]] == ["bag", "tea"]
    assert client.get(path + "all").json["data"]["total"] == 3
    assert client.get("/api/mini/workorders/summary?line=bag&phase=waiting").json["data"]["total"] == 1
    db.db.execute("UPDATE workflow_order SET status='pending', is_delivered=0")
    db.db.execute("UPDATE workflow_order SET workflow_no=?, quantity=?", ("WF" + "a"*64, "10.000"))
    uv = bag.summary(db, ["uv"], {"keyword": "WFaaaa"})["items"][0]
    assert (uv["order_no"], uv["qty"], uv["id"]) == ("1", "10", 1)
    db.db.execute("UPDATE workflow_order SET workflow_no=?, quantity=?", ("b"*40, "10.500"))
    uv = bag.summary(db, ["uv"], {})["items"][0]
    assert (uv["order_no"], uv["qty"]) == ("1", "10.5")
    for term, line in (("礼盒", "uv"), ("甲茶", "tea"), ("TD-", "bag")):
        filtered = bag.summary(db, ["uv", "tea", "bag"], {"keyword": term, "line": "bag" if line == "bag" else "all"})
        assert [r["line"] for r in filtered["items"]] == [line]
    assert not bag.summary(db, ["tea"], {"keyword": "TD-"})["items"]


def test_customer_role_and_internal_api_boundary(session, monkeypatch):
    from src.services.business.auth import role_code, role_label

    client, user, _ = session
    user.update(role="customer", linked_party_id=55)
    assert role_code("客户") == role_code("普通客户") == "customer"
    assert role_label("customer") == "普通客户"
    assert not AuthService(db=Mock()).web_user_can_access_admin(user)
    headers = {"X-SJ-Client": "miniapp", "X-SJ-Token": "test"}
    for path in (
        "/api/business/bag-print-workorders", "/api/bag-print-orders", "/api/tea-orders",
        "/api/mini/workorders/summary", "/api/mini/inventory/list", "/api/inventory/balances",
        "/api/mini/workflow-order/employee-list", "/api/mini/workflow-order/inventory-search",
        "/api/workflow/orders", "/api/sales/cards", "/api/mini/designs", "/api/users",
    ):
        assert client.get(path, headers=headers).status_code == 403, path
    for path in ("/api/tea-orders/1/action", "/api/bag-print-orders/1/action",
                 "/api/mini/workflow-order/status-update", "/api/mini/workflow-order/save"):
        assert client.post(path, headers=headers, json={}).status_code == 403
    for name in ("_db_workflow_orders", "_db_sales_cards"):
        monkeypatch.setattr(http, name, Mock(return_value=([], 0)))
    result = client.get("/api/mini/orderflow/list?customer_id=999", headers=headers)
    assert result.status_code == 200
    for query in (http._db_workflow_orders, http._db_sales_cards):
        assert query.call_args.kwargs["customer_id"] == 55


@pytest.mark.parametrize("role,allowed", [
    ("admin", {"uv", "tea", "bag"}), ("designer", {"uv", "tea", "bag"}),
    ("uv_staff", {"uv"}), ("tea_staff", {"tea"}), ("screen_staff", {"bag"}), ("customer", set()),
])
@pytest.mark.parametrize("mini", [True, False])
def test_progress_scope_and_uv_steps(session, monkeypatch, role, allowed, mini):
    from src.channels.http_api import tea_packing
    from src.engine.native_db import NativeDBClient

    client, user, db = session
    user["role"] = role
    headers = {"X-SJ-Client": "miniapp", "X-SJ-Token": "test"} if mini else {}
    db.db.executescript("""
    CREATE TABLE workflow_order(id,is_made,is_delivered,status,updated_at,deleted_at);
    INSERT INTO workflow_order VALUES(1,0,0,'pending',NULL,NULL);
    CREATE TABLE workflow_order_log(workflow_order_id,action,field_name,new_value,operator_user_id,created_at);
    """)
    native = object.__new__(NativeDBClient)
    native.transaction = db.transaction
    native._operator_user_id = lambda: 1
    monkeypatch.setattr(http, "get_workflow_service", lambda: Mock(update_status=native.update_workflow_status))
    monkeypatch.setattr(tea_packing, "get_native_db_client", lambda: db)
    advance = Mock(return_value={"status": "waiting"})
    monkeypatch.setattr(tea_packing.tea, "advance", advance)
    bag.change(db, None, dict(customer_name="甲",bag_spec="盒",qty=3), 1, "create")
    def post(path, **data):
        return client.post("/api/" + path, json=data, headers=headers).status_code
    uv = "workflow/orders/1/status"
    assert post(uv,field="stage",value=5) == (409 if "uv" in allowed else 403)
    for legacy in ("order_type", "is_delivered"):
        assert post(uv,field=legacy,value=1) == (409 if "uv" in allowed else 403)
    for stage in (4, 5, 4, 2, 4, 5):
        assert post(uv,field="stage",value=stage) == (200 if "uv" in allowed else 403)
        row = db.query("SELECT * FROM workflow_order")[0]
        assert row["is_made"] == int("uv" in allowed and stage >= 4)
        assert row["is_delivered"] == int("uv" in allowed and stage == 5)
        assert row["status"] == ("completed" if row["is_delivered"] else "pending")
        if stage == 5:
            assert post(uv, field="is_made", value=0) == (409 if "uv" in allowed else 403)
            assert post(uv, field="stage", value=2) == (409 if "uv" in allowed else 403)
    for revision, action in enumerate(("queue", "complete", "reopen", "unqueue"), 1):
        assert post("tea-orders/1/action", action=action, revision=revision) == (200 if "tea" in allowed else 403)
    assert advance.call_count == (4 if "tea" in allowed else 0)
    for revision, (action, state) in enumerate([
        ("complete", "done"), ("withdraw", "waiting"), ("start", "printing"),
        ("withdraw", "waiting"), ("start", "printing"), ("complete", "done"),
    ], 1):
        assert post("bag-print-orders/1/action", action=action, revision=revision) == (200 if "bag" in allowed else 403)
        assert db.query("SELECT status FROM bag_print_workorders")[0]["status"] == (state if "bag" in allowed else "waiting")


@pytest.fixture
def workflow_db():
    from decimal import Decimal
    from src.engine.native_db import NativeDBClient

    class NativeCursor(Cursor):
        def execute(self, sql, params=()):
            return super().execute(sql, tuple(str(x) if isinstance(x, Decimal) else x for x in params))

    class WorkflowStore(Store):
        @contextmanager
        def transaction(self):
            with self.db:
                yield self.db.cursor(factory=NativeCursor)

    db = WorkflowStore()
    db.db.executescript("""
        CREATE TABLE workflow_order(id INTEGER PRIMARY KEY,workflow_no,customer_id,customer_name_snapshot,
            customer_phone_snapshot,goods_name_snapshot,color_snapshot,quantity,order_image_urls,
            is_screen_print,is_made,is_delivered,status,remark,source,created_by_user_id,created_at,
            updated_at,deleted_at,sku_id,sku_no_snapshot);
        CREATE TABLE workflow_order_log(workflow_order_id,action,operator_user_id,note,created_at);
        CREATE TABLE party(id,kind,deleted_at,name,phone_normalized);
    """)
    native = object.__new__(NativeDBClient)
    native.transaction = db.transaction
    native._operator_user_id = lambda: 7
    native._find_party_id = lambda *args: None
    return db, native


def test_uv_auto_bag(workflow_db):
    db, native = workflow_db
    manual = dict(customer_name="甲", bag_spec="盒", qty=3)
    for _ in range(2):
        assert bag.change(db, None, manual, 1, "create")["source_workflow_order_id"] is None
    save = native.save_workflow_order
    args = dict(customer_name="甲", goods_name="礼盒", order_quantity="10.000", color="金",
                is_screen_print=1, order_images=["https://example.org/art.png"], remark="【加急】今天")
    oid = save(**args)["data"]["id"]

    def linked():
        row, = db.query("SELECT * FROM bag_print_workorders WHERE source_workflow_order_id=%s", (oid,))
        return bag.public(row)

    first = linked()
    assert (first["qty"], first["artwork_url"], first["urgent"], first["created_by"]) == (10, args["order_images"][0], 1, 7)
    save(**args, order_id=oid)
    assert linked() == first
    args.update(customer_name="乙", goods_name="新盒", remark="[加急]更新", order_images=["javascript:bad"])
    save(**args, order_id=oid)
    assert linked()["customer_name"] == "乙" and linked()["artwork_url"] == "" and linked()["urgent"]
    native.correct_workflow_order_product(oid, goods_name="校准", color="蓝")
    assert linked()["bag_spec"] == "校准" and linked()["color_name"] == "蓝"
    args["is_screen_print"] = 0
    save(**args, order_id=oid)
    assert linked()["status"] == "canceled"
    args["is_screen_print"] = 1
    save(**args, order_id=oid)
    assert linked()["status"] == "waiting" and linked()["id"] == first["id"]
    for action, status in (("start", "printing"), ("complete", "done")):
        bag.change(db, first["id"], dict(action=action, revision=linked()["revision"]), 7, "advance")
        for flag in (0, 1):
            args.update(is_screen_print=flag, remark=status)
            save(**args, order_id=oid)
            assert linked()["status"] == status
        assert linked()["note"] == status
    native.delete_workflow_orders(str(oid))
    assert linked()["status"] == "done"


def test_uv_batch_link_and_atomicity(workflow_db):
    db, native = workflow_db
    row = dict(customer_name="甲", goods_name="盒", order_quantity=5, is_screen_print=1)
    with pytest.raises(ValueError):
        native.save_workflow_orders_batch([row, dict(row, order_quantity=1.5)])
    assert not db.query("SELECT * FROM workflow_order") and not db.query("SELECT * FROM bag_print_workorders")
    for _ in range(2):
        native.save_workflow_orders_batch([row], batch_id="repeat")
    linked, = db.query("SELECT * FROM bag_print_workorders")
    native.delete_workflow_orders(str(linked["source_workflow_order_id"]))
    assert db.query("SELECT status FROM bag_print_workorders") == [{"status": "canceled"}]


def test_screen_backfill(workflow_db, capsys):
    from scripts.sync_active_screen_print_orders import main

    db, native = workflow_db
    for status, deleted, delivered, screen in [
        ("pending", None, 0, 1), ("completed", None, 0, 1), ("deleted", None, 0, 1),
        ("canceled", None, 0, 1), ("pending", "today", 0, 1), ("pending", None, 1, 1),
        ("pending", None, 0, 0),
    ]:
        db.db.execute("""INSERT INTO workflow_order(workflow_no,quantity,status,deleted_at,is_delivered,is_screen_print)
                         VALUES ('UV-T',5,?,?,?,?)""", (status, deleted, delivered, screen))
    before = db.db.total_changes
    main([], db)
    assert db.db.total_changes == before and "待补数量 1" in capsys.readouterr().out
    main(["--apply"], db)
    main(["--apply"], db)
    assert "待补数量 0" in capsys.readouterr().out
    assert db.query("SELECT source_workflow_order_id FROM bag_print_workorders") == [{"source_workflow_order_id": 1}]
    db.db.execute("UPDATE workflow_order SET status='canceled' WHERE id=1")
    bag.sync_from_workflow_order(db, 1, 7)
    assert db.query("SELECT status FROM bag_print_workorders") == [{"status": "canceled"}]


def test_screen_direct_done_and_legacy_pending(session):
    client, user, db = session
    user["role"] = "screen_staff"
    bag.change(db, None, dict(customer_name="甲", bag_spec="盒", qty=3), 1, "create")
    path = "/api/mini/workorders/summary?phase=waiting"
    for revision, action in enumerate(["complete", "withdraw", "start", "complete", "withdraw"], 1):
        response = client.post("/api/bag-print-orders/1/action", json=dict(action=action, revision=revision))
        expected = {"complete": "done", "withdraw": "waiting", "start": "printing"}[action]
        assert response.json["data"]["status"] == expected
        data = client.get(path.replace("waiting", "printing") if action == "start" else path).json["data"]
        assert data["total"] == len(data["items"]) == int(action != "complete")
        assert sum(r["pending"] for r in data["counts"]) == data["total"]


def test_dual_progress_before_pagination_and_customer_projection(session, monkeypatch):
    from src.engine.native_db import NativeDBClient

    client, user, db = session
    db.db.executescript("""
        CREATE TABLE workflow_order(id,workflow_no,created_at,status,is_made,is_delivered,remark,deleted_at,
            customer_name_snapshot,goods_name_snapshot,color_snapshot,quantity,order_image_urls,is_screen_print,
            updated_at,customer_id,created_by_user_id,sales_order_id,customer_phone_snapshot);
        CREATE TABLE auth_user(id,display_name,username);
        CREATE TABLE sales_order(id,sales_no);
        INSERT INTO auth_user VALUES(9,'secret','secret');
    """)
    for i in range(1, 24):
        db.db.execute("""INSERT INTO workflow_order VALUES(?,?,'2026-01-01','completed',1,1,'secret',NULL,
            '客户','礼盒','红',12,'[]',?,'2026-01-02',55,9,NULL,'secret')""", (i, str(i), int(i <= 2)))
    db.db.execute("UPDATE workflow_order SET order_image_urls=? WHERE id=1",
                  (json.dumps([{"url": "https://example.com/demo.png", "operator": "secret"}]),))
    bag.change(db, None, dict(customer_name="甲", bag_spec="专用袋", qty=3), 1, "create")
    db.db.execute("UPDATE bag_print_workorders SET source_workflow_order_id=1,status='printing'")
    scopes = ["uv", "bag"]
    partial = bag.summary(db, scopes, {"phase": "partial"})
    assert partial["total"] == 2
    missing, linked = partial["items"]
    assert missing["overall_summary"] == "礼盒已好，提袋待核"
    assert linked["overall_summary"] == "礼盒已好，提袋印刷中"
    assert linked["lines"][1]["revision"] == 1
    assert bag.summary(db, scopes, {"keyword": "专用袋"})["total"] == 1
    done = bag.summary(db, scopes, {"phase": "done", "page": 2})
    assert done["total"] == 21 and len(done["items"]) == 1
    assert len(done["items"][0]["lines"]) == 1

    user.update(role="customer", linked_party_id=55)
    monkeypatch.setattr(http, "_db_workflow_orders", lambda *a, **kw: NativeDBClient.workflow_orders(db, *a, **kw))
    monkeypatch.setattr(http, "_db_sales_cards", lambda *a, **kw: ([dict(id=2, created_by_name="secret")], 1))
    headers = {"X-SJ-Client": "miniapp", "X-SJ-Token": "test"}
    response = client.get("/api/mini/orderflow/list?status=partial&page_size=1&page=2", headers=headers)
    assert b"secret" not in response.data
    data = response.json["data"]
    assert data["workflow_total"] == 2
    card = data["workflows"][0]
    assert card["order_images"] == ["https://example.com/demo.png"]
    assert card["overall_status"] == "partial" and card["order_type"] == 0
    assert card["lines"][1]["phase"] == "printing"
    assert set(card["lines"][1]) == {"id", "line", "status", "phase", "updated_at"}
    bag.change(db, 1, {"revision": 1, "action": "complete"}, 1, "advance")
    assert bag.summary(db, scopes, {"phase": "done"})["total"] == 22
    finished = client.get("/api/mini/orderflow/list?overall_status=done&page_size=1&page=22", headers=headers).json["data"]
    assert finished["workflow_total"] == 22
    assert finished["workflows"][0]["overall_label"] == "整单已完成"
    db.db.execute("UPDATE workflow_order SET status='pending',is_made=0,is_delivered=0 WHERE id=1")
    assert bag.summary(db, scopes, {"keyword": "专用袋"})["items"][0]["overall_summary"] == "提袋已好，礼盒制作中"


@pytest.mark.parametrize("status, phase", [("received", "waiting"), ("waiting", "printing"), ("done", "done")])
def test_tea_queue_retains_phase_revision_and_materials(session, status, phase):
    client, user, db = session
    user["role"] = "tea_staff"
    db.db.execute("CREATE TABLE tea_packing_order(id,order_no,created_at,status,revision,search_text,details)")
    details = dict(customer={"name": "茶庄"}, tea="白茶", total=3, total_unit="斤", grams=8,
                   note="", bag={"note": "自带"}, box={"sku": {"name": "双罐盒"}})
    db.db.execute("INSERT INTO tea_packing_order VALUES(1,'BC1','2026',?,7,'白茶',?)", (status, json.dumps(details)))
    for line in ("all", "tea"):
        response = client.get(f"/api/mini/workorders/summary?line={line}&phase={phase}")
        item, = response.json["data"]["items"]
        assert (item["line"], item["phase"], item["revision"]) == ("tea", phase, 7)
        assert (item["bag_name"], item["box_name"], item["qty"]) == ("自带", "双罐盒", "3斤")


@pytest.fixture
def search_queue(session):
    from src.services.business.tea_packing import search_text

    client, user, db = session
    db.db.executescript("""
        CREATE TABLE workflow_order(id,workflow_no,created_at,status,is_made,is_delivered,remark,deleted_at,
            customer_name_snapshot,goods_name_snapshot,color_snapshot,quantity,order_image_urls,is_screen_print,updated_at);
        CREATE TABLE tea_packing_order(id,order_no,created_at,status,revision,search_text,details);
    """)
    for i, (phase, tea_status) in enumerate([("waiting", "received"), ("printing", "waiting"), ("done", "done")], 1):
        name = f"大红袍 茶庄{i}"
        db.db.execute("""INSERT INTO workflow_order VALUES(?,?,'2026','pending',?,?,?,NULL,
            ?,'春茶礼盒','红',12,'[]',1,'2026')""",
            (i, f"UV-{i}", phase != "waiting", phase == "done", "【加急】" if i == 1 else "", name))
        for linked in (True, False):
            row = bag.change(db, None, dict(customer_name=name, bag_spec="配套袋" if linked else "独立袋",
                                             qty=1, urgent=int(i == 1)), 1, "create")
            db.db.execute("UPDATE bag_print_workorders SET source_workflow_order_id=?,order_no=?,status=? WHERE id=?",
                          (i if linked else None, ("BP-" if linked else "TD-") + str(i), phase, row["id"]))
        details = dict(customer={"name": name, "phone": ""}, tea="岩茶", total=3, total_unit="斤", grams=8,
                       note="【加急】" if i == 1 else "", box=None,
                       bag={"note": "", "sku": {"code": "SJ88", "name": "山场泡袋", "color": "蓝"}})
        db.db.execute("INSERT INTO tea_packing_order VALUES(?,?,'2026',?,1,?,?)",
                      (i, f"BC-{i}", tea_status, search_text(details), json.dumps(details)))
    return client, user, db


def queue_page(client, keyword, line="all", phase="all", page=1, **extra):
    response = client.get("/api/mini/workorders/summary",
                          query_string=dict(line=line, keyword=keyword, phase=phase, page=page, **extra),
                          headers={"X-SJ-Client": "miniapp", "X-SJ-Token": "test"})
    assert response.status_code == 200
    return response.json["data"]


def test_all_customer_search_keeps_collations_separate(search_queue):
    client, user, db = search_queue
    statements = []
    db.db.set_trace_callback(statements.append)
    result = queue_page(client, "袍")
    assert result["total"] == len(result["items"]) == 9
    assert {r["line"]: (r["pending"], r["urgent"]) for r in result["counts"]} == {
        "uv": (2, 1), "tea": (2, 1), "bag": (4, 2),
    }
    # SQLite tolerates the mixed CONCAT_WS that fails with MariaDB 1267 in both COUNT and page SQL.
    for sql in statements:
        for fields in re.findall(r"CONCAT_WS\(([^()]*)\)", sql, re.I):
            assert not ("wo." in fields and "bp." in fields)
    for keyword in ("BC-1", "岩茶", "山场泡袋", "SJ88"):
        tea, = queue_page(client, keyword, phase="waiting")["items"]
        assert tea["order_no"] == "BC-1" and tea["bag_name"] == "山场泡袋"
    assert queue_page(client, "BP-1")["items"][0]["order_no"] == "UV-1"
    assert queue_page(client, "配套袋", line="uv")["total"] == 0
    db.db.execute("UPDATE bag_print_workorders SET status='done' WHERE order_no='BP-1'")
    assert queue_page(client, "配套袋", overall_status="partial")["total"] == 1
    assert queue_page(client, "配套袋", phase="waiting")["total"] == 0
    db.db.execute("UPDATE bag_print_workorders SET status='canceled' WHERE order_no='BP-1'")
    assert queue_page(client, "BP-1")["total"] == 0
    user["role"] = "uv_staff"
    assert queue_page(client, "配套袋")["total"] == 0


@pytest.mark.parametrize("line,number,goods,multiplier", [
    ("all", "BP-", "配套袋", 3), ("uv", "UV-", "春茶礼盒", 1),
    ("bag", "TD-", "独立袋", 2), ("tea", "BC-", "山场泡袋", 1),
])
@pytest.mark.parametrize("phase,n", [
    ("all", 3), ("active", 2), ("waiting", 1), ("printing", 1),
    ("done", 1), ("urgent", 1), ("partial", 0),
])
def test_search_by_line_and_phase(search_queue, line, number, goods, multiplier, phase, n):
    client, _, _ = search_queue
    for keyword, expected in [(" 大红袍 茶庄 ", n * multiplier), (number, n), (goods, n)]:
        result = queue_page(client, keyword, line, phase)
        assert result["total"] == len(result["items"]) == expected
        assert not result["more"]
        if phase in ("waiting", "printing", "done"):
            assert all(row["phase"] == phase for row in result["items"])


@pytest.mark.parametrize("keyword", ["%", "_", "=", "'", '"', "\\", "色 板", "】】"])
def test_literal_search(search_queue, keyword):
    client, _, db = search_queue
    db.db.execute("UPDATE bag_print_workorders SET plate_no=? WHERE order_no='BP-2'", (keyword,))
    for line, number in [("all", "UV-2"), ("bag", "BP-2")]:
        result = queue_page(client, keyword, line)
        assert result["total"] == 1
        assert result["items"][0]["order_no"] == number
    result = client.get("/api/bag-print-orders", query_string={"keyword": keyword}).json["data"]
    assert result["counts"]["all"] == 1 and result["items"][0]["order_no"] == "BP-2"


def test_queue_search_pages_and_defaults(search_queue):
    client, _, db = search_queue
    for q in ("", "   "):
        assert queue_page(client, q)["total"] == 9
    assert client.get("/api/mini/workorders/summary").json["data"]["total"] == 6
    for _ in range(35):
        bag.change(db, None, dict(customer_name="大红袍", bag_spec="独立袋", qty=1), 1, "create")
    pages = [queue_page(client, "大红袍", page=p) for p in range(1, 5)]
    assert [p["total"] for p in pages] == [44] * 4
    assert [len(p["items"]) for p in pages] == [20, 20, 4, 0]
    assert [p["more"] for p in pages] == [True, True, False, False]
    assert all(p["counts"] == pages[0]["counts"] for p in pages)
    assert len({(r["line"], r["id"]) for p in pages for r in p["items"]}) == 44
