import asyncio
import hashlib
import re
import time
import uuid
from collections import OrderedDict

from src.channels.base import ChannelAdapter, ChannelMessage
from src.core.channel_policy import INTERNAL, is_denied_reply
from src.core.session import session_operation_lock

from .groups import groups, valid
from .pusher import send_group

FAST_QUERY_SECONDS = 0.8
AGENT_QUERY_TIMEOUT_SECONDS = 90
MAX_STREAM_CHARS = 1200


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()[:12]


def session_key(user, chat=None):
    return (
        f"wecom_g_{digest(chat)}_{digest(user)}" if chat else f"wecom_d_{digest(user)}"
    )


class Bot(ChannelAdapter):
    def __init__(self, client, agent):
        super().__init__()
        self.client = client
        self.agent = agent
        self.seen = OrderedDict()
        self.registration = asyncio.Lock()

    def extract_message(self, raw):
        body = raw["body"]
        user = body.get("from", {}).get("userid")
        group = body.get("chattype") == "group"
        chat = body.get("chatid") if group else None
        if (
            not user
            or user == self.client.bot_id
            or body.get("is_self")
            or body.get("from", {}).get("is_bot")
        ):
            return None
        if body.get("msgtype") != "text" or (group and not valid(chat)):
            return None
        content = re.sub(r"^@\S+\s+", "", body["text"]["content"].strip()).strip()
        if not content or len(content) > 2000:
            return None
        return ChannelMessage(
            user, session_key(user, chat), content, [], "wecom", raw, chat, group
        )

    def handle_message(self, message):
        with session_operation_lock(message.session_id):
            if (
                not message.is_group
                or not groups("check", message.chat_id)["authorized"]
            ):
                return "仅限已授权内部群使用。"
            if hasattr(self.agent, "run_channel"):
                run_result = self.agent.run_channel(
                    message.content, session_id=message.session_id, channel_policy=INTERNAL
                )
                result = run_result.reply
                denied = run_result.denied
                tools = ",".join(run_result.tools_called) or "none"
            else:
                result = self.agent.run(
                    message.content, session_id=message.session_id, channel_policy=INTERNAL
                )
                denied = is_denied_reply(result)
                tools = "unknown"
            self.logger.info(
                f"WeCom session={message.session_id} tools={tools} "
                f"denied={denied} chars={len(result or '')}"
            )
            return result

    def send_message(self, user_id, content):
        return send_group(user_id, content)

    def duplicate(self, key):
        now = time.monotonic()
        while self.seen and next(iter(self.seen.values())) < now - 600:
            self.seen.popitem(last=False)
        if key in self.seen:
            return True
        self.seen[key] = now
        if len(self.seen) > 4096:
            self.seen.popitem(last=False)
        return False

    async def on_frame(self, frame):
        try:
            body = frame["body"]
            if (
                body.get("aibotid", self.client.bot_id) != self.client.bot_id
                or body.get("chattype") != "group"
                or body.get("is_external")
                or body.get("chat_type") == "external"
            ):
                return
            chat = body.get("chatid")
            req = frame["headers"]["req_id"]
            if not valid(chat) or not req:
                return
            if frame["cmd"] == "aibot_event_callback":
                if not self.duplicate(("event", chat, body.get("msgid") or req)):
                    await asyncio.to_thread(groups, "event", chat)
                return
            # WeCom delivers group message callbacks on @bot. Events never grant access.
            if frame["cmd"] != "aibot_msg_callback" or body.get("is_at") is False:
                return
            msg = self.extract_message(frame)
            if (
                not msg
                or not body.get("msgid")
                or self.duplicate((chat, body["msgid"]))
            ):
                return
            # Preserve arrival order when two groups race for the first lock.
            async with self.registration:
                access = await asyncio.to_thread(groups, "mention", chat)
            if not access["authorized"]:
                return
            stream = uuid.uuid4().hex
            started = time.monotonic()
            placeholder_sent = False

            async def reply(text, finish):
                await self.client.command(
                    "aibot_respond_msg",
                    {
                        "msgtype": "stream",
                        "stream": {
                            "id": stream,
                            "finish": finish,
                            "content": text[:MAX_STREAM_CHARS],
                        },
                    },
                    req,
                )

            # Pure transport layer: every message goes to the unified Agent.
            # Send a placeholder frame only if Agent thinking + tool calling exceeds FAST_QUERY_SECONDS.
            query = asyncio.create_task(asyncio.to_thread(self.handle_message, msg))
            try:
                if FAST_QUERY_SECONDS > 0:
                    await asyncio.wait({query}, timeout=FAST_QUERY_SECONDS)
                if not query.done():
                    try:
                        await reply("正在查询…", False)
                        placeholder_sent = True
                    except asyncio.CancelledError:
                        raise
                    except Exception as exc:  # noqa: BLE001 - keep awaiting final reply on transient placeholder error
                        self.logger.warning(
                            f"WeCom stream={stream} finish=False placeholder_failed={type(exc).__name__}"
                        )
            except BaseException:
                query.cancel()
                raise

            try:
                result = await asyncio.wait_for(query, AGENT_QUERY_TIMEOUT_SECONDS)
                if not isinstance(result, str) or not result.strip():
                    self.logger.warning(f"WeCom stream={stream} empty_reply=True")
                    result = "未查到结果，请稍后再试。"
            except asyncio.CancelledError:
                query.cancel()
                raise
            except Exception as exc:  # noqa: BLE001 - never expose internal errors in chat
                self.logger.warning(f"WeCom stream={stream} query_failed={type(exc).__name__}")
                result = "查询暂时不可用，请稍后再试。"

            if (await asyncio.to_thread(groups, "check", chat))["authorized"]:
                final_text = result[:MAX_STREAM_CHARS]
                elapsed_ms = int((time.monotonic() - started) * 1000)
                self.logger.info(
                    f"WeCom stream={stream} finish=True placeholder={placeholder_sent} "
                    f"chars={len(final_text)} elapsed_ms={elapsed_ms}"
                )
                await reply(final_text, True)
            else:
                self.logger.warning(f"WeCom stream={stream} final_reply_blocked=group_unauthorized")
        except Exception as exc:  # noqa: BLE001 - isolate malformed callbacks
            self.logger.warning(f"WeCom callback failed ({type(exc).__name__})")
