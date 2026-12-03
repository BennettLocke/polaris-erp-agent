"""Pure draft validation and original-based image transforms for bag import."""
from __future__ import annotations

import math
import re
from pathlib import Path

from PIL import Image, ImageOps

from src.skills.bag_upload.workflow import BagUploadWorkflow, parse_bag_upload_options

EDITABLE = {"title", "bag_type", "category_id", "price", "is_listed", "rotation", "crop"}
RENDER_FIELDS = {"title", "bag_type", "rotation", "crop"}


def existing_code(filename):
    raw = re.findall(r"(?i)SJ[\s_-]*\d+", filename)
    if not raw:
        return ""
    valid = re.findall(r"(?i)(?<![A-Za-z0-9])SJ[\s_-]*(\d{3,6})(?![A-Za-z0-9])", filename)
    if len(valid) != len(raw) or len(set(valid)) != 1:
        raise ValueError("SJ编号格式不完整或包含多个编号，请核对原文件名")
    return "SJ" + valid[0]


def edit_item(item: dict, changes: dict) -> tuple[dict, bool]:
    if not isinstance(changes, dict) or set(changes) - EDITABLE:
        raise ValueError("包含不可编辑的泡袋字段")
    result = {**item, **changes}
    options = parse_bag_upload_options(result.get("bag_type"), result.get("price", 18),
                                       result.get("is_listed", True))
    if "is_listed" in changes and type(changes["is_listed"]) is not bool:
        raise ValueError("上架状态必须为布尔值")
    result.update(options)
    if "title" in changes:
        title = str(changes["title"] or "").strip()
        if not title or len(title) > 120:
            raise ValueError("商品名称不能为空且不能超过120字")
        result["title"] = BagUploadWorkflow()._remove_variety_marker(title)
        if not result["title"]:
            raise ValueError("商品名称不能为空")
    if "category_id" in changes:
        value = changes["category_id"]
        if type(value) is not int or value <= 0:
            raise ValueError("请选择有效分类")
    if "rotation" in changes and (type(changes["rotation"]) is not int or changes["rotation"] not in (0, 90, 180, 270)):
        raise ValueError("只支持90度旋转")
    if "crop" in changes and changes["crop"] is not None:
        crop = changes["crop"]
        if not isinstance(crop, dict) or set(crop) != {"x", "y", "width", "height"}:
            raise ValueError("裁切区域格式错误")
        if any(type(value) not in (int, float) or not math.isfinite(value) for value in crop.values()):
            raise ValueError("裁切区域无效")
        if (crop["x"] < 0 or crop["y"] < 0 or crop["width"] <= 0 or crop["height"] <= 0
                or crop["x"] + crop["width"] > 1.000001 or crop["y"] + crop["height"] > 1.000001):
            raise ValueError("裁切区域超出原图")
    return result, any(result.get(key) != item.get(key) for key in RENDER_FIELDS)


def safe_file(root: Path, relative: str) -> Path:
    value = Path(relative)
    resolved_root = root.resolve()
    path = (resolved_root / value).resolve()
    if value.is_absolute() or not path.is_relative_to(resolved_root) or path == resolved_root:
        raise ValueError("无效的任务文件路径")
    return path


def transform_source(source: Path, target_path: Path, *, rotation=0, crop=None, target=None):
    with Image.open(source) as image:
        image = ImageOps.exif_transpose(image).convert("RGBA")
        if rotation:
            image = image.rotate(-rotation, expand=True)
        if crop:
            width, height = image.size
            box = (round(crop["x"] * width), round(crop["y"] * height),
                   round((crop["x"] + crop["width"]) * width),
                   round((crop["y"] + crop["height"]) * height))
            if box[2] <= box[0] or box[3] <= box[1]:
                raise ValueError("裁切区域过小")
            image = image.crop(box)
        if target:
            image = image.resize(target, Image.Resampling.LANCZOS)
        target_path.parent.mkdir(parents=True, exist_ok=True)
        image.save(target_path, "PNG")


def validate_source(path: Path, *, max_bytes=25 * 1024 * 1024, max_pixels=24_000_000):
    if path.stat().st_size > max_bytes:
        raise ValueError(f"单张PNG不能超过{max_bytes / 1024 / 1024:g}MB")
    with Image.open(path) as image:
        if image.format != "PNG" or image.width <= 0 or image.height <= 0:
            raise ValueError("请选择有效PNG图片")
        if image.width * image.height > max_pixels:
            raise ValueError(f"图片像素过大，最多{max_pixels}像素")
        image.verify()
