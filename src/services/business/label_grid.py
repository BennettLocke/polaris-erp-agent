"""60 x 40 mm retail labels. All text is typeset at native proportions."""
import re
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from .label_layout import DPI, font, px


@lru_cache(maxsize=64)
def latin(size, bold):
    name = "Bold" if bold else "Regular"
    for path in ["C:/Windows/Fonts/arialbd.ttf" if bold else "C:/Windows/Fonts/arial.ttf",
                 f"/usr/share/fonts/truetype/liberation/LiberationSans-{name}.ttf",
                 f"/usr/share/fonts/truetype/liberation2/LiberationSans-{name}.ttf"]:
        if Path(path).is_file():
            return ImageFont.truetype(path, size)
    return font(size, bold)


def palette(sku):
    current = sku["color"]
    values = [current, *(name for name in sku["colors"] if name != current)]
    return [v[:-1] if v.endswith("色") and len(v) > 1 else v or "-" for v in values]


def title_parts(sku):
    title = "".join(sku["title"].split())
    spec = "".join(sku["spec"].split())
    series, sep, suffix = title.lstrip("【").partition("】")
    plain = title.replace("【", "").replace("】", "")
    if spec and spec not in plain:
        plain += spec
    # Some products put the inventory code in brackets, not a series name.
    if sep and re.fullmatch(r"SJ\d+", series, re.I):
        return plain, ""
    if sep and suffix:
        return series, suffix.replace("【", "").replace("】", "")
    if spec and plain != spec and plain.endswith(spec):
        return plain.removesuffix(spec), spec
    return plain, ""


def draw_title(draw, text, sku, bounds, size, bold, error):
    left, top, right, bottom = bounds
    series, spec = title_parts(sku)
    title = series + spec
    if not title or len(title) > 30:
        raise ValueError(error)

    # Keep short codes such as PVC and numbers such as 30 on one line.
    names, sizes = (re.findall(r"[A-Za-z]+|[0-9]+|.", v) for v in (series, spec))
    box_bottom = bottom - 9
    available = box_bottom - top - 38
    unit = min(round(size*1.22), available / (len(names)*1.18 + len(sizes)*.75))
    small = min(55, round(unit*.70))
    if names and sizes and small >= 20 and max(map(len, names + sizes)) <= 4:
        middle = (left + right)//2
        height_each = round(small*1.10)
        box_top = box_bottom - height_each*len(sizes) - 26
        half = min((right-left)//2, max(33, round(small*.78)))
        draw.rounded_rectangle((middle-half, box_top, middle+half, box_bottom),
                               radius=16, outline=0, width=3)
        for i, char in enumerate(sizes):
            y = box_top + 13 + i*height_each
            text((middle-half+6, y, middle+half-6, y+height_each), char, small, bold)
        space = box_top - 16 - top
        step = min(unit*(1.45 if len(names) == 2 else 1.16), space/len(names))
        start = top + (space-step*len(names))/2
        for i, char in enumerate(names):
            y = start + i*step
            text((left, round(y), right, round(y+step)), char, round(min(unit, step*.93)), bold)
        return

    # Unsplit or unusually long titles: center short names, read long ones right to left.
    cols = 1 if len(title) <= 12 else 2
    rows = (len(title) + cols - 1) // cols
    cw = (right-left) / cols
    ch = min((bottom-top) / rows, size*(1.45 if rows == 2 else 1.16))
    start = top + (bottom-top-rows*ch)/2
    for i, char in enumerate(title):
        col, row = divmod(i, rows)
        x, y = left + (cols-col-1)*cw, start + row*ch
        text((round(x), round(y)+2, round(x+cw), round(y+ch)-2), char,
             min(size, round(ch*.82)), bold)


def draw_grid(t, sku):
    w, h = px(60), px(40)
    paper = Image.new("L", (w, h), 255)
    draw = ImageDraw.Draw(paper)
    pad = px(t["margin"])
    right, bottom = w - pad, h - pad
    width, height = w - 2 * pad, h - 2 * pad
    bold = t["bold"]
    pt = lambda key: round(t[key] * DPI / 72)
    error = f'{sku["title"]} {sku["color"]}：价签内容放不下，请缩短文字、减小边距或换模板'

    def text(box, value, size, strong=False, left=False, minimum=20):
        if not value:
            return
        x, y, r, b = box
        if len(value) > 160:
            raise ValueError(error)
        family = latin if value.isascii() else font
        while size >= minimum:
            face = family(size, strong)
            l0, t0, r0, b0 = face.getbbox(value)
            tw, th = r0 - l0, b0 - t0
            if tw <= r-x and th <= b-y:
                start = x if left else x + (r-x-tw)//2
                draw.text((start-l0, y+(b-y-th)//2-t0), value, fill=0, font=face)
                return
            size = min(size-1, round(size * min((r-x)/max(1, tw), (b-y)/max(1, th))))
        raise ValueError(error)

    # Ratios come from the approved 900 x 600 proof, excluding its 30 px margins.
    x1, x2 = (pad + round(width * x / 840) for x in (162, 507))
    y1, y2, y3, y4 = (pad + round(height * y / 540) for y in (90, 181, 304, 418))
    for line in [(x1, pad, x1, bottom), (x2, y3, x2, bottom), (x1, y4, x2, y4),
                 *((x1, y, right, y) for y in (y1, y2, y3))]:
        draw.line(line, fill=0, width=4)

    draw_title(draw, text, sku, (pad, pad, x1-10, bottom), pt("titleSize"), bold, error)

    start = x1 + round(width*.05)
    value_x = start + round(width*.22)
    for y, end, label in [(pad,y1,"编号："), (y1,y2,"尺寸："), (y2,y3,"颜色：")]:
        text((start, y+6, value_x-6, end-6), label, 42, left=True)
    text((value_x+8,pad+5,right,y1-5), sku["code"] or "-", 47, bold, left=True)
    text((value_x+8,y1+6,right,y2-6), sku["size"] or "-", 40, left=True)

    colors = palette(sku)
    # Measure complete color names; never truncate a multi-character color.
    for count in (1, 2):
        per_row = (len(colors)+count-1)//count
        groups = [colors[i:i+per_row] for i in range(0, len(colors), per_row)]
        rh = (y3-y2-12)//count
        for size in range(min(pt("colorSize"),rh-13), 21 if count == 2 else min(30,pt("colorSize"))-1, -1):
            widths = [[max(size, font(size,bold).getbbox(v)[2])+20 for v in group] for group in groups]
            if max(map(sum,widths)) <= right-value_x:
                break
        else:
            continue
        break
    else:
        raise ValueError(error)
    for row, group in enumerate(groups):
        x, y = value_x, y2+6+row*rh
        for i, (name, length) in enumerate(zip(group, widths[row])):
            selected = not row and not i and bool(sku["color"])
            if selected:
                half = min(rh-2, size+19)//2
                draw.rectangle((x, y+rh//2-half, x+length-1, y+rh//2+half), outline=0, width=4 if count == 1 else 3)
            text((x+6, y+4, x+length-6, y+rh-4), name, size, selected and bold)
            x += length + min(8, (right-value_x-sum(widths[row]))//len(group))

    pack = sku.get("pack")
    text((x1+10,y3+6,x2-10,y4-6), f'{pack}{sku["unit"]}/件' if pack else "-", 58)
    split = y4 + round((bottom-y4)*.60)
    text((x1+8,y4+6,x2-8,split if t["note"] else bottom), t["store"], 45)
    text((x1+8,split+3 if t["store"] else y4+6,x2-8,bottom-3), t["note"], pt("noteSize"))
    amount = sku["price"]
    if not t["zeros"] and "." in amount:
        amount = amount.rstrip("0").rstrip(".")
    # Price and unit sit on the same baseline. Only reduce font size, never stretch.
    unit = t["symbol"]
    for size in range(pt("priceSize"), 34, -1):
        number = latin(size, bold)
        unit_font = font(min(46, round(size*.4)))
        nl, nt, nr, nb = number.getbbox(amount, anchor="ls")
        ul, ut, ur, ub = unit_font.getbbox(unit, anchor="ls")
        full = nr-nl + (ur-ul+10 if unit else 0)
        high, low = min(nt, ut), max(nb, ub)
        if full <= right-x2-16 and low-high <= bottom-y3-14:
            x = x2 + (right-x2-full)//2
            baseline = (y3+bottom-high-low)//2
            draw.text((x-nl,baseline), amount, font=number, anchor="ls", fill=0)
            draw.text((x+nr-nl+10-ul,baseline), unit, font=unit_font, anchor="ls", fill=0)
            break
    else:
        raise ValueError(error)
    return paper

