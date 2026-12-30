"""Shared inventory matching with a Web table and a compact mobile projection."""
from collections import defaultdict
from decimal import Decimal

from src.core.channel_policy import project_readonly_rows
from src.core.inventory_query import parse_inventory
from src.engine.native_db import get_native_db_client
from src.skills.base import BaseWorkflow
from src.utils import get_logger

logger = get_logger("sjagent.skills.inventory")
MAX_ROWS = 500
MOBILE_CHARS = 1200
INVENTORY_ALLOWED_FIELDS = (
    "title",
    "series",
    "size_label",
    "sku_no",
    "color",
    "warehouse",
    "unit",
    "available_qty",
)


def _number(value):
    return format(Decimal(str(value or 0)).normalize(), "f")


def _format(rows, *, mobile, notice):
    truncated = len(rows) > MAX_ROWS
    rows = project_readonly_rows(rows[:MAX_ROWS], INVENTORY_ALLOWED_FIELDS)
    totals = defaultdict(Decimal)
    details = []
    for row in rows:
        title = row.get("title") or ""
        size = row.get("size_label")
        if size and size not in title:
            title += " " + size
        sku = row.get("sku_no") or ""
        color = row.get("color") or "-"
        warehouse = row.get("warehouse") or ""
        unit = row.get("unit") or ""
        qty = _number(row.get("available_qty"))
        totals[unit] += Decimal(qty)
        if mobile:
            details.append(f"{title} {color} {sku} · {warehouse} 可用 {qty}{unit}")
        else:
            details.append(f"| {warehouse} | {title} | {color} | {qty} | {unit} | {sku} |")

    summary = "、".join(f"{_number(qty)}{unit}" for unit, qty in totals.items())
    scope = f"仅统计前{MAX_ROWS}项" if truncated else f"共匹配{len(rows)}项"
    lines = [notice] if notice else []
    lines.append(f"库存查询 · {scope}，总可用量 {summary}")
    if not mobile:
        lines.extend(["| 仓库 | 产品 | 颜色 | 库存 | 单位 | SKU |", "| --- | --- | --- | ---: | --- | --- |"])
        return "\n".join(lines + details)

    length = len("\n".join(lines))
    for index, detail in enumerate(details):
        if length + len(detail) + 32 > MOBILE_CHARS:
            lines.append(f"仅展示前{index}项，请补充规格、颜色或仓库。")
            break
        lines.append(detail)
        length += len(detail) + 1
    return "\n".join(lines)


def _lookup(question, client_factory, *, mobile, params=None):
    query = parse_inventory(question, params)
    if not (query.name or query.sku or query.size):
        return "请提供商品名或 SKU，例如「查岩味库存」。"
    if len(query.name) > 80 or len(query.name.split()) > 6:
        return "请缩短查询，提供商品名、规格、颜色或 SKU。"
    db = client_factory()
    rows = db.search_available_inventory(query, limit=MAX_ROWS + 1)
    notice = ""
    if not rows and (query.name or query.sku) and (query.size or query.color):
        rows = db.search_available_inventory(query, similar=True, limit=MAX_ROWS + 1)
        if rows:
            notice = f"未精确匹配「{query.size}{query.color}」，以下为相近商品库存。"
    if not rows:
        return "未找到匹配的商品，请核对品名、仓库或 SKU，也可只输入系列名查询。"
    logger.info(f"inventory matched rows={len(rows)} similar={bool(notice)}")
    return _format(rows, mobile=mobile, notice=notice)


class InventoryWorkflow(BaseWorkflow):
    """自然语言实时库存查询流程。"""

    skill_title = "实时库存查询"
    skill_description = "按品名、规格、颜色、仓库或 SKU 查询实时可用库存与分仓分布。"
    skill_access = "readonly"

    @staticmethod
    def execute_readonly(question, get_native_db_client, *, params=None, policy=None):
        return _lookup(question, get_native_db_client, mobile=True, params=params)

    def execute(self, user_input: str, params: dict = None) -> dict:
        return self._reply(_lookup(user_input, get_native_db_client, mobile=False, params=params))
