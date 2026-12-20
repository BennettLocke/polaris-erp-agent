"""Run admin configuration flows with an isolated database and simulated vendor responses."""

import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import requests
from cryptography.fernet import Fernet
from flask import Flask

from src.channels import http_api as http
from src.channels.http_api import ai_models as routes
from src.services.business import ai_models as models

ENDPOINT = "/api/settings/ai-models"
CREDENTIAL = "sample-test-not-a-real-credential"
MODEL = "doubao-vision-demo"
SAVE = {"revision": 0, "action": "save", "api_key": CREDENTIAL, "model_id": MODEL}
TEST = {"revision": 1, "action": "test", "confirm_cost": True, "tool": "vision"}


class Cursor(sqlite3.Cursor):
    def execute(self, sql, args=()):
        sql = sql.replace("%s", "?").replace(" FOR UPDATE", "")
        return super().execute(
            sql, tuple(str(v) if isinstance(v, datetime) else v for v in args)
        )


class Store:
    def __init__(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = self.row
        sql = (
            Path(__file__).parents[1] / "database/schema/020_ai_models.sql"
        ).read_text(encoding="utf8")
        sql = re.sub(r",\s+KEY ix_ai_model_event .*?\n", "\n", sql)
        sql = re.sub(r" ENGINE=InnoDB DEFAULT CHARSET=utf8mb4", "", sql)
        sql = sql.replace(
            "BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY",
            "INTEGER PRIMARY KEY AUTOINCREMENT",
        )
        self.sql = sql.replace("INSERT IGNORE", "INSERT OR IGNORE")
        self.conn.executescript(self.sql)

    @staticmethod
    def row(cursor, values):
        return {
            c[0]: datetime.fromisoformat(v) if c[0] == "created_at" else v
            for c, v in zip(cursor.description, values)
        }

    @contextmanager
    def transaction(self):
        with self.conn:
            yield self.conn.cursor(factory=Cursor)


@pytest.fixture
def fixture(tmp_path, monkeypatch):
    key = tmp_path / "key"
    key.write_bytes(Fernet.generate_key())
    monkeypatch.setenv("SJAGENT_AI_MASTER_KEY_FILE", str(key))
    db = Store()
    app = Flask(__name__)
    routes.register_ai_model_routes(app)
    actor = {"id": 9, "display_name": "Tester", "is_admin": 1}
    monkeypatch.setattr(http, "_current_web_user", lambda: actor)
    monkeypatch.setattr(http, "_has_permission", lambda p, u: p == "设置")
    monkeypatch.setattr(
        routes, "get_config", lambda: SimpleNamespace(llm_model="active-business-model")
    )
    monkeypatch.setattr(routes, "get_native_db_client", lambda: db)
    post = Mock()
    monkeypatch.setattr(models.requests, "post", post)
    yield SimpleNamespace(
        client=app.test_client(), actor=actor, db=db, post=post, key=key
    )
    db.conn.close()


def snapshot(f):
    response = f.client.get(ENDPOINT)
    assert response.status_code == 200
    assert CREDENTIAL not in response.text and "encrypted_key" not in response.text
    assert response.cache_control.no_store
    assert response.json["data"]["business_model"] == "active-business-model"
    return response.json["data"]


def send(f, body, code=200, provider="ark"):
    response = f.client.post(ENDPOINT + "/" + provider, json=body)
    assert response.status_code == code, response.text
    assert CREDENTIAL not in response.text
    return response.json["data"]


def test_storage_and_lifecycle(fixture):
    f = fixture
    assert not any(c["configured"] for c in snapshot(f)["connections"].values())
    send(f, dict(SAVE, api_key=""))
    send(f, dict(SAVE, revision=1))
    f.db.conn.executescript(f.db.sql)
    row = f.db.conn.execute(
        "SELECT * FROM ai_model_connection WHERE provider='ark'"
    ).fetchone()
    assert row["encrypted_key"] and CREDENTIAL.encode() not in row["encrypted_key"]
    assert models._open(row) == CREDENTIAL
    send(f, dict(SAVE, revision=2, model_id="ep-123", api_key=""))
    assert (
        models._open(
            f.db.conn.execute(
                "SELECT * FROM ai_model_connection WHERE provider='ark'"
            ).fetchone()
        )
        == CREDENTIAL
    )
    send(f, dict(SAVE, revision=2), 409)
    send(f, dict(SAVE, revision=3, api_key=CREDENTIAL + "-new"))
    assert (
        models._open(
            f.db.conn.execute(
                "SELECT * FROM ai_model_connection WHERE provider='ark'"
            ).fetchone()
        )
        == CREDENTIAL + "-new"
    )
    send(f, {"action": "clear", "revision": 4}, 400)
    send(f, {"action": "clear", "revision": 4, "confirm_clear": True})
    data = snapshot(f)
    assert not data["connections"]["ark"]["configured"]
    assert len(data["events"]) == 5
    assert data["events"][0]["actor_name"] == "Tester"
    f.post.assert_not_called()


def test_guards(fixture):
    f = fixture
    assert (
        f.client.post(
            ENDPOINT + "/ark", json=SAVE, headers={"Sec-Fetch-Site": "cross-site"}
        ).status_code
        == 403
    )
    send(f, dict(SAVE, model_id="https://invalid.example"), 400)
    send(f, dict(SAVE, api_key="bad key"), 400)
    send(f, dict(SAVE, model_id=""), 400)
    send(f, SAVE, 400, "unknown")
    send(f, dict(TEST, revision=0), 400)
    send(f, SAVE)
    send(f, dict(TEST, confirm_cost=False), 400)
    send(f, dict(TEST, tool="ocr"), 400)
    f.actor["is_admin"] = 0
    assert f.client.get(ENDPOINT).status_code == 403
    send(f, TEST, 403)
    send(f, SAVE, 403)
    f.post.assert_not_called()


def test_data_and_log_atomicity(fixture, monkeypatch):
    f = fixture
    monkeypatch.setattr(
        models, "_event", Mock(side_effect=RuntimeError("audit unavailable"))
    )
    with pytest.raises(RuntimeError):
        models.configure(f.db, "ark", SAVE, f.actor)
    assert not snapshot(f)["connections"]["ark"]["configured"]


def test_key_unavailable(fixture):
    f = fixture
    f.key.unlink()
    send(f, SAVE, 503)
    f.key.write_bytes(Fernet.generate_key())
    send(f, SAVE)
    f.key.write_bytes(Fernet.generate_key())
    send(f, TEST, 503)
    f.post.assert_not_called()


@pytest.mark.parametrize(
    "tool,payload",
    [
        (
            "vision",
            {
                "status": "completed",
                "output": [{"content": [{"type": "output_text", "text": "OK"}]}],
            },
        ),
        ("ocr", {"success": True, "result": {"ocr_result": [{"content": "abc"}]}}),
        (
            "upscale",
            {"success": True, "result": {"image_url": "https://result.example/demo"}},
        ),
    ],
)
def test_confirmed_vendor_probe(fixture, tool, payload):
    f = fixture
    provider = "ark" if tool == "vision" else "mediakit"
    send(f, dict(SAVE, model_id=MODEL if tool == "vision" else ""), provider=provider)
    f.post.return_value = Mock(status_code=200, json=lambda: payload)
    result = send(f, dict(TEST, tool=tool), provider=provider)
    assert result["outcome"] == "passed"
    f.post.assert_called_once()
    args = f.post.call_args
    assert args.args[0] == (
        models.ARK_URL if provider == "ark" else models.MEDIA_URLS[tool]
    )
    assert args.kwargs["allow_redirects"] is False
    assert args.kwargs["headers"]["Authorization"] == "Bearer " + CREDENTIAL
    assert models.SAMPLE_URL in str(args.kwargs["json"])
    data = snapshot(f)
    assert data["connections"][provider]["tests"][tool]["outcome"] == "passed"
    send(
        f,
        dict(
            SAVE,
            revision=1,
            model_id=MODEL if tool == "vision" else "",
            api_key=CREDENTIAL + "-new",
        ),
        provider=provider,
    )
    assert not snapshot(f)["connections"][provider]["tests"]


@pytest.mark.parametrize(
    "case,expected",
    [
        (401, "auth"),
        (429, "quota"),
        (500, "upstream"),
        (302, "upstream"),
        (200, "response"),
        ("timeout", "timeout"),
        ("disconnect", "network"),
    ],
)
def test_probe_no_retry(fixture, case, expected):
    f = fixture
    send(f, SAVE)
    if case == "timeout":
        f.post.side_effect = requests.Timeout(CREDENTIAL)
    elif case == "disconnect":
        f.post.side_effect = requests.ConnectionError(CREDENTIAL)
    else:
        f.post.return_value = Mock(
            status_code=case, json=lambda: {"message": CREDENTIAL}
        )
    assert send(f, TEST)["outcome"] == expected
    assert snapshot(f)["events"][0]["outcome"] == expected
    f.post.assert_called_once()


def test_duplicate_and_stale_probe(fixture):
    f = fixture
    send(f, SAVE)

    def delayed(*args, **kwargs):
        assert (
            snapshot(f)["connections"]["ark"]["tests"]["vision"]["outcome"] == "running"
        )
        send(f, TEST, 409)
        send(f, dict(SAVE, revision=1, model_id="ep-new-model"))
        return Mock(status_code=401)

    f.post.side_effect = delayed
    send(f, TEST)
    assert not snapshot(f)["connections"]["ark"]["tests"]
    f.post.assert_called_once()
