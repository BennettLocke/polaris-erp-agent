"""
文字下单固定流程（流程 B）

步骤：
B1. 接收资料 → LLM 提取参数
B2. 查询信息（客户 + 商品）
B3. 查价格
B4. 库存决策
B5. 开销售单
"""
import json
import re
from src.skills.base import BaseWorkflow
from src.core.tools.caller import get_tool_caller
from src.core.config import get_config
from src.core.customer_name import has_customer_name_craft_noise, normalize_customer_name
from src.core.colors import extract_color_from_text as extract_known_color
from src.core.colors import known_colors, normalize_color as normalize_known_color
from src.core.product_matcher import ProductMatcher
from src.core.product_name import PRODUCT_SPECS, normalize_product_name
from src.utils import get_logger
from scripts.common.unit_converter import calculate_purchase_quantity, is_one_piece_order

logger = get_logger("sjagent.skills.order_flow")

# 不查库存的类别。数据库的 is_stock_item/product_type 优先，这里只做旧数据兜底。
NON_CHECK_CATEGORIES = ["泡袋", "茶袋", "包茶", "标签", "服务", "设计", "制版", "辅料", "烫金泡袋", "提袋UV", "提袋丝印", "烫膜"]

# 单位映射
UNIT_MAP = {"套": 1, "捆": 2, "个": 3, "斤": 4, "张": 5, "件": 1}


class OrderFlowWorkflow(BaseWorkflow):
    """文字下单固定流程"""

    skill_title = "文字开单"
    skill_description = "解析自然语言开单指令，匹配客户、商品、颜色与历史价，确认后生成销售单。"
    skill_access = "controlled_write"

    def __init__(self):
        self.caller = get_tool_caller()
        self.config = get_config()
        self.product_matcher = ProductMatcher(self.caller, colors=self._colors())

    def execute(self, user_input: str, params: dict = None) -> dict:
        """
        B1: 提取参数（优先用 LLM 预提取的，否则 fallback）
        B2-B5: 固定流程执行
        """
        user_input = self._normalize_order_input(user_input)
        # 优先使用 LLM 预提取的参数
        if params and params.get("products"):
            # 从统一 LLM 结果中提取订单参数
            logger.info(f"[OrderFlow] B1: 使用预提取参数")
        elif params and not params.get("products"):
            return self._reply("没有识别到商品信息，请重新描述，例如：测试客户 下单 标签4张 岩味半斤红色1套")
        else:
            from src.core.llm import llm_extract_order_params
            logger.info(f"[OrderFlow] B1: LLM 提取参数 - {user_input[:50]}")
            params = llm_extract_order_params(user_input)

        params = params or {}
        workflow_order_id = params.get("workflow_order_id") or params.get("workflow_id") or params.get("source_workflow_id")
        workflow_order_ids = self._normalize_workflow_order_ids(params.get("workflow_order_ids"), workflow_order_id)
        inline_products = self._extract_inline_products(user_input)
        if len(inline_products) > len(params.get("products", []) or []):
            params["products"] = inline_products
        params["products"] = self._enrich_order_products(params.get("products", []), user_input)
        raw_customer = params.get("customer") or params.get("customer_name") or params.get("company_name") or ""
        customer_defaulted = bool(params.get("customer_defaulted")) or not bool(str(raw_customer or "").strip())
        customer_name = normalize_customer_name(raw_customer or "散客") or "散客"
        params["customer"] = customer_name
        params.setdefault("customer_name", customer_name)
        products = params.get("products", [])
        warehouse_hint = params.get("warehouse") or self._extract_warehouse_hint(user_input)
        skip_inventory = bool(params.get("skip_inventory")) or self._skip_inventory_check(user_input)
        logger.info(f"[OrderFlow] 提取结果: customer={customer_name}, products={len(products)}个, warehouse={warehouse_hint}")

        if not products:
            return self._reply("没有识别到商品信息，请重新描述，例如：测试客户 下单 标签4张 岩味半斤红色1套")

        # ---- B2: 查询客户 ----
        logger.info("[OrderFlow] B2: 查询客户")
        customer_id = self._search_customer(customer_name)
        if customer_id is None:
            logger.info(f"[OrderFlow] 客户不存在，自动创建: {customer_name}")
            customer_id = self._create_customer(customer_name)
            if customer_id is None:
                return self._reply(f"客户「{customer_name}」不存在，自动创建也失败了。请到后台确认客户名称后再开单。")

        # ---- B2: 查询商品 ----
        logger.info("[OrderFlow] B2: 查询商品")
        resolved_products = []
        for index, p in enumerate(products):
            resolved = self._search_product(p)
            if resolved is None:
                return self._ask(
                    self._format_product_clarification_question(p),
                    {
                        "customer_id": customer_id,
                        "customer_name": customer_name,
                        "customer_defaulted": customer_defaulted,
                        "products": products,
                        "product_index": index,
                        "warehouse_hint": warehouse_hint,
                        "workflow_order_id": workflow_order_id,
                        "workflow_order_ids": workflow_order_ids,
                        "pending_action": "confirm_product_name",
                    },
                )
            resolved_products.append(resolved)

        resolved_products = self._merge_sales_products(resolved_products)

        # ---- B3: 查价格 ----
        logger.info("[OrderFlow] B3: 查价格")
        for p in resolved_products:
            self._fill_price(customer_id, p)

        # ---- B4: 库存决策 ----
        logger.info("[OrderFlow] B4: 库存决策")
        if skip_inventory:
            warehouse_id = self._warehouse_id_from_hint(warehouse_hint)
            for p in resolved_products:
                p["warehouse_id"] = warehouse_id
            inventory_result = {"status": "ok", "warehouse_id": warehouse_id, "skip_inventory": True}
        else:
            inventory_result = self._inventory_decision(resolved_products, warehouse_hint)

        if inventory_result["status"] == "ask":
            # 需要问用户确认仓库/进货等关键动作
            state = {
                "customer_id": customer_id,
                "customer_name": customer_name,
                "customer_defaulted": customer_defaulted,
                "products": resolved_products,
                "warehouse_hint": warehouse_hint,
                "workflow_order_id": workflow_order_id,
                "workflow_order_ids": workflow_order_ids,
                "pending_action": inventory_result.get("pending_action", "choose_warehouse"),
                "pending_warehouse": inventory_result.get("pending_warehouse"),
            }
            return self._ask(inventory_result["question"], state)

        # ---- B5: 开单 ----
        logger.info("[OrderFlow] B5: 开单")
        warehouse_id = inventory_result.get("warehouse_id", 2)
        return self._confirm_create_order(
            customer_id,
            customer_name,
            resolved_products,
            warehouse_id,
            inventory_result["status"] == "auto_purchase",
            skip_inventory=inventory_result.get("skip_inventory", False),
            customer_defaulted=customer_defaulted,
            workflow_order_id=workflow_order_id,
            workflow_order_ids=workflow_order_ids,
        )

    def resume(self, user_input: str, state: dict) -> dict:
        """Resume a paused order flow after a user confirmation."""
        from src.core.llm import llm_extract_warehouse

        if state.get("pending_action") == "customer_missing":
            customer_name = state.get("customer_name", "")
            products = state.get("products", [])
            warehouse_hint = state.get("warehouse_hint")
            workflow_order_id = state.get("workflow_order_id") or state.get("workflow_id") or state.get("source_workflow_id")
            workflow_order_ids = self._normalize_workflow_order_ids(state.get("workflow_order_ids"), workflow_order_id)
            text = user_input.strip()
            if self._is_stop_order(text):
                return self._reply("已取消本次开单。")
            if self._wants_create_customer(text):
                customer_id = self._create_customer(customer_name)
                if not customer_id:
                    return self._reply(f"客户「{customer_name}」创建失败，请到后台确认后再开单。")
                return self._continue_after_product_resolution(
                    customer_id,
                    customer_name,
                    products,
                    warehouse_hint,
                    workflow_order_id=workflow_order_id,
                    workflow_order_ids=workflow_order_ids,
                )

            corrected_name = text
            customer_id = self._search_customer(corrected_name)
            if customer_id is None:
                return self._ask(
                    f"客户「{corrected_name}」也没有找到。回复「创建客户」创建「{customer_name}」，或回复正确客户名。",
                    {
                        "customer_name": customer_name,
                        "products": products,
                        "warehouse_hint": warehouse_hint,
                        "workflow_order_id": workflow_order_id,
                        "workflow_order_ids": workflow_order_ids,
                        "pending_action": "customer_missing",
                    },
                )
            return self._continue_after_product_resolution(
                customer_id,
                corrected_name,
                products,
                warehouse_hint,
                workflow_order_id=workflow_order_id,
                workflow_order_ids=workflow_order_ids,
            )

        if state.get("pending_action") == "confirm_image_sales":
            if not self._is_yes(user_input):
                return self._reply("已创建工作流订单，未继续开销售单。")
            params = state.get("order_params") or {}
            if not params.get("products"):
                return self._reply("图片识别结果里没有可开单的商品，请重新上传或补充商品信息。")
            return self.execute("图片识别结果确认开单", params=params)

        customer_id = state["customer_id"]
        customer_name = state.get("customer_name", "")
        products = state["products"]
        pending_action = state.get("pending_action", "choose_warehouse")
        workflow_order_id = state.get("workflow_order_id") or state.get("workflow_id") or state.get("source_workflow_id")
        workflow_order_ids = self._normalize_workflow_order_ids(state.get("workflow_order_ids"), workflow_order_id)

        if pending_action == "confirm_create_order":
            price = self._extract_price_override(user_input)
            if price is not None and products:
                if len(products) != 1:
                    return self._ask("请在确认弹窗中逐项修改商品单价。", state)
                products[0].update(price=price, price_overridden=True, price_source="manual_override",
                                   price_reference_item_id=None)
                return self._ask(f"已更新单价为 {price:g} 元，请核对后确认开单。", state)
            if any(word in user_input for word in ["修改", "改成", "改为", "换成"]):
                qty_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:张|套|件|个|份|盒)?", user_input)
                if qty_match and products:
                    qty = max(1, int(float(qty_match.group(1))))
                    products[0]["qty"] = qty
                    products[0]["quantity"] = qty
                    state["products"] = products
                return self._ask("已更新确认信息，请在确认弹窗里继续核对；确认后我再执行开单。", state)
            if not self._is_yes(user_input):
                if self._is_stop_order(user_input) or any(word in user_input for word in ["取消", "不要", "否", "不"]):
                    return self._reply("已取消本次开单，没有创建销售单。")
                return self._ask("还没有执行开单。请在确认弹窗核对后点确认，或回复「取消」停止。", state)
            purchase_results = []
            if state.get("auto_purchase"):
                purchase_result = self._execute_purchase(products, int(state.get("warehouse_id") or 2))
                if purchase_result.get("error"):
                    return self._reply(f"进货失败：{purchase_result['error']}")
                purchase_results = purchase_result.get("purchase_results", [])
            elif not state.get("skip_inventory"):
                shortage = self._purchase_confirmation_for_shortage(
                    customer_id,
                    customer_name,
                    products,
                    int(state.get("warehouse_id") or 2),
                    workflow_order_ids=workflow_order_ids,
                )
                if shortage:
                    return shortage
            return self._create_order(
                customer_id,
                customer_name,
                products,
                state.get("warehouse_id", 2),
                workflow_order_id=workflow_order_id,
                workflow_order_ids=workflow_order_ids,
                purchase_results=purchase_results,
            )

        if pending_action == "confirm_product_name":
            index = state.get("product_index", 0)
            if self._is_yes(user_input):
                products = self._enrich_order_products(products)
            elif 0 <= index < len(products):
                products[index] = self._apply_product_correction(products[index], user_input)
                self._sync_product_correction_to_workflow(
                    index,
                    products[index],
                    workflow_order_ids,
                )
                products = self._enrich_order_products(products)
            return self._continue_after_product_resolution(
                customer_id=customer_id,
                customer_name=customer_name,
                products=products,
                warehouse_hint=state.get("warehouse_hint"),
                workflow_order_id=workflow_order_id,
                workflow_order_ids=workflow_order_ids,
            )

        if pending_action == "confirm_self_ship":
            if self._is_stop_order(user_input):
                return self._reply("已取消本次开单。")
            if self._wants_purchase(user_input) or not self._is_yes(user_input):
                for p in products:
                    if p.get("pending_self_ship"):
                        p["warehouse_id"] = 2
                        p["need_purchase"] = True
                        p.pop("pending_self_ship", None)
                if not self._need_purchase_confirmation(products):
                    return self._confirm_create_order(
                        customer_id,
                        customer_name,
                        products,
                        2,
                        auto_purchase=True,
                        workflow_order_id=workflow_order_id,
                        workflow_order_ids=workflow_order_ids,
                    )
                return self._ask(
                    self._format_purchase_confirm_question(products, customer_name),
                    {
                        "customer_id": customer_id,
                        "customer_name": customer_name,
                        "products": products,
                        "workflow_order_id": workflow_order_id,
                        "workflow_order_ids": workflow_order_ids,
                        "pending_action": "confirm_purchase",
                    },
                )
            for p in products:
                if p.get("pending_self_ship"):
                    p["warehouse_id"] = 1
                    p.pop("pending_self_ship", None)
            if any(p.get("need_purchase") for p in products):
                if not self._need_purchase_confirmation(products):
                    return self._confirm_create_order(
                        customer_id,
                        customer_name,
                        products,
                        2,
                        auto_purchase=True,
                        workflow_order_id=workflow_order_id,
                        workflow_order_ids=workflow_order_ids,
                    )
                return self._ask(
                    "还有商品百鑫和自己店里都无货，需要先进货到百鑫仓库。请回复「确认」进货并继续开单，或回复「取消」停止。",
                    {
                        "customer_id": customer_id,
                        "customer_name": customer_name,
                        "products": products,
                        "workflow_order_id": workflow_order_id,
                        "workflow_order_ids": workflow_order_ids,
                        "pending_action": "confirm_purchase",
                    },
                )
            return self._confirm_create_order(
                customer_id,
                customer_name,
                products,
                1,
                workflow_order_id=workflow_order_id,
                workflow_order_ids=workflow_order_ids,
            )

        if pending_action == "confirm_purchase":
            if not self._is_yes(user_input):
                return self._reply("已取消进货，本次订单未开单。")
            warehouse_id = int(state.get("warehouse_id") or 2)
            purchase_result = self._execute_purchase(
                products,
                warehouse_id,
                purchase_products=state.get("purchase_products"),
            )
            if purchase_result.get("error"):
                return self._reply(f"进货失败：{purchase_result['error']}")
            if state.get("return_to_order"):
                warehouse_id = int((products[0] or {}).get("warehouse_id") or warehouse_id) if products else warehouse_id
                return self._create_order(
                    customer_id,
                    customer_name,
                    products,
                    warehouse_id,
                    workflow_order_id=workflow_order_id,
                    workflow_order_ids=workflow_order_ids,
                    purchase_results=purchase_result.get("purchase_results", []),
                )
            return self._reply("进货成功。")

        warehouse = llm_extract_warehouse(user_input)
        warehouse_id = warehouse["warehouse_id"]
        if warehouse_id == 1:
            for p in products:
                p["pending_self_ship"] = True
            return self._ask(
                "你选择从自己店里发货。请确认是否使用自己店里的库存发货？",
                {
                    "customer_id": customer_id,
                    "customer_name": customer_name,
                    "products": products,
                    "workflow_order_id": workflow_order_id,
                    "workflow_order_ids": workflow_order_ids,
                    "pending_action": "confirm_self_ship",
                },
            )

        for p in products:
            if p.get("pending_warehouse_choice"):
                p["warehouse_id"] = 2
                p.pop("pending_warehouse_choice", None)
        if any(p.get("need_purchase") for p in products):
            if not self._need_purchase_confirmation(products):
                return self._confirm_create_order(
                    customer_id,
                    customer_name,
                    products,
                    2,
                    auto_purchase=True,
                    workflow_order_id=workflow_order_id,
                    workflow_order_ids=workflow_order_ids,
                )
            return self._ask(
                "还有商品百鑫和自己店里都无货，需要先进货到百鑫仓库。请回复「确认」进货并继续开单，或回复「取消」停止。",
                {
                    "customer_id": customer_id,
                    "customer_name": customer_name,
                    "products": products,
                    "workflow_order_id": workflow_order_id,
                    "workflow_order_ids": workflow_order_ids,
                    "pending_action": "confirm_purchase",
                },
            )
        logger.info(f"[OrderFlow] resume warehouse={warehouse['warehouse_name']}(id={warehouse_id})")
        return self._confirm_create_order(
            customer_id,
            customer_name,
            products,
            warehouse_id,
            workflow_order_id=workflow_order_id,
            workflow_order_ids=workflow_order_ids,
        )

    # ---- 内部方法 ----

    def _normalize_order_input(self, text: str) -> str:
        value = str(text or "").strip()
        # Common speech/typing style: "开单测试客户 喜物..." should be read as
        # "开单 测试客户 喜物...", otherwise the first command can leak into
        # the customer/product boundary.
        value = re.sub(r"^(开单|下单|销售单|帮我开单|帮我下单)(?=\S)", r"\1 ", value)
        return re.sub(r"\s+", " ", value).strip()

    @staticmethod
    def _normalize_workflow_order_ids(values, primary_id=None) -> list[int]:
        raw_values = values if isinstance(values, (list, tuple, set)) else [values]
        normalized: list[int] = []
        for raw_value in [*raw_values, primary_id]:
            try:
                workflow_id = int(raw_value or 0)
            except (TypeError, ValueError):
                continue
            if workflow_id > 0 and workflow_id not in normalized:
                normalized.append(workflow_id)
        return normalized

    def _extract_inline_products(self, text: str) -> list[dict]:
        products = []
        value = self._normalize_order_input(text)
        for match in re.finditer(r"([^\s，,、]+?)\s*(\d+(?:\.\d+)?)\s*(套|张|件|个|盒|份)", value):
            raw_name = match.group(1).strip()
            if not raw_name or raw_name in {"开单", "下单", "销售单", "客户", "商品"}:
                continue
            colors = self._extract_colors_in_text(raw_name)
            qty_text = match.group(2)
            qty = int(float(qty_text))
            unit = match.group(3)
            if "各" in raw_name and len(colors) >= 2:
                name = raw_name.replace("各", "")
                for color in colors:
                    name = name.replace(color, "")
                name = name.strip()
                for color in colors:
                    products.append({"name": name, "color": color, "qty": qty, "quantity": qty, "unit": unit, "_qty_text": qty_text})
                continue
            color = colors[0] if colors else ""
            name = raw_name.replace(color, "").strip() if color else raw_name
            products.append({"name": name, "color": color or "", "qty": qty, "quantity": qty, "unit": unit, "_qty_text": qty_text})
        return products

    def _extract_warehouse_hint(self, text: str) -> str | None:
        value = str(text or "")
        if any(word in value for word in ("自己店里", "自己仓", "店里仓", "门店", "店里", "自己")):
            return "自己店里"
        if any(word in value for word in ("百鑫仓库", "百鑫仓", "百鑫")):
            return "百鑫仓库"
        return None

    def _warehouse_id_from_hint(self, warehouse_hint: str | None) -> int:
        return 1 if warehouse_hint and ("自己" in warehouse_hint or "店里" in warehouse_hint) else 2

    def _skip_inventory_check(self, text: str) -> bool:
        value = str(text or "")
        return any(word in value for word in ("不用查库存", "不查库存", "免库存", "直接开单", "直接开"))

    def _continue_after_product_resolution(
        self,
        customer_id: int,
        customer_name: str,
        products: list[dict],
        warehouse_hint: str | None,
        workflow_order_id: int | None = None,
        workflow_order_ids: list[int] | None = None,
    ) -> dict:
        """Continue order flow after the user corrected a product name."""
        products = self._enrich_order_products(products)
        resolved_products = []
        for index, p in enumerate(products):
            resolved = self._search_product(p)
            if resolved is None:
                return self._ask(
                    self._format_product_clarification_question(p, retry=True),
                    {
                        "customer_id": customer_id,
                        "customer_name": customer_name,
                        "products": products,
                        "product_index": index,
                        "warehouse_hint": warehouse_hint,
                        "workflow_order_id": workflow_order_id,
                        "workflow_order_ids": workflow_order_ids or [],
                        "pending_action": "confirm_product_name",
                    },
                )
            resolved_products.append(resolved)

        resolved_products = self._merge_sales_products(resolved_products)

        for p in resolved_products:
            self._fill_price(customer_id, p)

        inventory_result = self._inventory_decision(resolved_products, warehouse_hint)
        if inventory_result["status"] == "ask":
            return self._ask(
                inventory_result["question"],
                {
                    "customer_id": customer_id,
                    "customer_name": customer_name,
                    "products": resolved_products,
                    "warehouse_hint": warehouse_hint,
                    "workflow_order_id": workflow_order_id,
                    "workflow_order_ids": workflow_order_ids or [],
                    "pending_action": inventory_result.get("pending_action", "choose_warehouse"),
                    "pending_warehouse": inventory_result.get("pending_warehouse"),
                },
            )
        return self._confirm_create_order(
            customer_id,
            customer_name,
            resolved_products,
            inventory_result.get("warehouse_id", 2),
            inventory_result["status"] == "auto_purchase",
            workflow_order_id=workflow_order_id,
            workflow_order_ids=workflow_order_ids,
        )

    def _search_customer(self, name: str) -> int | None:
        """B2: 搜索客户，返回 customer_id"""
        name = normalize_customer_name(name)
        if not name:
            return None
        try:
            results = self.caller.call("customer_query", keyword=name)
            exact_rows = []
            fuzzy_rows = []
            for row in results or []:
                row_name = str(row.get("name") or row.get("customer_name") or row.get("company_name") or "").strip()
                if row_name == name:
                    exact_rows.append(row)
                elif name in row_name and not has_customer_name_craft_noise(row_name):
                    fuzzy_rows.append(row)
            picked = exact_rows or (fuzzy_rows[:1] if len(fuzzy_rows) == 1 else [])
            if picked:
                cid = picked[0].get("id")
                logger.info(f"[OrderFlow] 客户找到: {name} → id={cid}, name={picked[0].get('name')}")
                return int(cid) if cid else None
            if results:
                logger.info(f"[OrderFlow] 客户模糊结果未采用: keyword={name}, rows={len(results)}")
        except Exception as e:
            logger.warning(f"[OrderFlow] 客户查询失败: {e}")
        return None

    def _create_customer(self, name: str) -> int | None:
        name = normalize_customer_name(name)
        if not name:
            return None
        try:
            result = self.caller.call("customer_create", name=name, contacts_name="", contacts_tel="")
            if isinstance(result, dict) and result.get("error"):
                logger.warning(f"[OrderFlow] 客户创建失败: {result['error']}")
                return None
        except Exception as e:
            logger.warning(f"[OrderFlow] 客户创建异常: {e}")
            return None
        return self._search_customer(name)

    def _search_product(self, product: dict) -> dict | None:
        """B2: 搜索商品，返回解析后的商品信息"""
        name = product["name"]
        color = self._normalize_color(product.get("color", ""))
        qty = product.get("qty") or product.get("quantity") or 1
        unit = product.get("unit", "套")
        price_override = self._parse_price(product.get("price") or product.get("unit_price"))

        keyword = self._normalize_product_name(name)
        product_id_hint = product.get("product_id") or product.get("id")
        target = None
        results = []
        match = None
        if product_id_hint:
            detail = self._product_detail(product_id_hint)
            if detail:
                target = {
                    **detail,
                    "id": detail.get("id") or detail.get("product_id") or product_id_hint,
                    "product_id": detail.get("product_id") or detail.get("id") or product_id_hint,
                }
                logger.info(f"[OrderFlow] 使用已确认商品ID: {product_id_hint} → {target.get('title') or target.get('name') or name}")

        if target is None:
            match = self.product_matcher.match(
                keyword,
                color=color,
                use_inventory=False,
                allow_product_fallback=True,
                product_limit=100,
                inventory_limit=80,
                allow_llm=False,
                broad_keywords=False,
            )
            results = match.candidates
            target = match.product
            logger.info(f"[OrderFlow] 商品匹配 '{keyword}', color={color} → {match.reason}, 候选={len(results)}")

        if target is None:
            related_candidates = self._preview_product_candidates({"name": name, "color": color})
            confirmed_related = self._select_related_product_candidate(related_candidates, keyword, color)
            if confirmed_related is not None:
                target = confirmed_related
                results = related_candidates
                logger.info(
                    f"[OrderFlow] 唯一关联候选自动确认: name={name}, color={color} "
                    f"→ {target.get('title') or target.get('产品名称')}"
                )

        if target is not None:
            repaired = self._repair_numeric_suffix_from_target(name, target, qty, product.get("_qty_text"))
            if repaired:
                name = repaired["name"]
                keyword = repaired["keyword"]
                qty = repaired["qty"]
                logger.info(f"[OrderFlow] 数字后缀数量修正: {product.get('name')} → {name}, qty={qty}")

        if target is None:
            repaired = self._retry_numeric_suffix_product(name, color, qty, product.get("_qty_text"))
            if repaired:
                name = repaired["name"]
                keyword = repaired["keyword"]
                qty = repaired["qty"]
                target = repaired["target"]
                results = repaired["results"]
                logger.info(f"[OrderFlow] 数字后缀修正: {product.get('name')} → {name}, qty={qty}")

        if target is None and color and self._is_non_gift(keyword):
            no_color_match = self.product_matcher.match(
                keyword,
                color="",
                use_inventory=False,
                allow_product_fallback=True,
                product_limit=100,
                inventory_limit=80,
                allow_llm=False,
                broad_keywords=False,
            )
            if no_color_match.product is not None:
                target = no_color_match.product
                results = no_color_match.candidates
                color = ""
        if target is None:
            reason = match.reason if match is not None else "not_found"
            logger.warning(f"[OrderFlow] 商品未唯一确认: name={name}, color={color}, reason={reason}, results={len(results)}")
            product["_match_candidates"] = results[:12]
            return None

        product_id = target.get("id") or target.get("product_id")
        if product_id:
            detail = self._product_detail(product_id)
            if detail:
                target = {**target, **detail}
        product_title = target.get("title", name)
        spec = target.get("spec", "")
        simple_desc = target.get("simple_desc", "")
        price = price_override if price_override is not None else target.get("price", 0)
        if not product_id:
            logger.warning(f"[OrderFlow] product_id 未确认: product_id={product_id}")
            return None

        # 如果单位是"件"，需要查 simple_desc 换算
        if unit == "件":
            sets_per_case = self._parse_sets_per_case(simple_desc)
            if not sets_per_case:
                logger.warning(f"[OrderFlow] 件套换算失败: product={product_title}, simple_desc={simple_desc}")
                return None
            qty = qty * sets_per_case
            unit = "套"
            logger.info(f"[OrderFlow] 件套换算: {product['name']} {product.get('qty',1)}件 × {sets_per_case}套/件 = {qty}套")

        unit_id = self._lookup_unit_id(unit)
        base_rows = target.get("base") if isinstance(target.get("base"), list) else []
        if base_rows:
            selected_base = None
            for base in base_rows:
                try:
                    if unit_id and int(base.get("unit_id") or 0) == int(unit_id):
                        selected_base = base
                        break
                except (TypeError, ValueError):
                    continue
            selected_base = selected_base or base_rows[0]
            base_unit_id = selected_base.get("unit_id")
            if base_unit_id:
                unit_id = base_unit_id
            unit = selected_base.get("unit_name") or unit
            if price_override is None and selected_base.get("price") not in (None, ""):
                price = selected_base.get("price")
        if not unit_id:
            logger.warning(f"[OrderFlow] unit_id 未确认: unit={unit}")
            return None

        resolved = {
            "product_id": int(product_id) if product_id else 0,
            "name": product_title,
            "spec": spec,
            "color": color or spec,
            "qty": qty,
            "unit": unit,
            "unit_id": int(unit_id),
            "price": float(price) if price else 0,
            "price_overridden": price_override is not None,
            "simple_desc": simple_desc,
            "is_stock_item": int(target.get("is_stock_item") if target.get("is_stock_item") not in (None, "") else 1),
            "product_type": target.get("product_type") or "",
            "purchase_policy": target.get("purchase_policy") or "",
        }
        logger.info(f"[OrderFlow] 商品解析: {resolved['name']} {spec} → id={product_id}, qty={qty}, unit={unit}")
        return resolved

    def _repair_numeric_suffix_from_target(self, name: str, target: dict, qty: object, qty_text: object = None) -> dict | None:
        digits = str(qty_text or qty or "").strip()
        if not digits.isdigit() or len(digits) < 2:
            return None
        base_name = str(name or "").strip()
        if not base_name:
            return None
        normalized_identifiers = {
            self._normalize_product_name(str(value or ""))
            for value in (
                target.get("title"),
                target.get("name"),
                target.get("sku_no"),
                target.get("product_no"),
                target.get("search_text"),
            )
            if value
        }
        for split_at in range(len(digits) - 1, 0, -1):
            candidate_qty_text = digits[split_at:]
            if not candidate_qty_text or int(candidate_qty_text) <= 0:
                continue
            candidate_name = f"{base_name}{digits[:split_at]}"
            candidate_keyword = self._normalize_product_name(candidate_name)
            if candidate_keyword in normalized_identifiers:
                return {
                    "name": candidate_name,
                    "keyword": candidate_keyword,
                    "qty": int(candidate_qty_text),
                }
        return None

    def _retry_numeric_suffix_product(self, name: str, color: str, qty: object, qty_text: object = None) -> dict | None:
        """Recover inputs like SJ157010套 as product SJ1570 + quantity 10."""
        digits = str(qty_text or qty or "").strip()
        if not digits.isdigit() or len(digits) < 2:
            return None
        base_name = str(name or "").strip()
        if not base_name:
            return None
        for split_at in range(len(digits) - 1, 0, -1):
            candidate_qty_text = digits[split_at:]
            if not candidate_qty_text or int(candidate_qty_text) <= 0:
                continue
            candidate_name = f"{base_name}{digits[:split_at]}"
            candidate_keyword = self._normalize_product_name(candidate_name)
            candidate_match = self.product_matcher.match(
                candidate_keyword,
                color=color,
                use_inventory=False,
                allow_product_fallback=True,
                product_limit=100,
                inventory_limit=80,
                allow_llm=False,
                broad_keywords=False,
            )
            if candidate_match.product is not None:
                return {
                    "name": candidate_name,
                    "keyword": candidate_keyword,
                    "qty": int(candidate_qty_text),
                    "target": candidate_match.product,
                    "results": candidate_match.candidates,
                }
        return None

    def _enrich_order_products(self, products: list[dict], user_input: str = "") -> list[dict]:
        enriched = []
        text_color = self._extract_color(user_input)
        for product in products or []:
            p = dict(product)
            if "qty" not in p and "quantity" in p:
                p["qty"] = p.get("quantity")
            if "quantity" not in p and "qty" in p:
                p["quantity"] = p.get("qty")
            p["qty"] = int(p.get("qty") or p.get("quantity") or 1)
            p["quantity"] = int(p.get("quantity") or p["qty"])
            p.setdefault("unit", "套")
            if text_color and not p.get("color"):
                p["color"] = text_color
            p["color"] = self._normalize_color(p.get("color", ""))
            if p.get("name") and p.get("color"):
                p["name"] = str(p["name"]).replace(str(p["color"]), "").strip()
            p["name"] = self._normalize_product_name(p.get("name", ""))
            if p.get("price") is None:
                parsed_price = self._extract_price_override(user_input)
                if parsed_price is not None:
                    p["price"] = parsed_price
            enriched.append(p)
        return enriched

    def _apply_product_correction(self, product: dict, correction: str) -> dict:
        """Apply one compact product correction without changing order quantities."""
        corrected_text = str(correction or "").strip()
        corrected = dict(product)
        corrected.pop("_match_candidates", None)
        if not corrected_text:
            return corrected

        corrected_color = self._extract_color(corrected_text)
        corrected_name = self._normalize_product_name(corrected_text)
        if corrected_name:
            corrected["name"] = corrected_name
        if corrected_color:
            corrected["color"] = corrected_color
        return corrected

    def _sync_product_correction_to_workflow(
        self,
        product_index: int,
        product: dict,
        workflow_order_ids: list[int],
    ) -> None:
        if product_index < 0 or product_index >= len(workflow_order_ids):
            return
        order_id = int(workflow_order_ids[product_index] or 0)
        goods_name = str(product.get("name") or "").strip()
        if not order_id or not goods_name:
            return
        try:
            result = self.caller.call(
                "workflow_order_correct_product",
                order_id=order_id,
                goods_name=goods_name,
                color=str(product.get("color") or "").strip(),
            )
            if isinstance(result, dict) and (result.get("error") or result.get("code") not in (None, 0)):
                logger.warning(f"[OrderFlow] 工作流订单商品校准同步失败: id={order_id}, result={result}")
        except Exception as e:
            logger.warning(f"[OrderFlow] 工作流订单商品校准同步异常: id={order_id}, error={e}")

    def _parse_price(self, value) -> float | None:
        if value in (None, ""):
            return None
        try:
            price = float(value)
        except (TypeError, ValueError):
            return None
        return price if price > 0 else None

    def _extract_price_override(self, text: str) -> float | None:
        match = re.search(r"(?:价格|单价|改价)\s*(?:改|改成|设为|设置为|按)?\s*(\d+(?:\.\d+)?)\s*元?", str(text or ""))
        if not match:
            return None
        return self._parse_price(match.group(1))

    def _parse_sets_per_case(self, simple_desc: str) -> int | None:
        """从 simple_desc 中解析每件套数，如 '规格：20套/件' → 20"""
        import re
        if not simple_desc:
            return None
        patterns = [
            r'(\d+)\s*套\s*/\s*件',
            r'(\d+)\s*个\s*/\s*件',
            r'(\d+)\s*张\s*/\s*件',
            r'(\d+)\s*套\s*[/／]?\s*1?\s*件',
            r'1\s*件\s*(\d+)\s*套',
            r'每\s*件\s*(\d+)\s*套',
        ]
        for pattern in patterns:
            m = re.search(pattern, simple_desc)
            if m:
                return int(m.group(1))
        return None

    def _normalize_product_name(self, name: str) -> str:
        """Normalize common OCR/order aliases before DB lookup."""
        return normalize_product_name(name, colors=self._colors(), specs=PRODUCT_SPECS)

    def _search_product_candidates(self, keyword: str, color: str = "") -> list[dict]:
        field_candidates = self._field_product_candidates(keyword, color)
        if field_candidates:
            return field_candidates

        for kw in self._product_keywords(keyword):
            candidates = []
            seen = set()
            try:
                rows = self.caller.call("product_search", keyword=kw)
            except Exception as e:
                logger.warning(f"[OrderFlow] 商品搜索失败: {e}")
                rows = []
            for row in rows or []:
                key = (row.get("id"), row.get("spec"))
                if key in seen:
                    continue
                seen.add(key)
                candidates.append(row)
            if candidates:
                return candidates

        if not color:
            return []

        candidates = []
        seen = set()
        for kw in self._product_keywords(keyword):
            try:
                inventory_rows = self.caller.call("inventory_search", keyword=kw, color=color, only_in_stock=False, limit=60)
            except Exception:
                inventory_rows = []
            for row in inventory_rows or []:
                key = (row.get("product_id"), row.get("【颜色】"))
                if key in seen:
                    continue
                seen.add(key)
                candidates.append({
                    "id": row.get("product_id"),
                    "title": row.get("产品名称"),
                    "spec": row.get("【颜色】"),
                    "simple_desc": row.get("simple_desc", ""),
                    "price": 0,
                })
            if candidates:
                return candidates
        return candidates

    def _field_product_candidates(self, keyword: str, color: str = "") -> list[dict]:
        terms = self._product_terms(keyword)
        if len(terms) < 2:
            return []

        brand = self._normalize_product_name(terms[0]).replace(" ", "")
        spec = self._normalize_product_name(terms[-1]).replace(" ", "")
        normalized_color = self._normalize_color(color)
        search_keyword = f"{brand} {spec}".strip()

        try:
            rows = self.caller.call("product_search", keyword=search_keyword) or []
        except Exception as e:
            logger.warning(f"[OrderFlow] ????????: {e}")
            return []

        candidates: list[dict] = []
        seen: set[tuple] = set()
        for row in rows:
            if not isinstance(row, dict):
                continue
            title = self._normalize_product_name(str(row.get("title") or row.get("name") or "")).replace(" ", "")
            spec_text = self._normalize_product_name(str(row.get("spec") or row.get("color") or "")).replace(" ", "")
            if brand and brand not in title:
                continue
            if spec and spec not in title:
                continue
            if normalized_color and normalized_color not in spec_text:
                continue
            key = (row.get("id"), row.get("spec") or row.get("color"))
            if key in seen:
                continue
            seen.add(key)
            candidates.append(row)
        logger.info(f"[OrderFlow] ??????: brand={brand}, spec={spec}, color={normalized_color}, ??={len(candidates)}?")
        return candidates

    def _product_keywords(self, name: str) -> list[str]:
        specs = PRODUCT_SPECS
        normalized = self._normalize_product_name(name)
        keywords = [normalized]
        for spec in specs:
            if spec in normalized:
                brand = normalized.replace(spec, "").strip()
                if brand:
                    keywords.append(f"{brand} {spec}")
                    keywords.append(brand)
                keywords.append(spec)
                break
        compact = normalized.replace(" ", "")
        if compact != normalized:
            keywords.append(compact)
        return list(dict.fromkeys(k for k in keywords if k))

    def _product_terms(self, keyword: str) -> list[str]:
        specs = PRODUCT_SPECS
        normalized = self._normalize_product_name(keyword)
        for spec in specs:
            if spec in normalized:
                brand = normalized.replace(spec, "").strip()
                return [term for term in (brand, spec) if term]
        return [normalized] if normalized else []

    def _format_product_clarification_question(self, product: dict, retry: bool = False) -> str:
        desc = self._product_desc(product)
        prefix = "仍然没有唯一匹配到" if retry else "没有唯一匹配到"
        lines = [f"商品「{desc}」{prefix}数据库商品，请补充更准确的商品名称、规格或颜色。"]
        lines.append("可以直接回复简写，例如：墨香3两黄色。商品、规格和颜色前后顺序都可以。")
        candidates = self._preview_product_candidates(product)
        if candidates:
            lines.append("")
            lines.append("我找到一些可能相关的商品：")
            for idx, row in enumerate(candidates[:8], 1):
                title = row.get("title") or row.get("产品名称") or ""
                spec = row.get("spec") or row.get("【颜色】") or ""
                lines.append(f"{idx}. {title}{(' ' + spec) if spec else ''}")
            specs = [str(row.get("spec") or row.get("【颜色】") or "").strip() for row in candidates]
            specs = [spec for spec in dict.fromkeys(specs) if spec]
            if len(specs) >= 2:
                lines.append(f"请直接回复颜色：{' / '.join(specs[:8])}。")
            else:
                lines.append("请直接回复要用哪一个，例如：茶客两泡装小盒红色。")
        else:
            lines.append("我不会自动改用相似商品，避免把一个商品错开成另一个商品。")
        return "\n".join(lines)

    def _preview_product_candidates(self, product: dict) -> list[dict]:
        existing = product.get("_match_candidates")
        if isinstance(existing, list) and existing:
            return existing
        name = product.get("name", "")
        color = product.get("color", "")
        keyword = self._normalize_product_name(name)
        match = self.product_matcher.match(keyword, color=color, use_inventory=True, allow_llm=False)
        if match.candidates:
            return match.candidates
        compact = keyword.replace(" ", "")
        for fallback in [compact[:2]]:
            if len(fallback) < 2 or fallback == keyword:
                continue
            match = self.product_matcher.match(fallback, color=color, use_inventory=True, allow_llm=False)
            if match.candidates:
                return match.candidates
        return []

    def _select_related_product_candidate(self, results: list[dict], keyword: str, color: str) -> dict | None:
        """Pick a relaxed-search candidate only when it still matches the original product text."""
        if not results:
            return None
        candidates = results
        if color:
            normalized_color = self._normalize_color(color)
            candidates = [
                row for row in candidates
                if (
                    candidate_color := self._normalize_color(str(row.get("spec") or row.get("【颜色】") or ""))
                )
                and (normalized_color in candidate_color or candidate_color in normalized_color)
            ]
            if not candidates:
                return None

        terms = self._product_terms(keyword)
        term_matches = [row for row in candidates if self._candidate_has_terms(row, terms)]
        if len(term_matches) == 1:
            return term_matches[0]
        if len(term_matches) > 1:
            return None

        compact_keyword = self._normalize_product_name(keyword).replace(" ", "")
        if not compact_keyword:
            return None
        title_matches = [
            row for row in candidates
            if compact_keyword in self._candidate_title_text(row)
            or self._candidate_title_text(row) in compact_keyword
        ]
        if len(title_matches) == 1:
            return title_matches[0]
        return None

    def _product_detail(self, product_id) -> dict | None:
        try:
            data = self.caller.call("product_info", product_id=int(product_id))
            if isinstance(data, dict) and data:
                return data
        except Exception as e:
            logger.warning(f"[OrderFlow] 商品详情查询失败: {e}")
        return None

    def _llm_product_keywords(self, name: str, color: str = "") -> list[str]:
        try:
            from src.core.llm import llm_json
            result = llm_json(
                """你是商品搜索关键词纠错器。把用户/OCR商品名转成适合数据库搜索的礼盒关键词，返回JSON：
{"keywords":["品牌 规格", "品牌", "规格"]}
规则：
- 3两/三两/2两/二两 都归一为 二三两
- 2泡盒/二泡盒/两泡盒 都归一为 两泡装小盒
- 3小盒/三小盒 归一为 三小盒，6小盒为 六小盒，10小盒为 十小盒
- 去掉颜色、数量、工艺词，只保留品牌和规格
- 不要编造品牌，只输出可能的搜索关键词""",
                f"商品名：{name}\n颜色：{color}",
            )
            keywords = result.get("keywords") or []
            return [self._normalize_product_name(str(item)) for item in keywords if str(item).strip()]
        except Exception as e:
            logger.warning(f"[OrderFlow] LLM 商品关键词纠错失败: {e}")
            return []

    def _colors(self) -> list[str]:
        return known_colors()


    def _normalize_color(self, color: str) -> str:
        return normalize_known_color(color)

    def _extract_color(self, text: str) -> str:
        return extract_known_color(text)

    def _extract_colors_in_text(self, text: str) -> list[str]:
        value = str(text or "")
        matches = [(value.find(color), color) for color in self._colors() if color in value]
        colors = [self._normalize_color(color) for _, color in sorted(matches, key=lambda item: item[0]) if _ >= 0]
        return list(dict.fromkeys(colors))

    def _lookup_unit_id(self, unit_name: str) -> int | None:
        """Look up unit_id from ERP unit table instead of hardcoding it."""
        aliases = {
            "套": ("套",),
            "个": ("个",),
            "张": ("张",),
            "件": ("件",),
            "捆": ("捆",),
            "斤": ("斤",),
        }
        expected_names = aliases.get(unit_name, (unit_name,))
        try:
            units = self.caller.call("get_unit_list")
        except Exception as e:
            logger.warning(f"[OrderFlow] 单位表查询失败: {e}")
            return None
        for row in units:
            name = str(row.get("name", ""))
            if name in expected_names:
                return int(row.get("id"))
        return None

    def _select_confirmed_product(self, results: list[dict], keyword: str, color: str) -> dict | None:
        """Return one DB-confirmed product, or None when matching is ambiguous."""
        if not results:
            return None

        candidates = results
        if color:
            normalized_color = self._normalize_color(color)
            color_matches = [
                r for r in candidates
                if normalized_color in str(r.get("spec", ""))
                or self._normalize_color(str(r.get("spec", ""))) == normalized_color
            ]
            if not color_matches:
                return None
            candidates = color_matches

        terms = self._product_terms(keyword)
        brand_terms = terms[:-1] if len(terms) > 1 else []
        if brand_terms:
            brand_matches = [
                r for r in candidates
                if self._candidate_has_terms(r, brand_terms)
            ]
            if not brand_matches:
                return None
            candidates = brand_matches

        term_matches = [
            r for r in candidates
            if self._candidate_has_terms(r, terms)
        ]
        if len(term_matches) == 1:
            return term_matches[0]
        if term_matches:
            candidates = term_matches
        elif len(terms) > 1:
            return None

        exact = [
            r for r in candidates
            if keyword and self._normalize_product_name(keyword).replace(" ", "") in self._candidate_title_text(r)
        ]
        if len(exact) == 1:
            return exact[0]
        if len(candidates) == 1:
            return candidates[0]
        return None

    def _candidate_title_text(self, row: dict) -> str:
        return self.product_matcher.candidate_title(row)

    def _candidate_has_terms(self, row: dict, terms: list[str]) -> bool:
        return self.product_matcher.candidate_has_terms(row, terms)

    def _product_desc(self, product: dict) -> str:
        return (
            f"{product.get('name', '')}"
            f"{(' ' + product.get('color', '')) if product.get('color') else ''}"
            f" {product.get('qty') or product.get('quantity') or ''}{product.get('unit', '套')}"
        ).strip()

    def _merge_sales_products(self, products: list[dict]) -> list[dict]:
        """Merge identical sales rows while preserving their first-seen order."""
        merged: list[dict] = []
        positions: dict[tuple, int] = {}
        for product in products or []:
            try:
                product_id = int(product.get("product_id") or 0)
            except (TypeError, ValueError):
                product_id = 0
            if product_id <= 0:
                merged.append(dict(product))
                continue

            raw_price = product.get("price")
            try:
                price_key = round(float(raw_price), 4) if raw_price not in (None, "") else None
            except (TypeError, ValueError):
                price_key = str(raw_price or "").strip()
            key = (
                product_id,
                int(product.get("unit_id") or 0),
                str(product.get("unit") or "").strip(),
                int(product.get("warehouse_id") or 0),
                str(product.get("color") or "").strip(),
                price_key,
            )
            try:
                quantity = float(product.get("qty") or product.get("quantity") or 1)
            except (TypeError, ValueError):
                quantity = 1.0

            if key not in positions:
                item = dict(product)
                item["qty"] = int(quantity) if quantity.is_integer() else quantity
                if "quantity" in item:
                    item["quantity"] = item["qty"]
                positions[key] = len(merged)
                merged.append(item)
                continue

            item = merged[positions[key]]
            total = float(item.get("qty") or item.get("quantity") or 0) + quantity
            item["qty"] = int(total) if total.is_integer() else total
            if "quantity" in item or "quantity" in product:
                item["quantity"] = item["qty"]
            if product.get("need_purchase"):
                item["need_purchase"] = True
            if product.get("shortage_qty") not in (None, ""):
                item["shortage_qty"] = int(item.get("shortage_qty") or 0) + int(product.get("shortage_qty") or 0)
            for field in ("purchase_qty", "purchase_unit", "purchase_per_piece"):
                item.pop(field, None)
        return merged

    def _fill_price(self, customer_id: int, product: dict):
        """B3: Apply the shared customer-price policy used by manual sales."""
        try:
            preview = self.caller.call(
                "sales_price_preview",
                customer_id=customer_id,
                product_id=product["product_id"],
                quantity=product.get("qty") or product.get("quantity") or 1,
                unit_id=product.get("unit_id"),
            )
            if isinstance(preview, dict) and isinstance(preview.get("data"), dict):
                preview = preview["data"]
            if isinstance(preview, dict) and not preview.get("error"):
                product["price_policy"] = preview.get("policy") or preview.get("effective_policy")
                sku_context = preview.get("sku") if isinstance(preview.get("sku"), dict) else {}
                if sku_context.get("spu_id"):
                    product["spu_id"] = int(sku_context["spu_id"])
                history = preview.get("history") if isinstance(preview.get("history"), dict) else {}
                if history.get("price") not in (None, ""):
                    product["suggested_history_price"] = history.get("price")
                if product.get("price_overridden"):
                    product["price_source"] = "manual_override"
                    product["remember_price"] = 1 if preview.get("policy") != "off" else 0
                    product["price_reference_item_id"] = None
                    logger.info(f"[OrderFlow] 用户指定价格: {product['name']} = {product['price']}")
                    return
                if preview.get("price") not in (None, "") and float(preview.get("price") or 0) > 0:
                    product["price"] = float(preview["price"])
                    product["price_source"] = preview.get("source") or "retail_price"
                    product["remember_price"] = 1 if preview.get("policy") != "off" else 0
                    product["price_reference_item_id"] = preview.get("price_reference_item_id")
                    logger.info(f"[OrderFlow] 规则价格: {product['name']} = {product['price']}")
                    return
        except Exception as e:
            logger.warning(f"[OrderFlow] 价格预判失败: {product.get('name', '')}: {e}")

        if product.get("price_overridden"):
            product["price_source"] = "manual_override"
            product["remember_price"] = 0
            product["price_reference_item_id"] = None
            logger.info(f"[OrderFlow] 用户指定价格: {product['name']} = {product['price']}")
            return

        if product.get("price", 0) > 0:
            product["price_source"] = product.get("price_source") or "retail_price"
            product["remember_price"] = int(product.get("remember_price") or 0)
            logger.info(f"[OrderFlow] 零售价: {product['name']} = {product['price']}")
            return

        try:
            history = self.caller.call("sales_history_price", customer_id=customer_id, product_id=product["product_id"])
            if history and isinstance(history, (int, float)) and history > 0:
                product["price"] = float(history)
                product["price_source"] = "customer_history"
                product["remember_price"] = 1
                return
        except Exception as e:
            logger.warning(f"[OrderFlow] 历史价查询失败: {product.get('name', '')}: {e}")
        logger.info(f"[OrderFlow] 价格: {product['name']} = {product['price']}（零售价）")

    def _inventory_decision(self, products: list[dict], warehouse_hint: str | None) -> dict:
        """
        B4: 库存决策

        返回:
            {"status": "ok", "warehouse_id": 2}  → 不需要问用户
            {"status": "ask", "question": "...", "pending_warehouse": [...]}  → 需要问用户
        """
        # 如果用户已指定仓库，确认卡里预选该仓库，最终仍由用户确认。
        if warehouse_hint and warehouse_hint not in ("不指定", "未指定", "无", "null", ""):
            wid = 1 if "自己" in warehouse_hint or "店里" in warehouse_hint else 2
            for p in products:
                p["warehouse_id"] = wid
                p.pop("pending_self_ship", None)
                p.pop("pending_warehouse_choice", None)
            return {"status": "ok", "warehouse_id": wid}

        # 检查是否所有商品都是非礼盒类
        all_non_gift = all(not self._product_tracks_inventory(p) for p in products)
        logger.info(f"[OrderFlow] all_non_gift={all_non_gift}, products={[p['name'] for p in products]}")
        if all_non_gift:
            # 非礼盒类全部从百鑫发货
            for p in products:
                p["warehouse_id"] = 2
            return {"status": "ok", "warehouse_id": 2}

        # 有礼盒类商品 → 默认百鑫仓库，确认卡里可人工改为自己店里。
        for p in products:
            tracks_inventory = self._product_tracks_inventory(p)
            logger.info(f"[OrderFlow] 库存判断: {p['name']} → 查库存={tracks_inventory}")
            if not tracks_inventory:
                p["warehouse_id"] = 2
                continue

            # 查库存
            inventory = self._query_inventory(p["product_id"])
            baixin_qty = inventory.get("百鑫仓库", 0)
            self_qty = inventory.get("自己店里", 0)

            p["inventory"] = inventory
            logger.info(f"[OrderFlow] 库存: {p['name']} → 百鑫={baixin_qty}, 自己={self_qty}")

            if baixin_qty > 0 and self_qty > 0:
                p["warehouse_id"] = 2
            elif baixin_qty > 0:
                p["warehouse_id"] = 2
            elif self_qty > 0:
                p["warehouse_id"] = 2
                p["need_purchase"] = True
            else:
                # 都无货 → 需要进货
                p["warehouse_id"] = 2
                p["need_purchase"] = True

        need_purchase = [p for p in products if p.get("need_purchase")]
        if need_purchase:
            return {"status": "ok", "warehouse_id": 2}

        return {"status": "ok", "warehouse_id": 2}

    def _wants_purchase(self, text: str) -> bool:
        value = (text or "").strip()
        return any(w in value for w in ["进货", "入库", "补货", "先进货", "直接进货"])

    def _wants_create_customer(self, text: str) -> bool:
        value = (text or "").strip()
        return any(w in value for w in ["创建", "新建", "新增", "添加", "建立", "建客户", "创建客户"])

    def _is_stop_order(self, text: str) -> bool:
        value = (text or "").strip()
        return any(w in value for w in ["停止", "取消当前", "整单取消", "不下了", "不用下了", "不开了", "先不弄了"])

    def _format_purchase_confirm_question(self, products: list[dict], customer_name: str = "") -> str:
        need_purchase = self._merge_purchase_products([p for p in products if p.get("need_purchase")])
        warehouse_id = need_purchase[0].get("warehouse_id", 2) if need_purchase else 2
        lines = [f"将先给{customer_name or '客户'}的订单进货到{self._warehouse_name(warehouse_id)}，再继续开销售单。请确认执行："]
        for p in need_purchase:
            lines.append(self._format_purchase_plan_line(p))
        lines.append("回复「确认」执行进货并开单，回复「取消」停止。")
        return "\n".join(lines)

    def _warehouse_name(self, warehouse_id: int) -> str:
        return "自己店里" if int(warehouse_id or 2) == 1 else "百鑫仓库"

    def _warehouse_stock(self, inventory: dict, warehouse_id: int) -> int:
        return int(inventory.get(self._warehouse_name(warehouse_id), 0) or 0)

    def _merge_purchase_products(self, products: list[dict]) -> list[dict]:
        """Aggregate purchase demand by SKU, warehouse and unit."""
        merged: list[dict] = []
        positions: dict[tuple, int] = {}
        for product in products or []:
            target_warehouse_id = int(product.get("purchase_warehouse_id") or product.get("warehouse_id") or 2)
            key = (
                int(product.get("product_id") or 0),
                int(product.get("unit_id") or 0),
                str(product.get("unit") or "").strip(),
                target_warehouse_id,
            )
            try:
                quantity = int(float(product.get("qty") or product.get("quantity") or 1))
            except (TypeError, ValueError):
                quantity = 1
            try:
                shortage = int(float(product.get("shortage_qty") or quantity))
            except (TypeError, ValueError):
                shortage = quantity

            if key not in positions:
                item = dict(product)
                item["qty"] = quantity
                item["quantity"] = quantity
                item["shortage_qty"] = shortage
                item["warehouse_id"] = target_warehouse_id
                item["purchase_warehouse_id"] = target_warehouse_id
                item["need_purchase"] = True
                for field in ("purchase_qty", "purchase_unit", "purchase_per_piece"):
                    item.pop(field, None)
                positions[key] = len(merged)
                merged.append(item)
                continue

            item = merged[positions[key]]
            item["qty"] = int(item.get("qty") or 0) + quantity
            item["quantity"] = item["qty"]
            item["shortage_qty"] = int(item.get("shortage_qty") or 0) + shortage
            for field in ("purchase_qty", "purchase_unit", "purchase_per_piece"):
                item.pop(field, None)
        return merged

    def _build_shortage_products(self, products: list[dict], warehouse_id: int) -> list[dict]:
        tracked = [product for product in products if self._product_tracks_inventory(product)]
        requirements = self._merge_purchase_products(tracked)
        shortages = []
        for requirement in requirements:
            product_warehouse_id = int(requirement.get("warehouse_id") or warehouse_id or 2)
            inventory = self._query_inventory(requirement["product_id"])
            requirement["inventory"] = inventory
            selected_stock = self._warehouse_stock(inventory, product_warehouse_id)
            total_quantity = int(requirement.get("qty") or 1)
            if selected_stock >= total_quantity:
                continue
            requirement["shortage_qty"] = total_quantity - selected_stock
            requirement["need_purchase"] = True
            requirement["purchase_warehouse_id"] = product_warehouse_id
            shortages.append(requirement)
        return shortages

    def _purchase_confirmation_for_shortage(
        self,
        customer_id: int,
        customer_name: str,
        products: list[dict],
        warehouse_id: int,
        workflow_order_ids: list[int] | None = None,
    ) -> dict | None:
        warehouse_id = int(warehouse_id or 2)
        for product in products:
            product["warehouse_id"] = int(product.get("warehouse_id") or warehouse_id or 2)
            product.pop("need_purchase", None)
            product.pop("purchase_warehouse_id", None)
            product.pop("shortage_qty", None)
        shortage_products = self._build_shortage_products(products, warehouse_id)

        if not shortage_products:
            return None

        lines = ["部分商品库存不足，需要先进货再开销售单。请确认进货信息："]
        for p in shortage_products:
            lines.append(self._format_purchase_plan_line(p))
        lines.append("确认后会先进货到所选仓库，再继续开销售单；取消则不执行。")
        return self._ask(
            "\n".join(lines),
            {
                "pending_action": "confirm_purchase",
                "customer_id": customer_id,
                "customer_name": customer_name,
                "products": products,
                "purchase_products": shortage_products,
                "warehouse_id": warehouse_id,
                "purchase_warehouse_id": int(shortage_products[0].get("purchase_warehouse_id") or warehouse_id or 2),
                "return_to_order": True,
                "workflow_order_ids": workflow_order_ids or [],
            },
        )

    def _need_purchase_confirmation(self, products: list[dict]) -> bool:
        """Only one-piece-order purchases require an explicit confirmation in order flow."""
        need_purchase = self._merge_purchase_products([p for p in products if p.get("need_purchase")])
        if not need_purchase:
            return False
        return any(self._purchase_requires_confirmation(p) for p in need_purchase)

    def _purchase_requires_confirmation(self, product: dict) -> bool:
        plan = self._annotate_purchase_plan(product)
        return plan.get("purchase_unit") == "件" and bool(plan.get("per_piece"))

    def _format_purchase_plan_line(self, product: dict) -> str:
        plan = self._annotate_purchase_plan(product)
        desc = f"{product.get('name', '商品')}{(' ' + product.get('color', '')) if product.get('color') else ''}"
        order_qty = product.get("qty", 1)
        order_unit = product.get("unit", "套")
        shortage_qty = int(product.get("shortage_qty") or order_qty or 1)
        purchase_qty = plan["purchase_qty"]
        purchase_unit = plan["purchase_unit"]
        if purchase_unit == "件" and plan.get("per_piece"):
            return f"- {desc}：订单{order_qty}{order_unit}，缺口{shortage_qty}{order_unit}，进货{purchase_qty}件（{plan['per_piece']}套/件）"
        return f"- {desc}：订单{order_qty}{order_unit}，缺口{shortage_qty}{order_unit}，进货{purchase_qty}{purchase_unit}"

    def _annotate_purchase_plan(self, product: dict) -> dict:
        order_qty = int(product.get("qty") or 1)
        order_unit = product.get("unit") or "套"
        shortage_qty = int(product.get("shortage_qty") or order_qty or 1)
        per_piece = self._parse_sets_per_case(product.get("simple_desc", "")) or 0
        product_name = f"{product.get('name', '')} {product.get('title', '')}".strip()

        purchase_policy = str(product.get("purchase_policy") or "").strip()
        should_use_piece = (
            order_unit == "套"
            and per_piece > 1
            and (purchase_policy == "one_case" or (not purchase_policy and is_one_piece_order(product_name)))
        )
        if should_use_piece:
            computed_purchase_qty = (
                (shortage_qty + per_piece - 1) // per_piece
                if purchase_policy == "one_case"
                else calculate_purchase_quantity(shortage_qty, per_piece, product_name)
            )
            purchase_qty = computed_purchase_qty
            purchase_unit = "件"
        else:
            computed_purchase_qty = shortage_qty
            purchase_qty = shortage_qty
            purchase_unit = order_unit

        try:
            edited_purchase_qty = int(float(product.get("purchase_qty") or 0))
        except (TypeError, ValueError):
            edited_purchase_qty = 0
        if edited_purchase_qty > 0:
            if should_use_piece and per_piece > 1 and edited_purchase_qty > computed_purchase_qty and edited_purchase_qty >= shortage_qty:
                purchase_qty = (
                    (edited_purchase_qty + per_piece - 1) // per_piece
                    if purchase_policy == "one_case"
                    else calculate_purchase_quantity(edited_purchase_qty, per_piece, product_name)
                )
            else:
                purchase_qty = edited_purchase_qty

        product["purchase_qty"] = int(purchase_qty)
        product["purchase_unit"] = purchase_unit
        product["purchase_per_piece"] = per_piece
        return {"purchase_qty": int(purchase_qty), "purchase_unit": purchase_unit, "per_piece": per_piece}

    def _is_non_gift(self, product_name: str) -> bool:
        """判断是否非礼盒类（不需要查库存）"""
        return any(cat in product_name for cat in NON_CHECK_CATEGORIES)

    def _product_tracks_inventory(self, product: dict) -> bool:
        """Use the native product inventory flag first, then fall back to old keywords."""
        product_type = str(product.get("product_type") or "").strip().lower()
        if product_type in {"bag", "bubble_bag"}:
            return False
        name_text = " ".join(str(product.get(key) or "") for key in ("name", "title", "spec", "product_category_text"))
        if self._is_non_gift(name_text):
            return False
        value = product.get("is_stock_item")
        if value not in (None, ""):
            try:
                return int(value) == 1
            except (TypeError, ValueError):
                return str(value).strip().lower() not in {"0", "false", "no", "off"}
        return not self._is_non_gift(str(product.get("name") or ""))

    def _is_yes(self, text: str) -> bool:
        """Conservative confirmation parser for irreversible inventory/order actions."""
        value = (text or "").strip().lower()
        no_words = ("取消", "不要", "否", "不", "no", "n")
        if any(w in value for w in no_words):
            return False
        yes_words = ("确认", "同意", "可以", "是", "好", "好的", "继续", "执行", "创建", "开单", "yes", "y", "ok")
        return any(w in value for w in yes_words)

    def _execute_purchase(
        self,
        products: list[dict],
        warehouse_id: int = 2,
        purchase_products: list[dict] | None = None,
    ) -> dict:
        """Purchase all products marked as need_purchase into the selected warehouse."""
        warehouse_id = int(warehouse_id or 2)
        purchase_groups: dict[int, list[dict]] = {}
        purchase_results = []
        candidates = purchase_products
        if candidates is None:
            candidates = [p for p in products if p.get("need_purchase")]
        for p in self._merge_purchase_products(candidates):
            target_warehouse_id = int(p.get("purchase_warehouse_id") or p.get("warehouse_id") or warehouse_id or 2)
            plan = self._annotate_purchase_plan(p)
            purchase_groups.setdefault(target_warehouse_id, []).append(self._purchase_payload_item(p, plan))
            purchase_results.append({
                "product": re.sub(r"[【】\s]+", "", str(p.get("name") or p.get("title") or "商品")),
                "color": str(p.get("color") or "默认颜色"),
                "quantity": self._purchase_result_quantity(plan),
                "note": self._purchase_destination_note(target_warehouse_id),
            })

        if not purchase_groups:
            return {"ok": True}

        try:
            results = []
            for target_warehouse_id, purchase_products in purchase_groups.items():
                result = self.caller.call(
                    "other_enter_add",
                    warehouse_id=target_warehouse_id,
                    products=purchase_products,
                    note=self._purchase_destination_note(target_warehouse_id),
                )
                results.append(result)
                if isinstance(result, dict) and result.get("error"):
                    return {"error": result["error"]}
        except Exception as e:
            return {"error": str(e)}
        for product in products:
            product.pop("need_purchase", None)
            product.pop("purchase_warehouse_id", None)
            product.pop("shortage_qty", None)
        return {"ok": True, "result": results, "purchase_results": purchase_results}

    def _purchase_destination_note(self, warehouse_id: int) -> str:
        warehouse_name = self._warehouse_name(warehouse_id).replace("仓库", "")
        return f"送至{warehouse_name}"

    def _purchase_result_quantity(self, plan: dict) -> str:
        quantity = int(plan.get("purchase_qty") or 0)
        unit = str(plan.get("purchase_unit") or "套")
        return f"{quantity}{unit}"

    def _format_purchase_results(self, purchase_results: list[dict]) -> str:
        if not purchase_results:
            return ""
        lines = []
        for index, item in enumerate(purchase_results):
            if index:
                lines.append("")
            lines.extend([
                f"商品：{item.get('product') or '商品'}",
                f"颜色：{item.get('color') or '默认颜色'}",
                f"进货：{item.get('quantity') or '0套'}",
                f"备注：{item.get('note') or '送至百鑫'}",
            ])
        return "\n".join(lines)

    def _purchase_payload_item(self, product: dict, plan: dict) -> dict:
        """ERP has no 件 unit, so 1件起 purchases are entered as equivalent 套."""
        unit_id = product.get("unit_id")
        buy_number = plan["purchase_qty"]
        if plan.get("purchase_unit") == "件" and plan.get("per_piece"):
            unit_id = self._lookup_unit_id("套") or product.get("unit_id")
            buy_number = int(plan["purchase_qty"]) * int(plan["per_piece"])
        return {
            "product_id": product["product_id"],
            "unit_id": unit_id,
            "buy_number": buy_number,
        }

    def _validate_before_sales(self, products: list[dict]) -> str | None:
        """Hard gate before SalesAdd. Return an error message when blocked."""
        for p in products:
            if not p.get("product_id"):
                return f"商品「{p.get('name', '')}」缺少 product_id，禁止开单。"
            if not p.get("unit_id"):
                return f"商品「{p.get('name', '')}」缺少 unit_id，禁止开单。"
            if p.get("unit") == "件":
                return f"商品「{p.get('name', '')}」仍是件单位，未完成件套换算，禁止开单。"
            if p.get("qty", 0) <= 0:
                return f"商品「{p.get('name', '')}」数量无效，禁止开单。"
            if p.get("price", 0) <= 0:
                return f"商品「{p.get('name', '')}」价格未确认，禁止开单。"
            if p.get("need_purchase"):
                return f"商品「{p.get('name', '')}」还未完成进货，禁止开单。"
            if p.get("pending_self_ship"):
                return f"商品「{p.get('name', '')}」使用自己店里库存但未确认，禁止开单。"
            if not p.get("warehouse_id"):
                return f"商品「{p.get('name', '')}」缺少发货仓库，禁止开单。"
        return None

    def _query_inventory(self, product_id: int) -> dict:
        """查库存，返回 {仓库名: 数量}"""
        try:
            results = self.caller.call("inventory_query_by_id", product_id=product_id)
            inventory = {}
            for inv in results:
                warehouse = inv.get("【仓库】", "")
                qty = inv.get("库存数量", 0)
                inventory[warehouse] = int(qty) if qty else 0
            return inventory
        except Exception as e:
            logger.warning(f"[OrderFlow] 库存查询失败: {e}")
            return {}

    def _confirm_create_order(
        self,
        customer_id: int,
        customer_name: str,
        products: list[dict],
        warehouse_id: int,
        auto_purchase: bool = False,
        skip_inventory: bool = False,
        customer_defaulted: bool = False,
        workflow_order_id: int | None = None,
        workflow_order_ids: list[int] | None = None,
    ) -> dict:
        """Always pause before mutating ERP state."""
        warehouse_id = int(warehouse_id or 2)
        products = self._merge_sales_products(products)
        for p in products:
            p["warehouse_id"] = int(p.get("warehouse_id") or warehouse_id or 2)
        lines = ["请确认是否执行开单：", f"客户：{customer_name}"]
        if customer_defaulted:
            lines.append("提醒：这次没有识别到客户，已默认按散客处理；确认前可以改客户。")
        lines.append("动作：先进货入库，再创建销售单" if auto_purchase else "动作：创建销售单")
        lines.append("商品：")
        for p in products:
            wh = "自己店里" if int(p.get("warehouse_id") or warehouse_id or 2) == 1 else "百鑫仓库"
            color = f" {p.get('color')}" if p.get("color") else ""
            price = p.get("price", 0)
            lines.append(f"- {p.get('name', p.get('title', '商品'))}{color} {p.get('qty', 1)}{p.get('unit', '套')}，{wh}，单价 {price}")
        lines.append("确认后才会真正写入进销存。")
        return self._ask(
            "\n".join(lines),
            {
                "pending_action": "confirm_create_order",
                "customer_id": customer_id,
                "customer_name": customer_name,
                "products": products,
                "warehouse_id": warehouse_id,
                "warehouse_name": self._warehouse_name(warehouse_id),
                "auto_purchase": auto_purchase,
                "skip_inventory": skip_inventory,
                "customer_defaulted": customer_defaulted,
                "workflow_order_id": workflow_order_id,
                "workflow_order_ids": self._normalize_workflow_order_ids(workflow_order_ids, workflow_order_id),
            },
        )

    def _create_order(
        self,
        customer_id: int,
        customer_name: str,
        products: list[dict],
        warehouse_id: int,
        workflow_order_id: int | None = None,
        workflow_order_ids: list[int] | None = None,
        purchase_results: list[dict] | None = None,
    ) -> dict:
        """B5: 开销售单"""
        warehouse_id = int(warehouse_id or 2)
        for p in products:
            p["warehouse_id"] = int(p.get("warehouse_id") or warehouse_id or 2)
            detail = self._product_detail(p.get("product_id")) if p.get("product_id") else None
            base_rows = detail.get("base") if isinstance(detail, dict) and isinstance(detail.get("base"), list) else []
            if not base_rows:
                continue
            current_unit_id = p.get("unit_id")
            selected_base = None
            for base in base_rows:
                try:
                    if current_unit_id and int(base.get("unit_id") or 0) == int(current_unit_id):
                        selected_base = base
                        break
                except (TypeError, ValueError):
                    continue
            selected_base = selected_base or base_rows[0]
            if selected_base.get("unit_id"):
                p["unit_id"] = int(selected_base["unit_id"])
            if selected_base.get("unit_name"):
                p["unit"] = selected_base["unit_name"]
            if not p.get("price") and selected_base.get("price") not in (None, ""):
                p["price"] = float(selected_base["price"])
        products = self._merge_sales_products(products)
        blocked = self._validate_before_sales(products)
        if blocked:
            return self._reply(f"[BLOCKED: Missing Critical Info]\n{blocked}")

        # 构建商品列表
        api_products = []
        for p in products:
            pid = p.get("product_id")
            if not pid:
                continue
            api_products.append({
                "product_id": pid,
                "unit_id": p["unit_id"],
                "buy_number": p.get("qty", 1),
                "price": p.get("price", 0),
                "warehouse_id": p.get("warehouse_id", warehouse_id),
                "price_source": p.get("price_source") or "retail_price",
                "price_reference_item_id": p.get("price_reference_item_id"),
            })

        if not api_products:
            return self._reply("没有有效的商品信息，无法开单。")

        try:
            result = self.caller.call("sales_add",
                customer_id=customer_id,
                warehouse_id=warehouse_id,
                products=api_products,
                workflow_order_id=workflow_order_id,
                workflow_order_ids=self._normalize_workflow_order_ids(workflow_order_ids, workflow_order_id),
            )

            # 解析结果
            data = result if isinstance(result, dict) else json.loads(json.dumps(result))
            if data.get("code") == 0:
                payload = data.get("data") if isinstance(data.get("data"), dict) else {}
                sales_id = payload.get("sales_id") or payload.get("id") or ""
                sales_no = payload.get("sales_no") or sales_id or data.get("data", "")
                # 构建回复
                lines = []
                purchase_text = self._format_purchase_results(purchase_results or [])
                if purchase_text:
                    lines.extend([purchase_text, ""])
                lines.extend([f"开单成功！销售单号：{sales_no}", ""])
                lines.append(f"客户：{customer_name}")
                lines.append("商品：")
                total = 0
                order_items = []
                for p in products:
                    price = p.get("price", 0)
                    qty = p.get("qty", 1)
                    subtotal = price * qty
                    total += subtotal
                    wh = "自己店里" if p.get("warehouse_id", warehouse_id) == 1 else "百鑫仓库"
                    order_items.append({
                        "name": p.get("name", ""),
                        "color": p.get("color", ""),
                        "qty": qty,
                        "unit": p.get("unit", "套"),
                        "price": price,
                        "subtotal": subtotal,
                        "warehouse": wh,
                    })
                    lines.append(f"  {p['name']}{(' ' + p['color']) if p.get('color') else ''}: {qty}{p.get('unit','套')} × {price}元 = {subtotal}元（{wh}发货）")
                lines.append(f"\n合计：{total}元")
                from src.core.session import SessionManager, get_current_session_id
                if sales_no:
                    SessionManager(get_current_session_id()).set_meta("last_order", {
                        "type": "sales",
                        "id": str(sales_id or sales_no),
                        "sales_no": str(sales_no),
                        "customer": customer_name,
                        "products": order_items,
                        "total": total,
                    })
                return self._reply("\n".join(lines))
            else:
                msg = data.get("msg") or data.get("error") or "未知错误"
                purchase_text = self._format_purchase_results(purchase_results or [])
                prefix = f"{purchase_text}\n\n" if purchase_text else ""
                return self._reply(f"{prefix}开单失败：{msg}")

        except Exception as e:
            logger.error(f"[OrderFlow] 开单异常: {e}")
            purchase_text = self._format_purchase_results(purchase_results or [])
            prefix = f"{purchase_text}\n\n" if purchase_text else ""
            return self._reply(f"{prefix}开单失败：{str(e)}")
