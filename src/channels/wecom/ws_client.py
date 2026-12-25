"""Authenticated connection with one receiver and correlated command ACKs."""

import asyncio
import json
import uuid

import websockets

from src.utils import get_logger

log = get_logger("sjagent.wecom")
URL = "wss://openws.work.weixin.qq.com"
ACK_TIMEOUT_SECONDS = 10


class Client:
    def __init__(self, bot_id, secret):
        self.bot_id = bot_id
        self.secret = secret
        self.pending = {}
        self.ready = False
        self.tasks = set()

    async def command(self, cmd, body=None, req_id=None):
        stream = (body or {}).get("stream", {})
        summary = (f"WeCom {cmd} stream={stream.get('id')} finish={stream.get('finish')} "
                   f"chars={len(stream.get('content', ''))}")
        if not self.ready and cmd != "aibot_subscribe":
            log.warning(f"{summary} errcode=missing error=disconnected")
            raise ConnectionError
        req_id = req_id or uuid.uuid4().hex
        frame = {"cmd": cmd, "headers": {"req_id": req_id}}
        if body is not None:
            frame["body"] = body
        if req_id in self.pending:
            log.warning(f"{summary} errcode=missing error=duplicate")
            raise RuntimeError("duplicate request")
        future = self.pending[req_id] = asyncio.get_running_loop().create_future()
        code = "missing"
        try:
            await self.ws.send(json.dumps(frame))
            ack = await asyncio.wait_for(future, ACK_TIMEOUT_SECONDS)
            if isinstance(ack, dict) and type(ack.get("errcode")) is int:
                code = ack["errcode"]
            if code != 0:
                raise ConnectionError("WeCom command rejected")
            if cmd == "aibot_respond_msg":
                log.info(f"{summary} errcode={code}")
            return ack
        except (Exception, asyncio.CancelledError) as exc:
            log.warning(f"{summary} errcode={code} error={type(exc).__name__}")
            raise
        finally:
            self.pending.pop(req_id, None)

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
                if key and self.ready and len(self.tasks) < 64:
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
        while True:
            await asyncio.sleep(30)
            await self.command("ping")

    async def run(self, callback):
        delay = 1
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
                        for future in list(self.pending.values()):
                            future.cancel()
                        tasks = loops + list(self.tasks)
                        for task in tasks:
                            task.cancel()
                        await asyncio.gather(*tasks, return_exceptions=True)
            except Exception as exc:  # noqa: BLE001 - reconnect boundary
                log.warning(f"WeCom reconnecting in {delay}s ({type(exc).__name__})")
            await asyncio.sleep(delay)
            delay = min(60, delay * 2)
