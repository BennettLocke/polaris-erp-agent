"""Read poster labels, refine lid boundaries, then independently check the actual square."""
import base64
import io
import json
import logging
import math
import re
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import lru_cache
from threading import Lock

import cv2
import numpy as np
from PIL import Image, ImageOps

READ = """只输出一行JSON。看茶礼盒海报，先看上方系列、右上角小字标签和底部参数表，按原文提取，不猜。格式 {"系列":"","款式":"","颜色":"","全部颜色":[],"尺寸":"","装箱":"","状态":"","框":[],"依据":""}。颜色只填本张标签所写的单个颜色，不能凭视觉猜，全部颜色从下方抄录。款式如长泡半斤。尺寸含单位，装箱含单位。状态只选：打开（掀盖露出内装或盒腔）、合盖、细节（文字标细节展示或局部）、其他。框仅打开时填完整打开礼盒的轴对齐最小外接矩形[xmin,ymin,xmax,ymax]，从图片左上到右下各轴独立归一化为0-1000，包括翘起盖子最高点、盒身底部四角，不含背景装饰与文字。依据用15字以内描述。缺失留空。"""
CHECK = """独立检查正方形茶礼盒商品图，只输出JSON：{"完整开盒":true,"文字残留":false,"视觉色":"","说明":""}。主体须是敞开且内装可见，盖子、底角均未切断。文字残留指额外海报标题或参数，不算盒上标志。视觉色只看主体盒盖最大一块内侧的颜色，忽略金色包装袋、铜色侧翼、外盒底和背景；选红色、黄色、橙色、蓝色（含青绿）、咖色、黑色或未知。说明20字以内概述主体裁切或干扰情况。"""


def jpeg(im, limit, quality=96):
    im.thumbnail((limit, limit), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.convert("RGB").save(buf, "JPEG", quality=quality, subsampling=0)
    return buf.getvalue()


log = logging.getLogger("gift")
WORKERS = 5
_client_lock = Lock()


@lru_cache(maxsize=1)
def vision_client():
    from langchain_anthropic import ChatAnthropic
    from src.core.config import get_config

    config = get_config()
    # The SDK retries by default. Keep a single retry budget including invalid JSON.
    return ChatAnthropic(model=config.llm_model, anthropic_api_key=config.llm_api_key,
                         base_url=config.llm_base_url, max_tokens=config.llm_max_tokens,
                         temperature=0.1, timeout=25, max_retries=0)


class VisionError(Exception):
    """Only safe, locally generated summaries can cross the task boundary."""


def ask(data, prompt, *, locate_only=False):
    from langchain_core.messages import HumanMessage
    msg = HumanMessage(content=[
        dict(type="image", source=dict(type="base64", media_type="image/jpeg", data=base64.b64encode(data).decode())),
        dict(type="text", text=prompt)])
    allow_fast = True
    for attempt in range(2):
        try:
            if locate_only:
                from src.core.llm import get_llm
                client = get_llm()
            else:
                # Serialize cold initialization only. Inference stays concurrent.
                with _client_lock:
                    client = vision_client()
            model = str(getattr(client, "model", "")).lower()
            if allow_fast and (model.startswith("mimo-v2.6") or (not locate_only and model == "mimo-v2.5-pro")):
                client = client.bind(thinking={"type": "disabled"}, max_tokens=256 if locate_only else 768)
            result = client.invoke([msg]).content
            out = result if isinstance(result, str) else "".join(x["text"] for x in result if x.get("type") == "text")
            obj = json.loads(out[out.index("{"):out.rindex("}")+1])
            if isinstance(obj, dict) and obj:
                return obj
            raise ValueError()
        except Exception as exc:
            # Some gateways reject thinking overrides. Retry once with their defaults.
            if getattr(exc, "status_code", None) == 400:
                allow_fast = False
            kind = type(exc).__name__
            reason = ("请求超时" if "Timeout" in kind else "上游限流" if kind == "RateLimitError"
                      else "返回格式异常" if isinstance(exc, ValueError) else "服务异常")
            log.warning("vision attempt=%d error=%s", attempt + 1, kind)
            if not attempt:
                time.sleep(0.5)
    if locate_only:
        return {}
    raise VisionError(reason)


def square(path, rect):
    x, y, length = rect
    with Image.open(path) as src:
        return ImageOps.exif_transpose(src).crop((x, y, x+length, y+length))


def valid_box(r):
    box = r.get("框")
    return (r.get("状态") == "打开" and isinstance(box, list) and len(box) == 4
            and all(type(x) in (int, float) and 0 <= x <= 1000 for x in box)
            and box[2]-box[0] >= 480 and box[3]-box[1] >= 260)


def refine(path, peers):
    with Image.open(path) as src:
        im = ImageOps.exif_transpose(src)
        w, h = im.size
        if w >= h:
            return [max(0, min(w-h, round(sum(peers[0][::2])*w/2000-h/2))), 0, h]
        median = np.median(peers, axis=0)
        top, bottom = [round(y*h/w) for y in median[[1,3]]]
        view = im.resize((1000, round(h*1000/w))).convert("RGB")
        lum = cv2.cvtColor(np.asarray(view), cv2.COLOR_RGB2GRAY)
    lines=cv2.createLineSegmentDetector().detect(lum)[0]
    ends=[]
    for x,y,a,b in lines[:,0] if lines is not None else []:
        if math.hypot(x-a,y-b)<95 or abs(y-b)<12: continue
        ends.extend([round(t) for t in (y,b)])
    high=[v for v in ends if top-55<=v<=top+40]
    low=[v for v in ends if bottom-40<=v<=bottom+48]
    if high:top=min(high)
    if low:bottom=max(low)

    y = max(0, min(h-w, round((top+bottom-1000)*w/2000)))
    return [0,y,w]


def lid(tile):
    img = cv2.cvtColor(cv2.imdecode(np.frombuffer(tile,np.uint8),1),cv2.COLOR_BGR2HSV)
    img = cv2.resize(img, (540,540))
    h,s,v=np.median(img[170:235,270:395],axis=(0,1))
    if v<70 and s<70:return '黑色'
    if 75<=h<=120:return '蓝色'
    if v<150 and h<25:return '咖色'
    if s<80:return ''
    if 15<=h<=35:return '黄色'
    if 6<=h<15:return '橙色'
    if h<6 or h>=163:return '红色'
    return ''


def dimensions(v):
    m = re.fullmatch(r"(\d+(?:\.\d+)?)[x×*](\d+(?:\.\d+)?)[x×*](\d+(?:\.\d+)?)(cm|mm|厘米|毫米)", re.sub(r"\s", "", v).lower())
    if m:
        return tuple(round(float(x)*(10 if m[4] in ("cm","厘米") else 1), 2) for x in m.groups()[:3])


def case_pack(v):
    text = re.sub(r"^(?:装箱(?:数|量|规格)?|件规)[:：]?", "", re.sub(r"\s", "", v))
    match = (re.fullmatch(r"(\d{1,5})[套个][/／][件箱]", text) or
             re.fullmatch(r"[1一每][件箱](?:装|[:：=])?(\d{1,5})[套个]", text))
    return (int(match[1]) or None) if match else None


def color(v):
    return v+"色" if len(v)==1 else v


def palette_key(value):
    # Each poster casts one vote, whether the model returned a list or a joined label.
    labels = [value] if isinstance(value, str) else value
    if not isinstance(labels, list):
        return ()
    return tuple(sorted({color(part.strip()) for label in labels if isinstance(label, str)
                         for part in re.split(r"[/／、,，;；|｜]", label) if part.strip()}))


def series_conflict(raw):
    names, suffixes = set(), set()
    for row in raw:
        label = row.get("系列", "").strip()
        if not label:
            continue
        # A romanized subtitle can be omitted. Two distinct subtitles still need review.
        match = re.fullmatch(r"([\u3400-\u9fff]+)(?:\s*[-－–—]\s*|\s+)([A-Za-z]+(?:\s+[A-Za-z]+)*)", label)
        if match:
            label = match[1]
            suffixes.add("".join(match[2].split()).upper())
        names.add(label)
    return len(names)>1 or len(suffixes)>1


def style(v):
    for word, name in (("半斤","半斤"),("三小盒","3小盒"),("3小盒","3小盒"),("六小盒","6小盒"),("6小盒","6小盒"),
                       ("二三两","二三两"),("三两","三两"),("二两","二两"),("一两","一两"),("五格","五格")):
        if word in v:
            return name
    return ""


def run_stage(data, directory, status, items, operation, progress):
    def timed(photo):
        start = time.monotonic()
        try:
            return operation(photo)
        except VisionError as exc:
            return {"error": str(exc)}
        except OSError as exc:
            log.warning("gift image error=%s", type(exc).__name__)
            return {"error": "图片读取失败"}
        finally:
            log.info("gift task=%s stage=%s photo=%s elapsed=%.2fs",
                     directory.name, status, photo["i"], time.monotonic() - start)

    data["progress"] = {"done": 0, "total": len(items)}
    progress(status)
    with ThreadPoolExecutor(WORKERS) as pool:
        futures = {pool.submit(timed, p): p for p in items}
        for future in as_completed(futures):
            # Only the worker thread mutates the JSON snapshot or touches the DB.
            photo = futures[future]
            result = future.result()
            if "error" in result:
                log.warning("gift task=%s stage=%s photo=%s error=%s",
                            directory.name, status, photo["i"], result["error"])
                if status == "reading":
                    result.update(state="识别失败", raw={})
            photo.update(result)
            data["progress"]["done"] += 1
            progress(status)


def reset_results(data):
    for key in ("form", "palette", "notes", "progress"):
        data.pop(key, None)
    for p in data["photos"]:
        for key in ("state", "raw", "error", "hint", "rect", "verified", "check"):
            p.pop(key, None)


def recognize(data, directory, categories, progress):
    reset_results(data)
    photos = data["photos"]
    notes = []
    def scan(p):
        r = ask((directory / (str(p["i"])+".view")).read_bytes(), READ)
        raw = {k:v.strip()[:80] for k,v in r.items() if isinstance(v,str) and k != "框"}
        if isinstance(r.get("全部颜色"), list):
            raw["全部颜色"] = [color(x.strip()) for x in r["全部颜色"] if isinstance(x,str) and x.strip()][:30]
        if valid_box(r):
            raw["框"] = r["框"]
        if raw.get("状态") not in ("打开","合盖","细节","其他"):
            raise VisionError("未识别到图片状态")
        return dict(raw=raw, state=raw["状态"])

    run_stage(data, directory, "reading", photos, scan, progress)
    if all(p.get("error") for p in photos):
        raise VisionError("全部图片识别失败：" + photos[0]["error"])
    raw = [p["raw"] for p in photos]
    def vote(key, fn, label):
        counts = Counter(v for r in raw if (v := fn(r.get(key,""))))
        if len(counts)!=1 or max(counts.values(),default=0)<2:
            notes.append(label+"缺失或不一致")
        return counts.most_common(1)[0][0] if counts else None
    settings = data["settings"]
    series = settings.get("series")
    if not series:  # Tasks queued before manual naming.
        series = vote("系列",lambda v:re.split(r"[\s-]",v)[0].strip("【】"),"系列")
    elif series_conflict(raw):
        notes.append("详情图中的系列不一致，请核对是否混入其他礼盒")
    spec = vote("款式",style,"款式")
    size = vote("尺寸",dimensions,"尺寸")
    packs = [n for r in raw if (n:=case_pack(r.get("装箱","")))]
    pack = packs[0] if len(set(packs))==1 else 0
    if not pack or len(packs)<2:
        notes.append("件规缺失或不一致" if not pack else "仅一张图有件规，请核对")
    palette = vote("全部颜色",palette_key,"颜色表") or ()
    category = next((c["id"] for c in categories if spec and c["name"]==("三两" if spec=="二三两" else spec)+"礼盒"),0)
    if settings["category"] and settings["category"]!=category:
        notes.append("所选分类与识别结果不符")
    category = settings["category"] or category
    price = settings["price"]
    if "series" not in settings:
        price = settings.get("prices",{}).get(str(category)) or price
    rows = []
    seen = set()
    def check(p):
        r = p["raw"]
        path = directory / str(p["i"])
        peers = [q["raw"]["框"] for q in photos if valid_box(q["raw"]) and
                 abs(q["h"]/q["w"]-p["h"]/p["w"])<.03] if p["w"]<p["h"] else [r["框"]]
        rect = refine(path,peers)
        tile = jpeg(square(path,rect),540,93)
        try:
            result = ask(tile,CHECK)
        except VisionError as exc:
            # Preserve the proposed crop for manual color entry, never auto-approve it.
            return dict(rect=rect, hint="", verified=False, error=str(exc))
        label = color(r.get("颜色",""))
        visual = str(result.get("视觉色","")).split("（")[0]
        sample = lid(tile)
        tag = label if label and label in palette and label in (sample,visual) else ""
        hint = tag or sample or (visual if visual!="未知" else "")
        ok = result.get("完整开盒") is True and result.get("文字残留") is False
        return dict(rect=rect, hint=hint, verified=bool(tag and ok), check=str(result.get("说明",""))[:100])
    targets = [p for p in photos if valid_box(p["raw"])]
    run_stage(data, directory, "checking", targets, check, progress)
    for p in photos:
        if p["sha"] in seen:
            notes.append("第%d张原图重复"%p["i"])
            continue
        seen.add(p["sha"])
        if p["state"] not in ("打开","合盖","细节","其他") or (p["state"]=="打开" and not p.get("verified")):
            notes.append("第%d张需复核开盒区域或颜色"%p["i"])
        if p.get("rect"):
            rows.append(dict(i=p["i"], color=p["hint"], price=price, cost_price=settings.get("cost_price"), rect=p["rect"]))
    if sorted(r["color"] for r in rows)!=list(palette):
        notes.append("开盒图与颜色表未一一对应")
    cover = settings["cover"]
    if cover and not any(r["color"]==cover for r in rows):
        notes.append("未找到指定封面颜色")
    rows.sort(key=lambda r:r["color"]!=cover)
    data.update(notes=notes, palette=list(palette), form=dict(
        title=("【"+series+"】"+(spec or "")) if series else "", category=category,
        dims=list(size or (0,0,0)), pack=pack, rows=rows, supplier=settings["supplier"],
        stock=settings["stock"], listed=settings["listed"]))
    if "one_case" in settings:
        data["form"]["one_case"] = settings["one_case"]
    else:
        data["form"]["minimum"] = settings["minimum"]
