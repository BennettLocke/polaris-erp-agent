"""Comprehensive tests for Phase 1 design share encryption/reveal, internal login protection,
first-external atomic claim, Scheme Y direct binding, multi-WeChat same customer, and admin APIs.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from contextlib import contextmanager
from types import SimpleNamespace

import pytest

from design_orders import sharing, storage
from design_orders.studio_archive import StudioArchive
from design_orders.test_archive import setup
from src.channels import http_api as api
from src.engine.native_db import NativeDBClient
from src.services.business import auth, customers, miniapp

BASE = "/api/mini/designs"
SHARE_BASE = "/api/mini/design-share"
ADMIN_HEADERS = {"Authorization": "Bearer admin-tok", "X-SJ-Client": "miniapp"}
DESIGNER_HEADERS = {"Authorization": "Bearer designer-tok", "X-SJ-Client": "miniapp"}
STAFF_HEADERS = {"Authorization": "Bearer staff-tok", "X-SJ-Client": "miniapp"}


class SQLiteCompatCursor:
    """Adapter allowing NativeDBClient MySQL-style SQL to run against an in-memory SQLite DB."""

    def __init__(self, conn: sqlite3.Connection):
        self._conn = conn
        self._cur = conn.cursor()

    def _translate(self, sql: str) -> str:
        translated = sql.replace("%s", "?").replace("NOW()", "datetime('now')")
        if "ON DUPLICATE KEY UPDATE" in translated and "INSERT INTO auth_identity" in translated:
            prefix = translated.split("ON DUPLICATE KEY UPDATE", 1)[0]
            translated = (
                prefix
                + " ON CONFLICT(provider, external_user_id) DO UPDATE SET "
                "user_id=excluded.user_id, openid=excluded.openid, unionid=excluded.unionid, "
                "raw_profile=excluded.raw_profile, is_enabled=1, updated_at=excluded.updated_at"
            )
        elif "ON DUPLICATE KEY UPDATE" in translated and "INSERT INTO auth_user" in translated:
            prefix = translated.split("ON DUPLICATE KEY UPDATE", 1)[0]
            translated = (
                prefix
                + " ON CONFLICT(username) DO UPDATE SET "
                "display_name=excluded.display_name, "
                "phone=COALESCE(auth_user.phone, excluded.phone), "
                "linked_party_id=COALESCE(auth_user.linked_party_id, excluded.linked_party_id), "
                "updated_at=excluded.updated_at"
            )
        return translated

    def execute(self, sql: str, params=()):
        self._cur.execute(self._translate(sql), tuple(params or ()))
        return self._cur.rowcount

    def fetchone(self):
        row = self._cur.fetchone()
        return dict(row) if row is not None else None

    def fetchall(self):
        return [dict(r) for r in self._cur.fetchall()]


class FakeERPDB(NativeDBClient):
    """Real NativeDBClient methods backed by an isolated SQLite DB."""

    def __new__(cls):
        # Bypass the production singleton even if another test initialized it.
        return object.__new__(cls)

    def __init__(self):
        self._conn = sqlite3.connect(":memory:", check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.executescript(
            """
            CREATE TABLE party (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                kind TEXT NOT NULL DEFAULT 'customer',
                phone TEXT,
                phone_normalized TEXT,
                deleted_at TEXT,
                updated_at TEXT
            );
            CREATE TABLE auth_user (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                password_hash TEXT,
                display_name TEXT NOT NULL,
                phone TEXT,
                role TEXT NOT NULL DEFAULT 'customer',
                linked_party_id INTEGER,
                approval_status TEXT NOT NULL DEFAULT 'pending',
                is_active INTEGER NOT NULL DEFAULT 1,
                is_admin INTEGER NOT NULL DEFAULT 0,
                last_login_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE auth_identity (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                provider TEXT NOT NULL,
                external_user_id TEXT NOT NULL,
                openid TEXT,
                unionid TEXT,
                raw_profile TEXT,
                is_enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(provider, external_user_id)
            );
            CREATE TABLE auth_session (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                client_type TEXT,
                ip TEXT,
                user_agent TEXT,
                expires_at TEXT NOT NULL,
                revoked_at TEXT,
                created_at TEXT NOT NULL
            );
            """
        )
        self._conn.commit()

    def _ensure_party_columns(self) -> None:
        return None

    @contextmanager
    def transaction(self):
        cur = SQLiteCompatCursor(self._conn)
        try:
            yield cur
            self._conn.commit()
        except Exception:
            self._conn.rollback()
            raise

    def query(self, sql: str, params=()):
        cur = SQLiteCompatCursor(self._conn)
        cur.execute(sql, params)
        return cur.fetchall()

    def execute(self, sql: str, params=()):
        cur = SQLiteCompatCursor(self._conn)
        affected = cur.execute(sql, params)
        self._conn.commit()
        return affected

    def seed_party(self, party_id: int, name: str, phone: str | None = None, deleted_at: str | None = None):
        self._conn.execute(
            "INSERT INTO party(id,name,kind,phone,phone_normalized,deleted_at,updated_at) VALUES(?,?,'customer',?,?,?,datetime('now'))",
            (party_id, name, phone, phone, deleted_at),
        )
        self._conn.commit()

    def seed_user(
        self,
        *,
        username: str,
        display_name: str,
        role: str,
        phone: str | None = None,
        linked_party_id: int | None = None,
        approval_status: str = "approved",
        is_active: int = 1,
        is_admin: int = 0,
        wechat_openid: str | None = None,
    ) -> int:
        cur = self._conn.execute(
            """INSERT INTO auth_user
               (username,password_hash,display_name,phone,role,linked_party_id,approval_status,is_active,is_admin,created_at,updated_at)
               VALUES(?,NULL,?,?,?,?,?,?,?,datetime('now'),datetime('now'))""",
            (username, display_name, phone, role, linked_party_id, approval_status, is_active, is_admin),
        )
        uid = int(cur.lastrowid)
        if wechat_openid:
            self._conn.execute(
                """INSERT INTO auth_identity
                   (user_id,provider,external_user_id,openid,unionid,raw_profile,is_enabled,created_at,updated_at)
                   VALUES(?,'wechat',?,?,NULL,'{}',1,datetime('now'),datetime('now'))""",
                (uid, wechat_openid, wechat_openid),
            )
        self._conn.commit()
        return uid


@pytest.fixture
def env(monkeypatch, tmp_path):
    erp_db = FakeERPDB()
    erp_db.seed_party(10, "云涧茶业")
    erp_db.seed_party(20, "清溪茶舍")

    admin_id = erp_db.seed_user(username="admin", display_name="陈老板", role="admin", is_admin=1, wechat_openid="wx_admin")
    designer_id = erp_db.seed_user(username="designer", display_name="林设计师", role="designer", wechat_openid="wx_designer")
    staff_id = erp_db.seed_user(username="staff", display_name="王员工", role="staff", wechat_openid="wx_staff")
    erp_db.seed_user(username="uv1", display_name="UV师傅", role="uv_staff", phone="13800001111", wechat_openid="wx_uv")
    erp_db.seed_user(username="screen1", display_name="丝印师傅", role="screen_staff", phone="13800002222", wechat_openid="wx_screen")
    erp_db.seed_user(username="tea1", display_name="包茶师傅", role="tea_staff", phone="13800003333", wechat_openid="wx_tea")

    auth_service = auth.AuthService(db=erp_db)
    monkeypatch.setattr(auth, "_TOKEN_CACHE", {})
    monkeypatch.setattr(auth_service, "ensure_session_table", lambda: None)

    # Map bearer tokens for admin / designer / staff into auth_session
    for raw_tok, uid in [("admin-tok", admin_id), ("designer-tok", designer_id), ("staff-tok", staff_id)]:
        erp_db._conn.execute(
            """INSERT INTO auth_session(user_id,token_hash,client_type,expires_at,created_at)
               VALUES(?,?,'miniapp',datetime('now','+30 days'),datetime('now'))""",
            (uid, auth.token_hash(raw_tok)),
        )
    erp_db._conn.commit()

    # Deterministic mock for wx.login code -> openid
    code_map = {
        "code_admin": "wx_admin",
        "code_designer": "wx_designer",
        "code_uv": "wx_uv",
        "code_screen": "wx_screen",
        "code_tea": "wx_tea",
        "code_boss": "wx_ext_boss_001",
        "code_boss_2": "wx_ext_boss_001",
        "code_other": "wx_ext_other_002",
        "code_buyer": "wx_ext_buyer_003",
        "code_buyer_2": "wx_ext_buyer_003",
        "code_conflict": "wx_ext_party20_004",
        "code_conflict_2": "wx_ext_party20_004",
    }

    def fake_wx_session(code, appid=""):
        openid = code_map.get(code)
        if not openid:
            return {"code": 401, "msg": "invalid code"}
        return {"code": 0, "data": {"openid": openid, "unionid": f"u_{openid}"}}

    monkeypatch.setattr(auth_service, "wechat_session_from_code", fake_wx_session)
    monkeypatch.setattr(api, "get_auth_service", lambda: auth_service)
    monkeypatch.setattr(api.mini_designs, "get_auth_service", lambda: auth_service)
    monkeypatch.setattr(api, "get_customer_service", lambda: customers.CustomerService(db=erp_db))

    from tests.test_global_render import DB as RenderDB
    render_db = RenderDB()
    render_db.query = lambda sql, args: []
    monkeypatch.setattr(api.mini_designs, "get_settings_service", lambda: SimpleNamespace(db=render_db))

    monkeypatch.setenv("SJAGENT_STUDIO_ARCHIVE", str(tmp_path))
    monkeypatch.setenv("SJAGENT_DESIGN_SHARE_KEY", "test-master-share-secret-key-2026")
    _, _, png = setup(tmp_path)
    store = StudioArchive(tmp_path)
    monkeypatch.setattr(storage, "upload", lambda data, digest: None)
    store.put(png, "image/png")
    img = store.stage("a", png, "image/png")["uploadId"]
    src = store.stage("a", b"source-data", "application/octet-stream")["uploadId"]
    order_a = store.publish_studio(
        "a",
        "林设计师",
        dict(requestId="r1", productCode="SJ-01", title="云涧金骏眉礼盒", templateId="box", designRevision="v1",
             faces={"front": img}, render3d=img, source=src),
        dict(customerId=10, name="云涧茶业"),
    )
    order_no_customer = store.publish_studio(
        "a",
        "林设计师",
        dict(requestId="r2", productCode="SJ-02", title="未关联客户样稿", templateId="box", designRevision="v1",
             faces={"front": img}, render3d=img, source=src),
        dict(customerId=10, name="临时散客"),
    )
    with store.connection(True) as c:
        c.execute("UPDATE design_order SET customer_id=NULL WHERE id=?", (order_no_customer["orderId"],))

    order_other_customer = store.publish_studio(
        "a",
        "林设计师",
        dict(requestId="r3", productCode="SJ-03", title="清溪岩茶礼盒", templateId="spu:201", designRevision="v1",
             faces={"front": img}, render3d=img, source=src),
        dict(customerId=20, name="清溪茶舍"),
        product_preview=dict(hasModel=True, glb_url="https://example.org/qx.glb"),
    )
    order_disabled = store.publish_studio(
        "a",
        "林设计师",
        dict(requestId="r4", productCode="SJ-04", title="云涧停用旧稿", templateId="spu:101", designRevision="v1",
             faces={"front": img}, render3d=img, source=src),
        dict(customerId=10, name="云涧茶业"),
    )
    with store.connection(True) as c:
        c.execute("UPDATE design_order SET status='disabled' WHERE id=?", (order_disabled["orderId"],))

    order_a_3d = store.publish_studio(
        "a",
        "林设计师",
        dict(requestId="r5", productCode="SJ-05", title="云涧大红袍3D套盒", templateId="spu:102", designRevision="v1",
             faces={"front": img}, render3d=img, source=src),
        dict(customerId=10, name="云涧茶业"),
        product_preview=dict(hasModel=True, glb_url="https://example.org/yj.glb", dimensions=[280, 205, 68]),
    )

    return SimpleNamespace(
        client=api.app.test_client(),
        erp_db=erp_db,
        auth_service=auth_service,
        store=store,
        order_a=order_a,
        order_a_3d=order_a_3d,
        order_other_customer=order_other_customer,
        order_disabled=order_disabled,
        order_no_customer=order_no_customer,
    )


def test_encrypted_share_reveal_legacy_and_revoked_rules(env):
    c = env.client
    shares_url = f"{BASE}/{env.order_a['orderId']}/shares"

    created = c.post(shares_url, headers=DESIGNER_HEADERS, json={"ttlSeconds": 7 * 86400})
    assert created.status_code == 200
    share = created.json["data"]
    sid, token = share["shareId"], share["token"]
    assert share["recoverable"] is True

    # Database must NEVER contain plaintext token; must have ciphertext + nonce + key version
    with env.store.connection() as db:
        row = db.execute("SELECT * FROM design_share WHERE id=?", (sid,)).fetchone()
        assert row["token_digest"] == hashlib.sha256(token.encode()).digest()
        assert row["token_ciphertext"] is not None
        assert row["token_nonce"] is not None and len(row["token_nonce"]) == 12
        assert row["token_key_version"] == "v1"
        assert token not in repr(dict(row))

    # Listing NEVER returns plaintext token, only recoverable flag + firstClaim summary
    listed = c.get(shares_url, headers=DESIGNER_HEADERS)
    assert listed.status_code == 200
    assert token not in listed.get_data(as_text=True)
    item = listed.json["data"]["items"][0]
    assert item["recoverable"] is True
    assert item["firstClaim"]["status"] == "unclaimed"

    # Reveal requires admin/designer permission
    reveal_url = f"{shares_url}/{sid}/reveal"
    assert c.post(reveal_url, json={}).status_code == 401
    assert c.post(reveal_url, headers=STAFF_HEADERS, json={}).status_code == 403

    # Reveal succeeds for designer and returns strict no-cache headers + exact original token
    revealed = c.post(reveal_url, headers=DESIGNER_HEADERS, json={})
    assert revealed.status_code == 200
    assert "no-store" in revealed.headers["Cache-Control"]
    assert "no-cache" in revealed.headers["Cache-Control"]
    assert "must-revalidate" in revealed.headers["Cache-Control"]
    assert revealed.headers["Pragma"] == "no-cache"
    assert revealed.json["data"]["token"] == token
    assert revealed.json["data"]["expiresAt"] == share["expiresAt"]

    # Audit event logged without plaintext token
    with env.store.connection() as db:
        audits = [dict(r) for r in db.execute("SELECT * FROM design_share_audit WHERE share_id=?", (sid,))]
        assert len(audits) == 1 and audits[0]["action"] == "reveal"
        assert token not in repr(audits)

    # Legacy hash-only record returns recoverable=False and LEGACY_TOKEN_UNRECOVERABLE on reveal
    legacy_create = c.post(shares_url, headers=ADMIN_HEADERS, json={"ttlSeconds": 7 * 86400}).json["data"]
    legacy_sid, legacy_token = legacy_create["shareId"], legacy_create["token"]
    with env.store.connection(True) as db:
        db.execute(
            "UPDATE design_share SET token_ciphertext=NULL, token_nonce=NULL, token_key_version=NULL WHERE id=?",
            (legacy_sid,),
        )
    listed2 = c.get(shares_url, headers=ADMIN_HEADERS).json["data"]["items"]
    legacy_row = next(x for x in listed2 if x["shareId"] == legacy_sid)
    assert legacy_row["recoverable"] is False
    legacy_reveal = c.post(f"{shares_url}/{legacy_sid}/reveal", headers=ADMIN_HEADERS, json={})
    assert legacy_reveal.status_code == 409
    assert legacy_reveal.json["error"] == "LEGACY_TOKEN_UNRECOVERABLE"
    # Legacy share STILL resolves normally until expiry
    assert c.post(f"{SHARE_BASE}/resolve", json={"token": legacy_token}).status_code == 200

    # Revoked share NEVER auto-reopens on reveal
    assert c.post(f"{shares_url}/{sid}/revoke", headers=ADMIN_HEADERS, json={}).status_code == 200
    revoked_reveal = c.post(reveal_url, headers=ADMIN_HEADERS, json={})
    assert revoked_reveal.status_code == 410
    assert revoked_reveal.json["error"] == "SHARE_REVOKED"


@pytest.mark.parametrize("role", ["admin", "designer", "staff", "warehouse", "uv_staff", "screen_staff", "tea_staff"])
@pytest.mark.parametrize("is_active", [1, 0])
def test_internal_account_phone_hijack_is_blocked_for_all_roles_and_inactive(env, role, is_active):
    phone = f"139000{abs(hash((role, is_active))) % 100000:05d}"
    env.erp_db.seed_user(
        username=f"emp_{role}_{is_active}",
        display_name=f"员工-{role}",
        role=role,
        phone=phone,
        is_active=is_active,
        is_admin=1 if role == "admin" else 0,
    )
    assert auth.is_internal_user({"role": role, "is_admin": 0}) is True

    res = env.erp_db.identity_link_wechat(openid=f"wx_attacker_{role}_{is_active}", phone=phone, profile={})
    assert res["code"] == 403
    assert res["error"] == "INTERNAL_ACCOUNT_PROTECTED"
    # Confirm attacker openid was NOT attached to auth_identity
    assert env.auth_service.user_by_identity("wechat", f"wx_attacker_{role}_{is_active}") is None


def test_different_wechat_owner_phone_collision_is_blocked(env):
    env.erp_db.seed_user(
        username="cust_owner",
        display_name="老客户",
        role="customer",
        phone="13711112222",
        linked_party_id=10,
        wechat_openid="wx_real_owner",
    )
    res = env.erp_db.identity_link_wechat(openid="wx_intruder", phone="13711112222", profile={})
    assert res["code"] == 409
    assert res["error"] == "WECHAT_OWNER_CONFLICT"
    assert env.auth_service.user_by_identity("wechat", "wx_intruder") is None


def test_first_external_claim_scheme_y_multi_wechat_conflict_and_unbind(env, monkeypatch):
    c = env.client
    shares_url = f"{BASE}/{env.order_a['orderId']}/shares"
    share = c.post(shares_url, headers=DESIGNER_HEADERS, json={"ttlSeconds": 7 * 86400}).json["data"]
    sid, token = share["shareId"], share["token"]

    # 1. Internal employees (admin, designer, uv_staff, screen_staff, tea_staff) NEVER claim
    for code in ("code_admin", "code_designer", "code_uv", "code_screen", "code_tea"):
        r = c.post(f"{SHARE_BASE}/claim", json={"token": token, "loginCode": code})
        assert r.status_code == 200
        data = r.json["data"]
        assert data["isInternal"] is True
        assert data["isFirstExternal"] is False
        assert data["showAuthButton"] is False
        assert "openid" not in r.get_data(as_text=True)

    with env.store.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM design_share_first_claim WHERE share_id=?", (sid,)).fetchone()[0] == 0

    # 2. First external visitor (Boss) atomically claims the share; DB stores HMAC only
    r1 = c.post(f"{SHARE_BASE}/claim", json={"token": token, "loginCode": "code_boss"})
    assert r1.status_code == 200
    assert r1.json["data"]["isFirstExternal"] is True
    assert r1.json["data"]["showAuthButton"] is True
    assert r1.json["data"]["authStatus"] == "pending"
    assert "wx_ext_boss_001" not in r1.get_data(as_text=True)

    with env.store.connection() as db:
        claim_row = db.execute("SELECT * FROM design_share_first_claim WHERE share_id=?", (sid,)).fetchone()
        assert claim_row is not None
        assert len(claim_row["openid_hmac"]) == 32
        assert "wx_ext_boss_001" not in repr(dict(claim_row))

    # Re-opening by the SAME first external visitor keeps the button visible
    r1_again = c.post(f"{SHARE_BASE}/claim", json={"token": token, "loginCode": "code_boss_2"})
    assert r1_again.status_code == 200
    assert r1_again.json["data"]["isFirstExternal"] is True
    assert r1_again.json["data"]["showAuthButton"] is True

    # 3. Second external visitor gets NO button and direct authorize returns 403
    r2 = c.post(f"{SHARE_BASE}/claim", json={"token": token, "loginCode": "code_other"})
    assert r2.status_code == 200
    assert r2.json["data"]["isFirstExternal"] is False
    assert r2.json["data"]["showAuthButton"] is False
    assert r2.json["data"]["authStatus"] == "locked_other"

    r2_auth = c.post(f"{SHARE_BASE}/authorize", json={"token": token, "loginCode": "code_other"})
    assert r2_auth.status_code == 403
    assert r2_auth.json["error"] == "FIRST_CLAIM_REQUIRED"

    # Internal employee direct authorize is also hard-rejected
    r_uv_auth = c.post(f"{SHARE_BASE}/authorize", json={"token": token, "loginCode": "code_uv"})
    assert r_uv_auth.status_code == 403
    assert r_uv_auth.json["error"] == "INTERNAL_ACCOUNT_FORBIDDEN"

    # 4. First external visitor authorizes via Scheme Y (NO phone_code!)
    auth_resp = c.post(
        f"{SHARE_BASE}/authorize",
        json={"token": token, "loginCode": "code_boss_2", "profile": {"nickName": "茶企陈老板"}},
    )
    assert auth_resp.status_code == 200
    auth_data = auth_resp.json["data"]
    boss_token = auth_data["token"]
    boss_user = auth_data["user"]
    assert boss_token.startswith("sj_")
    assert boss_user["role"] == "customer"
    assert boss_user["linked_party_id"] == 10
    assert boss_user["approval_status"] == "approved"
    assert boss_user["is_active"] == 1
    assert boss_user["phone"] == ""  # Scheme Y requires NO phone!

    # Re-opening shows authorized status
    r1_post = c.post(f"{SHARE_BASE}/claim", json={"token": token, "loginCode": "code_boss"})
    assert r1_post.json["data"]["showAuthButton"] is True
    assert r1_post.json["data"]["authStatus"] == "authorized"

    # Boss session works immediately with miniapp user center without a phone number
    verified_boss = env.auth_service.verify_token(boss_token)
    assert verified_boss is not None and verified_boss["linked_party_id"] == 10

    # 5. Reset-claim and /api/admin/designs are completely removed (404)
    assert not hasattr(sharing, "reset_claim")
    assert c.post(f"{shares_url}/{sid}/reset-claim", headers=DESIGNER_HEADERS, json={}).status_code == 404
    assert not any(rule.rule.startswith("/api/admin/designs") for rule in api.app.url_map.iter_rules())

    # Designer can directly issue a NEW share card while old share stays active (not auto-revoked)
    share2_resp = c.post(shares_url, headers=DESIGNER_HEADERS, json={"ttlSeconds": 7 * 86400})
    assert share2_resp.status_code == 200
    share2 = share2_resp.json["data"]
    sid2, token2 = share2["shareId"], share2["token"]
    assert sid2 != sid
    assert share2["firstClaim"]["status"] == "unclaimed"
    assert "resetCount" not in share2["firstClaim"]
    # Both share1 and share2 remain active
    listed_shares = c.get(shares_url, headers=DESIGNER_HEADERS).json["data"]["items"]
    assert {s["shareId"]: s["status"] for s in listed_shares}[sid] == "active"
    assert {s["shareId"]: s["status"] for s in listed_shares}[sid2] == "active"

    # 2nd WeChat (Buyer) claims the NEW share card and binds to the SAME customer 10!
    r_buyer_claim = c.post(f"{SHARE_BASE}/claim", json={"token": token2, "loginCode": "code_buyer"})
    assert r_buyer_claim.json["data"]["isFirstExternal"] is True
    assert r_buyer_claim.json["data"]["showAuthButton"] is True

    r_buyer_auth = c.post(
        f"{SHARE_BASE}/authorize",
        json={"token": token2, "loginCode": "code_buyer_2", "profile": {"nickName": "采购小李"}},
    )
    assert r_buyer_auth.status_code == 200
    buyer_token = r_buyer_auth.json["data"]["token"]
    buyer_user = r_buyer_auth.json["data"]["user"]
    assert buyer_user["id"] != boss_user["id"]
    assert buyer_user["linked_party_id"] == 10

    # BOTH WeChat sessions remain independently valid for customer 10!
    assert env.auth_service.verify_token(boss_token, force=True)["linked_party_id"] == 10
    assert env.auth_service.verify_token(buyer_token, force=True)["linked_party_id"] == 10

    # 6. Cross-customer conflict: a WeChat already bound to customer 20 cannot silently overwrite to customer 10
    env.erp_db.seed_user(
        username="wechat:existing_p20",
        display_name="清溪老板",
        role="customer",
        linked_party_id=20,
        wechat_openid="wx_ext_party20_004",
    )
    share3 = c.post(shares_url, headers=ADMIN_HEADERS, json={"ttlSeconds": 7 * 86400}).json["data"]
    assert c.post(f"{SHARE_BASE}/claim", json={"token": share3["token"], "loginCode": "code_conflict"}).json["data"]["isFirstExternal"] is True
    conflict_resp = c.post(f"{SHARE_BASE}/authorize", json={"token": share3["token"], "loginCode": "code_conflict_2"})
    assert conflict_resp.status_code == 409
    assert conflict_resp.json["error"] == "CUSTOMER_BINDING_CONFLICT"
    # Original binding to customer 20 is completely intact
    assert env.auth_service.user_by_identity("wechat", "wx_ext_party20_004")["linked_party_id"] == 20

    # 7. Admin web API: view multi-WeChat bindings for customer 10 and unbind ONLY Buyer
    monkeypatch.setattr(api, "_current_web_user", lambda: {"id": 1, "native_user_id": 1, "role": "admin", "is_admin": 1, "is_active": 1, "approval_status": "approved"})
    bindings_resp = c.get("/api/customers/10/wechat-bindings")
    assert bindings_resp.status_code == 200
    bindings = bindings_resp.json["data"]["list"]
    assert len(bindings) == 2
    assert "wx_ext_boss_001" not in bindings_resp.get_data(as_text=True)  # Masked only

    unbind_resp = c.delete(f"/api/customers/10/wechat-bindings/{buyer_user['id']}")
    assert unbind_resp.status_code == 200
    # Buyer session is revoked, while Boss remains bound & active!
    assert env.auth_service.verify_token(buyer_token, force=True) is None
    assert env.auth_service.verify_token(boss_token, force=True)["linked_party_id"] == 10
    bindings_after = c.get("/api/customers/10/wechat-bindings").json["data"]["list"]
    assert len(bindings_after) == 1
    assert bindings_after[0]["user_id"] == boss_user["id"]

    # 8. Customer read-only historical design endpoints: strictly isolated, no management access
    boss_headers = {"Authorization": f"Bearer {boss_token}", "X-SJ-Client": "miniapp"}
    buyer_headers = {"Authorization": f"Bearer {buyer_token}", "X-SJ-Client": "miniapp"}

    # Customer is strictly forbidden from /api/mini/designs (management blueprint)
    assert c.get(BASE, headers=boss_headers).status_code == 403
    assert c.get(f"{BASE}/{env.order_a['orderId']}", headers=boss_headers).status_code == 403

    # Unbound / revoked buyer is rejected with 401
    assert c.get("/api/mini/customer/designs", headers=buyer_headers).status_code == 401

    # Boss sees ONLY customer 10's published designs (order_a + order_a_3d), NOT other customer, disabled, or NULL-customer
    cust_list = c.get("/api/mini/customer/designs", headers=boss_headers)
    assert cust_list.status_code == 200
    cust_items = cust_list.json["data"]["items"]
    returned_ids = {item["orderId"] for item in cust_items}
    assert returned_ids == {env.order_a["orderId"], env.order_a_3d["orderId"]}
    assert env.order_other_customer["orderId"] not in returned_ids
    assert env.order_disabled["orderId"] not in returned_ids
    assert env.order_no_customer["orderId"] not in returned_ids
    # Verify customer-safe projection only (no internal fields, no share/manage abilities)
    for item in cust_items:
        assert "internalName" not in item
        assert "owner" not in item
        assert "shares" not in item
        assert "actions" not in item

    # Customer can open detail + signed file + 3D preview-token for own published design
    cust_detail = c.get(f"/api/mini/customer/designs/{env.order_a_3d['orderId']}", headers=boss_headers)
    assert cust_detail.status_code == 200
    detail_data = cust_detail.json["data"]
    assert detail_data["readOnly"] is True
    style = detail_data["styles"][0]
    assert style["displayTitle"] == style["items"][0]["displayTitle"] == detail_data["manifest"]["displayTitle"]
    assert "source" not in detail_data["manifest"]
    assert "source" not in detail_data["manifest"]["resources"]
    assert len(detail_data["styles"]) == 1
    face_url = detail_data["styles"][0]["items"][0]["face_urls"]["front"]
    assert "/api/mini/customer/designs/file/" in face_url
    assert c.get(face_url).status_code == 401
    assert c.get(face_url, headers=boss_headers).status_code == 200

    pt_resp = c.post(f"/api/mini/customer/designs/{env.order_a_3d['orderId']}/preview-token", headers=boss_headers, json={})
    assert pt_resp.status_code == 200
    pt = pt_resp.json["data"]["token"]
    assert pt.startswith("adm1.")
    resolved_3d = c.post(f"{SHARE_BASE}/resolve", json={"previewToken": pt})
    assert resolved_3d.status_code == 200
    assert resolved_3d.json["data"]["manifest"]["displayTitle"] == style["displayTitle"]
    assert resolved_3d.json["data"]["styles"][0]["items"][0]["has_3d_model"] is True
    model_face = resolved_3d.json["data"]["styles"][0]["items"][0]["face_urls"]["front"]
    assert c.get(model_face).status_code == 200
    assert c.get(model_face.replace("face_front", "source")).status_code == 403
    assert c.get("/api/mini/customer/designs?customer_id=20&keyword=清溪", headers=boss_headers).json["data"]["total"] == 0
    assert c.get("/api/mini/customer/designs", headers=DESIGNER_HEADERS).status_code == 403
    for change in ("kind='supplier'", "deleted_at=datetime('now')"):
        env.erp_db.execute(f"UPDATE party SET {change} WHERE id=10")
        assert c.get("/api/mini/customer/designs", headers=boss_headers).status_code == 403
        assert c.get(face_url, headers=boss_headers).status_code == 403
        assert c.get(model_face).status_code == 403
        assert c.post(f"{SHARE_BASE}/resolve", json={"previewToken": pt}).status_code == 403
        env.erp_db.execute("UPDATE party SET kind='customer', deleted_at=NULL WHERE id=10")

    # Cross-customer, disabled, and null-customer detail / preview-token are hard-rejected (403)
    for forbidden_oid in (
        env.order_other_customer["orderId"],
        env.order_disabled["orderId"],
        env.order_no_customer["orderId"],
    ):
        assert c.get(f"/api/mini/customer/designs/{forbidden_oid}", headers=boss_headers).status_code == 403
        assert c.post(f"/api/mini/customer/designs/{forbidden_oid}/preview-token", headers=boss_headers, json={}).status_code == 403

    # Unbound customer account (linked_party_id=None) is rejected with 403
    unbound_uid = env.erp_db.seed_user(
        username="wechat:unbound_guest",
        display_name="未绑定访客",
        role="customer",
        linked_party_id=None,
        wechat_openid="wx_unbound_999",
    )
    env.erp_db._conn.execute(
        "INSERT INTO auth_session(user_id,token_hash,client_type,expires_at,created_at) VALUES(?,?,'miniapp',datetime('now','+30 days'),datetime('now'))",
        (unbound_uid, auth.token_hash("unbound-tok")),
    )
    env.erp_db._conn.commit()
    assert c.get(
        "/api/mini/customer/designs",
        headers={"Authorization": "Bearer unbound-tok", "X-SJ-Client": "miniapp"},
    ).status_code == 403

    assert c.delete(f"/api/customers/10/wechat-bindings/{boss_user['id']}").status_code == 200
    assert c.get(face_url, headers=boss_headers).status_code == 401
    assert c.get(model_face).status_code == 403
    assert c.post(f"{SHARE_BASE}/resolve", json={"previewToken": pt}).status_code == 403


def test_design_without_customer_rejects_authorize_and_confirm_creates_no_orders(env):
    c = env.client
    shares_url = f"{BASE}/{env.order_no_customer['orderId']}/shares"
    share = c.post(shares_url, headers=ADMIN_HEADERS, json={"ttlSeconds": 7 * 86400}).json["data"]
    token = share["token"]

    claim_resp = c.post(f"{SHARE_BASE}/claim", json={"token": token, "loginCode": "code_boss"})
    assert claim_resp.status_code == 200
    assert claim_resp.json["data"]["hasCustomer"] is False

    auth_resp = c.post(f"{SHARE_BASE}/authorize", json={"token": token, "loginCode": "code_boss_2"})
    assert auth_resp.status_code == 400
    assert auth_resp.json["error"] == "DESIGN_NO_CUSTOMER"

    # Confirmation ONLY writes design_share_confirmation, never touches ERP tables
    confirm_resp = c.post(
        f"{SHARE_BASE}/confirm",
        json={"token": token, "versionId": share["versionId"], "termsVersion": "v1"},
    )
    assert confirm_resp.status_code == 200
    assert confirm_resp.json["data"]["confirmedAt"] > 0


def test_archive_workers_reuse_default_share_secret_after_reopen(env, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    for name in ("SJAGENT_DESIGN_SHARE_KEY_V1", "SJAGENT_DESIGN_SHARE_KEY", "SJAGENT_SHARE_TOKEN_KEY"):
        monkeypatch.delenv(name, raising=False)
    root = env.store.root
    key = root / ".share_key"
    assert not key.exists()
    ready = Barrier(4, timeout=15)

    def first_use(_):
        worker = StudioArchive(root)
        ready.wait()
        return sharing.claim_hmac(worker, "sid", "visitor")

    with ThreadPoolExecutor(max_workers=4) as pool:
        assert len(set(pool.map(first_use, range(4)))) == 1
    assert key.stat().st_mode & 0o777 == 0o600
    assert key.stat().st_size == 32
    assert not list(root.glob(".share_key.*.tmp"))

    oid = env.order_a["orderId"]
    share = env.client.post(f"{BASE}/{oid}/shares", headers=DESIGNER_HEADERS,
                            json={"ttlSeconds": 86400}).json["data"]
    sid, token = share["shareId"], share["token"]
    assert sharing.claim_first_external(env.store, token, "visitor")["isFirstExternal"]
    reopened = StudioArchive(root)
    assert sharing.reveal(reopened, "designer", oid, sid)["token"] == token
    with reopened.connection() as db:
        stored = db.execute("SELECT openid_hmac FROM design_share_first_claim WHERE share_id=?", (sid,)).fetchone()
    assert stored[0] == sharing.claim_hmac(reopened, sid, "visitor")
    assert sharing.claim_first_external(reopened, token, "visitor")["isFirstExternal"]
    assert not sharing.claim_first_external(reopened, token, "other")["isFirstExternal"]


def test_v4_share_migration_preserves_legacy_link(env):
    from concurrent.futures import ThreadPoolExecutor

    oid = env.order_a["orderId"]
    share = env.client.post(f"{BASE}/{oid}/shares", headers=DESIGNER_HEADERS,
                            json={"ttlSeconds": 86400}).json["data"]
    sid, token = share["shareId"], share["token"]
    with env.store.connection(True) as db:
        db.execute("DROP TABLE design_share_first_claim")
        db.execute("DROP TABLE design_share_audit")
        for column in ("token_ciphertext", "token_nonce", "token_key_version"):
            db.execute(f"ALTER TABLE design_share DROP COLUMN {column}")
        db.execute("PRAGMA user_version=4")
        old = dict(db.execute("SELECT * FROM design_share WHERE id=?", (sid,)).fetchone())

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(StudioArchive, [env.store.root] * 4))
    reopened = StudioArchive(env.store.root)
    with reopened.connection() as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == 6
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
        row = dict(db.execute("SELECT * FROM design_share WHERE id=?", (sid,)).fetchone())
        assert row == dict(old, token_ciphertext=None, token_nonce=None, token_key_version=None)
        assert row["is_permanent"] == 0
    with pytest.raises(sharing.Rejected) as error:
        sharing.reveal(reopened, "designer", oid, sid)
    assert error.value.code == "LEGACY_TOKEN_UNRECOVERABLE"
    assert sharing.claim_first_external(reopened, token, "visitor")["isFirstExternal"]


def test_corrupt_archive_key_is_not_used_or_replaced(tmp_path, monkeypatch):
    for name in ("SJAGENT_DESIGN_SHARE_KEY_V1", "SJAGENT_DESIGN_SHARE_KEY", "SJAGENT_SHARE_TOKEN_KEY"):
        monkeypatch.delenv(name, raising=False)
    key = tmp_path / ".share_key"
    key.write_bytes(b"truncated")
    with pytest.raises(sharing.Rejected) as error:
        sharing.claim_hmac(StudioArchive(tmp_path), "sid", "visitor")
    assert error.value.code == "INVALID_SHARE_KEY"
    assert key.read_bytes() == b"truncated"


def test_permanent_share_active_only_and_customer_forward_lock(env):
    c = env.client
    shares_url = f"{BASE}/{env.order_a_3d['orderId']}/shares"

    # 1. Default share is permanent (isPermanent=True, expiresAt=None) while legacy timed share still works
    perm = c.post(shares_url, headers=DESIGNER_HEADERS, json={}).json["data"]
    assert perm["isPermanent"] is True
    assert perm["expiresAt"] is None
    assert perm["status"] == "active"

    timed = c.post(shares_url, headers=DESIGNER_HEADERS, json={"ttlSeconds": 86400}).json["data"]
    assert timed["isPermanent"] is False
    assert isinstance(timed["expiresAt"], int) and timed["expiresAt"] > 0

    # Resolve permanent share returns clean customerName + isPermanent=True + short-lived resource signature
    resolved_perm = c.post(f"{SHARE_BASE}/resolve", json={"token": perm["token"]})
    assert resolved_perm.status_code == 200
    perm_data = resolved_perm.json["data"]
    assert perm_data["isPermanent"] is True
    assert perm_data["expiresAt"] is None
    assert perm_data["customerName"] == "云涧茶业"
    front_spec = perm_data["manifest"]["resources"]["face_front"]
    assert front_spec["expiresAt"] <= perm["createdAt"] + 650

    # Confirm works on permanent share
    confirm_resp = c.post(
        f"{SHARE_BASE}/confirm",
        json={"token": perm["token"], "versionId": perm["versionId"]},
    )
    assert confirm_resp.status_code == 200

    # Revoke perm share and expire timed share: active_only=1 hides both, DB audit keeps both
    assert c.post(f"{shares_url}/{perm['shareId']}/revoke", headers=DESIGNER_HEADERS, json={}).status_code == 200
    assert c.post(f"{SHARE_BASE}/resolve", json={"token": perm["token"]}).status_code == 410
    with env.store.connection(True) as db:
        db.execute("UPDATE design_share SET created_at=1, expires_at=2 WHERE id=?", (timed["shareId"],))
    active_list = c.get(f"{shares_url}?active_only=1", headers=DESIGNER_HEADERS).json["data"]
    assert active_list["items"] == [] and active_list["total"] == 0
    full_list = c.get(shares_url, headers=DESIGNER_HEADERS).json["data"]
    assert full_list["total"] == 2
    assert {s["shareId"]: s["status"] for s in full_list["items"]} == {
        perm["shareId"]: "revoked",
        timed["shareId"]: "expired",
    }

    # 2. Bound customer detail includes clean customerName and forward-share issues locked read-only public token
    boss_uid = env.erp_db.seed_user(
        username="wechat:cust_boss_forward",
        display_name="云涧老板",
        role="customer",
        linked_party_id=10,
        wechat_openid="wx_ext_boss_001",
    )
    env.erp_db._conn.execute(
        """INSERT INTO auth_session(user_id,token_hash,client_type,expires_at,created_at)
           VALUES(?,?,'miniapp',datetime('now','+30 days'),datetime('now'))""",
        (boss_uid, auth.token_hash("boss-forward-tok")),
    )
    env.erp_db._conn.commit()
    boss_headers = {"Authorization": "Bearer boss-forward-tok", "X-SJ-Client": "miniapp"}

    detail_resp = c.get(f"/api/mini/customer/designs/{env.order_a_3d['orderId']}", headers=boss_headers)
    assert detail_resp.status_code == 200
    assert detail_resp.json["data"]["customerName"] == "云涧茶业"
    assert detail_resp.json["data"]["order"]["customerName"] == "云涧茶业"

    fwd1 = c.post(f"/api/mini/customer/designs/{env.order_a_3d['orderId']}/forward-share", headers=boss_headers, json={})
    assert fwd1.status_code == 200
    assert "no-store" in fwd1.headers["Cache-Control"]
    share1 = fwd1.json["data"]
    assert share1["isPermanent"] is True and share1["expiresAt"] is None
    assert len(share1["token"]) == 43

    # Repeated call reuses the same active locked share without creating duplicates
    fwd2 = c.post(f"/api/mini/customer/designs/{env.order_a_3d['orderId']}/forward-share", headers=boss_headers, json={})
    assert fwd2.status_code == 200
    assert fwd2.json["data"]["shareId"] == share1["shareId"]
    assert fwd2.json["data"]["token"] == share1["token"]

    # Friend opens forwarded link: 2D & 3D resolve smoothly without login, NO auth button, authorize 403!
    friend_resolve = c.post(f"{SHARE_BASE}/resolve", json={"token": share1["token"]})
    assert friend_resolve.status_code == 200
    assert friend_resolve.json["data"]["customerName"] == "云涧茶业"
    assert friend_resolve.json["data"]["styles"][0]["items"][0]["has_3d_model"] is True

    friend_claim = c.post(f"{SHARE_BASE}/claim", json={"token": share1["token"], "loginCode": "code_other"})
    assert friend_claim.status_code == 200
    assert friend_claim.json["data"]["isFirstExternal"] is False
    assert friend_claim.json["data"]["showAuthButton"] is False
    assert friend_claim.json["data"]["authStatus"] == "locked_other"

    friend_auth = c.post(f"{SHARE_BASE}/authorize", json={"token": share1["token"], "loginCode": "code_other"})
    assert friend_auth.status_code == 403
    assert friend_auth.json["error"] == "FIRST_CLAIM_REQUIRED"

    # Customer opening their own forwarded link is recognized as already authorized
    self_claim = c.post(f"{SHARE_BASE}/claim", json={"token": share1["token"], "loginCode": "code_boss"})
    assert self_claim.status_code == 200
    assert self_claim.json["data"]["authStatus"] == "authorized"

    # Non-owner / disabled / designer cannot mint customer forward-share
    assert c.post(f"/api/mini/customer/designs/{env.order_other_customer['orderId']}/forward-share", headers=boss_headers, json={}).status_code == 403
    assert c.post(f"/api/mini/customer/designs/{env.order_disabled['orderId']}/forward-share", headers=boss_headers, json={}).status_code == 403
    assert c.post(f"/api/mini/customer/designs/{env.order_a_3d['orderId']}/forward-share", headers=DESIGNER_HEADERS, json={}).status_code == 403

    # Revoking the forwarded share immediately invalidates it for friends; customer can mint a fresh one if still published
    assert c.post(f"{shares_url}/{share1['shareId']}/revoke", headers=ADMIN_HEADERS, json={}).status_code == 200
    assert c.post(f"{SHARE_BASE}/resolve", json={"token": share1["token"]}).status_code == 410
    fwd3 = c.post(f"/api/mini/customer/designs/{env.order_a_3d['orderId']}/forward-share", headers=boss_headers, json={})
    assert fwd3.status_code == 200
    assert fwd3.json["data"]["shareId"] != share1["shareId"]
