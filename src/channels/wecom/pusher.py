"""Local IPC for ERP workers. Only the WS service holds a live subscription."""

import asyncio
import json
import socket

from .groups import groups

SOCKET = "/run/sjagent-wecom/push.sock"


def send_group(chat_id, content, msgtype="text"):
    """Synchronous business interface. True only after WeCom ACK."""
    payload = json.dumps([chat_id, content, msgtype], ensure_ascii=False).encode()
    if len(payload) > 16000:
        raise ValueError("推送过长")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
        conn.settimeout(12)
        conn.connect(SOCKET)
        conn.sendall(payload + b"\n")
        return conn.recv(1) == b"1"


async def push(client, chat, content, kind):
    if (
        kind not in ("text", "markdown")
        or not isinstance(content, str)
        or not content.strip()
        or len(content.encode()) > 2048
    ):
        raise ValueError("无效推送")
    if not (await asyncio.to_thread(groups, "check", chat))["authorized"]:
        raise PermissionError
    await client.command(
        "aibot_send_msg", {"chatid": chat, "msgtype": kind, kind: {"content": content}}
    )


async def serve(client):
    async def handle(reader, writer):
        try:
            args = json.loads(await asyncio.wait_for(reader.readline(), 3))
            await push(client, *args)
            writer.write(b"1")
        except Exception:  # noqa: BLE001 - fixed failure reply across IPC
            writer.write(b"0")
        finally:
            writer.close()

    return await asyncio.start_unix_server(handle, SOCKET, limit=16001)
