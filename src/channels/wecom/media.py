"""WeCom WS media. Never forward callback URLs, keys or transport errors."""

import base64
import http.client
import ipaddress
import socket
import ssl
from urllib.parse import urljoin, urlsplit

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

LIMIT = 15 * 1024 * 1024
HOSTS = ("work.weixin.qq.com", "wework.qpic.cn", "wwcdn.weixin.qq.com")


def photo_parts(body):
    kind = body.get("msgtype")
    quote = body.get("quote")
    if kind == "image":
        return [body.get("image")], ""
    if kind == "mixed":
        items = (body.get("mixed") or {}).get("msg_item", [])
        return [i.get("image") for i in items if i.get("msgtype") == "image"], " ".join(
            i["text"]["content"] for i in items if i.get("msgtype") == "text"
        ).strip()
    if (
        kind in ("text", "voice")
        and isinstance(quote, dict)
        and quote.get("msgtype") == "image"
    ):
        return [quote.get("image")], ""
    return [], ""


class _PinnedHTTPS(http.client.HTTPSConnection):
    def connect(self):
        # Resolve once. TLS still checks the original DNS name and sends SNI.
        answers = socket.getaddrinfo(self.host, 443, type=socket.SOCK_STREAM)
        addresses = [ipaddress.ip_address(item[4][0]) for item in answers]
        if not addresses or any(
            not ip.is_global or ip.is_multicast for ip in addresses
        ):
            raise ValueError
        with socket.create_connection((str(addresses[0]), 443), timeout=3) as sock:
            self.sock = ssl.create_default_context().wrap_socket(
                sock, server_hostname=self.host
            )
            self.sock.settimeout(6)


def _download(url):
    for _ in range(3):
        parsed = urlsplit(url)
        host = parsed.hostname
        if (
            parsed.scheme != "https"
            or not host
            or parsed.username is not None
            or parsed.port not in (None, 443)
            or not any(host == h or host.endswith("." + h) for h in HOSTS)
        ):
            raise ValueError
        conn = _PinnedHTTPS(host, timeout=3)
        try:
            conn.request(
                "GET",
                parsed._replace(scheme="", netloc="", fragment="").geturl() or "/",
            )
            with conn.getresponse() as response:
                if response.status in (301, 302, 303, 307, 308):
                    url = urljoin(url, response.headers["Location"])
                    continue
                if (
                    response.status != 200
                    or int(response.headers.get("Content-Length", 0)) > LIMIT
                ):
                    raise ValueError
                data = response.read(LIMIT + 1)
                if len(data) > LIMIT:
                    raise ValueError
                return data
        finally:
            conn.close()
    raise ValueError


def read_photo(image):
    # WecomTeam/aibot-node-sdk 80615b9 src/crypto.ts decryptFile
    try:
        encoded = image["aeskey"]
        key = base64.b64decode(encoded + "=" * (-len(encoded) % 4), validate=True)
        if len(key) != 32:
            return None
        decrypt = Cipher(algorithms.AES(key), modes.CBC(key[:16])).decryptor()
        data = decrypt.update(_download(image["url"])) + decrypt.finalize()
        n = data[-1]
        if not 1 <= n <= 32 or data[-n:] != bytes([n]) * n:
            return None
        data = data[:-n]
        if data.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")) or (
            data.startswith(b"RIFF") and data[8:12] == b"WEBP"
        ):
            return data
    except Exception:  # noqa: BLE001 - signed media URL must not escape
        # http.client exceptions can include the signed request target.
        return None
    return None
