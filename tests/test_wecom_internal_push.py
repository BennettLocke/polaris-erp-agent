import asyncio
import json
import tempfile
from unittest.mock import AsyncMock, Mock

import pytest

from src.channels import http_api
from src.channels.http_api import wecom_push
from src.channels.wecom import groups, pusher, ws_client

PATH = "/api/internal/wecom/push-group"
BODY = {"event_id": "notice-1", "title": "进货通知未发送成功", "lines": ["请核对"]}
AUTH = {"Authorization": "Bearer local-fixture"}


@pytest.fixture
def post(monkeypatch):
    monkeypatch.setenv("WECOM_INTERNAL_PUSH_TOKEN", "local-fixture")
    monkeypatch.setenv("WECOM_INTERNAL_ALERT_CHAT_ID", "A")
    monkeypatch.setenv("WECOM_ALLOWED_CHAT_IDS", "A")
    monkeypatch.setattr(http_api, "_current_web_user", Mock(side_effect=AssertionError))

    def check(action, chat):
        return groups.apply({}, action, chat)

    monkeypatch.setattr(groups, "groups", check)
    monkeypatch.setattr(pusher, "groups", check)

    def submit(body=BODY, headers=AUTH, address="127.0.0.1"):
        return http_api.app.test_client().post(
            PATH, json=body, headers=headers, environ_overrides={"REMOTE_ADDR": address}
        )

    return submit


def test_denied(post, monkeypatch):
    send = Mock(side_effect=AssertionError)
    monkeypatch.setattr(pusher, "send_group", send)
    for headers in (
        {},
        {"Authorization": "Bearer wrong"},
        {**AUTH, "X-Forwarded-For": "127.0.0.1, 192.0.2.1"},
        {**AUTH, "X-Real-IP": "192.0.2.2"},
    ):
        assert post(headers=headers).status_code == 403
    assert post(address="192.0.2.3").status_code == 403
    monkeypatch.setenv("WECOM_INTERNAL_PUSH_TOKEN", " ")
    assert post().status_code == 403
    monkeypatch.delenv("WECOM_INTERNAL_PUSH_TOKEN")
    assert post().status_code == 403
    send.assert_not_called()


def test_group(post, monkeypatch):
    state = {}
    groups.apply(state, "external", "A")
    assert not groups.apply(state, "allow", "A")["authorized"]
    for target in ("", "B", "invalid chat"):
        monkeypatch.setenv("WECOM_INTERNAL_ALERT_CHAT_ID", target)
        assert post().status_code == 403
    monkeypatch.setenv("WECOM_INTERNAL_ALERT_CHAT_ID", "A")
    monkeypatch.setattr(
        groups, "groups", Mock(return_value={"allowed": ["A"], "is_external": True})
    )
    assert post().status_code == 403


@pytest.mark.parametrize(
    "fields",
    [
        {"event_id": ""},
        {"event_id": "x" * 129},
        {"event_id": "a\nb"},
        {"title": None},
        {"lines": []},
        {"lines": "bad"},
        {"lines": [42]},
        {"chat_id": "A"},
        {"url": "javascript:bad"},
        {"url": "https://"},
        {"url": "https://user:pwd@example.org"},
        {"url": "https://example.org?access_token=hidden"},
        {"url": None},
    ],
)
def test_invalid(post, fields):
    assert post({**BODY, **fields}).status_code == 400


def test_render(post, monkeypatch):
    send = Mock(return_value=pusher.PushResult("ok"))
    monkeypatch.setattr(pusher, "send_group", send)
    log = Mock()
    monkeypatch.setattr(wecom_push, "log", log)
    result = post(
        {
            **BODY,
            "lines": [
                "请核对",
                "token=private",
                "Traceback (most recent call last):\nprivate",
                "local-fixture",
            ],
            "url": "https://example.org",
        },
        address="::1",
    )
    assert result.json == {"ok": True, "event_id": "notice-1", "truncated": False}
    chat, message = send.call_args.args
    assert chat == "A" and send.call_args.kwargs == {"msgtype": "markdown"}
    assert message.startswith("**进货通知未发送成功**\n- 请核对")
    assert message.endswith("[查看详情](https://example.org)")
    assert "private" not in message and "local-fixture" not in message
    record = log.info.call_args.args[0]
    assert "notice-1" in record
    assert all(value not in record for value in ("local-fixture", "private", "请核对"))


def test_ipc_results(post, monkeypatch):
    client = ws_client.Client("fixture", "fixture")
    sent = []

    async def reject(raw):
        frame = json.loads(raw)
        sent.append(frame["body"])
        client.pending[frame["headers"]["req_id"]].set_result({"errcode": 40008})

    client.ws = Mock(send=reject)

    async def scenario():
        assert (await asyncio.to_thread(post)).status_code == 503
        async with await pusher.serve(client):
            offline = await asyncio.to_thread(post)
            assert (
                offline.status_code == 503 and offline.json["code"] == "wecom_offline"
            )
            client.ready = True
            rejected = await asyncio.to_thread(post)
            assert rejected.status_code == 502 and rejected.json["errcode"] == 40008
            assert rejected.json["code"] == "wecom_rejected"
            client.command = AsyncMock(side_effect=TimeoutError)
            timeout = await asyncio.to_thread(post)
            assert timeout.status_code == 504 and timeout.json["code"] == "ack_timeout"
            client.command = AsyncMock()
            result = await asyncio.to_thread(post, {**BODY, "lines": ["汉" * 1000]})
            assert result.status_code == 200 and result.json["truncated"]
            content = client.command.await_args.args[1]["markdown"]["content"]
            assert content.endswith(pusher.SUFFIX) and len(content.encode()) <= 2048
            exact = "汉" * 682 + "ab"
            assert (await asyncio.to_thread(pusher.send_group, "A", exact)).ok
            assert client.command.await_args.args[1]["markdown"]["content"] == exact
            monkeypatch.setattr(
                pusher, "groups", Mock(return_value={"authorized": False})
            )
            assert (await asyncio.to_thread(post)).status_code == 403
            assert client.command.await_count == 2

    with tempfile.TemporaryDirectory(dir="/tmp") as directory:
        monkeypatch.setattr(pusher, "SOCKET", directory + "/push.sock")
        with pytest.raises(ValueError):
            pusher.send_group("A", "test", "text")
        asyncio.run(scenario())
    assert sent[0]["msgtype"] == "markdown"
