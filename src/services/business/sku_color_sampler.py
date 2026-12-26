"""Sample SKU photos using the same bins and thresholds as product-model-sampling.ts."""
from collections import Counter, defaultdict
from colorsys import rgb_to_hsv
from io import BytesIO
import json
from math import ceil, dist, exp, sqrt
import re
from urllib.parse import urlsplit

from PIL import Image
import requests

from . import flat_design

HINTS = (("[咖棕褐]", 26), ("[橙桔橘]", 25), ("[黄金]", 45), ("粉", 340), ("[红朱]", 355),
         ("青|孔雀|湖蓝", 180), ("[蓝靛]", 211), ("绿", 130), ("紫", 280))
MAX_BYTES = 8 * 1024 * 1024


def hue(pixel):
    return rgb_to_hsv(*pixel)[0] * 360


def gap(a, b):
    return abs((a - b + 180) % 360 - 180)


def average(pixels):
    return tuple(sum(c) / len(pixels) for c in zip(*pixels))


def load_draft(raw):
    return json.loads(raw) if isinstance(raw, str) else raw or {}


def extract(image, name):
    """Return hex, hue validation and confidence. Never synthesize a color from a name."""
    hint = next((v for pattern, v in HINTS if re.search(pattern, name)), None)
    neutral = hint is None and bool(re.search("[黑白灰银]", name))
    brown = hint == 26
    if image.width * image.height > 20_000_000:
        raise ValueError("图片过大")
    image.thumbnail((960, 960))
    w, h = image.size
    pixels = image.convert("RGBA").load()
    stride = max(1, int(sqrt(w*h/36000)))
    border, sides, samples = Counter(), defaultdict(set), []
    for y in range(0, h, stride):
        for x in range(0, w, stride):
            r, g, b, a = pixels[x, y]
            if a < 210:
                continue
            key = r >> 5, g >> 5, b >> 5
            margins = (x/w, 1-x/w, y/h, 1-y/h)
            if min(margins) < .065:
                border[key] += 1
                sides[key].update(i for i, m in enumerate(margins) if m < .065)
            elif x+1 < w and y+1 < h:
                texture = abs(g-pixels[x+1, y][1]) + abs(g-pixels[x, y+1][1])
                samples.append((key, (r, g, b), min(margins), texture))
    edges = sum(border.values())
    scores, groups = Counter(), defaultdict(list)
    for key, p, center, texture in samples:
        top = max(p)
        spread = top - min(p)
        saturation = spread/max(1, top)
        if neutral:
            if spread > 48 or ("黑" in name and top > 106) or ("白" in name and top < 165):
                continue
        elif top < 25 or spread < 12 or saturation < .12 or (brown and top > 171):
            continue
        diff = gap(hue(p), hint) if hint is not None else 0
        bg = border[key]/edges if len(sides[key]) >= 3 else 0
        if diff > (18 if brown else 54) or bg > .05:
            continue
        weight = min(1, center*5)*(1+min(18, texture)/8)/(1+75*bg)
        scores[key] += weight * (1 if neutral else (.2+saturation)**2) * exp(-(diff/32)**2)
        groups[key].append(p)
    if not scores:
        raise ValueError("未识别到盒面颜色")
    ranked = scores.most_common()
    best, score = ranked[0]
    base = average(groups[best])
    cluster = [p for k, _ in ranked for p in groups[k] if dist(p, base) < (48 if brown else 80)
               and (neutral or gap(hue(p), hue(base)) < 14)]
    cluster.sort(key=lambda p: .299*p[0]+.587*p[1]+.114*p[2])
    n, count = len(cluster), len(samples)+edges
    if not n:
        raise ValueError("无有效聚类")
    tone = tuple(int(c+.5) for c in average(cluster[n//2:ceil(n*.62)]))
    valid = (gap(hue(tone), hint) <= (23 if brown else 45) and max(tone)-min(tone) >= 12
             if hint is not None else not neutral or max(tone)-min(tone) < 48)
    uncertain = (n < count*.045 or score < count*.007 or (hint is not None and gap(hue(base), hint) > 35)
                 or (not neutral and hint is None and len(ranked) > 1 and ranked[1][1] > score*.8))
    return "#%02X%02X%02X" % tone, valid, not uncertain


def download(url):
    from src.engine.native_db import _normalize_public_image_url
    url = _normalize_public_image_url(url)
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.netloc != "img.513sjbz.com":
        raise ValueError("非商品图域名")
    with requests.get(url, timeout=(3, 6), stream=True, allow_redirects=False) as response:
        if response.status_code != 200:
            raise ValueError("读取失败")
        data = BytesIO()
        for chunk in response.iter_content(65536):
            if data.tell()+len(chunk) > MAX_BYTES:
                raise ValueError("文件过大")
            data.write(chunk)
        data.seek(0)
        return data


def sample_product(db, spu, *, apply=False, actor=None, local=None, only_flat=False):
    rows = db.query("""SELECT s.id,s.color,s.main_image_url,fd.setting_value AS draft
        FROM product_sku s LEFT JOIN system_setting fd ON fd.setting_key=CONCAT(%s,s.spu_id)
        WHERE s.spu_id=%s AND s.deleted_at IS NULL ORDER BY s.id""", (flat_design.PREFIX, spu))
    saved = load_draft(rows[0]["draft"]) if rows else {}
    colors = dict(saved.get("sku_colors", {}))
    changes, report = {}, []
    for row in rows:
        key, url = str(row["id"]), row["main_image_url"]
        name = row["color"] or ""
        if key in colors:
            report.append((key, name, colors[key], "已有", "保留"))
            continue
        try:
            with Image.open(local[url] if local is not None else download(url)) as image:
                value, valid, confident = extract(image, name)
            if valid and confident:
                changes[key] = value
            report.append((key, name, value, "通过" if valid else "未通过",
                           ("写入" if apply else "预览") if key in changes else "待人工确认"))
        except Exception as exc:
            report.append((key, name, "-", "未校验", "跳过 "+type(exc).__name__))
    if apply and changes:
        with db.transaction() as cur:
            cur.execute("""SELECT id FROM product_spu WHERE id=%s AND deleted_at IS NULL
                        AND product_type NOT IN ('bag','bubble_bag') FOR UPDATE""", (spu,))
            if not cur.fetchone():
                raise ValueError("商品已删除或泡袋不支持平面配色")
            if only_flat:
                cur.execute("""SELECT a.id FROM product_model_binding b JOIN product_model_asset a
                    ON a.id=b.model_asset_id AND a.deleted_at IS NULL WHERE b.spu_id=%s""", (spu,))
                if cur.fetchone():
                    raise ValueError("已绑定模型")
            cur.execute("""SELECT id,main_image_url,color FROM product_sku
                WHERE spu_id=%s AND deleted_at IS NULL FOR UPDATE""", (spu,))
            current = {str(r["id"]): (r["main_image_url"], r["color"]) for r in cur.fetchall()}
            if any(current.get(str(r["id"])) != (r["main_image_url"], r["color"]) for r in rows):
                raise ValueError("规格已更新，请重试")
            colors.update(changes)
            flat_design.save(cur, spu, dict(revision=saved.get("revision", 0),
                             faces=saved.get("faces", []), sku_colors=colors), actor)
    return report
