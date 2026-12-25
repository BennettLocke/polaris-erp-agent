"""库存查询流程"""
import re
from src.skills.base import BaseWorkflow
from src.core.tools.caller import get_tool_caller
from src.core.colors import extract_color_from_text as extract_known_color
from src.core.colors import known_colors, normalize_color
from src.core.product_name import PRODUCT_SPECS, normalize_product_name
from src.utils import get_logger

logger = get_logger("sjagent.skills.inventory")


class InventoryWorkflow(BaseWorkflow):
    """库存查询"""

    def __init__(self):
        self.caller = get_tool_caller()

    def _search_product(self, name: str) -> list:
        """多级搜索商品"""
        keywords = [name]
        # 去掉【品牌】前缀
        stripped = re.sub(r'【[^】]+】', '', name).strip()
        if stripped and stripped != name:
            keywords.append(stripped)
        # 逐字缩短
        base = stripped if stripped and stripped != name else name
        for i in range(len(base) - 1, 1, -1):
            sub = base[:i]
            if sub not in keywords:
                keywords.append(sub)

        for kw in keywords:
            try:
                results = self.caller.call("product_search", keyword=kw)
                if results:
                    return results
            except Exception:
                continue
        return []

    def _preprocess_input(self, text: str) -> str:
        """预处理用户输入，数字量词转中文"""
        import re
        # 数字+两/斤 → 中文
        replacements = {
            "0.5斤": "半斤",
            "1两": "一两",
            "2两": "二两",
            "3两": "三两",
            "4两": "四两",
            "5两": "五两",
            "3小盒": "三小盒",
            "6小盒": "六小盒",
            "10小盒": "十小盒",
        }
        for raw, normalized in replacements.items():
            text = text.replace(raw, normalized)
        return text

    def _warehouse_filter_from_text(self, text: str) -> tuple[str, int | None]:
        if any(word in text for word in ("自己店里", "自己", "店里", "本店")):
            return "自己店里", 1
        if any(word in text for word in ("百鑫仓库", "百鑫仓", "百鑫")):
            return "百鑫仓库", 2
        return "", None

    def _warehouse_filter_from_params(self, params: dict | None, user_input: str) -> tuple[str, int | None]:
        params = params or {}
        warehouse_id = params.get("warehouse_id")
        warehouse = str(params.get("warehouse") or "").strip()
        try:
            parsed_id = int(warehouse_id) if warehouse_id not in (None, "") else None
        except (TypeError, ValueError):
            parsed_id = None
        if parsed_id in (1, 2):
            return ("自己店里" if parsed_id == 1 else "百鑫仓库"), parsed_id
        if warehouse:
            if "自己" in warehouse or "店里" in warehouse or "本店" in warehouse:
                return "自己店里", 1
            if "百鑫" in warehouse:
                return "百鑫仓库", 2
        return self._warehouse_filter_from_text(user_input)

    @staticmethod
    def execute_readonly(question, get_native_db_client):
        """只查询可用量，不调用通用商品工具或 LLM。"""
        key = re.sub(
            r"请帮我|帮我|请问|查询|查一下|查下|查看|查|一下|还有多少套?|还有|有没有|有货吗?|"
            r"库存|存货|还剩|有多少套?|多少套?|的|[？?，。！呢吗\s]",
            "",
            question,
        )
        if not key:
            return "请提供商品名或 SKU，例如「查岩味库存」。"
        rows = get_native_db_client().query(
            """
            SELECT p.title,s.sku_no,s.color,w.name warehouse,u.name unit,b.available_qty
            FROM inventory_balance b JOIN product_sku s ON s.id=b.sku_id
            JOIN product_spu p ON p.id=s.spu_id JOIN warehouse w ON w.id=b.warehouse_id
            LEFT JOIN product_unit u ON u.id=b.unit_id
            WHERE p.deleted_at IS NULL AND s.deleted_at IS NULL
              AND (LOCATE(%s, CONCAT(p.title,COALESCE(s.color,''))) OR s.sku_no=%s)
            ORDER BY s.id,w.id LIMIT 11""",
            (key, key),
        )
        if not rows:
            return "未找到匹配的库存记录，请核对商品名或 SKU。"
        details = "\n".join(
            f"{r['title']} {r['color'] or ''} {r['sku_no']} · {r['warehouse']} 可用 {r['available_qty']}{r['unit'] or ''}"
            for r in rows[:10]
        )
        return "可用库存" + ("（仅显示前10条）" if len(rows) > 10 else "") + "\n" + details

    def execute(self, user_input: str, params: dict = None) -> dict:
        warehouse_name, warehouse_id = self._warehouse_filter_from_params(params, user_input)
        # 优先使用 LLM 预提取的参数
        if params and params.get("product_name"):
            product_name = params["product_name"]
            color_filter = params.get("color", "")
        elif params and not params.get("product_name"):
            return self._reply("没有识别到商品名，请重新描述，例如：查下半斤库存")
        else:
            from src.core.llm import llm_json
            # 预处理：数字量词转中文
            processed_input = self._preprocess_input(user_input)
            # LLM 提取商品名和颜色（fallback）
            color_filter = ""
            try:
                result = llm_json(
                    '从用户输入中提取商品名和颜色（如果有指定颜色的话）。返回JSON：{"product_name": "商品名", "color": "颜色或空字符串"}',
                    processed_input,
                )
                product_name = result.get("product_name", "")
                color_filter = result.get("color", "")
            except Exception:
                # fallback: 去掉常见前缀，尝试提取颜色
                product_name = processed_input.replace("查", "").replace("库存", "").replace("一下", "").strip()
                color_filter = extract_known_color(product_name)

        color_filter = normalize_color(color_filter)
        if product_name and not color_filter:
            color_filter = extract_known_color(f"{product_name} {user_input}")
        if product_name and color_filter:
            product_name = product_name.replace(color_filter, "").strip()

        if not product_name:
            return self._reply("请告诉我您要查询哪个商品的库存，例如：查下岩味库存")

        product_name = self._normalize_inventory_keyword(product_name, user_input)

        # 优先用一次 SQL 批量查询库存，避免先查商品再逐个查库存的 N+1 查询。
        try:
            rows = self.caller.call(
                "inventory_search",
                keyword=product_name,
                color=color_filter,
                warehouse_id=warehouse_id,
                only_in_stock=True,
                limit=100,
            )
        except Exception as e:
            logger.warning(f"[Inventory] 批量库存查询失败，回退旧路径: {e}")
            rows = []

        if rows:
            return self._reply(self._format_inventory_rows(rows, product_name))

        # 搜索商品（多级搜索），作为兼容回退路径。
        products = self._search_product(product_name)

        if not products:
            return self._reply(f"未找到商品「{product_name}」")

        # 查每个商品的库存，按仓库分组，只展示有库存的记录。
        fallback_rows = []
        for p in products[:50]:  # 最多查50个
            pid = p.get("id")
            name = p.get("title", "")
            spec = p.get("spec", "")
            try:
                inventory = self.caller.call("inventory_query_by_id", product_id=pid)
                if inventory:
                    for inv in inventory:
                        wh = inv.get("【仓库】", "")
                        qty = int(inv.get("库存数量", 0)) if inv.get("库存数量") else 0
                        color = inv.get("【颜色】", "") or spec
                        if warehouse_id and int(inv.get("warehouse_id") or 0) != int(warehouse_id):
                            continue
                        # 如果指定了颜色，过滤不匹配的
                        if color_filter and color_filter not in color:
                            continue
                        if qty <= 0:
                            continue
                        fallback_rows.append({
                            "产品名称": name,
                            "【颜色】": color,
                            "【仓库】": wh,
                            "库存数量": qty,
                        })
            except Exception:
                continue

        if not fallback_rows:
            return self._reply(f"未找到「{product_name}」的有库存记录")

        return self._reply(self._format_inventory_rows(fallback_rows, product_name))

    def _format_inventory_rows(self, rows: list[dict], keyword: str = "") -> str:
        """按仓库分组输出库存查询结果，只显示库存大于 0 的记录。"""
        warehouse_data = {}
        for row in rows:
            wh = row.get("【仓库】", "")
            qty = int(row.get("库存数量", 0) or 0)
            if qty <= 0:
                continue
            if wh not in warehouse_data:
                warehouse_data[wh] = []
            warehouse_data[wh].append((
                row.get("产品名称", ""),
                row.get("【颜色】", ""),
                qty,
            ))

        if not warehouse_data:
            return f"未找到「{keyword or '该商品'}」的有库存记录"

        total_qty = sum(qty for items in warehouse_data.values() for _, _, qty in items)
        total_skus = sum(len(items) for items in warehouse_data.values())
        lines = [f"库存查询：{keyword or '全部'}", f"总计：{total_skus} 条有库存记录，{total_qty} 套", ""]
        for wh_name, items in warehouse_data.items():
            warehouse_total = sum(qty for _, _, qty in items)
            lines.append(f"**{wh_name or '未知仓库'}**")
            lines.append("| 仓库 | 产品 | 颜色 | 库存 |")
            lines.append("| --- | --- | --- | ---: |")
            for name, color, qty in items:
                lines.append(f"| {wh_name or '未知仓库'} | {name} | {color or '-'} | {qty} |")
            lines.append(f"| {wh_name or '未知仓库'} | 合计 | {len(items)} 条记录 | {warehouse_total} |")
            lines.append("")
        return "\n".join(lines)

    def _normalize_inventory_keyword(self, product_name: str, user_input: str) -> str:
        """修正常见库存查询口语，避免把“礼盒”等泛词当商品名。"""
        text = f"{product_name} {user_input}"
        generic_words = ("礼盒", "盒子", "茶盒", "有什么", "有货", "库存", "查")
        keyword = product_name
        for word in generic_words:
            keyword = keyword.replace(word, "")

        for word in ("吗", "嘛", "呢"):
            keyword = keyword.replace(word, "")

        keyword = normalize_product_name(keyword, colors=known_colors(), specs=PRODUCT_SPECS)
        return keyword or product_name
