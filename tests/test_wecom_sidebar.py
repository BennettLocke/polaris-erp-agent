import hashlib
import json
import sqlite3
from urllib.parse import parse_qs, urlsplit

import pytest

from src.channels import http_api as api
from src.channels.http_api import sidebar_auth as auth
from src.channels.http_api import sidebar_sales as sales
from src.channels.http_api import wecom_sidebar as sidebar
from src.engine.native_db import NativeDBClient, current_native_operator_user_id
from src.services.business.auth import AuthService
from src.services.business.users import UserService
from tests.test_mini_designs import env  # noqa: F401 - real archive fixture

ROOT = "/wecom-sidebar"
BASE = ROOT + "/api/"
RESOLVE = "/api/mini/sales-share/resolve"


class DB:
    def __init__(self):
        self.c = sqlite3.connect(":memory:")
        self.c.row_factory = sqlite3.Row
        self.c.create_function("NOW", 0, lambda: "now")
        self.c.executescript("""
            CREATE TABLE auth_user(id,role,is_admin,is_active,approval_status,wecom_userid UNIQUE,updated_at);
            INSERT INTO auth_user VALUES(7,'designer',0,1,'approved','employee',NULL);
            CREATE TABLE sales_order(id,customer_id,customer_name_snapshot,status,created_by_user_id,
                sales_at,receivable_amount,deleted_at,canceled_at,sales_no,note);
            INSERT INTO sales_order VALUES(12345,888,'茶坊 13911111111','confirmed',7,'2026-12-04',42,NULL,NULL,'internal','secret');
            INSERT INTO sales_order VALUES(67890,888,'other','confirmed',8,'2026-12-05',42,NULL,NULL,'private','secret');
            CREATE TABLE sales_order_item(sales_order_id,line_no,sku_id,title_snapshot,color_snapshot,quantity,
                unit_price,amount,unit_id,note,cost_price_snapshot,warehouse_id);
            INSERT INTO sales_order_item VALUES(12345,0,9,'礼盒',NULL,2,21,42,1,'secret',19,22);
            INSERT INTO sales_order_item VALUES(67890,0,9,'提袋','红',2,21,42,1,'secret',19,22);
            CREATE TABLE product_sku(id,main_image_url);
            INSERT INTO product_sku VALUES(9,'https://evil.invalid/secret.jpg');
            CREATE TABLE sales_order_price_log(id,sales_order_id);
            CREATE TABLE sales_order_share(public_no,sales_order_id,token_digest UNIQUE,content_hash,issued_by,
                revoked_at,invalidated_at);
        """)

    def query(self, sql, args=()):
        return [dict(row) for row in self.c.execute(sql.replace("%s", "?"), args)]

    def execute(self, sql, args=()):
        return self.c.execute(sql.replace("%s", "?"), args).rowcount

    update_user = NativeDBClient.update_user


@pytest.fixture
def browser(tmp_path, monkeypatch):
    monkeypatch.setenv("WECOM_SIDEBAR_STATE_DIR", str(tmp_path / "sidebar"))
    monkeypatch.setenv("WECOM_SIDEBAR_SECRET", "private")
    monkeypatch.setenv("WECOM_CORP_ID", "corp")
    monkeypatch.delenv("WECOM_SIDEBAR_SALES_CARD_ENABLED", raising=False)
    monkeypatch.delenv("WECOM_SIDEBAR_HOSTS", raising=False)
    db = DB()
    service = AuthService(db=db)
    monkeypatch.setattr(sidebar, "get_auth_service", lambda: service)
    monkeypatch.setattr(auth, "call", lambda path, params: {"UserId": "employee"})
    return api.app.test_client(), db


def begin(client):
    result = client.get(ROOT)
    assert result.status_code == 302
    args = parse_qs(urlsplit(result.location).query)
    assert args["scope"] == ["snsapi_base"]
    assert args["redirect_uri"] == ["https://ai.513sjbz.com/wecom-sidebar/oauth/callback"]
    assert "Secure" in result.headers["Set-Cookie"]
    return ROOT + "/oauth/callback?code=private&state=" + args["state"][0]


def login(client):
    result = client.get(begin(client))
    assert result.location == ROOT
    assert all(v in result.headers["Set-Cookie"] for v in ("Secure", "HttpOnly", "SameSite=Lax"))
    return {"X-Sidebar-CSRF": client.get(BASE + "bootstrap").json["data"]["csrf"]}


def test_state_bound_consumed_and_session_isolated(browser, monkeypatch):
    client, db = browser
    monkeypatch.setattr(api, "_current_web_user", lambda: pytest.fail("ERP cookie used"))
    assert client.get(BASE + "sales").status_code == 401
    callback = begin(client)
    assert api.app.test_client().get(callback).status_code == 403
    assert client.get(callback).status_code == 302
    client.set_cookie(sidebar.STATE, callback.split("state=")[1], path=ROOT)
    assert client.get(callback).status_code == 403
    assert client.post(BASE + "sales-shares", json={}).status_code == 403
    assert client.get(BASE + "sales").status_code == 200
    assert current_native_operator_user_id() is None
    db.execute("UPDATE auth_user SET is_active=0")
    assert client.get(BASE + "sales").status_code == 403


def test_external_disabled_and_unbound(browser, monkeypatch):
    client, db = browser
    with monkeypatch.context() as patch:
        patch.setattr(auth, "call", lambda *a: {"OpenId": "outside"})
        assert client.get(begin(client)).status_code == 403
    db.execute("UPDATE auth_user SET is_active=0")
    assert client.get(begin(client)).status_code == 403
    db.execute("UPDATE auth_user SET is_active=1,wecom_userid=NULL")
    assert client.get(begin(client)).status_code == 302
    assert client.get(BASE + "bootstrap").json["data"] == {"unbound": True, "userId": "employee"}
    assert client.get(BASE + "sales").status_code == 403
    users = UserService(db=db)
    monkeypatch.setattr(api, "get_user_service", lambda: users)
    monkeypatch.setattr(api, "_current_web_user", lambda: {"id": 1, "role": "admin"})
    assert client.patch("/api/users/7", json={"wecom_userid": "bad id"}).status_code == 400
    assert client.patch("/api/users/7", json={"wecom_userid": " employee "}).status_code == 200
    assert client.get(BASE + "sales").status_code == 200
    assert users.update(7, wecom_userid="")["code"] == 0
    assert client.get(BASE + "sales").status_code == 403


@pytest.mark.parametrize("suffix", ["", "/"])
def test_sidebar_entry_and_sign_require_auth(browser, suffix):
    client, _ = browser
    assert client.get(ROOT + suffix).status_code == 302
    body = {"url": "https://ai.513sjbz.com" + ROOT + suffix}
    assert client.post(BASE + "sign", json=body).status_code == 401
    login(client)
    assert client.post(BASE + "sign", json=body).status_code == 403


@pytest.mark.parametrize("suffix", ["", "/"])
def test_signatures_refresh_and_query(tmp_path, monkeypatch, suffix):
    monkeypatch.setenv("WECOM_SIDEBAR_STATE_DIR", str(tmp_path))
    monkeypatch.setenv("WECOM_SIDEBAR_SECRET", "private")
    monkeypatch.setenv("WECOM_CORP_ID", "corp")
    monkeypatch.delenv("WECOM_SIDEBAR_HOSTS", raising=False)
    calls = []

    def remote(path, params, body=None):
        calls.append(path)
        if path == "gettoken":
            return {"access_token": str(len(calls)), "expires_in": 7200}
        if params["access_token"] == "1":
            return {"errcode": 42001}
        if path == "ticket/get":
            assert params["type"] == "agent_config"
        return {"ticket": "secret-" + path, "expires_in": 7200}

    monkeypatch.setattr(auth, "_request", remote)
    url = f"https://ai.513sjbz.com/wecom-sidebar{suffix}?q=%2F&b=2"
    data = auth.signatures(url + "#skip")
    auth.signatures(url)
    assert len(calls) == 5
    assert "secret" not in json.dumps(data)
    for kind, path in (("corp", "get_jsapi_ticket"), ("agent", "ticket/get")):
        sig = data[kind]
        raw = f"jsapi_ticket=secret-{path}&noncestr={sig['nonceStr']}&timestamp={sig['timestamp']}&url={url}"
        assert sig["signature"] == hashlib.sha1(raw.encode()).hexdigest()
    auth.signatures(url, retry=True)
    assert len(calls) == 7
    for path in ("/wecom-sidebar//", "/wecom-sidebar/api/sign", "/wecom-sidebar-other"):
        with pytest.raises(ValueError):
            auth.signatures("https://ai.513sjbz.com" + path)
    for bad in ("http://ai.513sjbz.com", "https://ai.513sjbz.com.evil", "https://ai.513sjbz.com@evil"):
        with pytest.raises(ValueError):
            auth.signatures(bad + ROOT)


def test_suggestion_membership(monkeypatch):
    response = {
        "group_chat": {"name": "群", "member_list": [{"type": 1, "userid": "a"}]},
        "follow_user": [{"userid": "b", "remark": "私密"}, {"userid": "a", "remark": "客户"}],
    }
    monkeypatch.setattr(auth, "call", lambda *a, **kw: response)
    assert auth.suggestion("a", {"chatId": "1"}) == "群"
    assert auth.suggestion("b", {"chatId": "1"}) == ""
    assert auth.suggestion("a", {"externalUserId": "1"}) == "客户"
    monkeypatch.setattr(auth, "call", lambda *a, **kw: (_ for _ in ()).throw(auth.Unavailable()))
    assert auth.suggestion("a", {"chatId": "1"}) == ""


def test_sales_scope_switch_projection_and_invalidation(browser, monkeypatch):
    client, db = browser
    headers = login(client)
    assert not client.get(BASE + "bootstrap").json["data"]["salesEnabled"]
    items = client.get(BASE + "sales").json["data"]["items"]
    assert len(items) == 1 and "12345" not in json.dumps(items)
    assert items[0]["coverUrl"].endswith("/admin/assets/sales-cover.jpg")
    assert sales.cover("https://img.513sjbz.com/sku.jpg").endswith("w_500,h_400/format,jpg")

    def issue(ref=items[0]["ref"]):
        return client.post(BASE + "sales-shares", headers=headers, json={"ref": ref})

    assert issue().status_code == 403
    monkeypatch.setenv("WECOM_SIDEBAR_SALES_CARD_ENABLED", "true")
    assert issue(12345).status_code == 410
    other = api.app.test_client()
    assert (
        other.post(BASE + "sales-shares", headers=login(other), json={"ref": items[0]["ref"]}).status_code
        == 410
    )
    db.execute("UPDATE auth_user SET is_admin=1")
    all_items = client.get(BASE + "sales").json["data"]["items"]
    assert len(all_items) == 2
    db.execute("UPDATE auth_user SET is_admin=0")
    assert issue(all_items[0]["ref"]).status_code == 410
    grant = issue().json["data"]
    second = issue().json["data"]
    assert second["token"] != grant["token"]
    assert grant["token"] not in str(db.query("SELECT * FROM sales_order_share"))
    anonymous = api.app.test_client()

    def resolve(token):
        return anonymous.post(RESOLVE, json={"token": token}, headers={"X-SJ-Client": "miniapp"})

    assert resolve("12345").status_code == 404
    assert anonymous.post(RESOLVE + "-extra", json={}).status_code == 401
    response = resolve(grant["token"])
    assert "no-store" in response.headers["Cache-Control"]
    assert response.json["data"] == {
        "number": grant["shareId"],
        "date": "2026-12-04",
        "customer": "茶坊",
        "items": [{"title": "礼盒", "spec": "", "quantity": "2", "price": "21", "subtotal": "42"}],
        "total": "42",
        "status": "已确认",
    }
    assert (
        client.post(
            BASE + "sales-shares/" + grant["shareId"] + "/revoke", headers=headers, json={}
        ).status_code
        == 200
    )
    assert "撤销" in resolve(grant["token"]).json["msg"]
    db.execute("UPDATE sales_order_item SET unit_price=22")
    expired = resolve(second["token"])
    assert expired.status_code == 410 and "data" not in expired.json
    db.execute("UPDATE sales_order_item SET unit_price=21")
    assert resolve(second["token"]).status_code == 410
    for _ in range(60):
        last = resolve("x")
    assert last.status_code == 429


def test_design_permanent_revocable_and_permission(browser, env):  # noqa: F811
    client, db = browser
    headers = login(client)
    item = client.get(BASE + "designs?q=Second").json["data"]["items"][0]
    assert set(item) == {"ref", "customer", "title", "count", "updated", "coverUrl"}

    def issue():
        return client.post(BASE + "design-shares", headers=headers, json={"ref": item["ref"]})

    grant = issue().json["data"]
    assert issue().json["data"]["token"] != grant["token"]
    with env.store.connection() as c:
        assert c.execute("SELECT is_permanent FROM design_share WHERE id=?", (grant["shareId"],)).fetchone()[
            0
        ]
    assert (
        client.post(
            BASE + "design-shares/" + grant["shareId"] + "/revoke", headers=headers, json={}
        ).status_code
        == 200
    )
    assert client.post("/api/mini/design-share/resolve", json={"token": grant["token"]}).status_code != 200
    db.execute("UPDATE auth_user SET role='staff'")
    assert client.get(BASE + "designs").status_code == issue().status_code == 403


def test_operator_and_independent_context(browser, monkeypatch):
    client, db = browser
    headers = login(client)

    def suggestion(uid, body):
        assert current_native_operator_user_id() == 7
        return uid

    monkeypatch.setattr(auth, "suggestion", suggestion)
    result = client.post(BASE + "suggestion", headers=headers, json={"chatId": "x"})
    assert result.json["data"]["keyword"] == "employee"
    assert current_native_operator_user_id() is None
    db.execute("UPDATE auth_user SET role='customer'")
    assert client.get(BASE + "bootstrap").status_code == 403


def test_core_changes_or_cancel_disable_link(browser):
    _, db = browser
    for sql in (
        "UPDATE sales_order_item SET color_snapshot='蓝'",
        "INSERT INTO sales_order_price_log VALUES(1,12345)",
        "UPDATE sales_order SET status='canceled'",
    ):
        grant = sales.issue(db, 12345, 7, 7)
        assert sales.resolve(db, grant["token"])[0]
        db.execute(sql)
        assert sales.resolve(db, grant["token"])[0] is None


def test_expiry_margin_and_agent_cache_isolation(browser, monkeypatch):
    calls = []
    now = [10000]
    monkeypatch.setattr(auth.time, "time", lambda: now[0])

    def remote(*args):
        calls.append(args[0])
        return {"access_token": str(len(calls)), "expires_in": 3600}

    monkeypatch.setattr(auth, "_request", remote)
    monkeypatch.setenv("WECOM_SIDEBAR_AGENT_ID", "1000032")
    assert auth.cached("token") == "1"
    now[0] += 3299
    assert auth.cached("token") == "1"
    now[0] += 1
    assert auth.cached("token") == "2"
    monkeypatch.setenv("WECOM_SIDEBAR_AGENT_ID", "1000033")
    assert auth.cached("token") == "3"
