"""Session lifecycle against the same transactional SQLite adapter as design claims."""

from datetime import datetime, timedelta

import pytest
from werkzeug.security import generate_password_hash

from src.channels import http_api
from src.services.business import auth
from tests.test_design_phase1_share_claim import FakeERPDB


@pytest.fixture
def sessions(monkeypatch):
    db = FakeERPDB()
    db.seed_party(10, "测试")
    uid = db.seed_user(username="buyer", display_name="Buyer", role="customer",
                       linked_party_id=10, wechat_openid="test-buyer")
    service = auth.AuthService(db=db)
    monkeypatch.setattr(auth, "_TOKEN_CACHE", {})
    monkeypatch.setattr(service, "ensure_session_table", lambda: None)
    monkeypatch.setattr(http_api, "get_auth_service", lambda: service)
    for token in ("one", "two"):
        db.execute("""INSERT INTO auth_session(user_id,token_hash,created_at,expires_at)
                      VALUES(%s,%s,NOW(),datetime('now','+30 days'))""", (uid, auth.token_hash(token)))
        assert service.verify_token(token)
    yield service, uid, http_api.app.test_client()
    db._conn.close()


@pytest.mark.parametrize("age,remaining,expected", [(2, 28, 30), (1, 29, 30), (70, 3, 20), (89, 1, 1)])
def test_sliding_window_and_write_throttle(sessions, age, remaining, expected):
    service, _, _ = sessions
    db = service.db
    db.execute("""UPDATE auth_session SET created_at=datetime('now',%s), expires_at=datetime('now',%s)
                  WHERE token_hash=%s""", (f"-{age} days", f"+{remaining} days", auth.token_hash("one")))
    before = db._conn.total_changes
    assert service.verify_token("one", force=True)
    assert service.verify_token("one", force=True)
    assert db._conn.total_changes - before == int(remaining != expected)
    row = db.query("SELECT expires_at, NOW() AS n FROM auth_session WHERE token_hash=%s", (auth.token_hash("one"),))[0]
    delta = datetime.fromisoformat(row["expires_at"]) - datetime.fromisoformat(row["n"])
    assert abs((delta - timedelta(days=expected)).total_seconds()) < 3
    db.execute("UPDATE auth_session SET created_at=datetime('now','-90 days')")
    assert service.verify_token("one", force=True) is None
    assert service.verify_token("one") is None


def test_logout_only_current_device_and_report_guard(sessions):
    service, _, client = sessions
    headers = {"X-SJ-Token": "one", "X-SJ-Client": "miniapp"}
    path = "/api/mini/analytics/hot-products"
    assert client.post(path, headers={"X-SJ-Client": "miniapp"}).status_code == 401
    assert client.post(path, headers=headers).status_code == 403
    assert client.post("/api/auth/logout", headers=headers).status_code == 200
    assert service.verify_token("one") is None
    assert service.verify_token("two")
    result = client.get("/api/auth/me", headers=headers)
    assert result.status_code == 401 and result.json["error"] == "SESSION_INVALID"


@pytest.mark.parametrize("action", ["disable", "reject", "unbind", "password"])
def test_revoke_every_device_and_evict_cache(sessions, action):
    service, uid, _ = sessions
    if action == "disable":
        service.db.update_user(uid, is_active=0)
    elif action == "reject":
        service.reject_user(uid)
    elif action == "unbind":
        service.db.unbind_customer_wechat(10, uid)
    else:
        service.change_native_password(user_id=uid, new_password="new-secret")
    assert not service.db.query("SELECT id FROM auth_session WHERE revoked_at IS NULL")
    assert not auth._TOKEN_CACHE
    assert all(service.verify_token(token) is None for token in ("one", "two"))


def test_unbind_rolls_back_on_revoke_failure(sessions):
    import sqlite3

    service, uid, _ = sessions
    service.db.execute("""CREATE TRIGGER reject_update BEFORE UPDATE ON auth_session
                          BEGIN SELECT RAISE(ABORT, 'rollback'); END""")
    with pytest.raises(sqlite3.IntegrityError):
        service.db.unbind_customer_wechat(10, uid)
    assert service.user_by_id(uid)["linked_party_id"] == 10
    assert service.db.query("SELECT is_enabled FROM auth_identity")[0]["is_enabled"] == 1


def test_password_errors_and_backend_outage(sessions, monkeypatch):
    service, uid, client = sessions
    service.db.execute("UPDATE auth_user SET password_hash=%s WHERE id=%s", (generate_password_hash("original"), uid))
    headers = {"X-SJ-Token": "one", "X-SJ-Client": "miniapp"}
    response = client.post("/api/auth/change-password", headers=headers, json={"old_password": "bad", "new_password": "new-secret"})
    assert response.status_code == 401 and response.json["error"] == "INVALID_PASSWORD"
    assert service.verify_token("one")

    def unavailable(*args, **kwargs):
        raise RuntimeError("unavailable")

    monkeypatch.setattr(service, "verify_token", unavailable)
    for path in ("/api/auth/me", "/api/mini/user/center", "/api/mini/analytics/hot-products", "/api/auth/change-password"):
        response = client.post(path, headers=headers)
        assert response.status_code == 503 and "error" not in response.json


def test_concurrent_renewal_and_revocation(sessions, monkeypatch):
    service, _, _ = sessions
    db = service.db
    execute = db.execute
    writes = []

    def racing_write(sql, params=()):
        if "SET expires_at=" in sql:
            if not writes:
                writes.append(execute(sql, params))
            else:
                service.revoke_session("one")
            assert execute(sql, params) == 0
            return 0
        return execute(sql, params)

    monkeypatch.setattr(db, "execute", racing_write)
    for expected in (True, False):
        execute("UPDATE auth_session SET expires_at=datetime('now','+25 days')")
        assert bool(service.verify_token("one", force=True)) is expected
    assert writes == [1]
    assert service.verify_token("one") is None
