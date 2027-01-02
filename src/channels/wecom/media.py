"""WeCom WS media. Never forward callback URLs, keys or transport errors."""

import base64
import http.client
import ipaddress
import logging
import os
import re
import socket
from urllib.parse import urljoin, urlsplit

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

COS_VIP_NETWORK = ipaddress.IPv4Network("169.254.0.0/24")
METADATA_IP = ipaddress.IPv4Address("169.254.0.23")
LIMIT = 15 * 1024 * 1024
logger = logging.getLogger(__name__)
LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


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


class _Rejected(ValueError):
    def __init__(self, reason, host="-", status="-"):
        super().__init__(reason)
        self.reason = reason
        self.host = host
        self.status = status


def _is_wecom_cos_host(host):
    # COS is multi-tenant. Only accept bot buckets on regional endpoints.
    labels = host.split(".")
    return (
        len(labels) == 5
        and labels[0].startswith("ww-aibot-")
        and labels[1] == "cos"
        and labels[3:] == ["myqcloud", "com"]
    )


def _allowed(host):
    if host in ("weixin.qq.com", "qpic.cn") or host.endswith(
        (".weixin.qq.com", ".qpic.cn")
    ):
        return True
    if _is_wecom_cos_host(host):
        return True
    return any(
        host == item.strip().lower().removesuffix(".")
        for item in os.getenv("WECOM_MEDIA_EXTRA_HOSTS", "").split(",")
    )


def _product_host(host):
    extra = os.getenv("SJAGENT_CROP_IMAGE_HOSTS", "")
    return host == "img.513sjbz.com" or any(
        host == item.strip().lower() for item in extra.split(",")
    )


def _target(url, *, product=False):
    try:
        parsed = urlsplit(url)
        host = (parsed.hostname or "").lower().removesuffix(".")
    except ValueError:
        raise _Rejected("bad_host") from None
    if len(host) > 253 or not all(LABEL.fullmatch(label) for label in host.split(".")):
        raise _Rejected("bad_host")
    if parsed.scheme != "https":
        raise _Rejected("bad_scheme", host)
    if parsed.username is not None or not (_allowed(host) or (product and _product_host(host))):
        raise _Rejected("bad_host", host)
    try:
        port = parsed.port
    except ValueError:
        raise _Rejected("bad_port", host) from None
    if port not in (None, 443) or parsed.netloc.endswith(":"):
        raise _Rejected("bad_port", host)
    return host, (parsed.path or "/") + ("?" + parsed.query if parsed.query else "")


def _allowed_ip(host, ip, *, product=False):
    # Same-region DNS may resolve WeCom COS to a link-local VIP.
    if not product and ip.version == 4 and ip in COS_VIP_NETWORK:
        return ip != METADATA_IP and _is_wecom_cos_host(host)
    return (
        ip.is_global
        and not ip.is_multicast
        and not ip.is_reserved
        and not (ip.version == 6 and ip.is_site_local)
    )


class _PinnedHTTPS(http.client.HTTPSConnection):
    product = False

    def connect(self):
        # Resolve once and validate every address before any I/O.
        try:
            answers = socket.getaddrinfo(self.host, 443, type=socket.SOCK_STREAM)
            addresses = dict.fromkeys(
                ipaddress.ip_address(item[4][0]) for item in answers
            )
        except (OSError, ValueError):
            raise _Rejected("dns_error", self.host) from None
        if not addresses:
            raise _Rejected("dns_error", self.host)
        if not all(_allowed_ip(self.host, ip, product=self.product) for ip in addresses):
            raise _Rejected("non_global_ip", self.host)
        for ip in sorted(addresses, key=lambda ip: ip.version):
            try:
                raw_sock = socket.create_connection((str(ip), 443), timeout=5)
                try:
                    self.sock = self._context.wrap_socket(
                        raw_sock, server_hostname=self.host
                    )
                except Exception:
                    raw_sock.close()
                    raise
            except OSError as exc:
                last_error = exc
                continue
            self.sock.settimeout(5 if self.product else 15)
            return
        raise last_error


def _download(url, *, product=False):
    for _ in range(3):
        host, target = _target(url, product=product)
        status = "-"
        conn = _PinnedHTTPS(host, timeout=5)
        if product:
            conn.product = True
        try:
            conn.request("GET", target)
            with conn.getresponse() as response:
                status = response.status
                if status in (301, 302, 303, 307, 308):
                    location = response.headers.get("Location")
                    if not location:
                        raise _Rejected("bad_redirect", host, status)
                    url = urljoin(url, location)
                    continue
                if status != 200:
                    raise _Rejected("http_status", host, status)
                length = response.headers.get("Content-Length", "").strip()
                if length.isascii() and length.isdecimal():
                    digits = length.lstrip("0") or "0"
                    if len(digits) > len(str(LIMIT)) or int(digits) > LIMIT:
                        raise _Rejected("too_large", host, status)
                data = response.read(LIMIT + 1)
                if len(data) > LIMIT:
                    raise _Rejected("too_large", host, status)
                return data
        except _Rejected:
            raise
        except (OSError, http.client.HTTPException, ValueError):
            raise _Rejected("connect_error", host, status) from None
        finally:
            conn.close()
    raise _Rejected("too_many_redirects", host, status)


def _key(encoded):
    if not isinstance(encoded, str) or len(encoded) not in (43, 44):
        raise _Rejected("bad_aeskey")
    try:
        key = base64.b64decode(encoded + "=" * (-len(encoded) % 4), validate=True)
    except ValueError:
        raise _Rejected("bad_aeskey") from None
    if len(key) != 32:
        raise _Rejected("bad_aeskey")
    return key


def _decrypt(data, key):
    # WecomTeam/aibot-node-sdk src/crypto.ts decryptFile
    if not data or len(data) % 16:
        raise _Rejected("decrypt_error")
    decrypt = Cipher(algorithms.AES(key), modes.CBC(key[:16])).decryptor()
    data = decrypt.update(data) + decrypt.finalize()
    n = data[-1]
    if not 1 <= n <= 32 or data[-n:] != bytes([n]) * n:
        raise _Rejected("bad_padding")
    return data[:-n]


def read_photo(image):
    host = status = "-"
    try:
        url = image.get("url") if isinstance(image, dict) else None
        if not isinstance(url, str) or not url:
            raise _Rejected("missing_url")
        host, _ = _target(url)
        key = _key(image["aeskey"]) if "aeskey" in image else None
        data = _download(url)
        status = 200
        if key is not None:
            data = _decrypt(data, key)
        if data.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")) or (
            data.startswith(b"RIFF") and data[8:12] == b"WEBP"
        ):
            return data
        raise _Rejected("bad_magic")
    except _Rejected as exc:
        reason = exc.reason
        if exc.host != "-":
            host, status = exc.host, exc.status
    except Exception:  # noqa: BLE001 - never log signed request targets or keys
        reason = "decrypt_error" if status == 200 else "connect_error"
    logger.warning(
        "WeCom photo rejected: reason=%s host=%s status=%s", reason, host, status
    )
    return None
