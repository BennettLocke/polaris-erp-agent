"""Local IPC for ERP workers. Only the WS service holds a live subscription."""

import asyncio
import json
import socket
import time
from dataclasses import asdict, dataclass

from .groups import groups, valid
from .ws_client import ACK_TIMEOUT_SECONDS, WeComRejected

SOCKET = "/run/sjagent-wecom/push.sock"
LIMIT = 2048
SUFFIX = "\n\n…（内容过长已截断）"
GROUP_TIMEOUT = 2
IPC_TIMEOUT = GROUP_TIMEOUT + ACK_TIMEOUT_SECONDS + 2


@dataclass(frozen=True)
class PushResult:
    code: str
    truncated: bool = False
    errcode: int | None = None

    @property
    def ok(self):
        return self.code == "ok"

    def __bool__(self):
        return self.ok


def prepare(chat, content, kind):
    if (
        kind != "markdown"
        or not valid(chat)
        or not isinstance(content, str)
        or not content.strip()
    ):
        raise ValueError("无效推送")
    raw = content.encode()
    if len(raw) <= LIMIT:
        return content, False
    prefix = raw[: LIMIT - len(SUFFIX.encode())].decode(errors="ignore")
    return prefix + SUFFIX, True


def send_group(chat_id, content, msgtype="markdown"):
    """Only a successful WeCom ACK is truthy. Never retry an uncertain delivery."""
    content, truncated = prepare(chat_id, content, msgtype)
    payload = json.dumps([chat_id, content, msgtype], ensure_ascii=False).encode()
    sent = False
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
            deadline = time.monotonic() + IPC_TIMEOUT
            conn.settimeout(1)
            conn.connect(SOCKET)
            conn.sendall(payload + b"\n")
            sent = True
            data = bytearray()
            while len(data) < 1024:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError
                conn.settimeout(remaining)
                chunk = conn.recv(1024)
                if not chunk:
                    break
                data.extend(chunk)
                if data.endswith(b"\n"):
                    result = PushResult(**json.loads(data))
                    return PushResult(
                        result.code, truncated or result.truncated, result.errcode
                    )
    except TimeoutError:
        return PushResult("ack_timeout" if sent else "wecom_offline", truncated)
    except (OSError, TypeError, ValueError):
        pass
    return PushResult("wecom_offline", truncated)


async def push(client, chat, content, kind):
    content, truncated = prepare(chat, content, kind)
    try:
        access = await asyncio.wait_for(
            asyncio.to_thread(groups, "check", chat), GROUP_TIMEOUT
        )
    except Exception:  # noqa: BLE001 - fail closed on group store errors
        return PushResult("group_forbidden", truncated)
    if not access["authorized"] or access.get("is_external"):
        raise PermissionError
    try:
        await asyncio.wait_for(
            client.command(
                "aibot_send_msg",
                {"chatid": chat, "msgtype": kind, kind: {"content": content}},
            ),
            ACK_TIMEOUT_SECONDS,
        )
    except WeComRejected as exc:
        return PushResult("wecom_rejected", truncated, exc.errcode)
    except TimeoutError:
        return PushResult("ack_timeout", truncated)
    except Exception:  # noqa: BLE001 - transport failures must not expose upstream details
        return PushResult("wecom_offline", truncated)
    return PushResult("ok", truncated)


async def serve(client):
    async def handle(reader, writer):
        try:
            try:
                args = json.loads(await asyncio.wait_for(reader.readline(), 3))
                result = await push(client, *args)
            except PermissionError:
                result = PushResult("group_forbidden")
            except (TimeoutError, ValueError, TypeError):
                result = PushResult("invalid_request")
            writer.write(json.dumps(asdict(result)).encode() + b"\n")
            await asyncio.wait_for(writer.drain(), 1)
        except (TimeoutError, OSError):
            pass
        finally:
            writer.close()

    return await asyncio.start_unix_server(handle, SOCKET, limit=16001)
