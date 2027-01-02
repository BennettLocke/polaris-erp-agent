import asyncio
import base64
import hashlib
import io
import json
import re
import sqlite3
import ssl
from contextlib import contextmanager
from itertools import count
from unittest.mock import MagicMock, Mock

import pytest
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from PIL import Image, ImageDraw

from src.channels.wecom import bot, media, pouch_images, pouch_store, ws_client
from src.core import agent_console
from src.core import pouch_vision_client as vision
from src.core.tools.wecom_tools import verified_actor

KEY = bytes(range(32))
IMAGE = {
    "url": "https://work.weixin.qq.com/file?signature=secret-media",
    "aeskey": base64.b64encode(KEY).decode(),
}
HIT = {
    "spu_id": 51,
    "title": "岩茶",
    "sku_no": "P1",
    "score_pct": 92,
    "image_url": "https://img/51",
    "is_listed": 1,
    "retail_price": "18.00",
    "matched_colors": [{"color": "金"}],
}


@pytest.mark.parametrize(
    ("payload", "block", "valid"),
    [
        (b"\xff\xd8\xffjpeg", 32, True),
        (b"\x89PNG\r\n\x1a\npng", 16, True),
        (b"RIFF1234WEBPabcd", 32, True),
        (b"html", 16, False),
        (b"\xff\xd8\xffbad", 0, False),
    ],
)
def test_sdk_decrypt(monkeypatch, payload, block, valid):
    n = block - len(payload) % block if block else 10
    padded = payload + (bytes([n]) * n if block else b"A" * 9 + b"\x0a")
    cipher = Cipher(algorithms.AES(KEY), modes.CBC(KEY[:16])).encryptor()
    encrypted = cipher.update(padded) + cipher.finalize()
    monkeypatch.setattr(media, "_download", lambda url: encrypted)
    assert media.read_photo(IMAGE) == (payload if valid else None)
    assert media.read_photo({**IMAGE, "aeskey": IMAGE["aeskey"].rstrip("=")}) == (
        payload if valid else None
    )
    assert not media.read_photo({**IMAGE, "aeskey": "bad"})


@pytest.mark.parametrize(
    "url",
    [
        "http://work.weixin.qq.com",
        "https://127.0.0.1/",
        "https://work.weixin.qq.com.evil.invalid",
        "https://user@work.weixin.qq.com",
    ],
)
def test_reject_url(monkeypatch, url):
    conn = Mock()
    monkeypatch.setattr(media, "_PinnedHTTPS", conn)
    assert media.read_photo({**IMAGE, "url": url}) is None
    conn.assert_not_called()


@pytest.mark.parametrize("ip", ["10.0.0.1", "169.254.169.254", "::1", "127.0.0.1"])
def test_private_dns(monkeypatch, ip):
    monkeypatch.setattr(
        media.socket, "getaddrinfo", lambda *a, **kw: [(0, 0, 0, 0, (ip, 443))]
    )
    connect = Mock()
    monkeypatch.setattr(media.socket, "create_connection", connect)
    assert media.read_photo(IMAGE) is None
    connect.assert_not_called()


def test_redirect_and_size(monkeypatch):
    conn = MagicMock()
    monkeypatch.setattr(media, "_PinnedHTTPS", conn)
    resp = conn.return_value.getresponse.return_value.__enter__.return_value
    resp.status = 302
    resp.headers = {"Location": "https://192.168.1.2/"}
    with pytest.raises(ValueError):
        media._download(IMAGE["url"])
    assert conn.call_count == 1
    resp.status = 200
    resp.headers = {"Content-Length": str(media.LIMIT + 1)}
    with pytest.raises(ValueError):
        media._download(IMAGE["url"])
    resp.read.assert_not_called()
    resp.headers = {}
    resp.read.return_value = b"x" * (media.LIMIT + 1)
    with pytest.raises(ValueError):
        media._download(IMAGE["url"])
    resp.read.assert_called_once_with(media.LIMIT + 1)


class Cursor(sqlite3.Cursor):
    def execute(self, sql, params=()):
        return super().execute(
            sql.replace("%s", "?").replace(" FOR UPDATE", ""), params
        )


@pytest.fixture
def db(monkeypatch):
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.create_function("JSON_UNQUOTE", 1, lambda x: x)
    conn.create_function("NOW", 0, lambda: "now")
    conn.row_factory = lambda c, r: dict(zip((d[0] for d in c.description), r))
    conn.executescript("""
        CREATE TABLE product_spu(id,title,product_type,status,deleted_at);
        INSERT INTO product_spu VALUES (51,'岩茶','bag','active',NULL);
        CREATE TABLE product_sku(id,sku_no,color,status,is_listed,spu_id DEFAULT 51,
          deleted_at,is_sellable DEFAULT 1,updated_at);
        INSERT INTO product_sku(id,sku_no,color,status,is_listed) VALUES
          (1,'P1','金','active',1),(2,'P2','红','active',1),
          (3,'P3','紫','disabled',0),(4,'P4','绿','active',0);
        CREATE TABLE product_model_binding(spu_id,model_asset_id);
        CREATE TABLE product_model_asset(id,materials_json,deleted_at);
        CREATE TABLE wecom_pouch_snapshot(id INTEGER PRIMARY KEY,spu_id,actor_id,sku_states,restored_at,restored_by);
        CREATE TABLE inventory_balance(sku_id,warehouse_id,unit_id,available_qty);
        CREATE TABLE product_unit(id,name);
        CREATE TABLE warehouse(id,name);
        INSERT INTO inventory_balance VALUES(1,1,1,123);
        INSERT INTO warehouse VALUES(1,'总仓');
        INSERT INTO product_unit VALUES(1,'个');
    """)

    @contextmanager
    def transaction():
        with conn:
            yield conn.cursor(Cursor)

    client = Mock(transaction=transaction)
    client.query.side_effect = lambda sql, args: (
        conn.cursor(Cursor).execute(sql, args).fetchall()
    )
    monkeypatch.setattr(pouch_store, "get_native_db_client", lambda: client)
    yield conn
    conn.close()


@pytest.fixture
def send(monkeypatch, tmp_path, db):
    monkeypatch.setenv("WECOM_ALLOWED_USER_IDS", "boss,staff,wm123")
    monkeypatch.setenv("WECOM_PRODUCT_ADMIN_USERIDS", "boss")
    monkeypatch.setattr(agent_console, "audit_db_path", lambda: tmp_path / "audit.db")
    monkeypatch.setattr(bot, "FAST_QUERY_SECONDS", 0)
    monkeypatch.setattr(media, "read_photo", Mock(return_value=b"photo"))
    monkeypatch.setattr(
        vision, "search_pouch_by_image", Mock(return_value={"spu_results": [HIT]})
    )
    monkeypatch.setattr(vision, "notify_pouch_index_changed", Mock())
    buf = io.BytesIO()
    Image.new("RGB", (240, 320), "red").save(buf, "PNG")
    download = media._download
    monkeypatch.setattr(
        media,
        "_download",
        lambda url, **kw: (
            buf.getvalue() if url == HIT["image_url"] else download(url, **kw)
        ),
    )
    client = ws_client.Client("robot", "fixture")
    client.ready = True
    frames = []

    async def transmit(raw):
        frame = json.loads(raw)
        frames.append(frame)
        req = frame["headers"]["req_id"]
        response = {
            "aibot_upload_media_init": {"upload_id": "private-upload"},
            "aibot_upload_media_finish": {"media_id": "private-media"},
        }.get(frame["cmd"], {})
        ack = dispatch.failures.pop(frame["cmd"], {"errcode": 0, "body": response})
        if isinstance(ack, Exception):
            raise ack
        if ack is not None:
            client.pending[req].set_result(ack)

    client.ws = Mock(send=transmit)
    adapter = bot.Bot(client, Mock())
    adapter.agent.run_channel.return_value = Mock(
        reply="普通问答", tools_called=(), blocked_tools=(), denied=False, reason=""
    )
    ids = count()

    def dispatch(text="", kind="text", user="boss", **extra):
        mid = str(next(ids))
        data = {kind: {"content": text}}
        if kind == "image":
            data = {"image": IMAGE}
        if kind == "mixed":
            data = {
                "mixed": {
                    "msg_item": [
                        {"msgtype": "image", "image": IMAGE},
                        {"msgtype": "text", "text": {"content": text}},
                    ]
                }
            }
        body = {
            "msgid": mid,
            "msgtype": kind,
            "chattype": "single",
            "from": {"userid": user},
            "aibotid": "robot",
            **data,
            **extra,
        }
        frame = {"cmd": "aibot_msg_callback", "headers": {"req_id": mid}, "body": body}
        frames.clear()
        dispatch.req = mid
        asyncio.run(adapter.on_frame(frame))
        assert not client.pending
        if frames:
            last = frames[-1]["body"]
            return last.get(last.get("msgtype"), {}).get("content", "")

    dispatch.frames = frames
    dispatch.failures = {}
    dispatch.adapter = adapter
    return dispatch


def token(reply):
    return re.search(r"确认下架 51 [0-9]{6}", reply)[0]


def test_roundtrip(send, db):
    result = send(kind="image")
    assert result == ""
    _card(send)
    vision.search_pouch_by_image.assert_called_once_with(
        b"photo", top_k=5, include_unlisted=False
    )
    assert "123个" in send("查一下这款泡袋还有多少库存", "voice")
    prompt = send("把这个泡袋下架了", "voice")
    assert prompt == token(prompt)
    _card(send)
    confirm = token(prompt)
    assert "单独发送文字" in send(confirm, "voice")

    def states():
        return db.execute(
            "SELECT status,is_listed FROM product_sku ORDER BY id"
        ).fetchall()

    original = states()
    assert "已下架" in send(confirm)
    assert not any(x["is_listed"] for x in states())
    vision.notify_pouch_index_changed.assert_called_once_with(reason="wecom_offshelf")
    row = db.execute("SELECT * FROM wecom_pouch_snapshot").fetchone()
    assert row["actor_id"] == "boss" and len(json.loads(row["sku_states"])) == 4
    assert "无效" in send(confirm)
    assert "已恢复上架" in send("恢复上架 51")
    assert states() == original
    assert "没有可恢复" in send("恢复上架 51")
    audit = str(agent_console.thread_messages("wecom_dm:boss"))
    assert "已下架" in audit and "wecom_pouch" in audit
    assert all(
        secret not in audit for secret in ("secret-media", IMAGE["aeskey"], confirm)
    )


@pytest.mark.parametrize("kind", ["text", "voice", "mixed"])
def test_context_and_expiry(send, kind):
    extra = {} if kind == "mixed" else {"quote": {"msgtype": "image", "image": IMAGE}}
    first = token(send("把这个下架", kind, **extra))
    send(kind="image")
    assert "无效" in send(first)
    second = token(send("把第 1 个下架"))
    send.adapter.photos.cache["boss"].expires = 0
    assert "过期" in send(second)
    assert send("查库存", "voice").endswith("普通问答")
    vision.notify_pouch_index_changed.assert_not_called()


def test_permissions(send, monkeypatch, drawn):
    for fields in (
        {"user": "guest"},
        {"is_external": True},
        {"user": "wm123"},
        {"chattype": "group", "chatid": "g"},
    ):
        assert send(kind="image", **fields) is None
    media.read_photo.assert_not_called()
    assert send(kind="image", user="staff") == ""
    assert "下架」" not in str(drawn) and "查第1个库存" in str(drawn)
    assert "管理员" in send("把这个下架", user="staff")
    assert "管理员" in send("恢复上架 51", user="staff")
    confirm = token(send("下架", "mixed"))
    monkeypatch.delenv("WECOM_PRODUCT_ADMIN_USERIDS")
    assert "管理员" in send(confirm)
    monkeypatch.setenv("WECOM_PRODUCT_ADMIN_USERIDS", "boss")
    msg = send.adapter.extract_message(
        {
            "body": {
                "from": {"userid": "boss"},
                "chattype": "single",
                "aibotid": "robot",
                "msgtype": "text",
                "text": {"content": "恢复上架 51"},
            }
        }
    )
    for policy in ("web_admin", "mcp", None):
        with (
            verified_actor(policy, msg.session_id, "boss"),
            pytest.raises(pouch_store.Refused),
        ):
            pouch_store.change(send.adapter, msg, 51)


@pytest.mark.parametrize(
    ("sql", "reason"),
    [
        ("UPDATE product_spu SET product_type='gift_box'", "礼盒"),
        ("UPDATE product_spu SET title='纯色泡袋'", "空白"),
        ("UPDATE product_spu SET deleted_at=1", "删除"),
        ("UPDATE product_spu SET status='disabled'", "停用"),
        ("UPDATE product_sku SET is_listed=0", "没有在架"),
        ("UPDATE product_sku SET is_listed=1 WHERE id=4", "已变化"),
        (
            """INSERT INTO product_model_binding VALUES (51,1);
        INSERT INTO product_model_asset VALUES(1,'{"model_family":"pouch"}',NULL);""",
            "空白",
        ),
    ],
)
def test_recheck(send, db, sql, reason):
    confirm = token(send("下架", "mixed"))
    db.executescript(sql)
    assert reason in send(confirm)
    assert db.execute("SELECT * FROM wecom_pouch_snapshot").fetchone() is None
    vision.notify_pouch_index_changed.assert_not_called()


def test_ambiguous(send):
    for scores in [(63, 40), (92, 90)]:
        vision.search_pouch_by_image.return_value["spu_results"] = [
            dict(HIT, score_pct=score, spu_id=51 + i) for i, score in enumerate(scores)
        ]
        reply = send("把这个下架", "mixed")
        assert reply == ""
        _card(send)
        assert token(send("第一款"))
        _card(send)


def test_restore_conflict(send, db):
    assert "已下架" in send(token(send("下架", "mixed")))
    db.execute("UPDATE product_sku SET status='disabled' WHERE id=1")
    db.commit()
    assert "人工核对" in send("恢复上架 51")
    assert not db.execute("SELECT * FROM product_sku WHERE is_listed=1").fetchall()


def test_failure_rollback(send, db):
    db.executescript("""CREATE TRIGGER fail BEFORE UPDATE ON product_sku
                        BEGIN SELECT RAISE(ABORT,'conflict'); END;""")
    confirm = token(send("下架", "mixed"))
    assert "暂时不可用" in send(confirm)
    assert not db.execute("SELECT * FROM wecom_pouch_snapshot").fetchall()
    assert "无效" in send(confirm)
    vision.notify_pouch_index_changed.assert_not_called()


def test_media_failure_hidden(monkeypatch, caplog):
    monkeypatch.setattr(media, "_download", Mock(side_effect=OSError(str(IMAGE))))
    assert media.read_photo(IMAGE) is None
    assert "secret-media" not in caplog.text and IMAGE["aeskey"] not in caplog.text


def test_failed_replacement(send):
    confirm = token(send("下架", "mixed"))
    media.read_photo.return_value = None
    assert "图片无效" in send(kind="image")
    assert "无效" in send(confirm)
    assert "普通问答" in send("查库存")


def test_other_admin_wrong_target_and_cancel(send, monkeypatch):
    monkeypatch.setenv("WECOM_PRODUCT_ADMIN_USERIDS", "boss,staff")
    confirm = token(send("下架", "mixed"))
    assert "无效" in send(confirm, user="staff")
    assert "未下架" in send("好", "voice")
    assert "无效" in send(confirm.replace(" 51 ", " 52 "))
    assert "无效" in send(confirm)
    assert "列表内" in send("下架 SPU 99")
    confirm = token(send("下架 SPU 51"))
    assert "已取消" in send("取消")
    assert "无效" in send(confirm)
    vision.notify_pouch_index_changed.assert_not_called()


def test_mixed_inventory_and_no_multi_photo(send):
    assert "总仓 123个" in send("查库存", "mixed")
    msg = {"msgtype": "image", "image": IMAGE}
    assert "只发一张" in send(kind="mixed", mixed={"msg_item": [msg, msg]})
    media.read_photo.assert_called_once()


COS = "ww-aibot-img-1258476243.cos.ap-guangzhou.myqcloud.com"
JPEG = b"\xff\xd8\xffphoto"


@pytest.mark.parametrize(
    "host",
    [
        COS,
        "QYAPI.Weixin.QQ.com.",
        "weixin.qq.com",
        "qpic.cn",
        "mmbiz.qpic.cn",
        "wwcdn.weixin.qq.com",
    ],
)
@pytest.mark.parametrize(
    "headers", [{}, {"Transfer-Encoding": "chunked"}, {"Content-Length": "unknown"}]
)
def test_plain_photo(monkeypatch, host, headers):
    conn = MagicMock()
    monkeypatch.setattr(media, "_PinnedHTTPS", conn)
    resp = conn.return_value.getresponse.return_value.__enter__.return_value
    resp.status, resp.headers = 200, headers
    resp.read.return_value = JPEG
    image = {"url": f"https://{host}:443/photo?token=secret"}
    assert media.read_photo(image) == JPEG
    conn.assert_called_once_with(host.lower().rstrip("."), timeout=5)
    resp.read.assert_called_once_with(media.LIMIT + 1)
    monkeypatch.setattr(media, "LIMIT", len(JPEG) - 1)
    assert media.read_photo(image) is None


@pytest.mark.parametrize(
    "host",
    [
        "evil-myqcloud.com",
        COS + ".evil.com",
        "x.cos.ap-guangzhou.myqcloud.com",
        "evilqpic.cn",
        COS + ":8443",
        "qpic.cn:8443",
        "qpic.cn:bad",
        "qq.com",
        "evil.weixin.qq.com.evil.org",
        "127.0.0.1",
    ],
)
def test_block_direct_and_redirect(monkeypatch, host):
    conn = MagicMock()
    monkeypatch.setattr(media, "_PinnedHTTPS", conn)
    url = f"https://{host}/"
    assert media.read_photo({"url": url}) is None
    conn.assert_not_called()
    resp = conn.return_value.getresponse.return_value.__enter__.return_value
    resp.status, resp.headers = 302, {"Location": url}
    assert media.read_photo(IMAGE) is None
    assert conn.call_count == 1


def test_extra_exact_host(monkeypatch):
    monkeypatch.setenv("WECOM_MEDIA_EXTRA_HOSTS", "cdn.example.org, Media.Example.org.")
    monkeypatch.setattr(media, "_download", lambda url: JPEG)
    assert media.read_photo({"url": "https://media.example.org/a"}) == JPEG
    assert media.read_photo({"url": "https://sub.media.example.org/a"}) is None
    assert media.read_photo({"url": "http://media.example.org/a"}) is None


def _dns(*ips):
    return [(0, 0, 0, 0, (ip, 443)) for ip in ips]


def test_socket_ownership_and_fallback(monkeypatch):
    # Use a real socket pair and a pass-through TLS wrapper to detect premature close.
    left, right = media.socket.socketpair()
    conn = media._PinnedHTTPS("qpic.cn")
    create = Mock(side_effect=[OSError(), left])
    monkeypatch.setattr(
        media.socket,
        "getaddrinfo",
        Mock(return_value=_dns("2606:4700:4700::1111", "1.1.1.1", "8.8.8.8")),
    )
    monkeypatch.setattr(media.socket, "create_connection", create)
    conn._context = Mock()
    conn._context.wrap_socket.return_value = left
    with left, right:
        conn.connect()
        assert [c.args[0] for c in create.call_args_list] == [
            ("1.1.1.1", 443),
            ("8.8.8.8", 443),
        ]
        conn._context.wrap_socket.assert_called_once_with(
            left, server_hostname="qpic.cn"
        )
        assert conn.sock.gettimeout() == 15
        conn.sock.sendall(b"x")
        assert right.recv(1) == b"x"
        conn.close()
        assert left.fileno() == -1


def test_tls_failure_then_ipv6_failure(monkeypatch):
    conn = media._PinnedHTTPS("qpic.cn")
    raw = Mock()
    monkeypatch.setattr(
        media.socket,
        "getaddrinfo",
        Mock(return_value=_dns("2606:4700:4700::1111", "1.1.1.1")),
    )
    create = Mock(side_effect=[raw, OSError("last")])
    monkeypatch.setattr(media.socket, "create_connection", create)
    conn._context = Mock()
    conn._context.wrap_socket.side_effect = OSError("TLS")
    with pytest.raises(OSError, match="last"):
        conn.connect()
    raw.close.assert_called_once()
    assert create.call_args.args[0] == ("2606:4700:4700::1111", 443)


def test_redirect_mixed_dns(monkeypatch, caplog):
    response = MagicMock()
    response.__enter__.return_value = response
    response.status = 302
    response.headers = {"Location": f"https://{COS}/secret"}
    monkeypatch.setattr(
        media._PinnedHTTPS, "request", lambda self, *args: self.connect()
    )
    monkeypatch.setattr(media._PinnedHTTPS, "getresponse", lambda self: response)
    monkeypatch.setattr(
        media.socket,
        "getaddrinfo",
        Mock(side_effect=[_dns("1.1.1.1"), _dns("8.8.8.8", "10.0.0.1")]),
    )
    create = Mock()
    monkeypatch.setattr(media.socket, "create_connection", create)
    monkeypatch.setattr(media.http.client.ssl.SSLContext, "wrap_socket", Mock())
    assert media.read_photo(IMAGE) is None
    create.assert_called_once()
    assert f"reason=non_global_ip host={COS}" in caplog.text


@pytest.mark.parametrize(
    ("fields", "payload", "reason"),
    [
        ({}, b"GIF89a", "bad_magic"),
        ({"aeskey": ""}, JPEG, "bad_aeskey"),
        ({"aeskey": IMAGE["aeskey"]}, JPEG, "decrypt_error"),
        ({"aeskey": IMAGE["aeskey"]}, JPEG.ljust(32, b"x"), "bad_padding"),
        ({}, OSError(str(IMAGE)), "connect_error"),
    ],
)
def test_safe_rejection(monkeypatch, caplog, fields, payload, reason):
    monkeypatch.setattr(media, "_download", Mock(side_effect=[payload]))
    url = f"https://{COS}/private?q-sign-algorithm=sha1&token=secret"
    assert media.read_photo({"url": url, **fields}) is None
    status = "-" if reason in ("bad_aeskey", "connect_error") else 200
    assert caplog.messages == [
        f"WeCom photo rejected: reason={reason} host={COS} status={status}"
    ]
    for secret in (
        "private",
        "q-sign-algorithm",
        "token=secret",
        IMAGE["aeskey"],
        "secret-media",
    ):
        assert secret not in caplog.text


@pytest.mark.parametrize(
    ("host", "ip"),
    [
        (COS, "169.254.0.23"),
        (COS, "169.254.169.254"),
        (COS, "169.254.170.2"),
        (COS, "169.254.1.1"),
        (COS, "10.0.0.1"),
        (COS, "127.0.0.1"),
        (COS, "172.16.0.1"),
        (COS, "192.168.0.1"),
        (COS, "::ffff:169.254.0.47"),
        ("work.weixin.qq.com", "169.254.0.47"),
        ("extra.example.com", "169.254.0.47"),
    ],
)
def test_block_private_media_addresses(monkeypatch, host, ip):
    monkeypatch.setenv("WECOM_MEDIA_EXTRA_HOSTS", "extra.example.com")
    monkeypatch.setattr(media.socket, "getaddrinfo", Mock(return_value=_dns(ip)))
    create = Mock()
    monkeypatch.setattr(media.socket, "create_connection", create)
    with pytest.raises(media._Rejected, match="non_global_ip"):
        media._download(f"https://{host}/photo")
    create.assert_not_called()


def test_cos_chunked_encrypted_photo(monkeypatch):
    payload = JPEG.ljust(32, b"x")
    encrypt = Cipher(algorithms.AES(KEY), modes.CBC(KEY[:16])).encryptor()
    encrypted = encrypt.update(payload + bytes([32]) * 32) + encrypt.finalize()
    sock = Mock()
    sock.makefile.return_value = io.BytesIO(
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"
        b"20\r\n" + encrypted[:32] + b"\r\n20\r\n" + encrypted[32:] + b"\r\n0\r\n\r\n"
    )
    create = Mock()
    monkeypatch.setattr(
        media.socket, "getaddrinfo", Mock(return_value=_dns("169.254.0.47"))
    )
    monkeypatch.setattr(media.socket, "create_connection", create)

    def wrap_socket(context, raw, *, server_hostname):
        assert context.check_hostname
        assert context.verify_mode == ssl.CERT_REQUIRED
        assert server_hostname == COS
        assert raw is create.return_value
        return sock

    monkeypatch.setattr(ssl.SSLContext, "wrap_socket", wrap_socket)
    url = f"https://{COS}/a%20b?q-sign-algorithm=sha1&token=secret#ignored"
    assert media.read_photo({**IMAGE, "url": url}) == payload
    create.assert_called_once_with(("169.254.0.47", 443), timeout=5)
    assert sock.sendall.call_args.args[0].startswith(
        b"GET /a%20b?q-sign-algorithm=sha1&token=secret HTTP/1.1\r\n"
    )
    sock.close.assert_called_once()


@pytest.mark.parametrize(
    ("status", "reason"), [(403, "http_status"), (302, "too_many_redirects")]
)
def test_rejected_http_status(monkeypatch, caplog, status, reason):
    conn = MagicMock()
    monkeypatch.setattr(media, "_PinnedHTTPS", conn)
    resp = conn.return_value.getresponse.return_value.__enter__.return_value
    resp.status, resp.headers = status, {"Location": IMAGE["url"]}
    assert media.read_photo(IMAGE) is None
    assert caplog.messages == [
        f"WeCom photo rejected: reason={reason} host=work.weixin.qq.com status={status}"
    ]


def _streams(send):
    return [
        f["body"]["stream"] for f in send.frames if f["body"].get("msgtype") == "stream"
    ]


def _card(send):
    init, chunk, finish, card, *rest = send.frames
    assert [init["cmd"], chunk["cmd"], finish["cmd"]] == [
        "aibot_upload_media_init",
        "aibot_upload_media_chunk",
        "aibot_upload_media_finish",
    ]
    assert init["body"]["type"] == "image" and init["body"]["filename"].endswith(".jpg")
    assert chunk["body"]["chunk_index"] == 0
    assert finish["body"] == {"upload_id": "private-upload"}
    image_body = {"msgtype": "image", "image": {"media_id": "private-media"}}
    if rest:
        (instruction,) = rest
        assert card["cmd"] == "aibot_send_msg" and card["body"] == {
            "chatid": "boss",
            **image_body,
        }
        assert card["headers"]["req_id"] != send.req
        assert (
            instruction["cmd"] == "aibot_respond_msg"
            and instruction["headers"]["req_id"] == send.req
        )
        (stream,) = _streams(send)
        assert stream["finish"] and stream["content"] == token(stream["content"])
        assert "msg_item" not in stream
    else:
        assert card == {
            "cmd": "aibot_respond_msg",
            "headers": {"req_id": send.req},
            "body": image_body,
        }
    jpeg = base64.b64decode(chunk["body"]["base64_data"], validate=True)
    assert init["body"]["md5"] == hashlib.md5(jpeg, usedforsecurity=False).hexdigest()
    assert len(jpeg) < 400_000
    image = Image.open(io.BytesIO(jpeg))
    image.load()
    assert image.format == "JPEG" and image.mode == "RGB" and 900 <= image.width <= 1080
    return image


@pytest.fixture
def drawn(monkeypatch):
    texts = []
    original = ImageDraw.ImageDraw.text

    def record(self, xy, text, *args, **kwargs):
        texts.append(text)
        return original(self, xy, text, *args, **kwargs)

    monkeypatch.setattr(ImageDraw.ImageDraw, "text", record)
    return texts


@pytest.mark.parametrize("count", [1, 2, 3])
def test_comparison_card(send, monkeypatch, drawn, count):
    import threading

    barrier = threading.Barrier(count)
    colors = ["red", "green", "blue"]

    def download(url, *, product):
        assert product
        barrier.wait(timeout=3)
        buf = io.BytesIO()
        Image.new("RGB", (900, 1000), colors[int(url[-1])]).save(buf, "PNG")
        return buf.getvalue()

    monkeypatch.setattr(media, "_download", download)
    hits = [
        dict(
            HIT,
            title=f"岩茶{i}大红袍高山春茶典藏系列泡袋",
            spu_id=51 + i,
            image_url=f"https://img.513sjbz.com/{i}",
            cost_price="SECRET",
            factory="HIDDEN",
        )
        for i in range(count)
    ]
    vision.search_pouch_by_image.return_value["spu_results"] = hits
    assert send(kind="image") == ""
    assert not _streams(send)
    image = _card(send)
    assert [line for line in drawn if line.isdigit()] == list("123"[:count])
    assert drawn.count("¥18.00") == count
    assert "SECRET" not in str(drawn) and "HIDDEN" not in str(drawn)
    for i, hit in enumerate(hits):
        assert hit["title"] in "".join(drawn)
        assert f"SPU {51 + i}    SKU P1" in drawn
        pixel = image.getpixel((268, 364 + i * 504))
        assert pixel.index(max(pixel)) == i
    assert "色号  金" in drawn and "匹配度 92%   ·   在架" in drawn


def test_confirm_card_and_missing_photo(send, monkeypatch, drawn):
    buf = io.BytesIO()
    Image.new("RGB", (200, 300), "red").save(buf, "PNG")
    monkeypatch.setattr(
        media,
        "_download",
        lambda url, **kw: buf.getvalue() if url.endswith("51") else b"bad",
    )
    vision.search_pouch_by_image.return_value["spu_results"] = [
        dict(HIT, cost_price="PRIVATE", manufacturer="HIDDEN"),
        dict(HIT, spu_id=52, image_url="https://img/52", retail_price=None),
    ]
    reply = send(kind="image")
    assert "未设售价" in reply and "¥18.00" in reply and "https://img/52" in reply
    assert len(send.frames) == 1 and _streams(send)[0]["finish"]
    drawn.clear()
    prompt = send("把第1个下架", "voice")
    assert prompt == token(prompt)
    _card(send)
    assert {"岩茶", "SPU 51", "¥18.00", "将下架 2 个在架 SKU", "色号  金、红"} <= set(
        drawn
    )
    assert (
        "1" not in drawn and "PRIVATE" not in str(drawn) and "HIDDEN" not in str(drawn)
    )
    assert "单独发送文字" in send(prompt, "voice")
    assert all("msg_item" not in frame for frame in _streams(send))


@pytest.mark.parametrize(
    "kind,extra",
    [
        ("image", {}),
        ("mixed", {}),
        ("text", {"quote": {"msgtype": "image", "image": IMAGE}}),
    ],
)
def test_photo_variants_without_placeholder(send, kind, extra):
    assert send(kind=kind, **extra) == ""
    _card(send)


@pytest.mark.parametrize("kind", ["text", "voice"])
def test_confirmation_without_placeholder(send, kind):
    send(kind="image")
    reply = send("把第一个下架", kind)
    assert reply == token(reply)
    _card(send)


@pytest.mark.parametrize(
    "stage,failure",
    [
        ("init", {"errcode": 0}),
        ("init", {"errcode": 40001}),
        ("chunk", {"errcode": 846616, "errmsg": "PRIVATE"}),
        ("chunk", None),
        ("finish", {"errcode": 0, "body": {"media_id": " "}}),
        ("image", {"errcode": 40001}),
        ("image", OSError("PRIVATE")),
        ("image", None),
    ],
)
@pytest.mark.parametrize("confirm", [False, True])
def test_card_retry_text(send, stage, failure, confirm, monkeypatch):
    monkeypatch.setattr(ws_client, "ACK_TIMEOUT_SECONDS", 0.02)
    log = Mock()
    monkeypatch.setattr(ws_client, "log", log)
    send.adapter.logger = log
    cmd = "aibot_send_msg" if confirm else "aibot_respond_msg"
    if stage != "image":
        cmd = "aibot_upload_media_" + stage
    send.failures[cmd] = failure
    reply = send("下架", "mixed") if confirm else send(kind="image")
    (retry,) = _streams(send)
    assert retry["finish"] and "msg_item" not in retry
    assert send.frames[-1]["headers"]["req_id"] == send.req
    assert all(x in reply for x in (HIT["image_url"], "¥18.00", "岩茶", "51", "金"))
    if confirm:
        assert token(reply) == reply.splitlines()[-1]
    messages = str(log.mock_calls)
    assert log.warning.called and "image_fallback" in messages
    assert "PRIVATE" not in messages and HIT["image_url"] not in messages
    if stage == "chunk":
        assert (
            "step=chunk_0" in messages and "aibot_upload_media_finish" not in messages
        )


def test_failed_image_and_passive_text_retain_link_and_instruction(send):
    send.failures.update(
        {
            "aibot_send_msg": {"errcode": 40001},
            "aibot_respond_msg": {"errcode": 40002},
        }
    )
    reply = send("下架", "mixed")
    assert reply.splitlines()[-1] == token(reply) and HIT["image_url"] in reply
    assert send.frames[-1]["body"] == {
        "chatid": "boss",
        "msgtype": "markdown",
        "markdown": {"content": reply},
    }
    assert reply == _streams(send)[0]["content"]


@pytest.mark.parametrize("failure", [None, {"errcode": 40001}])
def test_passive_instruction_failure_uses_active_markdown(send, monkeypatch, failure):
    monkeypatch.setattr(ws_client, "ACK_TIMEOUT_SECONDS", 0.02)
    send.failures["aibot_respond_msg"] = failure
    reply = send("下架", "mixed")
    assert reply == token(reply) == _streams(send)[0]["content"]
    assert send.frames[-1]["cmd"] == "aibot_send_msg"
    assert send.frames[-1]["body"] == {
        "chatid": "boss",
        "msgtype": "markdown",
        "markdown": {"content": reply},
    }


@pytest.mark.parametrize(
    "url",
    [
        "https://untrusted.invalid/a",
        "http://img.513sjbz.com/a",
        "https://img.513sjbz.com/a",
        "https://127.0.0.1/a",
        f"https://{COS}/a",
    ],
)
def test_card_ssrf_text_fallback(send, monkeypatch, url):
    vision.search_pouch_by_image.return_value["spu_results"] = [
        dict(HIT, image_url=url)
    ]
    dns = Mock(return_value=_dns("169.254.0.12" if COS in url else "10.0.0.1"))
    connect = Mock()
    monkeypatch.setattr(media.socket, "getaddrinfo", dns)
    monkeypatch.setattr(media.socket, "create_connection", connect)
    assert "¥18.00" in send(kind="image")
    assert len(send.frames) == 1 and _streams(send)[0]["finish"]
    assert dns.called == (url.startswith("https://img.513sjbz.com") or COS in url)
    connect.assert_not_called()


def test_card_font_failure_text(send, monkeypatch):
    monkeypatch.setattr(pouch_images, "_font", Mock(side_effect=ValueError("no font")))
    assert HIT["image_url"] in send(kind="image")
    assert all("msg_item" not in frame for frame in _streams(send))


def test_confirmation_render_failure_still_has_code(send, monkeypatch, caplog):
    send(kind="image")
    monkeypatch.setattr(pouch_images, "render", Mock(side_effect=ValueError("PRIVATE")))
    reply = send("下架", "voice")
    assert reply.splitlines()[-1] == token(reply) and HIT["image_url"] in reply
    assert len(send.frames) == 1 and _streams(send)[0]["finish"]
    assert "card unavailable" in caplog.text and "PRIVATE" not in caplog.text


def test_uncertain_inventory_stays_text(send):
    vision.search_pouch_by_image.return_value["spu_results"] = [dict(HIT, score_pct=65)]
    send(kind="image")
    assert "明确指定" in send("查库存", "voice")
    assert all("msg_item" not in frame for frame in _streams(send))


def test_product_hosts_do_not_extend_inbound_media(monkeypatch):
    monkeypatch.setenv("SJAGENT_CROP_IMAGE_HOSTS", "images.example.org")
    for host in ("images.example.org", "img.513sjbz.com"):
        url = f"https://{host}/a"
        assert media._target(url, product=True) == (host, "/a")
        with pytest.raises(ValueError):
            media._target(url)


def test_whitespace_before_answer_cannot_leave_placeholder_open(send):
    send.adapter.agent.run_channel.return_value.reply = (
        " " * bot.MAX_STREAM_CHARS + "查到了"
    )
    assert send("查报价") == "查到了"
    first, last = _streams(send)
    assert not first["finish"] and last["finish"] and first["id"] == last["id"]


@pytest.mark.parametrize("atom", ["15cm泡袋", "15cm", "55mm", "5.5CM泡袋", "SJ00098"])
def test_card_keeps_size_and_code_together(monkeypatch, atom):
    face = Mock()
    face.getlength.side_effect = lambda text: 50 * len(text)
    monkeypatch.setattr(pouch_images, "_font", lambda size: face)
    title = "甲" * 7 + atom
    lines = list(pouch_images._lines({**HIT, "title": title}, None))
    assert [line[0] for line in lines[:2]] == ["甲" * 7, atom]
    long = "SJ" + "1" * 15
    lines = list(pouch_images._lines({**HIT, "title": long}, None))
    assert [line[0] for line in lines[:2]] == [long[:10], long[10:]]
