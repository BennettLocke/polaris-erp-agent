"""Exercise scoped Flask routes against a disposable database."""
import re
import sqlite3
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
        db.create_function("CONCAT_WS", -1, lambda sep, *args: sep.join(args))
        db.create_function("JSON_UNQUOTE", 1, lambda value: value)
        sql = (Path(__file__).parents[1] / "database/schema/024_bag_print_workorders.sql").read_text(encoding="utf8")
        sql = sql.replace("BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT", "INTEGER PRIMARY KEY AUTOINCREMENT")
        sql = re.sub(r",\s*INDEX queue_idx.*", "", sql)
        sql = re.sub(r" ENGINE=.*?;", ";", sql)
        db.executescript(sql + sql)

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
    for rev, (action, status) in enumerate([("start","printing"),("complete","done"),("withdraw","printing")],2):
        assert client.post(path+"/1/action",json=dict(action=action,revision=rev)).json["data"]["status"] == status
    assert client.post(path+"/1/action",json=dict(action="cancel",revision=5)).status_code == 403
    user["role"]="designer"
    assert client.post(path+"/1/action",json=dict(action="cancel",revision=5)).json["data"]["status"] == "canceled"
    assert client.delete(path+"/1",json=dict(revision=6)).status_code == 403
    user["role"]="admin"
    assert client.delete(path+"/1",json=dict(revision=6)).status_code == 200
    assert not bag.list_orders(db,{})["items"]


def test_combined_queue(session):
    _, _, db = session
    db.db.executescript("""
    CREATE TABLE workflow_order(id,workflow_no,created_at,status,is_made,is_delivered,remark,deleted_at,
       customer_name_snapshot,goods_name_snapshot,color_snapshot,quantity,order_image_urls);
    INSERT INTO workflow_order VALUES(1,'W1','2026','pending',0,0,'【加急】',NULL,'客户','礼盒','红',12,'[]');
    CREATE TABLE tea_packing_order(id,order_no,created_at,status,revision,details);
    INSERT INTO tea_packing_order VALUES(1,'T1','2026','received',1,
      '{"customer":{"name":"甲"},"tea":"茶","total":3,"total_unit":"斤","grams":8,"note":""}');
    """)
    bag.change(db,None,dict(customer_name="甲",bag_spec="盒",qty=3),1,"create")
    result = bag.summary(db,["uv","tea","bag"],{})
    assert [r["line"] for r in result["items"]] == ["uv","bag","tea"]
    assert len(result["counts"]) == 3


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
