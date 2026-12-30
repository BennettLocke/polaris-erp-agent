import asyncio
import hashlib
import os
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
TEXT_HINT = "请发送 1 至 2000 字的文字消息。"


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()[:12]


def session_key(user, chat=None):
    return (
        f"wecom_g_{digest(chat)}_{digest(user)}" if chat else f"wecom_d_{digest(user)}"
    )


def direct_allowed(body, bot_id, user):
    """Trust only this internal bot's single-message envelope and explicit member IDs."""
    sender = body.get("from")
    # The official internal MessageFrom contains only userid. Fail closed on
    # additional identity fields (including external contacts or another corp).
    if (
        body.get("chattype") != "single"
        or body.get("aibotid") != bot_id
        or body.get("chatid") not in (None, "")
        or body.get("chat_type", "single") != "single"
        or body.get("is_self")
        or body.get("is_external")
        or body.keys() & {"corpid", "external_userid", "external_user_id", "user_type"}
        or not isinstance(sender, dict)
        or sender.keys() - {"userid", "is_bot", "is_external"}
        or sender.get("is_bot")
        or sender.get("is_external")
        or sender.get("userid") != user
        or user == bot_id
        or not valid(user)
    ):
        return False
    members = {s.strip() for s in os.getenv("WECOM_ALLOWED_USER_IDS", "").split(",")}
    members.discard("")
    return user in members and all(map(valid, members))


class Bot(ChannelAdapter):
    def __init__(self, client, agent):
        super().__init__()
        self.client = client
        self.agent = agent
        self.seen = OrderedDict()
        self.registration = asyncio.Lock()
        self.direct_locks = {}

    def extract_message(self, raw):
        body = raw["body"]
        sender = body.get("from")
        if not isinstance(sender, dict):
            return None
        user = sender.get("userid")
        group = body.get("chattype") == "group"
        chat = body.get("chatid") if group else None
        if group:
            if (
                not isinstance(user, str)
                or not user
                or user == self.client.bot_id
                or body.get("is_self")
                or sender.get("is_bot")
                or not valid(chat)
            ):
                return None
        elif not direct_allowed(body, self.client.bot_id, user):
            self.logger.info("WeCom single blocked=unauthorized")
            return None
        text = body.get("text") if body.get("msgtype") == "text" else None
        value = text.get("content") if isinstance(text, dict) else None
        content = value.strip() if isinstance(value, str) else ""
        if group:
            content = re.sub(r"^@\S+\s+", "", content).strip()
            if not content or len(content) > 2000:
                return None
        elif len(content) > 2000:
            content = ""
        return ChannelMessage(
            user, session_key(user, chat), content, [], "wecom", raw, chat, group
        )

    def authorized(self, message):
        if message.is_group:
            return groups("check", message.chat_id)["authorized"]
        return (
            message.chat_id is None
            and message.session_id == session_key(message.user_id)
            and direct_allowed(message.raw["body"], self.client.bot_id, message.user_id)
        )

    def handle_message(self, message):
        with session_operation_lock(message.session_id):
            if not self.authorized(message):
                return "仅限已授权内部成员或群使用。"
            if not message.content:
                return TEXT_HINT
            if hasattr(self.agent, "run_channel"):
                run_result = self.agent.run_channel(
                    message.content,
                    session_id=message.session_id,
                    channel_policy=INTERNAL,
                )
                result = run_result.reply
                denied = run_result.denied
                tools = ",".join(run_result.tools_called) or "none"
            else:
                result = self.agent.run(
                    message.content,
                    session_id=message.session_id,
                    channel_policy=INTERNAL,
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

    async def _query(self, message):
        if message.is_group:
            return await asyncio.to_thread(self.handle_message, message)
        # Queue follow-ups before dispatch so one busy member can't occupy
        # every worker waiting on the same session's synchronous RLock.
        lock = self.direct_locks.setdefault(message.session_id, asyncio.Lock())
        async with lock:
            return await asyncio.to_thread(self.handle_message, message)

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
            group = body.get("chattype") == "group"
            if (
                body.get("aibotid", self.client.bot_id) != self.client.bot_id
                or body.get("chattype") not in ("group", "single")
                or body.get("is_external")
                or body.get("chat_type") == "external"
            ):
                return
            chat = body.get("chatid")
            req = frame["headers"]["req_id"]
            if (
                (group and not valid(chat))
                or not isinstance(req, str)
                or not req.strip()
            ):
                return
            if frame["cmd"] == "aibot_event_callback":
                if group and not self.duplicate(
                    ("event", chat, body.get("msgid") or req)
                ):
                    await asyncio.to_thread(groups, "event", chat)
                return
            # WeCom delivers group message callbacks on @bot. Events never grant access.
            if frame["cmd"] != "aibot_msg_callback" or (
                group and body.get("is_at") is False
            ):
                return
            msg = self.extract_message(frame)
            mid = body.get("msgid")
            if not msg or not isinstance(mid, str) or not mid.strip():
                return
            if self.duplicate((chat, mid) if group else ("single", msg.user_id, mid)):
                return
            if group:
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

            if not msg.content:
                await reply(TEXT_HINT, True)
                return

            # Every supported message goes to the unified Agent.
            # Send a placeholder frame only if Agent thinking + tool calling exceeds FAST_QUERY_SECONDS.
            query = asyncio.create_task(self._query(msg))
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
                self.logger.warning(
                    f"WeCom stream={stream} query_failed={type(exc).__name__}"
                )
                result = "查询暂时不可用，请稍后再试。"

            allowed = (
                await asyncio.to_thread(self.authorized, msg)
                if group
                else self.authorized(msg)
            )
            if allowed:
                final_text = result[:MAX_STREAM_CHARS]
                elapsed_ms = int((time.monotonic() - started) * 1000)
                self.logger.info(
                    f"WeCom stream={stream} finish=True placeholder={placeholder_sent} "
                    f"chars={len(final_text)} elapsed_ms={elapsed_ms}"
                )
                await reply(final_text, True)
            else:
                self.logger.warning(
                    f"WeCom stream={stream} final_reply_blocked=unauthorized"
                )
        except Exception as exc:  # noqa: BLE001 - isolate malformed callbacks
            self.logger.warning(f"WeCom callback failed ({type(exc).__name__})")
