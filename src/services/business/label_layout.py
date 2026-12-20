"""Price labels are rendered once in physical units; the agent prints the frozen PNG."""
import io
import math
import os
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

CLASSIC = dict(name="标准价签", layout="classic", width=60, height=40, margin=2, gap=1, align="left",
               titleSize=15, colorSize=12, priceSize=25, noteSize=9, symbol="¥",
               zeros=True, bold=True, code=True, store="", note="", rotate=False,
               order=["title", "color", "price", "code"])
DEFAULT = dict(CLASSIC, layout="grid", name="肆计竖排价签", store="肆计包装", note="Si Ji Bao Zhuang",
               titleSize=16, colorSize=12, priceSize=40, noteSize=6, zeros=False, symbol="元")
DPI = 300


def validate(template):
    if isinstance(template, dict) and "layout" not in template:
        template = dict(template, layout="classic")
    if not isinstance(template, dict) or set(template) != set(DEFAULT):
        raise ValueError("价签模板字段不完整，请重新加载")
    t = dict(template)
    if t["layout"] not in ("classic", "grid"):
        raise ValueError("价签版式无效")
    for key, limit in (("name", 24), ("symbol", 3), ("store", 32), ("note", 48)):
        if not isinstance(t[key], str) or len(t[key]) > limit or any(ord(ch) < 32 for ch in t[key]):
            raise ValueError("模板文字过长或包含换行")
        t[key] = t[key].strip()
    for key, low, high in (("width", 25, 110), ("height", 18, 150), ("gap", 0, 8),
                           ("margin", 0, 12), ("titleSize", 7, 40), ("colorSize", 7, 36),
                           ("priceSize", 10, 64), ("noteSize", 6, 24)):
        if type(t[key]) not in (float, int) or not low <= t[key] <= high:
            raise ValueError("纸张尺寸、边距、行距或字号超出范围")
    if not t["name"] or t["align"] not in ("left", "center", "right"):
        raise ValueError("请填写模板名并选择对齐方式")
    if any(type(t[k]) is not bool for k in ("zeros", "bold", "code", "rotate")):
        raise ValueError("模板选项无效")
    if not isinstance(t["order"], list) or sorted(map(str, t["order"])) != sorted(DEFAULT["order"]):
        raise ValueError("排版顺序不完整")
    if min(t["width"], t["height"]) - 2 * t["margin"] < 12:
        raise ValueError("可打印区域太小，请减小边距")
    if t["layout"] == "grid" and (t["width"], t["height"]) != (60, 40):
        raise ValueError("竖排版式使用 60 × 40 mm 纸张")
    return t


@lru_cache(maxsize=144)
def font(size, bold=False):
    for filename in [os.getenv("SJAGENT_LABEL_FONT"),
                     "C:/Windows/Fonts/msyhbd.ttc" if bold else None,
                     "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc" if bold else None,
                     "C:/Windows/Fonts/msyh.ttc",
                     Path(__file__).resolve().parents[3] / "assets/fonts/msyh.ttc",
                     "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
                     "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
                     "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"]:
        if filename and Path(filename).is_file():
            index = 2 if Path(filename).name.startswith("NotoSansCJK-") and str(filename).endswith(".ttc") else 0
            return ImageFont.truetype(str(filename), size, index=index)
    raise ValueError("缺少中文字体，请配置 SJAGENT_LABEL_FONT")


def px(mm):
    return round(mm * DPI / 25.4)


def render(template, sku):
    t = validate(template)
    if t["layout"] == "grid":
        from .label_grid import draw_grid
        image = draw_grid(t, sku)
    else:
        image = draw_classic(t, sku)
    if t["rotate"]:
        image = image.transpose(Image.Transpose.ROTATE_180)
    output = io.BytesIO()
    image.save(output, "PNG", dpi=(DPI, DPI))
    return output.getvalue()


def draw_classic(t, sku):
    w, h = px(t["width"]), px(t["height"])
    pad, gap = px(t["margin"]), px(t["gap"])
    width = w - 2 * pad
    amount = sku["price"] if t["zeros"] else sku["price"].rstrip("0").rstrip(".")
    title = sku["title"]
    spec = sku.get("spec")
    if spec and spec not in title:
        title += " " + spec
    texts = {"store": t["store"], "title": title, "color": sku["color"],
             "price": f'{t["symbol"]}{amount} / {sku["unit"]}',
             "code": sku["code"] if t["code"] else "", "note": t["note"]}
    # Keep mandatory fields intact, with at most two lines for a long title.
    lines = []
    for key in ["store", *t["order"], "note"]:
        text = texts[key]
        if not text:
            continue
        if len(text) > 160:
            raise ValueError("文字过长：" + text[:25])
        size = t.get(key + "Size", t["noteSize"])
        stroke = 2 if t["bold"] and key in ("price", "title") else 0
        for pt in range(round(size), math.ceil(size * 0.70) - 1, -1):
            face = font(round(pt * DPI / 72))
            parts = [text]
            if key == "title" and face.getlength(text) + 2 * stroke > width:
                mid = min(range(1, len(text)), key=lambda n: abs(face.getlength(text[:n]) -
                          face.getlength(text[n:])), default=len(text))
                parts = [text[:mid].strip(), text[mid:].strip()]
            boxes = [face.getbbox(p, stroke_width=stroke) for p in parts]
            if all(x2 - x1 <= width for x1, _, x2, _ in boxes):
                lines.extend((p, face, stroke, box) for p, box in zip(parts, boxes))
                break
        else:
            raise ValueError(f'{sku["title"]}：文字超宽，请减小字号或换模板')
    total = sum(box[3] - box[1] for _, _, _, box in lines) + gap * (len(lines) - 1)
    if total > h - pad * 2:
        raise ValueError(f'{sku["title"]}：内容超高，请减少行距、字号或换模板')
    image = Image.new("L", (w, h), 255)
    draw = ImageDraw.Draw(image)
    y = (h - total) // 2
    for content, face, stroke, (left, top, right, bottom) in lines:
        room = width - (right - left)
        x = pad + {"left": 0, "center": room // 2, "right": room}[t["align"]]
        draw.text((x - left, y - top), content, fill=0, font=face, stroke_width=stroke)
        y += bottom - top + gap
    return image

