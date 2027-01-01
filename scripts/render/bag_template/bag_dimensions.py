"""Validated physical bag dimensions shared by preparation and rendering."""

from decimal import Decimal
import math
from numbers import Real


__all__ = ["resolve_bag_dimensions", "bag_target_size"]

_DEFAULTS = {
    "rock-tea": (55, 150),
    "black-tea": (52, 110),
    "wide": (65, 130),
}
_ALIASES = {
    "rock-tea": {"rock", "rock-tea", "yancha", "岩茶", "长泡袋", "长款泡袋", "15cm泡袋", "16cm泡袋"},
    "black-tea": {"red", "black-tea", "hongcha", "红茶", "短泡袋"},
    "wide": {"wide", "wide-bag", "宽版", "宽版泡袋"},
}


def resolve_bag_dimensions(bag_type, value=None):
    """Return a fresh width/height dict in mm, or raise a Chinese ValueError.

    Values must be finite real numbers (not bool), with at most two decimal
    places. Width is 10..300 mm, height is 30..500 mm, and height/width is 0.5..10.
    """
    name = bag_type.strip().lower() if isinstance(bag_type, str) else ""
    key = next((key for key, aliases in _ALIASES.items() if name in aliases), None)
    if key is None:
        raise ValueError("未知泡袋类型，请选择岩茶、红茶或宽版模板")
    if value is None:
        width, height = (55, 160) if name == "16cm泡袋" else _DEFAULTS[key]
        return {"width": width, "height": height}
    if not isinstance(value, dict) or set(value) != {"width", "height"}:
        raise ValueError("泡袋尺寸必须是且仅包含 width（宽度）和 height（高度）的对象")

    result = {}
    for field, label, low, high in (("width", "宽度", 10, 300), ("height", "高度", 30, 500)):
        raw = value[field]
        if isinstance(raw, bool) or not isinstance(raw, Real):
            raise ValueError(f"泡袋{label}必须是有限数字，不能是布尔值")
        try:
            number = float(raw)
        except (OverflowError, ValueError):
            raise ValueError(f"泡袋{label}必须是有限数字") from None
        if not math.isfinite(number):
            raise ValueError(f"泡袋{label}必须是有限数字")
        if not low <= number <= high:
            raise ValueError(f"泡袋{label}必须在 {low}..{high} 毫米之间")
        if Decimal(str(number)).as_tuple().exponent < -2:
            raise ValueError(f"泡袋{label}最多保留两位小数")
        result[field] = int(number) if number.is_integer() else number

    width, height = (Decimal(str(result[field])) for field in ("width", "height"))
    if height * 2 < width or height > width * 10:
        raise ValueError("泡袋尺寸高宽比必须在 0.5..10 之间")
    return result


def bag_target_size(dimensions):
    """Return approximately 10 px/mm, bounded by 6000 px/edge and 16 MP."""
    if dimensions is None:
        raise ValueError("请提供泡袋宽度和高度尺寸")
    dimensions = resolve_bag_dimensions("rock-tea", dimensions)
    width, height = dimensions["width"], dimensions["height"]
    scale = min(10, 6000 / width, 6000 / height, math.sqrt(16_000_000 / (width * height)))
    return max(1, round(width * scale)), max(1, round(height * scale))
