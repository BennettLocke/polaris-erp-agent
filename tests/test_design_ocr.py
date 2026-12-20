"""The Illustrator bridge must never publish files or return a provider secret."""

import io
from unittest.mock import MagicMock, Mock

import pytest
import requests
from flask import Flask
from PIL import Image

from src.channels import http_api
from src.channels.http_api import design_ocr as api
from src.services.business import design_ocr as svc


def png(w=300, h=80):
    buf = io.BytesIO()
    Image.new("RGB", (w, h), "white").save(buf, "PNG")
    return buf.getvalue()


URL = "/api/design/ocr"
KEY = "test-credential-not-real"
SLOT = {
    "method": "PUT",
    "file_id": "mediakit://testfile",
    "upload_url": "https://x.volcvod.com/new?signature=private",
    "upload_headers": [],
}
CONFIRM = {"X-SJ-OCR": "confirm"}


def reply(result):
    return Mock(status_code=200, json=lambda: {"success": True, "result": result})


def block(text, x=10, y=13):
    return {
        "content": text,
        "top_left_x": x,
        "top_left_y": y,
        "bottom_right_x": x + 60,
        "bottom_right_y": y + 10,
    }


@pytest.fixture
def bridge(monkeypatch):
    app = Flask(__name__)
    api.register_design_ocr(app)
    db = MagicMock()
    db.transaction.return_value.__enter__.return_value.fetchone.return_value = {
        "encrypted_key": b"encrypted"
    }
    monkeypatch.setattr(api, "get_native_db_client", lambda: db)
    monkeypatch.setattr(http_api, "_current_web_user", lambda: {"id": 3})
    monkeypatch.setattr(http_api, "_has_permission", lambda p, u: p == "图片上传")
    monkeypatch.setattr(svc.ai_models, "_open", lambda row: KEY)
    post, put = Mock(), Mock(return_value=Mock(status_code=201))
    monkeypatch.setattr(svc.requests, "post", post)
    monkeypatch.setattr(svc.requests, "put", put)
    svc._recent.clear()
    yield app.test_client(), post, put
    svc._recent.clear()
    assert not svc._active


def submit(c, data=None, headers=CONFIRM):
    return c.post(
        URL,
        headers=headers,
        data=png() if data is None else data,
        content_type="image/png",
    )


def test_route_and_authorization(bridge, monkeypatch):
    c, post, _ = bridge
    assert (
        http_api.app.url_map.bind("localhost").match(URL, method="POST")[0]
        == "read_selection"
    )
    assert c.get(URL).status_code == 200
    monkeypatch.setattr(http_api, "_has_permission", lambda *_: False)
    assert submit(c).status_code == 403
    monkeypatch.setattr(http_api, "_current_web_user", lambda: None)
    assert submit(c).status_code == 401
    post.assert_not_called()


def test_confirmed_upload(bridge):
    c, post, put = bridge
    ref = png()
    post.side_effect = [
        reply(SLOT),
        reply(
            {
                "ocr_result": [
                    block("大红袍#2", y=41),
                    block("大红袍"),
                    block("编号#2", y=58),
                ]
            }
        ),
    ]
    r = submit(c, ref)
    assert r.status_code == 200 and r.cache_control.no_store
    assert all(s not in r.text for s in [KEY, "mediakit://", "signature"])
    records = r.json["data"]["lines"]
    assert [row["text"] for row in records] == ["大红袍", "大红袍", "编号#2"]
    assert records[1]["raw"] == "大红袍#2" and records[1]["box"] == [10, 41, 70, 51]
    assert post.call_count == 2 and put.call_count == 1
    assert post.call_args.kwargs["json"] == {
        "image_url": SLOT["file_id"],
        "tool_version": "max",
        "task_type": "spotting",
    }
    assert put.call_args.kwargs["headers"] == {"Content-Type": "image/png"}
    assert put.call_args.kwargs["data"] == ref
    assert all(
        not call.kwargs["allow_redirects"]
        for call in post.call_args_list + put.call_args_list
    )


def test_invalid_selection(bridge):
    c, post, _ = bridge
    assert submit(c, headers={}).status_code == 400
    assert (
        submit(c, headers={**CONFIRM, "Sec-Fetch-Site": "cross-site"}).status_code
        == 400
    )
    assert submit(c, b"html").status_code == 400
    assert submit(c, png(2161)).status_code == 400
    assert submit(c, b"x" * (svc.MAX_BYTES + 1)).status_code == 413
    assert submit(c, png()[:80]).status_code == 400
    post.assert_not_called()


@pytest.mark.parametrize(
    "url",
    [
        "https://volcvod.com.other.test/q",
        "http://x.volcvod.com/test",
        "https://localhost/",
    ],
)
def test_disallowed_upload_target(bridge, url):
    c, post, put = bridge
    post.return_value = reply(dict(SLOT, upload_url=url))
    assert submit(c).status_code == 502
    put.assert_not_called()


def test_no_retry_or_leak(bridge):
    c, post, put = bridge
    post.side_effect = [reply(SLOT), requests.Timeout(KEY)]
    r = submit(c)
    assert r.status_code == 502 and KEY not in r.text
    assert post.call_count == 2 and put.call_count == 1
    assert not svc._active


def test_duplicate_and_empty(bridge):
    c, post, _ = bridge
    svc._active.add(3)
    try:
        assert submit(c).status_code == 429
    finally:
        svc._active.discard(3)
    post.assert_not_called()
    post.side_effect = [reply(SLOT), reply({"ocr_result": []})]
    assert submit(c).json["data"]["lines"] == []


def test_invalid_and_inverted_boxes():
    with pytest.raises(svc.RecognitionError):
        svc.normalize([block("outside", x=-2)], 300, 80)
    inverted = dict(block("tilted"), bottom_right_y=1)
    assert svc.normalize([inverted], 300, 80)[0]["box"] == [10, 1, 70, 13]
