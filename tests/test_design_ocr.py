"""The design API must never publish files or return a provider secret."""

import io
from unittest.mock import MagicMock, Mock

import pytest
import requests
from flask import Flask
from PIL import Image

from src.channels import http_api
from src.channels.http_api import design_ocr as api
from src.services.business import design_ocr as svc
from src.services.business import design_upscale as scale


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
    monkeypatch.setattr(svc._session(), "post", post)
    monkeypatch.setattr(svc, "_cache", svc.ResultCache(128, 8 * 1024 * 1024))
    monkeypatch.setattr(
        scale, "getaddrinfo", lambda *_a, **_kw: [(0, 0, 0, "", ("8.8.8.8", 443))]
    )
    monkeypatch.setattr(scale, "_cache", svc.ResultCache(16, 64 * 1024 * 1024))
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


UPSCALE = "/api/design/upscale"
CDN = "https://test.volcvideo.com/result.png?token=secret"


def upscale(c, factor="2", body=None):
    return c.post(
        UPSCALE,
        data=body if body is not None else png(360, 300),
        headers={"X-SJ-Upscale": "confirm", "X-SJ-Multiple": factor},
        content_type="image/png",
    )


def fake_result(monkeypatch, blob):
    res = MagicMock()
    res.status_code = 200
    res.iter_content.return_value = [blob]
    get = MagicMock()
    get.return_value.__enter__.return_value = res
    monkeypatch.setattr(scale.requests, "get", get)
    return get


@pytest.mark.parametrize("factor", [2, 4, 6, 8, 3.25])
def test_upscale_download(bridge, monkeypatch, factor):
    c, post, put = bridge
    result = png(round(360 * factor), round(300 * factor))
    post.side_effect = [reply(SLOT), reply({"image_url": CDN})]
    get = fake_result(monkeypatch, result)
    response = upscale(c, str(factor))
    assert response.status_code == 200 and response.mimetype == "image/png"
    assert response.data == result and response.cache_control.no_store
    assert post.call_args.args[0] == svc.ai_models.MEDIA_URLS["upscale"]
    assert post.call_args.kwargs["json"] == {
        "image_url": SLOT["file_id"],
        "tool_version": "professional",
        "multiple": factor,
        "generative_enhance_mode": "fidelity_first",
    }
    assert get.call_args.args[0] == CDN and not get.call_args.kwargs["allow_redirects"]
    assert "headers" not in get.call_args.kwargs
    assert put.call_count == 1


@pytest.mark.parametrize(
    "shape,code",
    [((902, 753), 200), ((903, 752), 200), ((904, 753), 502), ((902, 751), 502)],
)
def test_fractional_pixel_rounding(bridge, monkeypatch, shape, code):
    c, post, _ = bridge
    post.side_effect = [reply(SLOT), reply({"image_url": CDN})]
    fake_result(monkeypatch, png(*shape))
    assert upscale(c, "2.50", png(361, 301)).status_code == code
    assert post.call_args.kwargs["json"]["multiple"] == 2.5


@pytest.mark.parametrize(
    "factor", ["", "0", "1", "-2", "NaN", "inf", "02", "2e0", "2.001", "30.01", "31"]
)
def test_invalid_factors_never_upload(bridge, factor):
    c, post, put = bridge
    assert upscale(c, factor).status_code == 400
    post.assert_not_called()
    put.assert_not_called()


@pytest.mark.parametrize(
    "w,h,limit,mode",
    [
        (800, 800, 10.24, "professional"),
        (1024, 1024, 8, "professional"),
        (2048, 256, 5, "professional"),
        (256, 256, 30, "professional"),
        (360, 200, 8, "standard"),
        (100, 2160, 2.84, "standard"),
    ],
)
def test_maximum_upscale(w, h, limit, mode):
    assert scale.options(w, h, limit)["tool_version"] == mode
    with pytest.raises(ValueError):
        scale.options(w, h, round(limit + 0.01, 2))


def test_upscale_large_result_cleanup(bridge, monkeypatch):
    c, post, _ = bridge
    post.side_effect = [reply(SLOT), reply({"image_url": CDN})]
    spool = scale.SpooledTemporaryFile
    files = []

    def track(**kwargs):
        files.append(spool(**kwargs))
        return files[-1]

    monkeypatch.setattr(scale, "SpooledTemporaryFile", track)
    output = io.BytesIO()
    Image.new("RGB", (2160, 1800)).save(output, "PNG", compress_level=0)
    result = output.getvalue()
    assert len(result) > 8 * 1024 * 1024
    fake_result(monkeypatch, result)
    with upscale(c, "6") as response:
        assert response.status_code == 200 and response.data == result
    assert len(files) == 1 and files[0].closed


def test_upscale_input_checks(bridge, monkeypatch):
    c, post, _ = bridge
    assert scale.options(200, 360, 4)["tool_version"] == "standard"
    assert scale.options(800, 800, 3)["multiple"] == 3
    assert upscale(c, "2", png(15, 300)).status_code == 400
    assert upscale(c, "8", png(1300, 1300)).status_code == 400
    assert upscale(c, "6", png(1500, 1500)).status_code == 400
    assert upscale(c, "4", png(2000, 80)).status_code == 400
    assert upscale(c, "2", b"broken").status_code == 400
    assert (
        c.post(
            UPSCALE, data=png(), headers=CONFIRM, content_type="image/png"
        ).status_code
        == 400
    )
    with scale._slots:
        assert upscale(c).status_code == 429
    monkeypatch.setattr(http_api, "_has_permission", lambda *_: False)
    assert upscale(c).status_code == 403
    monkeypatch.setattr(http_api, "_current_web_user", lambda: None)
    assert upscale(c).status_code == 401
    post.assert_not_called()


@pytest.mark.parametrize(
    "url,data",
    [
        ("https://volcvideo.com.bad.test/", None),
        ("http://test.volcvideo.com/a", None),
        (CDN, b"broken"),
        (CDN, png(360, 300)),
        (CDN, png(720, 600)[:-15]),
    ],
)
def test_upscale_bad_result(bridge, monkeypatch, url, data):
    c, post, _ = bridge
    post.side_effect = [reply(SLOT), reply({"image_url": url})]
    get = fake_result(monkeypatch, data)
    r = upscale(c)
    assert r.status_code == 502 and url not in r.text
    assert get.call_count == int(data is not None)
    assert post.call_count == 2
    assert not svc._active


def test_session_is_thread_local():
    from concurrent.futures import ThreadPoolExecutor

    client = svc._session()
    assert client is svc._session()
    assert "Authorization" not in client.headers
    with ThreadPoolExecutor(max_workers=1) as pool:
        assert pool.submit(svc._session).result() is not client


def test_cache_limits_and_expiry(monkeypatch):
    from src.services.business import design_media

    now = 10
    monkeypatch.setattr(design_media, "monotonic", lambda: now)
    cache = design_media.ResultCache(2, 5, ttl=30)
    with cache.lookup("a") as first:
        assert first is None
        with pytest.raises(svc.ai_models.Conflict), cache.lookup("a"):
            pytest.fail("duplicate provider request")
        cache.store("a", b"a")
    cache.store("b", b"b")
    cache.store("c", b"c")
    with cache.lookup("a") as value:
        assert value is None
    cache.store("d", b"12345")
    cache.store("oversize", b"123456")
    for key in ("b", "c", "oversize"):
        with cache.lookup(key) as value:
            assert value is None
    with cache.lookup("d") as value:
        assert value == b"12345"
    now += 30
    with cache.lookup("d") as value:
        assert value is None


def test_ocr_cache_and_gray_fast_input(bridge, monkeypatch):
    c, post, put = bridge
    image = io.BytesIO()
    Image.new("L", (1440, 80)).save(image, "PNG")
    data = image.getvalue()
    post.side_effect = [
        reply(SLOT),
        reply({}),
        reply(SLOT),
        reply({"ocr_result": [block("茶", x=1379)]}),
    ]
    assert submit(c, data).status_code == 502
    opened = Mock(wraps=Image.open)
    monkeypatch.setattr(Image, "open", opened)
    expected = submit(c, data).json
    assert expected["data"]["width"] == 1440
    assert expected["data"]["lines"][0]["box"] == [1379, 13, 1439, 23]
    assert submit(c, data).json == expected
    assert opened.call_count == 2
    assert post.call_count == 4 and put.call_count == 2
    assert put.call_args.kwargs["data"] == data


def test_png_crc_and_animation(bridge):
    c, post, _ = bridge
    data = bytearray(png())
    data[-13] ^= 1  # IDAT CRC, pixels still decodable
    assert submit(c, bytes(data)).status_code == 400
    buf = io.BytesIO()
    Image.new("L", (40, 40)).save(
        buf, "PNG", save_all=True, append_images=[Image.new("L", (40, 40), 255)]
    )
    assert submit(c, buf.getvalue()).status_code == 400
    post.assert_not_called()


def test_upscale_cache_only_verified_results(bridge, monkeypatch):
    c, post, put = bridge
    post.side_effect = [reply(SLOT), reply({"image_url": CDN})] * 3
    fake_result(monkeypatch, b"broken")
    assert upscale(c).status_code == 502
    result = png(720, 600)
    get = fake_result(monkeypatch, result)
    assert upscale(c).data == upscale(c, "2.00").data == result
    assert get.call_count == 1 and post.call_count == 4 and put.call_count == 2
    assert all(
        call.kwargs["headers"] == {"Authorization": "Bearer " + KEY}
        for call in post.call_args_list
    )
    assert put.call_args.kwargs["headers"] == {"Content-Type": "image/png"}
    assert "headers" not in get.call_args.kwargs
    assert KEY not in str(get.call_args) + str(put.call_args)
    fake_result(monkeypatch, png(1080, 900))
    assert upscale(c, "3").status_code == 200 and post.call_count == 6


def negotiated(c, header="direct-url", upscale=True):
    from src.services.business.design_media import monotonic

    headers = {"X-SJ-Upscale": "confirm", "X-SJ-Multiple": "2", "X-SJ-OCR": "confirm"}
    if header:
        headers["X-SJ-Upscale-Response"] = header
    with c.application.test_request_context(
        "/api/studio/design/upscale" if upscale else "/api/studio/design/ocr",
        method="POST",
        data=png(360, 300),
        content_type="image/png",
        headers=headers,
    ):
        return api.studio_tool(upscale, {"id": 3}, monotonic())


def test_direct_url_never_downloaded_cached_or_logged(bridge, monkeypatch, caplog):
    c, post, _ = bridge
    caplog.set_level("INFO")
    result = {
        "image_url": CDN,
        "image_format": "png",
        "image_width": 720,
        "image_height": 600,
    }
    post.side_effect = [reply(SLOT), reply(result)] * 2
    get = fake_result(monkeypatch, png(720, 600))
    response = negotiated(c)
    assert response.status_code == 200 and response.cache_control.no_store
    timing = {
        k: int(v)
        for k, v in (p.split("=") for p in response.headers["X-SJ-Timing"].split(","))
    }
    assert response.json == {
        "mode": "direct-url",
        "resultUrl": CDN,
        "contentType": "image/png",
        "width": 720,
        "height": 600,
        "verified": False,
        "cached": False,
        "timing": timing,
    }
    assert timing["cache_hit"] == timing["download"] == 0
    get.assert_not_called()
    with negotiated(c, header=None) as old:
        old.direct_passthrough = False
        assert old.mimetype == "image/png" and old.get_data() == png(720, 600)
    with negotiated(c) as cached:
        assert (
            cached.mimetype == "image/png"
            and "cache_hit=1" in cached.headers["X-SJ-Timing"]
        )
    assert post.call_count == 4 and get.call_count == 1
    assert (
        "secret" not in caplog.text
        and "signature" not in caplog.text
        and KEY not in caplog.text
    )


@pytest.mark.parametrize(
    "url",
    [
        "http://x.volcvideo.com/r.png",
        "https://x.volcvideo.com:8443/r.png",
        "https://x.volcvideo.com:wrong/r.png",
        "https://bad.example/r.png",
        "https://127.0.0.1/x.png",
        "https://[::1]/x.png",
        "https://169.254.169.254/v",
        "https://10.0.0.1/r.png",
        "https://x.volcvideo.com.evil.test/r.png",
        "https://user@x.volcvideo.com/r.png",
        "https://bad.test\\@x.volcvideo.com/r.png",
        "https://x.volcvideo.com/r.png\n",
        "https://x.volcvideo.com/r.png#tag",
    ],
)
def test_direct_url_rejects_unsafe_authorities(bridge, monkeypatch, url):
    c, post, _ = bridge
    post.side_effect = [reply(SLOT), reply({"image_url": url})]
    get = fake_result(monkeypatch, b"")
    response = negotiated(c)
    assert response.status_code == 502 and url not in response.get_data(as_text=True)
    get.assert_not_called()


@pytest.mark.parametrize(
    "addr", ["10.0.0.1", "127.0.0.1", "169.254.169.254", "fd00::1", "fe80::1", "::1"]
)
def test_mixed_dns_fails_closed(bridge, monkeypatch, addr):
    c, post, _ = bridge
    monkeypatch.setattr(
        scale,
        "getaddrinfo",
        lambda *_a, **_kw: [(0, 0, 0, "", (ip, 443)) for ip in ("8.8.8.8", addr)],
    )
    post.side_effect = [reply(SLOT), reply({"image_url": CDN})]
    get = fake_result(monkeypatch, b"")
    assert negotiated(c).status_code == 502
    get.assert_not_called()


def test_fallback_download_outside_slot_and_user_guard(bridge, monkeypatch):
    c, post, _ = bridge
    post.side_effect = [
        reply(SLOT),
        reply({"image_url": CDN, "download_headers": {"x": "private"}}),
    ]
    get = fake_result(monkeypatch, png(720, 600))

    def released(*args, **kwargs):
        assert not svc._active
        assert scale._slots.acquire(blocking=False)
        scale._slots.release()
        assert "headers" not in kwargs
        return get.return_value

    get.side_effect = released
    with negotiated(c) as response:
        assert response.status_code == 200 and response.mimetype == "image/png"
    get.assert_called_once()


def test_bounded_wait_and_no_provider_call_when_full(bridge, monkeypatch):
    from threading import BoundedSemaphore, Event, Thread

    c, post, _ = bridge
    post.side_effect = [reply(SLOT), reply({"image_url": CDN})]
    busy = BoundedSemaphore(1)
    monkeypatch.setattr(scale, "_admission", busy)
    with busy:
        assert negotiated(c).status_code == 429
    post.assert_not_called()
    slots, waiting = BoundedSemaphore(1), Event()
    slots.acquire()
    original = slots.acquire

    def acquire(*, timeout):
        assert 0 < timeout == scale.QUEUE_SECONDS <= 3
        waiting.set()
        return original(timeout=timeout)

    def free_slot():
        if waiting.wait(timeout=3):
            slots.release()

    monkeypatch.setattr(slots, "acquire", acquire)
    monkeypatch.setattr(scale, "_slots", slots)
    thread = Thread(target=free_slot)
    thread.start()
    try:
        assert negotiated(c).status_code == 200
    finally:
        thread.join()
    assert waiting.is_set() and original(blocking=False)


@pytest.mark.parametrize("upscale_tool", [True, False])
def test_split_media_timings(bridge, monkeypatch, upscale_tool):
    from src.services.business import design_media

    c, post, _ = bridge
    now = [0]
    monkeypatch.setattr(design_media, "monotonic", lambda: now[0])

    def send(url, **kwargs):
        if url == svc.UPLOAD:
            now[0] += 0.125
            return reply(SLOT)
        return reply({"image_url": CDN, "ocr_result": []})

    def put(*args, **kwargs):
        now[0] += 0.25
        return Mock(status_code=200)

    post.side_effect = send
    monkeypatch.setattr(svc.requests, "put", put)
    response = negotiated(c, upscale=upscale_tool)
    assert response.status_code == 200
    fields = dict(kv.split("=") for kv in response.headers["X-SJ-Timing"].split(","))
    assert (
        fields["req_url"] == "125"
        and fields["put"] == "250"
        and fields["upload"] == "375"
    )
    assert {
        "read_body",
        "validate",
        "decode",
        "queue",
        "infer",
        "download",
    } <= fields.keys()


def test_web_ignores_studio_negotiation(bridge, monkeypatch):
    c, post, _ = bridge
    post.side_effect = [reply(SLOT), reply({"image_url": CDN})]
    result = png(720, 600)
    fake_result(monkeypatch, result)
    response = c.post(
        UPSCALE,
        data=png(360, 300),
        content_type="image/png",
        headers={
            "X-SJ-Upscale": "confirm",
            "X-SJ-Multiple": "2",
            "X-SJ-Upscale-Response": "direct-url",
        },
    )
    assert response.mimetype == "image/png" and response.data == result
