"""One in-memory, selection-only OCR request. No product/OSS writes."""

import hashlib
import io
import json
import re
import threading
import zlib
from collections import deque
from contextlib import contextmanager
from time import monotonic
from urllib.parse import urlsplit

import requests
from PIL import Image

from . import ai_models
from .design_media import ResultCache, Timing

UPLOAD = (
    "https://mediakit.cn-beijing.volces.com/api/v1/tools-sync/request-media-upload-url"
)
MAX_BYTES = 8 * 1024 * 1024
_lock = threading.Lock()
_active = set()
_recent = deque()
_sessions = threading.local()
_cache = ResultCache(128, 8 * 1024 * 1024)


def _session():
    if not hasattr(_sessions, "client"):
        _sessions.client = requests.Session()
    return _sessions.client


def _check_chunks(data):
    # Pillow load() skips IDAT checksums. Check CRCs without reopening the image.
    view = memoryview(data)
    offset = 8
    while offset + 12 <= len(data):
        end = offset + 8 + int.from_bytes(view[offset : offset + 4], "big")
        if end + 4 > len(data) or zlib.crc32(view[offset + 4 : end]) != int.from_bytes(
            view[end : end + 4], "big"
        ):
            break
        if view[offset + 4 : offset + 8] == b"IEND":
            return
        offset = end + 4
    raise ValueError("无法读取 PNG 选区，请重新获取")


class RecognitionError(RuntimeError):
    pass


def validate_png(data, max_bytes=MAX_BYTES):
    if not data or len(data) > max_bytes:
        raise ValueError(f"选区预览为空或超过 {max_bytes // 1048576} MB，请缩小选区")
    try:
        with Image.open(io.BytesIO(data), formats=["PNG"]) as im:
            if max(im.size) > 2160 or min(im.size) < 4 or im.is_animated:
                raise ValueError("请重新选取素材，预览图每边须在 4 至 2160 像素之间")
            size = im.size
            _check_chunks(data)
            im.load()
    except (OSError, SyntaxError, Image.DecompressionBombError) as error:
        raise ValueError("无法读取 PNG 选区，请重新获取") from error
    return size


def _post(url, key, body):
    response = _session().post(
        url,
        json=body,
        headers={"Authorization": "Bearer " + key},
        allow_redirects=False,
        timeout=(5, 40),
    )
    if response.status_code in (401, 403):
        raise RecognitionError("MediaKit 未授权，请管理员在 AI 模型设置中检查密钥")
    if response.status_code == 429:
        raise RecognitionError("MediaKit 额度不足或限流，请稍后核对")
    if response.status_code != 200:
        raise RecognitionError("MediaKit 请求失败，请稍后核对")
    result = response.json()
    if (
        not isinstance(result, dict)
        or result.get("success") is not True
        or not isinstance(result.get("result"), dict)
    ):
        raise RecognitionError("MediaKit 未返回有效结果")
    return result["result"]


def _upload(key, data, timing):
    with timing.measure("req_url"):
        slot = _post(UPLOAD, key, {})
    url = slot.get("upload_url")
    ref = slot.get("file_id")
    parsed = urlsplit(url) if isinstance(url, str) else None
    if (
        not parsed
        or parsed.scheme != "https"
        or parsed.username is not None
        or parsed.port not in (None, 443)
        or not (parsed.hostname or "").endswith((".volcvod.com", ".volces.com"))
        or slot.get("method") != "PUT"
        or slot.get("upload_headers")
        or not isinstance(ref, str)
        or not ref.startswith("mediakit://")
    ):
        raise RecognitionError("MediaKit 上传授权异常，已停止")
    # The vendor's signed PUT URL does not need the API credential.
    with timing.measure("put"):
        response = requests.put(
            url,
            data=data,
            headers={"Content-Type": "image/png"},
            allow_redirects=False,
            timeout=(5, 25),
        )
    if not 200 <= response.status_code < 300:
        raise RecognitionError("上传选区失败，请检查 MediaKit 服务")
    return ref


def normalize(blocks, width, height):
    if not isinstance(blocks, list) or len(blocks) > 300:
        raise RecognitionError("识别结果异常或文字过多，请缩小选区")
    texts = {
        b["content"].strip()
        for b in blocks
        if isinstance(b, dict) and isinstance(b.get("content"), str)
    }
    lines = []
    for b in blocks:
        if not isinstance(b, dict) or not isinstance(b.get("content"), str):
            continue
        raw = b["content"].strip()
        if not raw:
            continue
        if len(raw) > 1000:
            raise RecognitionError("单行文字过长，请缩小选区")
        # The max model sometimes appends #2, #3... to repeated text.
        base = re.sub(r"#(?:[2-9]|[1-9]\d+)$", "", raw)
        text = base if base in texts else raw
        try:
            x1, y1, x2, y2 = (
                int(b[k])
                for k in (
                    "top_left_x",
                    "top_left_y",
                    "bottom_right_x",
                    "bottom_right_y",
                )
            )
        except (KeyError, TypeError, ValueError, OverflowError):
            continue
        left, right = sorted((x1, x2))
        top, bottom = sorted((y1, y2))
        if not (0 <= left < right <= width and 0 <= top < bottom <= height):
            continue
        lines.append({"text": text, "raw": raw, "box": [left, top, right, bottom]})
    if blocks and not lines:
        raise RecognitionError("文字没有有效位置，请缩小选区重试")
    return sorted(lines, key=lambda row: (row["box"][1], row["box"][0]))


@contextmanager
def media_key(db, user_id):
    with _lock:
        now = monotonic()
        while _recent and _recent[0][0] < now - 60:
            _recent.popleft()
        if (
            user_id in _active
            or len(_active) >= 3
            or sum(u == user_id for _, u in _recent) >= 12
        ):
            raise ai_models.Conflict("处理请求过于频繁，请稍后再试")
        _active.add(user_id)
        _recent.append((now, user_id))
    try:
        with db.transaction() as cur:
            cur.execute(
                "SELECT provider, encrypted_key FROM ai_model_connection WHERE provider='mediakit'"
            )
            row = cur.fetchone()
            if not row or not row["encrypted_key"]:
                raise ai_models.KeyUnavailable("请管理员先配置 MediaKit 密钥")
            key = ai_models._open(row)
        yield key
    except requests.Timeout:
        raise RecognitionError("处理超时，结果待核对，未自动重试") from None
    except (requests.RequestException, ValueError):
        raise RecognitionError("MediaKit 通信异常，未自动重试") from None
    finally:
        with _lock:
            _active.discard(user_id)


def recognize(db, data, user_id, timing=None):
    timing = timing or Timing()
    with timing.measure("decode"):
        with timing.measure("validate"):
            width, height = validate_png(data)
        cache_key = (hashlib.sha256(data).digest(), "max", "spotting")
    with _cache.lookup(cache_key) as cached:
        if cached is not None:
            timing.values["cache_hit"] = 1
            return json.loads(cached)
        with media_key(db, user_id) as key:
            with timing.measure("upload"):
                ref = _upload(key, data, timing)
            with timing.measure("infer"):
                result = _post(
                    ai_models.MEDIA_URLS["ocr"],
                    key,
                    {"image_url": ref, "tool_version": "max", "task_type": "spotting"},
                )
                output = {
                    "width": width,
                    "height": height,
                    "lines": normalize(result.get("ocr_result"), width, height),
                }
            _cache.store(cache_key, json.dumps(output).encode())
            return output
