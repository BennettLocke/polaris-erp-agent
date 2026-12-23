"""Pure draft validation and original-based image transforms for bag import."""
from __future__ import annotations

import math
import hashlib
import json
import re
import warnings
import uuid
from pathlib import Path

from PIL import Image, ImageOps
from scripts.render.bag_template.bag_dimensions import resolve_bag_dimensions
from src.services.bag_import_limits import MAX_BAG_IMPORT_IMAGE_BYTES, MAX_BAG_IMPORT_IMAGE_PIXELS

from src.skills.bag_upload.workflow import BagUploadWorkflow, parse_bag_upload_options

from .listing_terms import cost_value, supplier_id

EDITABLE = {"title", "bag_type", "category_id", "price", "supplier", "cost_price", "is_listed", "rotation", "crop", "quad_points", "dimensions_mm"}
RENDER_FIELDS = {"title", "bag_type", "rotation", "crop", "quad_points"}
MAX_WORKING_EDGE = 6000
MAX_WORKING_PIXELS = 16_000_000
WIDE_TEMPLATE_VERSION = "wide-65x130-v4-square"


def prepared_fingerprint(data):
    source = {key: data.get(key) for key in ("source_path", "bag_type", "rotation", "crop", "quad_points")}
    return hashlib.sha256(json.dumps(source, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def remember_prepared(row, data):
    # A current legacy preview proves its standard belongs to the current source.
    if (not data.get("prepared_fingerprint") and data.get("standard_path")
            and row["generated_revision"] == row["revision"] and not outdated_wide_preview(data)):
        data["prepared_fingerprint"] = prepared_fingerprint(data)
        data["prepared_layout_dimensions_mm"] = data.get("dimensions_mm")


def outdated_wide_preview(item):
    return item.get("bag_type") == "宽版" and item.get("render_template_version") != WIDE_TEMPLATE_VERSION


def filename_title(filename):
    stem = re.sub(r"^\d+[\s._-]+", "", Path(str(filename)).stem.strip())
    # SJ lookup and classification use the untouched filename, never this title.
    cleaned = BagUploadWorkflow()._display_title_from_filename(stem)
    if not re.search(r"\d\s*[xX×*]\s*\d+(?:\.\d+)?\s*$", cleaned):
        cleaned = re.sub(r"[\s._-]*(?:[（(]\s*\d+\s*[)）]|\d+)\s*$", "", cleaned).rstrip(" ._-")
    return cleaned[:120] or "泡袋新品"


def validate_quad(points):
    if not isinstance(points, list) or len(points) != 4:
        raise ValueError("请依次定位左上、右上、右下、左下四个角")
    for point in points:
        if not isinstance(point, dict) or set(point) != {"x", "y"}:
            raise ValueError("定位点格式错误")
        if any(type(value) not in (float, int) or not math.isfinite(value) or not 0 <= value <= 1 for value in point.values()):
            raise ValueError("定位点超出图片或坐标无效")
    for index in range(4):
        a, b, c = points[index], points[(index + 1) % 4], points[(index + 2) % 4]
        cross = (b["x"] - a["x"]) * (c["y"] - b["y"]) - (b["y"] - a["y"]) * (c["x"] - b["x"])
        if cross <= 0.000001:
            raise ValueError("四角不能交叉、重叠或反向，请按左上、右上、右下、左下重新定位")
    return points


def _finite_quad(points):
    return (isinstance(points, list) and len(points) == 4 and all(
        isinstance(p, dict) and set(p) == {"x", "y"}
        and all(type(n) in (float, int) and math.isfinite(n) for n in p.values()) for p in points))


def make_auto_geometry(item, metadata, expected_size):
    if (not isinstance(metadata, dict) or type(metadata.get("version")) is not int or metadata["version"] != 1
            or metadata.get("method") not in {"linefit", "raw"}
            or any(type(metadata.get(key)) is not int or metadata[key] < 2 or metadata[key] > MAX_WORKING_EDGE for key in ("image_width", "image_height"))
            or (metadata["image_width"], metadata["image_height"]) != tuple(expected_size)
            or metadata["image_width"] * metadata["image_height"] > MAX_WORKING_PIXELS):
        raise ValueError("自动定位信息与当前原稿不符，请重新生成")
    points = metadata.get("quad_points")
    if not _finite_quad(points):
        raise ValueError("自动定位信息不完整，请重新生成")
    # Keep the exact detector output. Clamping would describe a different warp.
    return {**{key: metadata[key] for key in ("version", "method", "image_width", "image_height", "quad_points")},
            "source_path": item["source_path"], "rotation": item.get("rotation", 0)}


def automatic_quad(item):
    record = item.get("auto_geometry")
    if (not isinstance(record, dict) or record.get("version") != 1
            or record.get("source_path") != item.get("source_path") or record.get("rotation") != item.get("rotation", 0)):
        return None, "尚无自动定位信息，重新生成后可微调"
    points = record.get("quad_points")
    if not _finite_quad(points):
        return None, "自动定位信息无效，请重新生成或手动定位"
    try:
        return validate_quad(points), ""
    except ValueError:
        return points, "程序自动边界无效或超出原图，请拖动调整或重新选四点"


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
    if changes.get("quad_points") is not None and changes.get("crop") is not None:
        raise ValueError("矩形裁切和四点定位只能使用一种")
    if changes.get("quad_points") is not None:
        validate_quad(changes["quad_points"])
        result["crop"] = None
    elif changes.get("crop") is not None:
        result["quad_points"] = None
    if "rotation" in changes and changes["rotation"] != item.get("rotation", 0):
        result["auto_geometry"] = None
        if "quad_points" not in changes:
            result["quad_points"] = None
        if "crop" not in changes:
            result["crop"] = None
    options = parse_bag_upload_options(result.get("bag_type"), result.get("price", 18),
                                       result.get("is_listed", True))
    if "is_listed" in changes and type(changes["is_listed"]) is not bool:
        raise ValueError("上架状态必须为布尔值")
    result.update(options)
    if "cost_price" in changes:
        result["cost_price"] = cost_value(changes["cost_price"])
    if "supplier" in changes:
        result["supplier"] = supplier_id(changes["supplier"])
    if "dimensions_mm" in changes:
        result["dimensions_mm"] = (resolve_bag_dimensions(result["bag_type"], changes["dimensions_mm"])
                                   if changes["dimensions_mm"] is not None else None)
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
    size_changed = resolve_bag_dimensions(result["bag_type"], result.get("dimensions_mm")) != resolve_bag_dimensions(item["bag_type"], item.get("dimensions_mm"))
    return result, size_changed or any(result.get(key) != item.get(key) for key in RENDER_FIELDS)


def safe_file(root: Path, relative: str) -> Path:
    value = Path(relative)
    resolved_root = root.resolve()
    path = (resolved_root / value).resolve()
    if value.is_absolute() or not path.is_relative_to(resolved_root) or path == resolved_root:
        raise ValueError("无效的任务文件路径")
    return path


def bounded_image(source):
    # Only this bag decoder accepts the larger image budget. Global Pillow bomb
    # settings remain intact for every other upload and concurrent request.
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", Image.DecompressionBombWarning)
        try:
            with Image.open(source) as original:
                if original.width * original.height > MAX_BAG_IMPORT_IMAGE_PIXELS:
                    raise ValueError("泡袋图片像素过大，单张最多1亿像素")
                if original.getexif().get(274, 1) not in (None, 1):
                    original = ImageOps.exif_transpose(original)
                scale = min(1, MAX_WORKING_EDGE / max(original.size), math.sqrt(MAX_WORKING_PIXELS / (original.width * original.height)))
                size = (max(1, int(original.width * scale)), max(1, int(original.height * scale)))
                original.thumbnail(size, Image.Resampling.LANCZOS, reducing_gap=3.0)
                return original.convert("RGBA")
        except Image.DecompressionBombError:
            raise ValueError("泡袋图片像素过大，单张最多1亿像素") from None


def create_editor_preview(source, output):
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(f".{output.stem}-{uuid.uuid4().hex}.tmp")
    try:
        with bounded_image(source) as image:
            image.save(temporary, "PNG")
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)


def transform_source(source: Path, target_path: Path, *, rotation=0, crop=None, quad_points=None, target=None):
    if quad_points is not None:
        validate_quad(quad_points)
        if crop is not None or not target:
            raise ValueError("四点定位必须指定模板尺寸，不能同时矩形裁切")
    with bounded_image(source) as image:
        if rotation:
            image = image.rotate(-rotation, expand=True)
        if quad_points:
            import numpy as np
            from scripts.render.bag_template.prepare_bag_image_v2 import warp_to_target
            rect = np.array([[point["x"] * (image.width - 1), point["y"] * (image.height - 1)] for point in quad_points], dtype=np.float32)
            image = Image.fromarray(warp_to_target(np.asarray(image), rect, target_w=target[0], target_h=target[1], ordered=True))
        if crop:
            width, height = image.size
            box = (round(crop["x"] * width), round(crop["y"] * height),
                   round((crop["x"] + crop["width"]) * width),
                   round((crop["y"] + crop["height"]) * height))
            if box[2] <= box[0] or box[3] <= box[1]:
                raise ValueError("裁切区域过小")
            image = image.crop(box)
        if target and not quad_points:
            image = image.resize(target, Image.Resampling.LANCZOS)
        target_path.parent.mkdir(parents=True, exist_ok=True)
        image.save(target_path, "PNG")


def validate_source(path: Path, *, max_bytes=MAX_BAG_IMPORT_IMAGE_BYTES, max_pixels=MAX_BAG_IMPORT_IMAGE_PIXELS):
    if path.stat().st_size > max_bytes:
        raise ValueError(f"单张PNG不能超过{max_bytes / 1024 / 1024:g}MB")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", Image.DecompressionBombWarning)
        try:
            with Image.open(path) as image:
                if image.format != "PNG" or image.width <= 0 or image.height <= 0:
                    raise ValueError("请选择有效PNG图片")
                if image.width * image.height > max_pixels:
                    raise ValueError(f"泡袋图片像素过大，单张最多{max_pixels:,}像素")
                image.verify()
        except Image.DecompressionBombError:
            raise ValueError(f"泡袋图片像素过大，单张最多{max_pixels:,}像素") from None
