"""Authenticated connection with one receiver and correlated command ACKs."""

import asyncio
import base64
import hashlib
import json
import re
import time
import uuid

import websockets

from src.utils import get_logger

log = get_logger("sjagent.wecom")
URL = "wss://openws.work.weixin.qq.com"
ACK_TIMEOUT_SECONDS = 10
CHUNK_SIZE = 512 * 1024


def _response_id(ack, field):
    value = (ack.get("body") or {}).get(field)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Missing {field}")
    return value


def _callback_summary(body, key, reason):
    chat = body.get("chattype")
    kind = body.get("msgtype")
    if chat not in ("single", "group"):
        chat = "unknown"
    if kind not in ("text", "voice", "image", "mixed", "file", "video"):
        kind = "unknown"
    prefix = key[:8] if isinstance(key, str) else ""
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", prefix):
        prefix = "-"
    log.info(
        f"WeCom aibot_msg_callback chattype={chat} msgtype={kind} req_id={prefix} "
        f"queued={not reason} reason={reason or '-'}"
    )


class WeComRejected(ConnectionError):
    def __init__(self, errcode):
        super().__init__("WeCom command rejected")
        self.errcode = errcode


class Client:
    def __init__(self, bot_id, secret, *, on_status=None):
        self.bot_id = bot_id
        self.secret = secret
        self.on_status = on_status
        self.pending = {}
        self.ready = False
        self.tasks = set()

    async def _publish_status(self, *, ws_connected: bool, status: str):
        callback = self.on_status
        if not callable(callback):
            return
        try:
            if asyncio.iscoroutinefunction(callback):
                await callback(ws_connected=ws_connected, status=status)
            else:
                result = await asyncio.to_thread(
                    callback, ws_connected=ws_connected, status=status
                )
                if asyncio.iscoroutine(result):
                    await result
        except Exception as exc:  # noqa: BLE001 - status heartbeat must never break WS loop
            log.warning(f"WeCom status callback failed ({type(exc).__name__})")

    async def command(self, cmd, body=None, req_id=None):
        summary = f"WeCom {cmd}"
        if body and ("stream" in body or body.get("msgtype") == "stream"):
            stream = body.get("stream") or {}
            content = stream.get("content", "")
            if stream.get("finish") and (
                not isinstance(content, str) or not content.strip()
            ):
                raise ValueError("Final stream requires nonblank content")
            if "msg_item" in stream:
                raise ValueError("Use native media on WebSocket")
            summary += (
                f" stream={stream.get('id')} finish={stream.get('finish')} "
                f"chars={len(content)}"
            )
        elif (body or {}).get("msgtype") == "image":
            summary += " reply_media" if cmd == "aibot_respond_msg" else " send_media"
        if not self.ready and cmd != "aibot_subscribe":
            log.warning(f"{summary} errcode=missing error=disconnected")
            raise ConnectionError
        req_id = req_id or f"{cmd}_{int(time.time() * 1000)}_{uuid.uuid4().hex[:8]}"
        frame = {"cmd": cmd, "headers": {"req_id": req_id}}
        if body is not None:
            frame["body"] = body
        if req_id in self.pending:
            log.warning(f"{summary} errcode=missing error=duplicate")
            raise RuntimeError("duplicate request")
        future = self.pending[req_id] = asyncio.get_running_loop().create_future()
        code = "missing"
        try:
            async with asyncio.timeout(ACK_TIMEOUT_SECONDS):
                await self.ws.send(json.dumps(frame))
                ack = await future
            if isinstance(ack, dict) and type(ack.get("errcode")) is int:
                code = ack["errcode"]
            if code == "missing":
                raise ConnectionError("WeCom command rejected")
            if code != 0:
                raise WeComRejected(code)
            if cmd in ("aibot_respond_msg", "aibot_send_msg"):
                log.info(f"{summary} errcode={code}")
            return ack
        except (Exception, asyncio.CancelledError) as exc:
            log.warning(f"{summary} errcode={code} error={type(exc).__name__}")
            raise
        finally:
            self.pending.pop(req_id, None)

    async def upload_media(self, data: bytes, *, type: str, filename: str) -> str:
        """WecomTeam/aibot-node-sdk client.ts uploadMedia, with serial ACKs."""
        started = time.monotonic()
        chunks = (len(data) + CHUNK_SIZE - 1) // CHUNK_SIZE
        summary = f"WeCom upload_media chunks={chunks} bytes={len(data)}"
        step = "init"
        try:
            if not 1 <= chunks <= 100:
                raise ValueError("Invalid media size")
            init = await self.command(
                "aibot_upload_media_init",
                {
                    "type": type,
                    "filename": filename,
                    "total_size": len(data),
                    "total_chunks": chunks,
                    "md5": hashlib.md5(data, usedforsecurity=False).hexdigest(),
                },
            )
            upload_id = _response_id(init, "upload_id")
            # SDK client.ts sends uploadChunk(0) first, despite the api.ts comment.
            for index in range(chunks):
                step = f"chunk_{index}"
                chunk = data[index * CHUNK_SIZE : (index + 1) * CHUNK_SIZE]
                await self.command(
                    "aibot_upload_media_chunk",
                    {
                        "upload_id": upload_id,
                        "chunk_index": index,
                        "base64_data": base64.b64encode(chunk).decode("ascii"),
                    },
                )
            step = "finish"
            finish = await self.command(
                "aibot_upload_media_finish", {"upload_id": upload_id}
            )
            media_id = _response_id(finish, "media_id")
        except Exception as exc:  # never log ACK bodies, file names or identifiers
            elapsed = int((time.monotonic() - started) * 1000)
            log.warning(
                f"{summary} step={step} elapsed_ms={elapsed} errcode={getattr(exc, 'errcode', 'missing')} "
                f"error={exc.__class__.__name__}"
            )
            raise
        elapsed = int((time.monotonic() - started) * 1000)
        log.info(f"{summary} elapsed_ms={elapsed} errcode=0")
        return media_id

    async def reply_media(self, req_id: str, media_id: str):
        return await self.command(
            "aibot_respond_msg",
            {"msgtype": "image", "image": {"media_id": media_id}},
            req_id,
        )

    async def send_media(self, chatid: str, media_id: str):
        return await self.command(
            "aibot_send_msg",
            {"chatid": chatid, "msgtype": "image", "image": {"media_id": media_id}},
        )

    async def receive(self, callback):
        async for raw in self.ws:
            frame = json.loads(raw)
            key = frame.get("headers", {}).get("req_id")
            if frame.get("cmd") in ("aibot_msg_callback", "aibot_event_callback"):
                if (
                    frame.get("body", {}).get("event", {}).get("eventtype")
                    == "disconnected_event"
                ):
                    raise ConnectionError
                reason = ""
                if not isinstance(key, str) or not key.strip():
                    reason = "missing_req_id"
                elif not self.ready:
                    reason = "not_ready"
                elif len(self.tasks) >= 64:
                    reason = "queue_full"
                if frame["cmd"] == "aibot_msg_callback":
                    _callback_summary(frame.get("body", {}), key, reason)
                if not reason:
                    task = asyncio.create_task(callback(frame))
                    self.tasks.add(task)
                    task.add_done_callback(self.tasks.discard)
            elif key in self.pending and not self.pending[key].done():
                self.pending[key].set_result(frame)
        raise ConnectionError

    async def heartbeat(self):
        await self.command(
            "aibot_subscribe", {"bot_id": self.bot_id, "secret": self.secret}
        )
        self.ready = True
        await self._publish_status(ws_connected=True, status="online")
        while True:
            await asyncio.sleep(30)
            await self.command("ping")
            await self._publish_status(ws_connected=True, status="online")

    async def run(self, callback):
        delay = 1
        await self._publish_status(ws_connected=False, status="connecting")
        while True:
            try:
                async with websockets.connect(
                    URL, ping_interval=None, close_timeout=3
                ) as self.ws:
                    loops = [
                        asyncio.create_task(self.receive(callback)),
                        asyncio.create_task(self.heartbeat()),
                    ]
                    try:
                        await asyncio.gather(*loops)
                    finally:
                        if self.ready:
                            delay = 1
                        self.ready = False
                        await self._publish_status(
                            ws_connected=False, status="reconnecting"
                        )
                        for future in list(self.pending.values()):
                            if not future.done():
                                future.set_exception(ConnectionError())
                        tasks = loops + list(self.tasks)
                        for task in tasks:
                            task.cancel()
                        await asyncio.gather(*tasks, return_exceptions=True)
            except Exception as exc:  # noqa: BLE001 - reconnect boundary
                await self._publish_status(ws_connected=False, status="reconnecting")
                log.warning(f"WeCom reconnecting in {delay}s ({type(exc).__name__})")
            await asyncio.sleep(delay)
            delay = min(60, delay * 2)
