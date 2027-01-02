import asyncio
import hashlib
import os
import re
import threading
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass, field

from src.channels.base import ChannelAdapter, ChannelMessage
from src.core.agent_console import (
    audit_channel_errors,
    is_channel_paused,
    record_audit_event,
    sanitize_audit_text,
    write_wecom_status,
)
from src.core.channel_policy import INTERNAL, contains_sensitive_leak, is_denied_reply
from src.core.session import session_operation_lock
from src.core.tools.wecom_tools import verified_actor
from src.core.wecom_voice import voice_turn

from . import media, pouch_images, pouch_store, pouches
from .groups import configured, groups, valid
from .pusher import send_group

FAST_QUERY_SECONDS = 0.8
AGENT_QUERY_TIMEOUT_SECONDS = 90
MAX_STREAM_CHARS = 1200
TEXT_HINT = "请发送 1 至 2000 字的文字消息。"
VOICE_HINT = "这段语音没听清，麻烦再说一次或直接发文字"


@dataclass
class WecomMessage(ChannelMessage):
    raw: dict = field(repr=False)
    transcript: str | None = None
    quoted: bool = False
    photos: list = field(default_factory=list, repr=False)
    preview: pouch_images.Preview | None = field(default=None, repr=False)


def echo(transcript):
    text = sanitize_audit_text(transcript, max_len=MAX_STREAM_CHARS - 120)
    if contains_sensitive_leak(text):
        text = "敏感内容已隐藏"
    text = re.sub(r"([\\`*_[\]<>])", r"\\\1", text)
    return f"🎙️ 识别为：「{text}」"


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()[:12]


def _chat_title(body):
    return sanitize_audit_text(body.get("chat_title") or body.get("chatname") or body.get("chat_name"), max_len=80)


def _register_group(action, chat, body):
    title = _chat_title(body)
    return groups(action, chat, chat_title=title) if title else groups(action, chat)


def session_key(user, chat=None):
    return (
        f"wecom_g_{digest(chat)}_{digest(user)}" if chat else f"wecom_d_{digest(user)}"
    )


@dataclass
class DirectQueue:
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    users: int = 0


def direct_block_reason(body, bot_id, user):
    sender = body.get("from")
    if not isinstance(sender, dict):
        return "invalid_envelope", {"from"}
    for identity in (body, sender):
        external = identity.keys() & {"external_userid", "external_user_id", "corpid"}
        if identity.get("is_external"):
            external.add("is_external")
        if identity.get("chat_type") == "external":
            external.add("chat_type")
        if identity.get("user_type", "internal") != "internal":
            external.add("user_type")
        if external:
            return "external", external
        if identity.get("is_self") or identity.get("is_bot"):
            return "self", identity.keys() & {"is_self", "is_bot"}
    # SDK MessageFrom declares userid. Display names never establish identity.
    unknown = sender.keys() - {
        "userid",
        "name",
        "is_self",
        "is_bot",
        "is_external",
        "user_type",
    }
    if unknown:
        return "unknown_sender", unknown
    checks = {
        "chattype": body.get("chattype") == "single",
        "aibotid": body.get("aibotid") == bot_id,
        "chatid": body.get("chatid") in (None, ""),
        "chat_type": body.get("chat_type", "single") == "single",
        "userid": sender.get("userid") == user and user != bot_id and valid(user),
    }
    invalid = {key for key, ok in checks.items() if not ok}
    if invalid:
        return "invalid_envelope", invalid
    configured = os.getenv("WECOM_ALLOWED_USER_IDS", "")
    if configured:
        members = [item.strip() for item in configured.split(",")]
        if not all(map(valid, members)):
            return "invalid_allowlist", set()
        if user not in members:
            return "not_in_allowlist", set()
    elif os.getenv("WECOM_ALLOW_INTERNAL_DM", "0") != "1":
        return "disabled", set()
    return None, set()


def describe_dm_mode() -> tuple[bool, str]:
    """Return non-secret internal DM switch status (never exposes user IDs)."""
    raw_allowlist = os.getenv("WECOM_ALLOWED_USER_IDS", "")
    members = [item.strip() for item in raw_allowlist.split(",") if item.strip()]
    if raw_allowlist.strip():
        if members and all(map(valid, members)):
            return True, f"仅白名单成员（{len(members)} 人）"
        return False, "白名单配置无效（已保护性关闭）"
    if os.getenv("WECOM_ALLOW_INTERNAL_DM", "0").strip() == "1":
        return True, "已开启（企微可见范围内部成员）"
    return False, "已关闭"


class Bot(ChannelAdapter):
    def __init__(self, client, agent):
        super().__init__()
        self.client = client
        self.agent = agent
        self.photos = pouches.Photos()
        self.seen = OrderedDict()
        self.registration = asyncio.Lock()
        self.direct_locks = {}
        self.block_log_times = {}
        self.block_log_lock = threading.Lock()

    def _blocked(self, reason, keys):
        # Both the receiver and worker threads recheck access. Bound log volume
        # by fixed reason codes, never by attacker-controlled keys or IDs.
        with self.block_log_lock:
            now = time.monotonic()
            if now < self.block_log_times.get(reason, 0):
                return
            self.block_log_times[reason] = now + 10
        names = sorted(
            k for k in keys if re.fullmatch(r"[a-zA-Z_]\w{0,39}", k, re.ASCII)
        )
        self.logger.info(
            f"WeCom single blocked reason={reason} keys={','.join(names[:8])}"
        )

    def _direct_allowed(self, body, user):
        reason, keys = direct_block_reason(body, self.client.bot_id, user)
        if reason:
            self._blocked(reason, keys)
            return False
        return True

    def extract_message(self, raw):
        body = raw["body"]
        sender = body.get("from")
        user = sender.get("userid") if isinstance(sender, dict) else None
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
        elif not self._direct_allowed(body, user):
            return None
        kind = body.get("msgtype")
        photos, caption = media.photo_parts(body)
        if photos and (group or user.lower().startswith(("wm", "wo", "wr"))):
            return None
        quote = body.get("quote")
        quoted = kind == "text" and isinstance(quote, dict) and quote.get("msgtype") == "voice"
        text = body.get("text") if kind == "text" else None
        value = text.get("content") if isinstance(text, dict) else None
        content = value.strip() if isinstance(value, str) else ""
        if photos:
            content = caption or content
        if group:
            mention = r"^@\S+(?:\s+|$)" if quoted else r"^@\S+\s+"
            content = re.sub(mention, "", content).strip()
        transcript = None
        if quoted or (kind == "voice" and not group):
            voice = (quote if quoted else body).get("voice")
            raw_text = voice.get("content") if isinstance(voice, dict) else None
            transcript = raw_text.strip() if isinstance(raw_text, str) else ""
            if quoted and transcript:
                content = f"{content}\n【引用语音】{transcript}"
            else:
                content = transcript
        if group and transcript is None and (not content or len(content) > 2000):
            return None
        if len(content) > 2000:
            content = ""
        return WecomMessage(
            user, session_key(user, chat), content, [], "wecom", raw, chat, group, transcript, quoted, photos
        )

    def authorized(self, message):
        if message.is_group:
            return groups("check", message.chat_id)["authorized"]
        return (
            message.chat_id is None
            and message.session_id == session_key(message.user_id)
            and self._direct_allowed(message.raw["body"], message.user_id)
        )

    def handle_message(self, message):
        started = time.monotonic()
        sub_channel = "wecom_group" if message.is_group else "wecom_dm"
        with session_operation_lock(message.session_id):
            group = groups("check", message.chat_id) if message.is_group else None
            if not (group["authorized"] if message.is_group else self.authorized(message)):
                return "仅限已授权内部成员或群使用。"
            if not message.content and not getattr(message, "photos", None):
                return TEXT_HINT
            body = (message.raw or {}).get("body") or {}
            question = message.content
            transcript = getattr(message, "transcript", None)
            quoted = getattr(message, "quoted", False)
            if transcript:
                question = ("[quote.voice] " if quoted else "[voice] ") + question
            if "确认下架" in question:
                question = re.sub(r"(确认下架\s+[0-9]+)\s+[0-9]+", r"\1 [隐藏]", question)
            if getattr(message, "photos", None):
                question = "[image] " + question
                self.photos.lookup(message.user_id, replace=True)
            event = {
                "channel": "wecom", "sub_channel": sub_channel, "policy": INTERNAL,
                "actor_id": message.session_id if message.is_group else message.user_id,
                "question": question,
                "target_id": message.chat_id if message.is_group else message.user_id,
                "sender_id": message.user_id,
                "sender_name": (body.get("from") or {}).get("name", ""),
                "chat_title": _chat_title(body) or (group or {}).get("chat_title", ""),
            }
            if is_channel_paused("wecom"):
                paused_reply = "企微通道已由管理员临时暂停，请稍后再试。"
                record_audit_event(
                    **event,
                    reply=paused_reply,
                    denied=True,
                    status="blocked",
                    reason="kill_switch",
                    elapsed_ms=int((time.monotonic() - started) * 1000),
                )
                return paused_reply
            with (
                audit_channel_errors(started, **event),
                voice_turn(transcript, quoted, direct=not message.is_group),
                verified_actor(INTERNAL, message.session_id, None if message.is_group else message.user_id),
            ):
                if isinstance(message, WecomMessage):
                    denied = False
                    try:
                        result = self.photos.route(self, message, pouch_store.admin(self, message))
                    except pouch_store.Refused as exc:
                        result = str(exc)
                        denied = True
                    if result is not None:
                        record_audit_event(
                            **event, reply=re.sub(r"确认下架 (\d+) \d+", r"确认下架 \1 [隐藏]", result),
                            tools_called=("wecom_pouch",), denied=denied,
                            elapsed_ms=int((time.monotonic() - started) * 1000),
                        )
                        return result
                if hasattr(self.agent, "run_channel"):
                    run_result = self.agent.run_channel(
                        message.content,
                        session_id=message.session_id,
                        channel_policy=INTERNAL,
                    )
                    result = run_result.reply
                    denied = run_result.denied
                    tools_called = run_result.tools_called
                    blocked_tools = run_result.blocked_tools
                    reason = run_result.reason
                    tools = ",".join(tools_called) or "none"
                else:
                    result = self.agent.run(
                        message.content,
                        session_id=message.session_id,
                        channel_policy=INTERNAL,
                    )
                    denied = is_denied_reply(result)
                    tools_called = ()
                    blocked_tools = ()
                    reason = "policy_denied" if denied else ""
                    tools = "unknown"
            elapsed_ms = int((time.monotonic() - started) * 1000)
            record_audit_event(
                **event,
                reply=result,
                tools_called=tools_called,
                blocked_tools=blocked_tools,
                denied=denied,
                reason=reason,
                elapsed_ms=elapsed_ms,
            )
            self.logger.info(
                f"WeCom session={message.session_id} tools={tools} "
                f"denied={denied} chars={len(result or '')}"
            )
            return result

    def send_message(self, user_id, content):
        return bool(send_group(user_id, content, msgtype="markdown"))

    def report_status(self, *, ws_connected: bool, status: str = ""):
        """Atomically publish non-secret WeCom process heartbeat for the Agent Console."""
        authorized_count = 0
        registered_count = 0
        try:
            g_data = groups("list")
            authorized_count = len(g_data.get("allowed") or [])
            registered_count = len(g_data.get("registered") or [])
        except Exception:  # noqa: BLE001 - heartbeat must survive unavailable group configuration
            try:
                env_ids = configured()
                authorized_count = len(env_ids)
                registered_count = len(env_ids)
            except Exception:  # noqa: BLE001 - heartbeat must survive unavailable group configuration
                authorized_count = 0
                registered_count = 0

        allow_dm, dm_mode = describe_dm_mode()
        secret_configured = bool(
            getattr(self.client, "bot_id", "") and getattr(self.client, "secret", "")
        )
        try:
            return write_wecom_status(
                ws_connected=ws_connected,
                status=status or ("online" if ws_connected else "offline"),
                authorized_groups_count=authorized_count,
                registered_groups_count=registered_count,
                allow_internal_dm=allow_dm,
                dm_mode=dm_mode,
                secret_configured=secret_configured,
            )
        except Exception as exc:  # noqa: BLE001 - heartbeat write must never crash bot
            self.logger.warning(f"WeCom status heartbeat write failed ({type(exc).__name__})")
            return None

    async def _query(self, message):
        if message.is_group:
            return await asyncio.to_thread(self.handle_message, message)
        # Queue follow-ups before dispatch so one busy member can't occupy
        # every worker waiting on the same session's synchronous RLock.
        key = message.session_id
        queue = self.direct_locks.setdefault(key, DirectQueue())
        # Event-loop only. Count waiters before yielding, including during handoff.
        queue.users += 1
        try:
            async with queue.lock:
                return await asyncio.to_thread(self.handle_message, message)
        finally:
            queue.users -= 1
            if not queue.users and self.direct_locks.get(key) is queue:
                del self.direct_locks[key]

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

    async def _reply_card(self, msg, req, preview, fallback, reply):
        text = fallback
        if preview.jpeg:
            try:
                media_id = await self.client.upload_media(
                    preview.jpeg, type="image", filename="pouch.jpg"
                )
                if not self.authorized(msg):
                    return
                if not preview.instruction:
                    await self.client.reply_media(req, media_id)
                    return
                # Keep the callback free for the code, even when active DM fails.
                await self.client.send_media(msg.user_id, media_id)
                text = preview.instruction
            except Exception as exc:  # noqa: BLE001 - still deliver text after any image failure
                self.logger.warning(f"WeCom image_fallback={type(exc).__name__}")

        if not self.authorized(msg):
            return
        try:
            await reply(text, True)
        except Exception as exc:  # noqa: BLE001 - always attempt the independent DM fallback
            # Use an independent request ID if the passive reply was rejected or timed out.
            self.logger.warning(f"WeCom card_text_fallback={type(exc).__name__}")
            if self.authorized(msg):
                await self.client.command(
                    "aibot_send_msg",
                    {"chatid": msg.user_id, "msgtype": "markdown", "markdown": {"content": text}},
                )

    async def on_frame(self, frame):
        try:
            body = frame["body"]
            group = body.get("chattype") == "group"
            chat = body.get("chatid")
            if group and body.get("aibotid", self.client.bot_id) != self.client.bot_id:
                return
            if group and (body.get("is_external") or body.get("chat_type") == "external"):
                if valid(chat):
                    await asyncio.to_thread(groups, "external", chat)
                return
            req = frame.get("headers", {}).get("req_id")
            if (
                (group and not valid(chat))
                or not isinstance(req, str)
                or not req.strip()
            ):
                if not group:
                    self._blocked("invalid_envelope", {"req_id"})
                return
            if frame["cmd"] == "aibot_event_callback":
                if group and not self.duplicate(
                    ("event", chat, body.get("msgid") or req)
                ):
                    await asyncio.to_thread(_register_group, "event", chat, body)
                return
            # WeCom delivers group message callbacks on @bot. Events never grant access.
            if frame["cmd"] != "aibot_msg_callback" or (
                group and body.get("is_at") is False
            ):
                return
            msg = self.extract_message(frame)
            mid = body.get("msgid")
            if not msg:
                return
            if not isinstance(mid, str) or not mid.strip():
                if not group:
                    self._blocked("invalid_envelope", {"msgid"})
                return
            if self.duplicate((chat, mid) if group else ("single", msg.user_id, mid)):
                return
            if group:
                # Preserve arrival order when two groups race for the first lock.
                async with self.registration:
                    access = await asyncio.to_thread(_register_group, "mention", chat, body)
                if not access["authorized"]:
                    return
            stream = uuid.uuid4().hex
            started = time.monotonic()
            placeholder_sent = False

            async def reply(text, finish):
                payload = {"id": stream, "finish": finish, "content": text[:MAX_STREAM_CHARS]}
                return await self.client.command(
                    "aibot_respond_msg", {"msgtype": "stream", "stream": payload}, req,
                )

            if not msg.content and not msg.photos:
                await reply(VOICE_HINT if msg.transcript == "" else TEXT_HINT, True)
                return

            # Never open a stream on a callback that may need a native image reply.
            allow_placeholder = not pouches.may_reply_with_card(msg)
            query = asyncio.create_task(self._query(msg))
            try:
                if allow_placeholder and FAST_QUERY_SECONDS > 0:
                    await asyncio.wait({query}, timeout=FAST_QUERY_SECONDS)
                if allow_placeholder and not query.done():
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

            preview = None
            try:
                result = await asyncio.wait_for(query, AGENT_QUERY_TIMEOUT_SECONDS)
                if not isinstance(result, str) or not result.strip():
                    self.logger.warning(f"WeCom stream={stream} empty_reply=True")
                    result = "未查到结果，请稍后再试。"
                elif not group:
                    preview = msg.preview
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
                if preview:
                    await self._reply_card(msg, req, preview, result, reply)
                    return
                if msg.transcript:
                    prefix = echo(msg.transcript)
                    result = prefix + "\n\n" + result.removeprefix(prefix).lstrip()
                final_text = result[:MAX_STREAM_CHARS]
                if not final_text.strip():
                    final_text = result.lstrip()[:MAX_STREAM_CHARS]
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
