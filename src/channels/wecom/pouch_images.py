"""One mobile comparison or confirmation card per private pouch reply."""

import base64
import hashlib
import io
import logging
import os
from concurrent.futures import ThreadPoolExecutor, wait
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

from . import media

_pool = ThreadPoolExecutor(max_workers=6, thread_name_prefix="pouch-preview")
FONT_DIR = Path(__file__).resolve().parents[3] / "assets/fonts/alibaba-puhui"
INK, MUTED, GREEN = "#142D40", "#50667A", "#007561"


@dataclass
class Preview:
    item: dict = field(repr=False)
    content: str = field(repr=False)


def price(hit):
    try:
        value = Decimal(str(hit.get("retail_price")))
        if value.is_finite() and 0 < value < 10**15:
            return f"¥{value:.2f}"
    except InvalidOperation:
        pass
    return "未设售价"


@lru_cache(maxsize=16)
def _font(size):
    from src.services.business.label_layout import font

    def candidates():
        override = os.getenv("WECOM_POUCH_FONT")
        if override:
            yield override, 0
        try:
            face = font(size)
            yield face.path, face.index
        except (ValueError, OSError):
            pass
        yield FONT_DIR / "AlibabaPuHuiTi-3-65-Medium.woff2", 0
        yield "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", 2
        yield "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc", 0
        yield "/System/Library/Fonts/PingFang.ttc", 0
        yield "/System/Library/Fonts/Hiragino Sans GB.ttc", 0
        yield "/System/Library/Fonts/STHeiti Medium.ttc", 0

    for path, index in candidates():
        try:
            face = ImageFont.truetype(str(path), size, index=index)
            if bytes(face.getmask("泡")) != bytes(face.getmask("袋")):
                return face
        except OSError:
            continue
    raise ValueError("missing Chinese font")


def _photo(url):
    with Image.open(io.BytesIO(media._download(url, product=True))) as source:
        if source.width * source.height > 24_000_000:
            raise ValueError("oversized preview")
        source.thumbnail((420, 520), Image.Resampling.LANCZOS)
        return ImageOps.exif_transpose(source).convert("RGBA")


def _photos(hits):
    jobs = [_pool.submit(_photo, hit.get("image_url") or "") for hit in hits]
    done, pending = wait(jobs, timeout=5)
    for job in pending:
        job.cancel()
    return [
        job.result() if job in done and not job.exception() else None for job in jobs
    ]


def _lines(hit, colors):
    fields = [(hit["title"], 48, INK), (price(hit), 52, GREEN)]
    if colors:
        fields.extend(
            [
                (f"SPU {hit['spu_id']}", 34, MUTED),
                (f"将下架 {len(colors)} 个在架 SKU", 38, "#AB4428"),
                ("色号  " + "、".join(colors), 34, INK),
            ]
        )
    else:
        matched = "、".join(c["color"] or c["sku_no"] for c in hit["matched_colors"])
        status = "在架" if hit["is_listed"] else "已下架"
        fields.extend(
            [
                (
                    f"SPU {hit['spu_id']}    SKU {hit['sku_no'] or hit['sku_id']}",
                    32,
                    MUTED,
                ),
                (f"色号  {matched}", 34, INK),
                (f"匹配度 {hit['score_pct']}%   ·   {status}", 34, GREEN),
            ]
        )
    for text, size, color in fields:
        face = _font(size)
        line = ""
        for char in text.replace("\n", " ").replace("\r", " "):
            if line and face.getlength(line + char) > 510:
                yield line, face, color, size + 14
                line = ""
            line += char
        yield line, face, color, size + 24


def render(hits, photos, hint, colors=None):
    rows = [list(_lines(hit, colors)) for hit in hits]
    heights = [max(480, sum(line[3] for line in row) + 56) for row in rows]
    height = 124 + sum(h + 24 for h in heights) + 88
    if height > 8000:
        raise ValueError("card too tall")
    card = Image.new("RGB", (1080, height), "#EFF4F6")
    draw = ImageDraw.Draw(card)
    title = "确认下架" if colors else "泡袋识别"
    draw.text((48, 62), title, font=_font(48), fill=INK, anchor="lm", stroke_width=1)
    summary = "请核对以下商品" if colors else f"{len(hits)} 款匹配商品"
    draw.text((1032, 62), summary, font=_font(32), fill=MUTED, anchor="rm")
    top = 124
    for index, (row, h, photo) in enumerate(zip(rows, heights, photos), 1):
        draw.rounded_rectangle((28, top, 1052, top + h), 32, fill="white")
        middle = top + h // 2
        draw.rounded_rectangle((52, top + 24, 484, top + h - 24), 20, fill="#F6F8FA")
        if photo is None:
            draw.text(
                (268, middle), "暂无主图", font=_font(34), fill=MUTED, anchor="mm"
            )
        else:
            fitted = ImageOps.contain(
                photo, (420, min(520, h - 56)), Image.Resampling.LANCZOS
            )
            card.paste(
                fitted, (268 - fitted.width // 2, middle - fitted.height // 2), fitted
            )
        if not colors:
            draw.rounded_rectangle((60, top + 32, 148, top + 120), 20, fill=INK)
            draw.text(
                (104, top + 76),
                str(index),
                font=_font(58),
                fill="white",
                anchor="mm",
                stroke_width=1,
            )
        y = middle - sum(line[3] for line in row) // 2 + 6
        for text, face, color, advance in row:
            draw.text(
                (516, y),
                text,
                font=face,
                fill=color,
                anchor="lt",
                stroke_width=int(face.size >= 48),
            )
            y += advance
        top += h + 24
    draw.text((540, top + 26), hint, font=_font(32), fill=MUTED, anchor="mm")
    for quality in (85, 80, 74, 66, 56, 45):
        buffer = io.BytesIO()
        card.save(buffer, "JPEG", quality=quality, optimize=True)
        if buffer.tell() < 400_000:
            return buffer.getvalue()
    raise ValueError("card too large")


def prepare(hits, hint, *, colors=None, content=""):
    try:
        jpeg = render(hits, _photos(hits), hint, colors)
        image = {
            "base64": base64.b64encode(jpeg).decode("ascii"),
            "md5": hashlib.md5(jpeg, usedforsecurity=False).hexdigest(),
        }
        return Preview({"msgtype": "image", "image": image}, content)
    except Exception as exc:  # noqa: BLE001 - keep text fallback free of transport details
        logging.getLogger(__name__).warning(
            "WeCom card unavailable (%s)", type(exc).__name__
        )
        return None
