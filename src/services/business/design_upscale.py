"""Confirmed MediaKit enlargement of a selected image."""

import hashlib
import io
import re
from contextlib import ExitStack
from tempfile import SpooledTemporaryFile
from threading import BoundedSemaphore
from time import monotonic
from urllib.parse import urlsplit

import requests
from PIL import Image

from . import ai_models, design_ocr
from .design_media import ResultCache, Timing

MAX_BYTES = 10 * 1024 * 1024
MAX_PIXELS = 8192 * 8192
MAX_RESULT = 272 * 1024 * 1024
_slots = BoundedSemaphore(1)
_cache = ResultCache(16, 64 * 1024 * 1024)
_CDNS = (".volcvideo.com", ".volcvod.com", ".volces.com")


def parse_multiple(value):
    raw = str(value)
    if (
        not re.fullmatch(r"[1-9][0-9]?(?:\.[0-9]{1,2})?", raw)
        or not 1 < float(raw) <= 30
    ):
        raise ValueError("请输入 1.01 至 30 倍，最多两位小数")
    factor = float(raw)
    return int(factor) if factor.is_integer() else factor


def options(width, height, multiple):
    multiple = parse_multiple(multiple)
    # Round each edge up for preflight, even if the service rounds it down.
    hundredths = round(multiple * 100)
    short, long = sorted((width, height))
    output_long = (long * hundredths + 99) // 100
    output_short = (short * hundredths + 99) // 100
    if short >= 256 and long <= 2048 and output_long <= 10240:
        settings = {
            "tool_version": "professional",
            "generative_enhance_mode": "fidelity_first",
        }
    elif 16 <= short <= 1440 and long <= 2160 and multiple <= 8 and output_long <= 6144:
        settings = {"tool_version": "standard"}
    else:
        raise ValueError("图片尺寸不支持当前倍率，请换图或降低倍率")
    if output_long * output_short > MAX_PIXELS:
        raise ValueError("放大结果超过像素上限，请降低倍率")
    return {**settings, "multiple": multiple}


def _download(result, original_size, multiple):
    url = result.get("image_url")
    parts = urlsplit(url) if isinstance(url, str) else None
    if (
        not parts
        or parts.scheme != "https"
        or parts.username is not None
        or parts.port not in (None, 443)
        or not (parts.hostname or "").endswith(_CDNS)
    ):
        raise design_ocr.RecognitionError("放大服务未返回可信的图片地址，未自动重试")
    # Neither the vendor key nor the user's website session goes to the result CDN.
    deadline = monotonic() + 30
    with ExitStack() as stack:
        buf = stack.enter_context(SpooledTemporaryFile(max_size=8 * 1024 * 1024))
        with requests.get(
            url, stream=True, allow_redirects=False, timeout=(5, 20)
        ) as response:
            if response.status_code != 200:
                raise design_ocr.RecognitionError("放大结果下载失败，请先核对用量")
            for chunk in response.iter_content(128 * 1024):
                if buf.tell() + len(chunk) > MAX_RESULT or monotonic() > deadline:
                    raise design_ocr.RecognitionError("结果过大或下载超时，未自动重试")
                buf.write(chunk)
        try:
            buf.seek(0)
            with Image.open(buf, formats=["PNG"]) as im:
                # Fractional pixels may be rounded either way; whole pixels must be exact.
                hundredths = round(multiple * 100)
                if im.is_animated or any(
                    abs(actual * 100 - original * hundredths) >= 100
                    for actual, original in zip(im.size, original_size)
                ):
                    raise design_ocr.RecognitionError("放大结果尺寸不符，未替换原图")
                im.verify()
            buf.seek(0)
            stack.pop_all()  # The HTTP response now owns and closes the file.
            return buf
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            raise design_ocr.RecognitionError(
                "放大结果不是有效的 PNG，未替换原图"
            ) from None


def enlarge(db, data, user_id, multiple, timing=None):
    timing = timing or Timing()
    with timing.measure("decode"):
        width, height = design_ocr.validate_png(data, MAX_BYTES)
        params = options(width, height, multiple)
        cache_key = (
            hashlib.sha256(data).digest(),
            params["multiple"],
            params["tool_version"],
        )
    with _cache.lookup(cache_key) as cached:
        if cached is not None:
            timing.values["cache_hit"] = 1
            return io.BytesIO(cached)
        if not _slots.acquire(blocking=False):
            raise ai_models.Conflict("正在处理另一张高清图片，请稍后再试")
        try:
            with design_ocr.media_key(db, user_id) as key:
                with timing.measure("upload"):
                    params["image_url"] = design_ocr._upload(key, data)
                with timing.measure("infer"):
                    result = design_ocr._post(
                        ai_models.MEDIA_URLS["upscale"], key, params
                    )
                with timing.measure("download"):
                    image = _download(result, (width, height), params["multiple"])
                    if image.seek(0, io.SEEK_END) <= _cache.max_bytes:
                        image.seek(0)
                        _cache.store(cache_key, image.read())
                    image.seek(0)
                    return image
        finally:
            _slots.release()
