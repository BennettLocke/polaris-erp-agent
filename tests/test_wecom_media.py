"""WeCom native image frames, ACK ordering and redaction."""

import asyncio
import base64
import hashlib
import json
from unittest.mock import AsyncMock, Mock

import pytest

from src.channels.wecom import ws_client


@pytest.mark.parametrize(
    "fields",
    [
        {},
        {"content": ""},
        {"content": " \n\t"},
        {"content": None},
        {"content": "text", "msg_item": [{"image": {"base64": "secret"}}]},
    ],
)
def test_invalid_final_stream_never_sent(fields):
    client = ws_client.Client("bot", "fixture")
    client.ready = True
    client.ws = Mock(send=AsyncMock(side_effect=AssertionError))
    body = {"msgtype": "stream", "stream": {"id": "s", "finish": True, **fields}}
    with pytest.raises(ValueError):
        asyncio.run(client.command("aibot_respond_msg", body, "req"))
    client.ws.send.assert_not_awaited()
    assert not client.pending


def test_upload_serial_ack_and_native_images(monkeypatch):
    log = Mock()
    monkeypatch.setattr(ws_client, "log", log)
    data = b"x" * (512 * 1024) + b"tail"

    async def run():
        client = ws_client.Client("robot", "secret")
        client.ready = True
        inbound, outbound = asyncio.Queue(), asyncio.Queue()

        class Socket:
            async def send(self, raw):
                outbound.put_nowait(json.loads(raw))

            async def __aiter__(self):
                while True:
                    yield json.dumps(await inbound.get())

        client.ws = Socket()

        async def callback(frame):
            media_id = await client.upload_media(
                data, type="image", filename="card.jpg"
            )
            await client.reply_media(frame["headers"]["req_id"], media_id)
            await client.send_media("boss", media_id)

        inbound.put_nowait(
            {
                "cmd": "aibot_msg_callback",
                "headers": {"req_id": "12345678-private"},
                "body": {
                    "chattype": "single",
                    "msgtype": "image",
                    "image": {"url": "https://private", "aeskey": "secret"},
                },
            }
        )
        receiver = asyncio.create_task(client.receive(callback))
        ids = set()

        async def step(cmd, body, ack_body=None):
            frame = await asyncio.wait_for(outbound.get(), 1)
            req_id = frame["headers"]["req_id"]
            assert frame == {"cmd": cmd, "headers": {"req_id": req_id}, "body": body}
            assert req_id and req_id not in ids
            assert (req_id == "12345678-private") == (cmd == "aibot_respond_msg")
            ids.add(req_id)
            await asyncio.sleep(0)
            assert set(client.pending) == {req_id} and outbound.empty()
            inbound.put_nowait(
                {"headers": frame["headers"], "errcode": 0, "body": ack_body}
            )

        try:
            await step(
                "aibot_upload_media_init",
                {
                    "type": "image",
                    "filename": "card.jpg",
                    "total_size": len(data),
                    "total_chunks": 2,
                    "md5": hashlib.md5(data, usedforsecurity=False).hexdigest(),
                },
                {"upload_id": "private-upload"},
            )
            for index, chunk in enumerate((data[:-4], data[-4:])):
                await step(
                    "aibot_upload_media_chunk",
                    {
                        "upload_id": "private-upload",
                        "chunk_index": index,
                        "base64_data": base64.b64encode(chunk).decode(),
                    },
                )
            await step(
                "aibot_upload_media_finish",
                {"upload_id": "private-upload"},
                {"type": "image", "media_id": "private-media", "created_at": "now"},
            )
            image = {"msgtype": "image", "image": {"media_id": "private-media"}}
            await step("aibot_respond_msg", image)
            await step("aibot_send_msg", {"chatid": "boss", **image})
            await asyncio.gather(*client.tasks)
            assert not client.pending
        finally:
            receiver.cancel()
            await asyncio.gather(receiver, return_exceptions=True)

    asyncio.run(run())
    messages = str(log.mock_calls)
    for field in (
        "chattype=single",
        "msgtype=image",
        "req_id=12345678",
        "queued=True",
        "upload_media",
        "chunks=2",
        "bytes=524292",
        "elapsed_ms=",
        "errcode=0",
        "reply_media",
        "send_media",
    ):
        assert field in messages
    for secret in ("private", "secret", "boss", "eHh4eHh4"):
        assert secret not in messages


@pytest.mark.parametrize("reason", ["missing_req_id", "not_ready", "queue_full"])
def test_callback_drop_summary(monkeypatch, reason):
    log = Mock()
    monkeypatch.setattr(ws_client, "log", log)
    client = ws_client.Client("bot", "fixture")
    client.ready = reason != "not_ready"
    if reason == "queue_full":
        client.tasks.update(range(64))

    async def frames():
        yield json.dumps(
            {
                "cmd": "aibot_msg_callback",
                "headers": {
                    "req_id": "" if reason == "missing_req_id" else "abcdefgh-hidden"
                },
                "body": {
                    "chattype": "single",
                    "msgtype": "text",
                    "text": {"content": "hidden"},
                },
            }
        )

    client.ws = frames()
    with pytest.raises(ConnectionError):
        asyncio.run(client.receive(None))
    (call,) = log.mock_calls
    assert "queued=False" in str(call) and f"reason={reason}" in str(call)
    assert "hidden" not in str(call)
