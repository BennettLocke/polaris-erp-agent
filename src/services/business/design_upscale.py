"""Confirmed MediaKit enlargement of one local Illustrator selection."""

import io
from threading import BoundedSemaphore
from time import monotonic
from urllib.parse import urlsplit

import requests
from PIL import Image

from . import ai_models, design_ocr

MAX_BYTES = 10 * 1024 * 1024
MAX_PIXELS = 24_000_000
MAX_RESULT = 96 * 1024 * 1024
_slots = BoundedSemaphore(1)
_CDNS = (".volcvideo.com", ".volcvod.com", ".volces.com")


def options(width, height, multiple):
    if type(multiple) is not int or multiple not in (2, 4):
        raise ValueError("请选择 2 倍或 4 倍")
    short, long = sorted((width, height))
    if short >= 256 and long <= 2048:
        settings = {
            "tool_version": "professional",
            "generative_enhance_mode": "fidelity_first",
        }
    elif 16 <= short <= 1440 and long <= 2160 and long * multiple <= 6144:
        settings = {"tool_version": "standard"}
    else:
        raise ValueError("图片尺寸不支持当前倍率，请换图或降低倍率")
    if width * height * multiple**2 > MAX_PIXELS:
        raise ValueError("放大结果超过 2400 万像素，请使用 2 倍")
    return {**settings, "multiple": multiple}


def _download(result, size):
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
    buf = io.BytesIO()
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
            if im.size != size or im.is_animated:
                raise design_ocr.RecognitionError("放大结果尺寸不符，未替换原图")
            im.verify()
        buf.seek(0)
        return buf
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise design_ocr.RecognitionError(
            "放大结果不是有效的 PNG，未替换原图"
        ) from None


def enlarge(db, data, user_id, multiple):
    width, height = design_ocr.validate_png(data, MAX_BYTES)
    params = options(width, height, multiple)
    if not _slots.acquire(blocking=False):
        raise ai_models.Conflict("正在处理另一张高清图片，请稍后再试")
    try:
        with design_ocr.media_key(db, user_id) as key:
            params["image_url"] = design_ocr._upload(key, data)
            result = design_ocr._post(ai_models.MEDIA_URLS["upscale"], key, params)
            return _download(result, (width * multiple, height * multiple))
    finally:
        _slots.release()
