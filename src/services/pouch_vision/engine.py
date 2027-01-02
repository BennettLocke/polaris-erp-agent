"""Local multi-view pouch visual search:
Universal Poster Left/Right Pure-Pouch Extractor + RapidOCR + Improved Saliency Crop
+ DINOv2-base INT8 + SigLIP-base INT8 + Smooth Interior CIE Lab Color.
"""
from __future__ import annotations

import hashlib
import io
import json
import logging
import os
import re
import threading
import time
import urllib.parse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import requests
from PIL import Image, ImageOps

from .catalog import fetch_pouch_rows_readonly, verified_hits
from .snapshot import Snapshot
from .text_match import clean_words

logger = logging.getLogger(__name__)
MODEL_DIR = Path(os.getenv("POUCH_MODEL_DIR", "/opt/pouch-vision/models"))
DINO_MODEL_PATH = MODEL_DIR / "dinov2-base-int8.onnx"
SIGLIP_MODEL_PATH = MODEL_DIR / "siglip-base-vision-int8.onnx"
LOG_DIR = Path(os.getenv("POUCH_LOG_DIR", "/opt/pouch-vision/logs"))
SEARCH_LOG_PATH = LOG_DIR / "search.jsonl"

IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(1, 3, 1, 1)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(1, 3, 1, 1)

CJK_RE = re.compile(r"[\u4e00-\u9fff]+")
CODE_PREFIX_RE = re.compile(r"^[【\[]\s*SJ[0-9A-Za-z_-]+\s*[】\]]\s*", re.IGNORECASE)
SUFFIX_STRIP_RE = re.compile(r"[-—_\s]*(长款?泡袋|短款?泡袋|宽版泡袋|中封泡袋|侧封泡袋|泡袋|茶叶袋|茶袋|袋子)$")

# Common OCR confusable CJK characters on tea pouches
CHAR_NORM_MAP = str.maketrans({
    "丛": "枞",
    "巖": "岩",
    "紅": "红",
    "茶": "茶",
    "龍": "龙",
    "鳳": "凤",
    "蘭": "兰",
    "韻": "韵",
    "香": "香",
    "葉": "叶",
})


def _norm_cjk(text: str) -> str:
    return "".join(CJK_RE.findall(str(text or ""))).translate(CHAR_NORM_MAP)


def _extract_core_name(title: str) -> str:
    s = CODE_PREFIX_RE.sub("", str(title or "").strip())
    s = SUFFIX_STRIP_RE.sub("", s).strip()
    return _norm_cjk(s)


def _l2_normalize(vec: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vec))
    if norm <= 1e-12:
        return vec.astype(np.float32)
    return (vec / norm).astype(np.float32)


def _gauss_1d(arr: np.ndarray, sigma: float = 1.0) -> np.ndarray:
    r = max(1, round(sigma * 2.5))
    x = np.arange(-r, r + 1, dtype=np.float32)
    k = np.exp(-0.5 * (x / sigma) ** 2)
    k /= k.sum()
    return np.convolve(np.pad(arr, r, mode="edge"), k, mode="valid").astype(np.float32)


def _open_rgb(image_bytes: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(image_bytes))
    img = ImageOps.exif_transpose(img)
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[-1])
        return bg
    return img.convert("RGB")


def trim_white_border(img: Image.Image) -> tuple[Image.Image, bool]:
    w, h = img.size
    arr = np.asarray(img)
    non_white = (arr[:, :, 0] < 242) | (arr[:, :, 1] < 242) | (arr[:, :, 2] < 242)
    ys, xs = np.where(non_white)
    if len(xs) > 0:
        x0, x1 = int(xs.min()), int(xs.max()) + 1
        y0, y1 = int(ys.min()), int(ys.max()) + 1
        ratio = ((x1 - x0) * (y1 - y0)) / max(1, w * h)
        if 0.06 <= ratio <= 0.94:
            pad_x = max(2, int((x1 - x0) * 0.03))
            pad_y = max(2, int((y1 - y0) * 0.03))
            return (
                img.crop((max(0, x0 - pad_x), max(0, y0 - pad_y), min(w, x1 + pad_x), min(h, y1 + pad_y))),
                True,
            )
    return img, False


def _refine_pouch_box(dist: np.ndarray, x: int, y: int, cw: int, ch: int, S: int, w: int, h: int) -> list[int]:
    sub_dist = dist[y : y + ch, x : x + cw]
    med_d = float(np.median(sub_dist))
    tight_thr = max(12.0, min(26.0, med_d * 0.35))
    sub_fg = sub_dist > tight_thr
    row_frac = sub_fg.mean(axis=1)
    col_frac = sub_fg.mean(axis=0)
    ry = np.where(row_frac > 0.25)[0]
    rx = np.where(col_frac > 0.25)[0]
    if len(rx) >= int(cw * 0.5) and len(ry) >= int(ch * 0.5):
        x0 = x + int(rx[0])
        x1 = x + int(rx[-1]) + 1
        y0 = y + int(ry[0])
        y1 = y + int(ry[-1]) + 1
    else:
        x0, y0, x1, y1 = x, y, x + cw, y + ch
    return [
        max(0, round(x0 * w / S)),
        max(0, round(y0 * h / S)),
        min(w, round(x1 * w / S)),
        min(h, round(y1 * h / S)),
    ]


def detect_catalog_pouch(img: Image.Image) -> tuple[str, list[int] | None]:
    """Universal detector for 1:1 light-background e-commerce pouch poster templates.
    - poster_left_pouch_template: upright front pouch on left + title/angled pouch on right.
    - poster_right_pouch_template: price/title text on left + upright front pouch on right.
    - Never mis-crops single portrait photos, detail photos, or full-bleed tiled images.
    """
    w, h = img.size
    ar = w / max(1, h)
    if ar < 0.72:
        return "portrait_detail_or_single", None
    if ar > 1.25:
        return "landscape_other", None
    if not (0.94 <= ar <= 1.06):
        return "non_square_detail", None

    S = 320
    small = np.asarray(img.resize((S, S), Image.BILINEAR), dtype=np.uint8)
    lab = cv2.cvtColor(small, cv2.COLOR_RGB2LAB).astype(np.float32)

    # Check 3 corners (TL, TR, BL) — BR is frequently covered by the angled right pouch
    c3_rgb = np.concatenate([
        small[:12, :12].reshape(-1, 3),
        small[:12, -12:].reshape(-1, 3),
        small[-12:, :12].reshape(-1, 3),
    ], axis=0).astype(np.float32)
    c3_lab = np.concatenate([
        lab[:12, :12].reshape(-1, 3),
        lab[:12, -12:].reshape(-1, 3),
        lab[-12:, :12].reshape(-1, 3),
    ], axis=0)

    c3_bright = float(c3_rgb.mean())
    c3_std = float(c3_rgb.std(axis=0).mean())
    c3_chroma = float(np.abs(c3_rgb.mean(axis=0).max() - c3_rgb.mean(axis=0).min()))

    if not (c3_bright > 195.0 and c3_std < 22.0 and c3_chroma < 20.0):
        return "square_fullbleed_or_tiled", None

    bg_lab = np.median(c3_lab, axis=0)
    dist = np.linalg.norm(lab - bg_lab, axis=2)

    fg = (dist > 10.0).astype(np.uint8) * 255
    kernel_open = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    fg_clean = cv2.morphologyEx(fg, cv2.MORPH_OPEN, kernel_open)
    kernel_close = cv2.getStructuringElement(cv2.MORPH_RECT, (7, 7))
    fg_clean = cv2.morphologyEx(fg_clean, cv2.MORPH_CLOSE, kernel_close)

    col_fg = (fg_clean > 0).mean(axis=0)

    # Template A: left upright pouch (x < gap_x in [34%..52%]) + right content
    gap_start, gap_end = int(S * 0.34), int(S * 0.52)
    gap_slice = col_fg[gap_start:gap_end]
    gap_rel = int(np.argmin(gap_slice))
    gap_x = gap_start + gap_rel
    gap_min = float(gap_slice[gap_rel])

    left_fg_mean = float(col_fg[int(S * 0.04) : gap_x].mean()) if gap_x > int(S * 0.12) else 0.0
    right_fg_mean = float(col_fg[gap_x + 4 : int(S * 0.96)].mean())

    if gap_min <= 0.14 and left_fg_mean >= 0.20 and right_fg_mean >= 0.12:
        left_mask = fg_clean[:, :gap_x]
        contours, _ = cv2.findContours(left_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if contours:
            best = max(contours, key=cv2.contourArea)
            x, y, cw, ch = cv2.boundingRect(best)
            if (0.45 * S <= ch <= 0.95 * S) and (0.14 * S <= cw <= 0.45 * S) and (0.18 <= cw / max(1, ch) <= 0.72):
                box = _refine_pouch_box(dist, x, y, cw, ch, S, w, h)
                return "poster_left_pouch_template", box

    # Template B: left text + right upright pouch (x > gap_bx in [46%..64%])
    gap_b_start, gap_b_end = int(S * 0.46), int(S * 0.64)
    gap_b_slice = col_fg[gap_b_start:gap_b_end]
    gap_b_rel = int(np.argmin(gap_b_slice))
    gap_bx = gap_b_start + gap_b_rel
    gap_b_min = float(gap_b_slice[gap_b_rel])
    if gap_b_min <= 0.14:
        right_mask = fg_clean[:, gap_bx:]
        contours, _ = cv2.findContours(right_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if contours:
            best = max(contours, key=cv2.contourArea)
            rx, ry, rcw, rch = cv2.boundingRect(best)
            if (0.45 * S <= rch <= 0.95 * S) and (0.14 * S <= rcw <= 0.45 * S) and (0.18 <= rcw / max(1, rch) <= 0.72):
                box = _refine_pouch_box(dist, gap_bx + rx, ry, rcw, rch, S, w, h)
                return "poster_right_pouch_template", box

    return "square_other_light_bg", None


def extract_catalog_subject(img: Image.Image) -> tuple[Image.Image, str, list[int] | None]:
    ltype, box = detect_catalog_pouch(img)
    if box is not None:
        return img.crop(tuple(box)), ltype, box
    subject, _ = trim_white_border(img)
    return subject, ltype, None


def detect_subject_saliency(img: Image.Image) -> list[int] | None:
    """Upright-pouch saliency & edge cropper for no-text/calligraphy phone photos.
    Samples left+right middle vertical strips as desk/mat reference (avoiding top wood
    desk edge and bottom ruler pollution), strips full-width horizontal border bands,
    and selects the best center-weighted upright rectangular pouch contour.
    """
    w, h = img.size
    scale = min(1.0, 320.0 / max(1, w, h))
    sw, sh = max(16, int(w * scale)), max(16, int(h * scale))
    small = np.asarray(img.resize((sw, sh), Image.BILINEAR), dtype=np.uint8)
    lab = cv2.cvtColor(small, cv2.COLOR_RGB2LAB).astype(np.float32)

    bw = max(6, sw // 12)
    y_a, y_b = int(sh * 0.18), int(sh * 0.82)
    side_bg = np.concatenate([
        lab[y_a:y_b, :bw, :].reshape(-1, 3),
        lab[y_a:y_b, -bw:, :].reshape(-1, 3),
    ], axis=0)
    bg_med = np.median(side_bg, axis=0)
    dist = np.linalg.norm(lab - bg_med, axis=2)

    gray = cv2.cvtColor(small, cv2.COLOR_RGB2GRAY)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    grad = np.hypot(gx, gy)
    grad_norm = grad / max(1.0, float(np.percentile(grad, 95))) * 30.0

    score_map = dist + 0.35 * grad_norm
    thr = max(16.0, float(np.percentile(score_map[y_a:y_b, :], 65)))
    mask = (score_map > thr).astype(np.uint8) * 255

    # Suppress full-width horizontal bands (e.g. desk edge / ruler / keyboard)
    row_cov = (mask > 0).mean(axis=1)
    for r in range(sh):
        if row_cov[r] > 0.72:
            mask[r, :] = 0

    k_open = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    k_close = cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9))
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, k_open)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, k_close)

    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None

    cx_img, cy_img = sw * 0.5, sh * 0.5
    diag = max(1.0, float(np.hypot(sw, sh)))
    best_box = None
    best_score = -1.0
    for cnt in contours:
        x, y, cw, ch = cv2.boundingRect(cnt)
        area_ratio = (cw * ch) / float(sw * sh)
        if area_ratio < 0.05 or area_ratio > 0.88:
            continue
        cx, cy = x + cw * 0.5, y + ch * 0.5
        center_w = max(0.20, 1.0 - 1.15 * float(np.hypot(cx - cx_img, cy - cy_img)) / diag)
        ar = cw / max(1.0, ch)
        ar_w = 1.25 if (0.25 <= ar <= 0.75) else (0.90 if ar <= 1.1 else 0.55)
        sc = (area_ratio ** 0.75) * center_w * ar_w
        if sc > best_score:
            best_score = sc
            best_box = (x, y, x + cw, y + ch)

    if best_box is None:
        return None
    inv = 1.0 / scale
    x0, y0, x1, y1 = [round(v * inv) for v in best_box]
    px = max(2, int((x1 - x0) * 0.03))
    py = max(2, int((y1 - y0) * 0.03))
    return [max(0, x0 - px), max(0, y0 - py), min(w, x1 + px), min(h, y1 + py)]


def _pad_square_224(subject: Image.Image) -> np.ndarray:
    w, h = subject.size
    side = max(w, h)
    canvas = Image.new("RGB", (side, side), (255, 255, 255))
    canvas.paste(subject, ((side - w) // 2, (side - h) // 2))
    resized = canvas.resize((224, 224), Image.BILINEAR)
    arr = np.asarray(resized, dtype=np.float32) / 255.0
    return np.transpose(arr, (2, 0, 1))[None, ...]


def prepare_dino_tensor(chw01: np.ndarray) -> np.ndarray:
    return (chw01 - IMAGENET_MEAN) / IMAGENET_STD


def prepare_siglip_tensor(chw01: np.ndarray) -> np.ndarray:
    return chw01 * 2.0 - 1.0


def extract_lab_color_feature(subject: Image.Image) -> np.ndarray:
    """Interior-core (~12% inset) smooth CIE Lab color descriptor (376-dim, L2-normalized).
    Preserves true pouch body color (no gray-world WB distortion on single-color pouches)
    and uses Gaussian-smoothed 1D L* + 2D (a*, b*) + 3D (L*, a*, b*) histograms so
    black, silver/white, grey-blue, yellow, pink, and red all remain cleanly separable
    while tolerating studio-vs-phone exposure/tint shifts.
    """
    w, h = subject.size
    dx = int(w * 0.12)
    dy = int(h * 0.12)
    crop = subject.crop((dx, dy, max(dx + 1, w - dx), max(dy + 1, h - dy)))
    small = crop.resize((96, 96), Image.BILINEAR)
    rgb = np.asarray(small, dtype=np.uint8)
    lab_u8 = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)

    L = lab_u8[:, :, 0] * (100.0 / 255.0)
    a = lab_u8[:, :, 1] - 128.0
    b = lab_u8[:, :, 2] - 128.0
    chroma = np.hypot(a, b)

    mask = ~((L > 96.0) & (chroma < 5.0))
    if int(mask.sum()) < 256:
        mask = np.ones_like(L, dtype=bool)

    Lm = L[mask]
    am = a[mask]
    bm = b[mask]

    # 1. Soft 1D L* histogram (16 bins in [0, 100])
    l_idx = np.clip((Lm / 100.0 * 16.0).astype(np.int32), 0, 15)
    hist_l = np.bincount(l_idx, minlength=16).astype(np.float32)
    hist_l = _gauss_1d(hist_l, sigma=1.2)

    # 2. Soft 2D (a*, b*) chromaticity histogram (12x12 in [-60, 60])
    a_idx = np.clip(((am + 60.0) / 120.0 * 12.0).astype(np.int32), 0, 11)
    b_idx = np.clip(((bm + 60.0) / 120.0 * 12.0).astype(np.int32), 0, 11)
    hist_ab = np.bincount(a_idx * 12 + b_idx, minlength=144).astype(np.float32).reshape(12, 12)
    hist_ab = cv2.GaussianBlur(hist_ab, (5, 5), sigmaX=1.1, borderType=cv2.BORDER_REPLICATE).reshape(-1)

    # 3. Soft 3D (L*, a*, b*) joint histogram (6x6x6)
    l6 = np.clip((Lm / 100.0 * 6.0).astype(np.int32), 0, 5)
    a6 = np.clip(((am + 55.0) / 110.0 * 6.0).astype(np.int32), 0, 5)
    b6 = np.clip(((bm + 55.0) / 110.0 * 6.0).astype(np.int32), 0, 5)
    hist_3d = np.bincount(l6 * 36 + a6 * 6 + b6, minlength=216).astype(np.float32).reshape(6, 6, 6)
    for axis in range(3):
        hist_3d = np.apply_along_axis(_gauss_1d, axis, hist_3d, 0.85)
    hist_3d = hist_3d.reshape(-1)

    feat = np.concatenate([
        _l2_normalize(hist_l) * 0.35,
        _l2_normalize(hist_ab) * 0.35,
        _l2_normalize(hist_3d) * 0.60,
    ])
    return _l2_normalize(feat)


def _merge_vertical(boxes):
    """Grow each column downwards, checking drift against the first glyph."""
    merged = [b for b in boxes if len(b["cjk"]) >= 2]
    singles = sorted((b for b in boxes if len(b["cjk"]) == 1), key=lambda b: b["cy"])
    while singles:
        first = singles.pop(0)
        x, y, right, bottom = first["box"]
        width, height = right - x, bottom - y
        group = [first]
        for b in singles.copy():
            x0, y0, x1, y1 = b["box"]
            if (0.70 * width <= x1-x0 <= 1.4 * width and 0.70 * height <= y1-y0 <= 1.4 * height
                    and -0.18 * height <= y0-bottom <= 0.65 * height
                    and abs(b["cx"] - group[-1]["cx"]) <= 0.34 * width
                    and abs(b["cx"] - first["cx"]) <= 0.55 * width):
                group.append(b)
                singles.remove(b)
                x, right, bottom = min(x, x0), max(right, x1), y1
        if len(group) > 1:
            word = "".join(b["cjk"] for b in group)
            merged.append({"text": word, "cjk": word, "score": min(b["score"] for b in group),
                               "box": [x, y, right, bottom], "area": (right-x)*(bottom-y),
                               "cx": (right+x)/2, "cy": (bottom+y)/2})
    return merged


def _foreground_region(img, anchor):
    """Find a solid pouch around the ink. Reject shelf-wide or text-only components."""
    scale = min(1, 420 / max(img.size))
    w, h = (max(1, round(v * scale)) for v in img.size)
    small = np.asarray(img.resize((w, h), Image.BILINEAR))
    lab = cv2.cvtColor(small, cv2.COLOR_RGB2LAB).astype(np.float32)
    x, y, right, bottom = (round(v * scale) for v in anchor["box"])
    if min(right-x, bottom-y) < 3:
        return None
    base = np.median(lab[y:bottom, x:right].reshape(-1, 3), axis=0)
    mask = (np.linalg.norm(lab-base, axis=2) < 38).astype(np.uint8)
    # Preserve narrow seams between similarly colored pouches.
    mask[cv2.Canny(small, 60, 130) > 0] = 0
    k = max(3, round(min(right-x, bottom-y) * 0.10))
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((k, k), np.uint8))
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    center = (anchor["cx"] * scale, anchor["cy"] * scale)
    for contour in sorted(contours, key=cv2.contourArea, reverse=True):
        if cv2.pointPolygonTest(contour, center, False) < 0:
            continue
        (cx, cy), (rw, rh), angle = cv2.minAreaRect(contour)
        if angle > 45:
            rw, rh, angle = rh, rw, angle - 90
        if not (abs(angle) <= 18 and 0.85 * rw <= rh <= 4.5 * rw
                and 0.04 * w*h < rw*rh < 0.90 * w*h
                and cv2.contourArea(contour) > 0.62 * rw*rh
                and rw >= 0.95 * (right-x) and rh >= 1.05 * (bottom-y)):
            continue
        rect = ((cx/scale, cy/scale), (rw/scale, rh/scale), angle)
        return cv2.boxPoints(rect)
    return None


def _crop_region(img, region):
    # OpenCV boxPoints starts at bottom left for upright rectangles.
    bl, tl, tr, br = region
    width, height = round(np.linalg.norm(tr-tl)), round(np.linalg.norm(bl-tl))
    return img.transform((width, height), Image.Transform.QUAD, tuple(np.array([tl, bl, br, tr]).ravel()),
                         Image.Resampling.BILINEAR, fillcolor="white")


def _local_views(subject):
    w, h = subject.size
    if h <= w * 1.35:
        return []
    return [subject.crop((0, round(start*h), w, round((start+0.44)*h))) for start in (0, 0.28, 0.56)]


def _local_scores(catalog, query):
    # Each query strip can borrow part of a better adjacent match, never the opposite end.
    sims = catalog @ query.T
    same = sims.diagonal(axis1=1, axis2=2)
    adjacent = np.stack((sims[:, 1, 0], np.maximum(sims[:, 0, 1], sims[:, 2, 1]), sims[:, 1, 2]), axis=1)
    return (same + 0.30 * np.maximum(adjacent - same, 0)) @ np.array([0.25, 0.50, 0.25], np.float32)


class PouchVisionEngine:
    def __init__(self) -> None:
        import onnxruntime as ort
        from rapidocr_onnxruntime import RapidOCR

        self._log_lock = threading.Lock()
        self._exec_mode = os.environ.get("POUCH_EXEC_MODE", "parallel").strip().lower()
        intra = int(os.environ.get("POUCH_INTRA_THREADS", "2" if self._exec_mode == "parallel" else "4"))
        ocr_threads = int(os.environ.get("POUCH_OCR_THREADS", "4"))

        def _make_opts(n_threads: int) -> ort.SessionOptions:
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = n_threads
            opts.inter_op_num_threads = 1
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            opts.enable_mem_pattern = True
            opts.enable_cpu_mem_arena = True
            return opts

        self._dino_sess = ort.InferenceSession(
            str(DINO_MODEL_PATH),
            sess_options=_make_opts(intra),
            providers=["CPUExecutionProvider"],
        )
        dino_input = self._dino_sess.get_inputs()[0]
        self._dino_in = dino_input.name
        self._batch_dino = not isinstance(dino_input.shape[0], int)
        # Search and reindex share the session. Avoid two simultaneous four-view runs.
        self._dino_lock = threading.Lock()
        logger.info("DINO input %s, batch views enabled=%s", dino_input.shape, self._batch_dino)

        self._siglip_sess = ort.InferenceSession(
            str(SIGLIP_MODEL_PATH),
            sess_options=_make_opts(intra),
            providers=["CPUExecutionProvider"],
        )
        self._siglip_in = self._siglip_sess.get_inputs()[0].name
        sig_outs = [o.name for o in self._siglip_sess.get_outputs()]
        self._siglip_out_idx = sig_outs.index("pooler_output") if "pooler_output" in sig_outs else 0
        self._siglip_is_pooler = "pooler_output" in sig_outs

        self._ocr = RapidOCR(det_limit_side_len=640, intra_op_num_threads=ocr_threads, inter_op_num_threads=1)
        self._ocr_lock = threading.Lock()
        self._vis_pool = ThreadPoolExecutor(max_workers=2) if self._exec_mode == "parallel" else None

        self._snapshot = Snapshot.load()

    def stats(self):
        return self._snapshot.stats()

    @property
    def model_summary(self) -> str:
        return f"dinov2-base-int8 + siglip-base-int8 + rapidocr-onnx + cie-lab ({self._exec_mode})"

    def _run_ocr(self, img: Image.Image, max_side: int = 768) -> list[dict[str, Any]]:
        w, h = img.size
        scale = min(1.0, float(max_side) / max(1, w, h))
        small = img.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.BILINEAR) if scale < 1.0 else img
        arr = np.asarray(small)
        with self._ocr_lock:
            res, _ = self._ocr(arr)
        if not res:
            return []
        inv = 1.0 / scale
        out = []
        for box, text, score in res:
            score_f = float(score)
            if score_f < 0.55:
                continue
            xs = [float(p[0]) * inv for p in box]
            ys = [float(p[1]) * inv for p in box]
            x0, x1 = max(0.0, min(xs)), min(float(w), max(xs))
            y0, y1 = max(0.0, min(ys)), min(float(h), max(ys))
            cjk = _norm_cjk(text)
            out.append({
                "text": str(text).strip(),
                "cjk": cjk,
                "score": score_f,
                "box": [x0, y0, x1, y1],
                "area": max(1.0, (x1 - x0) * (y1 - y0)),
                "cx": (x0 + x1) * 0.5,
                "cy": (y0 + y1) * 0.5,
            })
        return out

    def _select_foreground_ocr(self, boxes: list[dict[str, Any]], w: int, h: int) -> tuple[list[dict[str, Any]], list[int] | None]:
        """Pick foreground pouch OCR cluster and expand to a pouch-proportioned subject crop box."""
        cjk_boxes = _merge_vertical(boxes)
        if not cjk_boxes:
            return [], None

        icx, icy = w * 0.5, h * 0.5
        diag = max(1.0, float(np.hypot(w, h)))
        for b in cjk_boxes:
            dist = float(np.hypot(b["cx"] - icx, b["cy"] - icy)) / diag
            center_w = max(0.12, 1.0 - 2.0 * dist)
            if b["cy"] < h * 0.15:
                center_w *= 0.20
            b["prominence"] = (b["area"] ** 0.65) * b["score"] * center_w

        cjk_boxes.sort(key=lambda b: b["prominence"], reverse=True)
        anchor = cjk_boxes[0]
        ax0, ay0, ax1, ay1 = anchor["box"]
        aw = max(24.0, ax1 - ax0)
        ah = max(24.0, ay1 - ay0)
        span = max(aw, ah)

        cluster = []
        for b in cjk_boxes:
            dx = abs(b["cx"] - anchor["cx"])
            dy = abs(b["cy"] - anchor["cy"])
            if b is not anchor and b["cy"] < h * 0.15 <= anchor["cy"]:
                continue
            if dx <= max(aw * 0.85, span * 0.40) and dy <= max(ah * 1.80, span * 1.45):
                cluster.append(b)
        if not cluster:
            cluster = [anchor]

        ux0 = min(b["box"][0] for b in cluster)
        uy0 = min(b["box"][1] for b in cluster)
        ux1 = max(b["box"][2] for b in cluster)
        uy1 = max(b["box"][3] for b in cluster)
        bw = max(20.0, ux1 - ux0)
        bh = max(20.0, uy1 - uy0)

        pad_x = max(bw * 0.36, bh * 0.14)
        pad_y = max(bh * 0.35, bw * 0.45)
        x0 = max(0.0, ux0 - pad_x)
        y0 = max(0.0, uy0 - pad_y)
        x1 = min(float(w), ux1 + pad_x)
        y1 = min(float(h), uy1 + pad_y)

        cw, ch = x1 - x0, y1 - y0
        if ch < cw * 1.55:
            extra_y = (cw * 1.55 - ch) * 0.5
            y0 = max(0.0, y0 - extra_y)
            y1 = min(float(h), y1 + extra_y)

        return cluster, [round(x0), round(y0), round(x1), round(y1)]

    def _dino_embed(self, chw01: np.ndarray) -> np.ndarray:
        with self._dino_lock:
            return self._run_dino_views(chw01)

    def _run_dino_views(self, chw01: np.ndarray) -> np.ndarray:
        def run(batch):
            output = self._dino_sess.run(None, {self._dino_in: prepare_dino_tensor(batch)})[0]
            if output.shape[0] != len(batch):
                raise ValueError("Unexpected DINO batch size")
            return np.stack([_l2_normalize(np.concatenate((
                _l2_normalize(tokens[0]), _l2_normalize(tokens[1:].mean(axis=0))
            ))) for tokens in output])

        if len(chw01) == 1:
            return run(chw01)
        if self._batch_dino:
            try:
                return run(chw01)
            except Exception:
                # Some exports declare dynamic dimensions but bake in batch-one reshapes.
                logger.warning("DINO batch rejected, retrying sequentially", exc_info=True)
                self._batch_dino = False
        return np.vstack([run(frame[None]) for frame in chw01])

    def _siglip_embed(self, chw01: np.ndarray) -> np.ndarray:
        tensor = prepare_siglip_tensor(chw01)
        outs = self._siglip_sess.run(None, {self._siglip_in: tensor})
        vec = outs[self._siglip_out_idx]
        if self._siglip_is_pooler:
            return _l2_normalize(vec[0])
        return _l2_normalize(vec[0].mean(axis=0))

    def _extract_dual_visual(self, subject: Image.Image, *, local=True):
        views = [subject] + (_local_views(subject) if local else [])
        batch = np.concatenate([_pad_square_224(view) for view in views])
        if self._vis_pool is not None:
            f_dino = self._vis_pool.submit(self._dino_embed, batch)
            f_sig = self._vis_pool.submit(self._siglip_embed, batch[:1])
            dino, siglip = f_dino.result(), f_sig.result()
        else:
            dino, siglip = self._dino_embed(batch), self._siglip_embed(batch[:1])
        return dino[0], siglip, dino[1:] if len(views) > 1 else None

    def _append_search_log(self, entry: dict[str, Any]) -> None:
        try:
            LOG_DIR.mkdir(parents=True, exist_ok=True)
            with self._log_lock:
                lines = []
                if SEARCH_LOG_PATH.exists():
                    lines = SEARCH_LOG_PATH.read_text(encoding="utf-8").splitlines()
                lines.append(json.dumps(entry, ensure_ascii=False))
                if len(lines) > 200:
                    lines = lines[-200:]
                SEARCH_LOG_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
        except (OSError, UnicodeError):
            logger.warning("Cannot write pouch search log")

    def search(self, image_bytes: bytes, top_k: int = 5, *, include_unlisted: bool = False) -> dict[str, Any]:
        t0 = time.perf_counter()
        img = _open_rgb(image_bytes)
        w, h = img.size

        # 1. RapidOCR + OCR-guided subject crop (with improved saliency fallback)
        t_ocr0 = time.perf_counter()
        all_boxes = self._run_ocr(img, max_side=768)
        fg_boxes, crop_box = self._select_foreground_ocr(all_boxes, w, h)

        crop_method = "ocr"
        if crop_box is not None:
            region = _foreground_region(img, fg_boxes[0])
            if region is None:
                subject = img.crop(tuple(crop_box))
            else:
                subject = _crop_region(img, region)
                crop_method = "ocr+lab"
                crop_box = [max(0, round(region[:, 0].min())), max(0, round(region[:, 1].min())),
                            min(w, round(region[:, 0].max())), min(h, round(region[:, 1].max()))]
                fg_boxes = [b for b in fg_boxes if cv2.pointPolygonTest(region, (b["cx"], b["cy"]), False) >= 0]
        else:
            subject, trimmed = trim_white_border(img)
            if trimmed:
                crop_method = "white_trim"
            else:
                sal_box = detect_subject_saliency(img)
                if sal_box is not None:
                    crop_box = sal_box
                    subject = img.crop(tuple(sal_box))
                    crop_method = "saliency"
                else:
                    dx, dy = int(w * 0.15), int(h * 0.15)
                    crop_box = [dx, dy, max(dx + 1, w - dx), max(dy + 1, h - dy)]
                    subject = img.crop(tuple(crop_box))
                    crop_method = "center_fallback"

        ocr_ms = round((time.perf_counter() - t_ocr0) * 1000, 1)
        # 2. Dual-core vision (DINOv2-base INT8 + SigLIP-base INT8) + smooth interior CIE Lab color
        t_vis0 = time.perf_counter()
        snapshot = self._snapshot
        dino_q, siglip_q, local_q = self._extract_dual_visual(subject, local=snapshot.local is not None)
        color_q = extract_lab_color_feature(subject)
        vis_ms = round((time.perf_counter() - t_vis0) * 1000, 1)

        ocr_keywords = [b["text"] for b in fg_boxes[:6]]
        entries = snapshot.items
        n = len(entries)
        if n == 0:
            return {
                "ok": True,
                "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
                "ocr_ms": ocr_ms,
                "vision_ms": vis_ms,
                "total_indexed": 0,
                "ocr_keywords": ocr_keywords,
                "fusion_mode": "empty",
                "crop_method": crop_method,
                "results": [],
                "spu_results": [],
            }

        dino_scores = snapshot.dino @ dino_q
        siglip_scores = snapshot.siglip @ siglip_q
        visual_scores = 0.56 * dino_scores + 0.44 * siglip_scores
        color_scores = snapshot.color @ color_q
        local_scores = None
        valid = np.zeros(n, dtype=bool)
        fusion_mode = "dinov2+siglip+lab"
        if local_q is not None and snapshot.local is not None:
            valid = np.any(snapshot.local[:, 0], axis=1)
            local_scores = _local_scores(snapshot.local, local_q)
            visual_scores[valid] = 0.50 * visual_scores[valid] + 0.50 * local_scores[valid]
            fusion_mode += "+local3"

        # Score both routes across the entire snapshot before live eligibility checks.
        text_scores, strength = snapshot.text.score(fg_boxes)
        if strength:
            fusion_mode = "idf+" + fusion_mode
        combined = ((0.78 - 0.36 * strength) * visual_scores
                    + (0.22 - 0.04 * strength) * color_scores + 0.40 * strength * text_scores)

        counts = snapshot.stats()
        total_pool = counts["indexed_count" if include_unlisted else "listed_count"]
        hits = verified_hits(entries, np.argsort(-combined), top_k, include_unlisted)
        results = []
        groups = {}
        for idx, live in hits:
            spu = live["spu_id"]
            if len(results) < top_k or spu not in groups:
                match = {
                    "rank": len(results) + 1,
                    "score": round(float(combined[idx]), 4),
                    "score_pct": round(max(0.0, min(100.0, float(combined[idx]) * 100.0)), 1),
                    "text_pct": round(max(0.0, min(100.0, float(text_scores[idx]) * 100.0)), 1),
                    "pattern_pct": round(max(0.0, min(100.0, float(visual_scores[idx]) * 100.0)), 1),
                    "local_pct": round(max(0.0, min(100.0, float(local_scores[idx]) * 100)), 1) if valid[idx] else None,
                    "dino_pct": round(max(0.0, min(100.0, float(dino_scores[idx]) * 100.0)), 1),
                    "siglip_pct": round(max(0.0, min(100.0, float(siglip_scores[idx]) * 100.0)), 1),
                    "color_pct": round(max(0.0, min(100.0, float(color_scores[idx]) * 100.0)), 1),
                    "spu_id": spu,
                    "sku_id": live["sku_id"],
                    "sku_no": live["sku_no"],
                    "title": live["title"],
                    "color": live["color"],
                    "category_name": live["category_name"],
                    "retail_price": str(live["retail_price"] or "0.00"),
                    "is_listed": int(live["is_listed"]),
                    "is_blank_pouch": live["is_blank_pouch"],
                    "image_url": entries[idx]["main_image_url"],
                }
                if len(results) < top_k:
                    results.append(match)
                if spu not in groups:
                    groups[spu] = {**match, "rank": len(groups) + 1, "matched_colors": []}
            groups[spu]["matched_colors"].append({
                "sku_id": live["sku_id"], "sku_no": live["sku_no"], "color": live["color"],
                "score": round(float(combined[idx]), 4), "is_listed": int(live["is_listed"]),
            })

        elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
        self._append_search_log({
            "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
            "elapsed_ms": elapsed_ms,
            "ocr_ms": ocr_ms,
            "vision_ms": vis_ms,
            "fusion_mode": fusion_mode,
            "crop_method": crop_method,
            "include_unlisted": include_unlisted,
            "ocr_keywords": ocr_keywords,
            "crop_box": crop_box,
            "top5": [
                {
                    "sku_no": r["sku_no"],
                    "title": r["title"],
                    "is_listed": r["is_listed"],
                    "score_pct": r["score_pct"],
                    "text_pct": r["text_pct"],
                    "pattern_pct": r["pattern_pct"],
                    "local_pct": r["local_pct"],
                    "dino_pct": r["dino_pct"],
                    "siglip_pct": r["siglip_pct"],
                    "color_pct": r["color_pct"],
                }
                for r in results
            ],
        })
        return {
            "ok": True,
            "elapsed_ms": elapsed_ms,
            "ocr_ms": ocr_ms,
            "vision_ms": vis_ms,
            "total_indexed": total_pool,
            "ocr_keywords": ocr_keywords,
            "fusion_mode": fusion_mode,
            "crop_method": crop_method,
            "results": results,
            "spu_results": list(groups.values()),
        }

    def build_index(self) -> dict[str, Any]:
        t0 = time.perf_counter()
        rows = fetch_pouch_rows_readonly()

        tasks: list[tuple[dict[str, Any], str, bool]] = []
        for r in rows:
            main_url = str(r["main_image_url"]).strip()
            seen_paths = {urllib.parse.urlparse(main_url).path}
            tasks.append((r, main_url, True))
            det = r.get("detail_image_urls")
            if det:
                try:
                    arr = json.loads(det) if isinstance(det, str) else det
                    removed = r.get("removed_details") or []
                    removed = json.loads(removed) if isinstance(removed, str) else removed
                    extra_added = 0
                    if isinstance(arr, list):
                        for u in arr:
                            u = str(u or "").strip()
                            if not u or u in removed or not u.startswith(("http://", "https://")):
                                continue
                            up = urllib.parse.urlparse(u).path
                            if up in seen_paths:
                                continue
                            seen_paths.add(up)
                            tasks.append((r, u, False))
                            extra_added += 1
                            if extra_added >= 2:
                                break
                except (TypeError, ValueError):
                    logger.warning("Invalid detail URLs for SKU %s", r["sku_id"])

        def download(task):
            row, url, is_main = task
            # Revalidate bytes even if an upload overwrote the same OSS key.
            if url.startswith(("http://", "https://")):
                for _ in range(2):
                    try:
                        with requests.get(url, timeout=(3, 15), headers={"User-Agent": "polaris-pouch-vision/2.5"}) as resp:
                            if resp.status_code == 200 and resp.content:
                                return row, url, is_main, resp.content
                    except requests.RequestException:
                        continue
            return row, url, is_main, None

        def downloads():
            # Bound buffered originals under the 114 service's 2 GB memory limit.
            with ThreadPoolExecutor(max_workers=6) as pool:
                for start in range(0, len(tasks), 12):
                    yield from pool.map(download, tasks[start:start + 12])

        failed = 0
        existing_ocr = {}
        if os.getenv("POUCH_REUSE_OCR", "0") == "1":
            existing_ocr = {it["digest"]: (it["ocr_text"], it["ocr_cjk"])
                            for it in self._snapshot.items if it.get("digest")}

        local_list = []
        dino_list: list[np.ndarray] = []
        siglip_list: list[np.ndarray] = []
        color_list: list[np.ndarray] = []
        items: list[dict[str, Any]] = []
        spu_set: set[int] = set()
        sku_hashes: dict[int, set[str]] = {}
        layout_counts: Counter[str] = Counter()
        ocr_nonempty = 0

        for idx_i, (row, url, is_main, blob) in enumerate(downloads()):
            if blob is None:
                failed += 1
                continue
            sku_id = int(row["sku_id"])
            h_hex = hashlib.sha256(blob).hexdigest()
            seen_h = sku_hashes.setdefault(sku_id, set())
            if h_hex in seen_h:
                continue
            seen_h.add(h_hex)

            try:
                img = _open_rgb(blob)
                # Visual & CIE Lab features strictly on extracted pure single pouch!
                subject, layout_type, _crop_box = extract_catalog_subject(img)
                d_vec, s_vec, local_vec = self._extract_dual_visual(subject)
                c_vec = extract_lab_color_feature(subject)

                # Keep the original OCR for reuse and separately index the pouch face.
                if h_hex in existing_ocr:
                    ocr_text, ocr_cjk = existing_ocr[h_hex]
                else:
                    ocr_boxes = _merge_vertical(self._run_ocr(img, max_side=768))
                    ocr_text = " ".join(b["text"] for b in ocr_boxes)
                    ocr_cjk = _norm_cjk(ocr_text)
                words = clean_words(ocr_text)
                if _crop_box is not None:
                    face = _merge_vertical(self._run_ocr(subject, max_side=768))
                    words = clean_words(" ".join(b["text"] for b in face)) or words
                face_text = " ".join(dict.fromkeys(words))
                if face_text or ocr_cjk:
                    ocr_nonempty += 1
            except Exception:
                logger.exception("Cannot index image for SKU %s", sku_id)
                failed += 1
                continue

            layout_counts[layout_type] += 1
            local_list.append(local_vec if local_vec is not None else np.zeros((3, 1536), np.float32))
            dino_list.append(d_vec)
            siglip_list.append(s_vec)
            color_list.append(c_vec)
            spu_id = int(row["spu_id"])
            spu_set.add(spu_id)
            title = str(row.get("title") or "")
            items.append({
                "spu_id": spu_id,
                "sku_id": sku_id,
                "sku_no": str(row.get("sku_no") or ""),
                "title": title,
                "core_name": _extract_core_name(title),
                "face_text": face_text,
                "ocr_text": ocr_text,
                "ocr_cjk": ocr_cjk,
                "layout_type": layout_type,
                "color": str(row.get("color") or ""),
                "category_name": str(row.get("category_name") or ""),
                "product_type": str(row.get("product_type") or ""),
                "retail_price": str(row.get("retail_price") or "0.00"),
                "is_listed": int(row.get("is_listed") or 0),
                "main_image_url": str(row["main_image_url"]).strip(),
                "image_url": url,
                "is_main": is_main,
                "digest": h_hex,
            })
            if (idx_i + 1) % 100 == 0:
                print(f"[reindex] {idx_i + 1}/{len(tasks)} done ({time.perf_counter() - t0:.1f}s)", flush=True)

        if rows and not items:
            raise RuntimeError("No usable catalog images, retaining previous snapshot")
        dino_mat = np.vstack(dino_list).astype(np.float32) if dino_list else np.zeros((0, 1536), dtype=np.float32)
        siglip_mat = np.vstack(siglip_list).astype(np.float32) if siglip_list else np.zeros((0, 768), dtype=np.float32)
        color_mat = np.vstack(color_list).astype(np.float32) if color_list else np.zeros((0, 376), dtype=np.float32)
        built_at = time.strftime("%Y-%m-%d %H:%M:%S")

        snapshot = Snapshot(dino_mat, siglip_mat, color_mat, items, built_at, np.stack(local_list) if items else None)
        counts = snapshot.stats()
        snapshot.publish()
        self._snapshot = snapshot

        return {
            "ok": True,
            "spu_count": len(spu_set),
            "sku_count": counts["indexed_count"],
            "indexed_images": len(items),
            "listed_count": counts["listed_count"],
            "ocr_nonempty_count": ocr_nonempty,
            "layout_stats": dict(layout_counts),
            "failed_count": failed,
            "elapsed_sec": round(time.perf_counter() - t0, 2),
            "built_at": built_at,
        }
