"""Local, independently authenticated WeCom alerts."""

import hmac
import os
import re
import time
from urllib.parse import unquote, urlsplit

from flask import jsonify, request

from src.channels.wecom import groups, pusher
from src.core.agent_console import sanitize_audit_text
from src.utils import get_logger

log = get_logger("sjagent.wecom.push")
LOCAL = {"127.0.0.1", "::1"}
STATUS = {
    "ok": 200,
    "invalid_request": 400,
    "forbidden": 403,
    "group_forbidden": 403,
    "wecom_rejected": 502,
    "wecom_offline": 503,
    "ack_timeout": 504,
}
PRIVATE = re.compile(
    r"traceback|\bFile \".*\", line |\bat \S+\(.*:\d+\)|\bBearer\s|"
    r"(?:token|password|secret|authorization|api[_-]?key)[\"']?\s*[:=]",
    re.IGNORECASE,
)


def authenticated(token):
    if not token or request.remote_addr not in LOCAL:
        return False
    for header in ("X-Forwarded-For", "X-Real-IP"):
        if header in request.headers and any(
            ip.strip() not in LOCAL for ip in request.headers[header].split(",")
        ):
            return False
    return hmac.compare_digest(
        request.headers.get("Authorization", "").encode(), f"Bearer {token}".encode()
    )


def render(data):
    if not isinstance(data, dict) or data.keys() - {
        "event_id",
        "title",
        "lines",
        "url",
    }:
        raise ValueError
    event = data.get("event_id")
    lines = data.get("lines")
    if (
        not isinstance(event, str)
        or not event.strip()
        or len(event) > 128
        or not event.isprintable()
    ):
        raise ValueError
    if not isinstance(lines, list) or not lines:
        raise ValueError

    def clean(value):
        if not isinstance(value, str) or not value.strip():
            raise ValueError
        if PRIVATE.search(value):
            return "敏感内容已隐藏"
        text = sanitize_audit_text(value, max_len=None)
        return re.sub(r"([\\`*_\[\]<>])", r"\\\1", " ".join(text.split()))

    parts = [f"**{clean(data.get('title'))}**"]
    parts.extend(f"- {clean(line)}" for line in lines)
    if "url" in data:
        url = data["url"]
        if not isinstance(url, str) or re.search(r"[\s\\()<>\x00-\x1f]", url):
            raise ValueError
        parsed = urlsplit(url)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username is not None
            or parsed.port == 0
            or sanitize_audit_text(unquote(url), max_len=None) != unquote(url)
            or PRIVATE.search(unquote(url))
        ):
            raise ValueError
        parts.append(f"[查看详情]({url})")
    message = "\n".join(parts)
    message.encode()  # Reject invalid surrogate escapes before opening the socket.
    return event, message


def push_group():
    started = time.monotonic()
    token = os.getenv("WECOM_INTERNAL_PUSH_TOKEN", "").strip()
    event = ""

    def finish(code, truncated=False, errcode=None):
        payload = {"ok": code == "ok", "truncated": truncated}
        if event:
            payload["event_id"] = event
        if code != "ok":
            payload["code"] = code
        if code == "wecom_rejected":
            payload["errcode"] = errcode
        safe_id = sanitize_audit_text(event) if event else "-"
        elapsed = int((time.monotonic() - started) * 1000)
        log.info(
            f"event_id={safe_id!r} code={code} elapsed_ms={elapsed} truncated={truncated}"
        )
        return jsonify(payload), STATUS[code]

    if not authenticated(token):
        return finish("forbidden")
    try:
        event, message = render(request.get_json(silent=True))
    except ValueError:
        return finish("invalid_request")
    chat = os.getenv("WECOM_INTERNAL_ALERT_CHAT_ID", "").strip()
    if not groups.valid(chat):
        return finish("group_forbidden")
    try:
        access = groups.groups("check", chat)
    except Exception:  # noqa: BLE001 - fail closed on group store errors
        return finish("group_forbidden")
    if chat not in access["allowed"] or access.get("is_external"):
        return finish("group_forbidden")
    result = pusher.send_group(chat, message, msgtype="markdown")
    return finish(result.code, result.truncated, result.errcode)
