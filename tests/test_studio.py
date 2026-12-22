"""Test with a private SQLite store and the real ERP credential/role checks."""
from contextlib import contextmanager
import re
import sqlite3
import threading
from pathlib import Path

import pytest
from werkzeug.security import generate_password_hash

from src.channels import http_api as erp
from src.channels.http_api import studio
from src.services.business.auth import AuthService


class Store:
    def __init__(self, password):
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.conn.create_function("NOW", 0, lambda: "2026-12-22")
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.RLock()
        ddl = (Path(__file__).parents[1]/"database/schema/023_studio.sql").read_text(encoding="utf-8")
        ddl = re.sub(r",\s*INDEX [^,\n(]+\([^)]*\)", "", ddl)
        ddl = re.sub(r" ENGINE=[^;]+;", ";", ddl)
        self.conn.executescript(ddl + """
          CREATE TABLE party(id INTEGER, name TEXT);
          CREATE TABLE product_sku(id INTEGER, spu_id INTEGER, primary_category_id INTEGER, main_image_url TEXT);
          CREATE TABLE product_media(id INTEGER, spu_id INTEGER, sku_id INTEGER, media_type TEXT,
                                     is_active INTEGER, sort_order INTEGER, url TEXT);
          CREATE TABLE product_spu(id INTEGER, default_category_id INTEGER);
          CREATE TABLE product_category(id INTEGER, name TEXT);
          CREATE TABLE auth_identity(user_id INTEGER, is_enabled INTEGER, external_user_id TEXT);
          CREATE TABLE auth_user (id INTEGER PRIMARY KEY, username TEXT, phone TEXT, display_name TEXT,
            approval_status TEXT, role TEXT, is_admin INTEGER, is_active INTEGER, linked_party_id INTEGER,
            password_hash TEXT, last_login_at TEXT, updated_at TEXT);
        """)
        self.conn.execute("""INSERT INTO auth_user VALUES
          (42,'designer','','测试设计师','approved','staff',0,1,NULL,?,NULL,NULL)""",
                          (generate_password_hash(password),))
        self.conn.commit()

    @contextmanager
    def transaction(self):
        with self.lock, self.conn:
            yield self

    def execute(self, sql, args=()):
        with self.lock:
            self.rowcount = self.conn.execute(sql.replace("%s","?"), args).rowcount
            return self.rowcount

    def query(self, sql, args=()):
        with self.lock:
            return [dict(r) for r in self.conn.execute(sql.replace("%s","?"), args)]


@pytest.fixture
def client(monkeypatch):
    db = Store("test-only")
    auth = AuthService(db=db)
    monkeypatch.setattr(studio, "get_auth_service", lambda:auth)
    http = erp.app.test_client()

    def post(route, token="", device="a"*32, **body):
        return http.post("/api/studio/"+route, json=body,
                         headers={"X-Studio-Device":device,"Authorization":"Bearer "+token})
    return db, post


def login(post, **extra):
    return post("auth/login", username="designer", password="test-only", device_name="PC", **extra)


def test_products(client, monkeypatch):
    from src.services.business import model_proof
    db, post = client
    db.execute("INSERT INTO product_sku VALUES(10,3,5,'https://img.513sjbz.com/box.jpg')")
    db.execute("INSERT INTO product_spu VALUES(3,NULL)")
    db.execute("INSERT INTO product_category VALUES(5,'半斤礼盒')")
    entry = dict(title="喜悦", skus=[{"id": 10}], layout={"version": 3})
    calls = []

    def catalog(store, *, workspace=False):
        assert workspace
        calls.append(store)
        return dict(items=[entry, dict(entry, layout={"version": 4})], profile={}, renderRevision=7)

    monkeypatch.setattr(model_proof, "catalog", catalog)
    session = login(post).json["data"]
    key = session["access"]
    assert post("products").status_code == 401
    assert post("products", key, device="b"*32).status_code == 401
    assert post("products", session["refresh"]).status_code == 401
    assert post("products", key).json["data"] == dict(
        items=[dict(entry, category="半斤礼盒", thumbnail="https://img.513sjbz.com/box.jpg?x-oss-process=image/resize,m_lfit,w_112,h_112/format,jpg")], profile={}, renderRevision=7)
    assert post("auth/logout", key).status_code == 200
    assert post("products", key).status_code == 401
    assert calls == [db]


def test_persistence(client):
    db, post = client
    d = login(post,remember=True).json["data"]
    assert d["user"] == {"id":42,"name":"测试设计师","role":"staff"}
    assert post("auth/me",d["access"],device="b"*32).status_code == 401
    assert post("auth/me",d["refresh"]).status_code == 401
    assert not any(d["refresh"] in str(v) for v in db.query("select * from studio_session"))
    renewed = post("auth/refresh",d["refresh"]).json["data"]
    assert post("auth/refresh",d["refresh"]).status_code == 401
    assert post("auth/me",d["access"]).status_code == 401
    key = renewed["access"]
    assert post("devices",key).json["data"]["devices"][0]["id"] == d["session"]
    assert post("version",key).json["data"]["version"] == "0.1.0"
    assert post("activity",key,filename="a/b.eps",action="save").status_code == 400
    assert post("activity",key,filename="喜悦半斤.eps",action="save",user_id=3).status_code == 200
    assert db.query("select user_id from studio_activity where action='save'") == [{"user_id":42}]
    assert post("auth/logout",key).status_code == 200
    assert post("auth/refresh",renewed["refresh"]).status_code == 401


@pytest.mark.parametrize("change",["role='customer'","is_active=0","approval_status='pending'","password_hash='new'"])
def test_revoke(client,change):
    db,post=client
    d=login(post).json["data"]
    db.execute("UPDATE auth_user SET "+change)
    assert post("auth/refresh",d["refresh"]).status_code == 403
    assert post("auth/me",d["access"]).status_code == 401


def test_wrong_and_expired(client):
    db,post=client
    assert post("auth/login",username="designer",password="bad",device_name="pc").status_code == 401
    assert post("auth/login",device="bad").status_code == 400
    d=login(post,remember=True).json["data"]
    db.execute("UPDATE studio_session SET last_seen=last_seen-950")
    assert post("auth/me",d["access"]).status_code == 401
    db.execute("UPDATE studio_session SET expires_at=0")
    assert post("auth/refresh",d["refresh"]).status_code == 401


def test_devices(client):
    _,post=client
    a=login(post).json["data"]
    b=login(post,device="b"*32).json["data"]
    assert post("devices/revoke",a["access"],session=b["session"]).status_code==200
    assert post("auth/me",b["access"],device="b"*32).status_code==401
    assert post("auth/me",a["access"]).status_code==200


def test_throttle_and_reject_foreign_authority(client):
    _, post = client
    for _ in range(10):
        assert post("auth/login", username="missing", password="bad", device_name="test").status_code == 401
    assert post("auth/login", username="missing", password="bad", device_name="test").status_code == 429
    assert post("activity", action="save", user_id=42, filename="demo.eps").status_code == 401
    assert post("auth/me", token="x"*43).status_code == 401
    assert post("devices").status_code == 401
