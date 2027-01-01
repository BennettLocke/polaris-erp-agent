"""Self-owned business tools.

The module name is historical. Runtime business operations use sjagent_core
through NativeDBClient and no longer call the old ERP API.
"""

from collections.abc import Callable

from src.core.customer_name import normalize_customer_name
from src.core.product_name import PRODUCT_SPECS, normalize_product_name
from src.core.tools.registry import tool
from src.services.business import (
    InventoryService,
    get_customer_service,
    get_inventory_service,
    get_product_service,
    get_sales_service,
)
from src.services.business.visibility import operational_payload, public_product_payload
from src.utils import get_logger

logger = get_logger("sjagent.tools.erp")


def _inventory_service():
    return get_inventory_service()


def _product_service():
    return get_product_service()


def _customer_service():
    return get_customer_service()


def _sales_service():
    return get_sales_service()


@tool("query_product_price", "按商品、系列、规格、颜色或编码查询在售商品标准售价及单位")
def query_product_price(query: str) -> str:
    from src.core import wecom_readonly

    return wecom_readonly.query_product_price(query)


def _inventory_rows(query: Callable[[InventoryService], list[dict]]) -> list[dict]:
    """Preserve original inventory rows unless manufacturer fields need removal."""
    try:
        rows = query(_inventory_service())
        projected = public_product_payload(rows)
        return rows if projected == rows else projected
    except Exception as e:
        logger.error(f"native inventory query failed: {e}")
        return []


@tool("inventory_query_by_id", "按商品ID查询库存")
def inventory_query_by_id(product_id: int) -> list[dict]:
    return _inventory_rows(lambda service: service.product_inventory(product_id))


@tool("inventory_query_by_warehouse", "查询某仓库全部库存")
def inventory_query_by_warehouse(warehouse_id: int) -> list[dict]:
    return _inventory_rows(lambda service: service.warehouse_inventory(warehouse_id))


@tool("inventory_search", "按商品名/颜色查询库存")
def inventory_search(
    keyword: str,
    color: str = "",
    warehouse_id: int | None = None,
    only_in_stock: bool = False,
    limit: int = 100,
) -> list[dict]:
    keyword = normalize_product_name(keyword, specs=PRODUCT_SPECS)
    return _inventory_rows(
        lambda service: service.search(
            keyword=keyword,
            color=color,
            warehouse_id=warehouse_id,
            only_in_stock=only_in_stock,
            limit=limit,
        )
    )


@tool("product_search", "搜索商品")
def product_search(keyword: str, limit: int = 80) -> list[dict]:
    keyword = normalize_product_name(keyword, specs=PRODUCT_SPECS)
    try:
        rows = _product_service().search(keyword, limit=limit)
        logger.info(f"native product search: keyword={keyword}, rows={len(rows)}")
        # Retain the order matching fields, including unit and purchase policy.
        return [
            {
                **operational_payload(row),
                "title": row.get("title") or row.get("name"),
                "spec": row.get("spec") or row.get("color", "默认颜色"),
                "simple_desc": row.get("simple_desc") or row.get("piece_text") or "",
                "sku_no": row.get("sku_no") or row.get("coding") or "",
                "unit_name": row.get("unit_name") or "",
            }
            for row in rows
        ]
    except Exception as e:
        logger.error(f"native product search failed: {e}")
        return []


@tool("product_info", "获取商品详细信息")
def product_info(product_id: int) -> dict | None:
    try:
        info = _product_service().info(product_id)
        if info:
            logger.info(f"native product info: product_id={product_id}, title={info.get('title')}")
        return operational_payload(info)
    except Exception as e:
        logger.error(f"native product info failed: {e}")
        return None


@tool("customer_query", "查询客户")
def customer_query(keyword: str) -> list[dict]:
    try:
        rows = _customer_service().list(keyword)
        logger.info(f"native customer query: keyword={keyword}, rows={len(rows)}")
        return operational_payload(rows)
    except Exception as e:
        logger.error(f"native customer query failed: {e}")
        return []


@tool("customer_create", "创建客户")
def customer_create(name: str, contacts_name: str = "", contacts_tel: str = "") -> dict:
    name = normalize_customer_name(name)
    if not name:
        return {"error": "客户名称为空，无法创建客户"}
    try:
        result = _customer_service().create(
            name=name,
            contacts_name=contacts_name,
            contacts_tel=contacts_tel,
        )
        logger.info(f"native customer created: name={name}, result={result}")
        return public_product_payload(result)
    except Exception as e:
        logger.error(f"native customer create failed: {e}")
        return {"error": str(e)}


@tool("sales_add", "开销售单")
def sales_add(
    customer_id: int,
    warehouse_id: int,
    products: list[dict],
    create_time: str = "",
    pay_status: str | None = None,
    pay_type: str | None = None,
    workflow_order_id: int | None = None,
    workflow_order_ids: list[int] | None = None,
) -> dict:
    try:
        result = _sales_service().create_order(
            customer_id=customer_id,
            warehouse_id=warehouse_id,
            products=products,
            create_time=create_time,
            pay_status=pay_status,
            pay_type=pay_type,
            workflow_order_id=workflow_order_id,
            workflow_order_ids=workflow_order_ids,
        )
        logger.info(f"native sales order created: {result}")
        return public_product_payload(result)
    except Exception as e:
        logger.error(f"native sales order create failed: {e}")
        return {"error": str(e)}


@tool("sales_delete", "删除销售单")
def sales_delete(ids: str) -> dict:
    try:
        results = []
        for item in str(ids or "").split(","):
            item = item.strip()
            if item:
                results.append(_sales_service().delete_order(int(item)))
        logger.info(f"native sales order deleted: ids={ids}, result={results}")
        return {"code": 0, "data": public_product_payload(results)}
    except Exception as e:
        logger.error(f"native sales order delete failed: {e}")
        return {"error": str(e)}


@tool("other_enter_add", "进货入库（指定仓库或供应商）")
def other_enter_add(
    warehouse_id: int | None = None,
    products: list[dict] | None = None,
    note: str | None = None,
    *,
    company_id: int | None = None,
) -> dict:
    if not products:
        return {"error": "缺少入库商品"}
    if warehouse_id is None and company_id is None:
        return {"error": "缺少入库仓库或供应商"}
    try:
        if company_id is not None:
            if warehouse_id is None:
                warehouse_id = next((int(p["warehouse_id"]) for p in products if p.get("warehouse_id")), 2)
            note = note or f"供应商#{company_id} 采购入库"
        elif note is None:
            note = "智能体进货"
        result = _inventory_service().create_stock_in(warehouse_id=warehouse_id, products=products, note=note)
        logger.info(f"native stock-in created: {result}")
        return public_product_payload(result)
    except Exception as e:
        logger.error(f"native stock-in failed: {e}")
        return {"error": str(e)}


@tool("inventory_transfer", "仓库调拨")
def inventory_transfer(
    out_warehouse_id: int,
    enter_warehouse_id: int,
    products: list[dict],
    note: str = "智能体调拨",
) -> dict:
    try:
        result = _inventory_service().create_transfer(
            out_warehouse_id=out_warehouse_id,
            enter_warehouse_id=enter_warehouse_id,
            products=products,
            note=note,
        )
        logger.info(f"native transfer created: {result}")
        return public_product_payload(result)
    except Exception as e:
        logger.error(f"native transfer failed: {e}")
        return {"error": str(e)}


@tool("inventory_sync", "盘点同步")
def inventory_sync(warehouse_id: int, products: list[dict], note: str = "智能体盘点同步") -> dict:
    try:
        result = _inventory_service().create_stocktake(warehouse_id=warehouse_id, products=products, note=note)
        logger.info(f"native stocktake created: {result}")
        return public_product_payload(result)
    except Exception as e:
        logger.error(f"native stocktake failed: {e}")
        return {"error": str(e)}


def _sales_scope():
    """Limit operational tools to orders of the current web operator."""
    from src.engine.native_db import current_native_operator_user_id
    from src.services.business.auth import get_auth_service

    uid = current_native_operator_user_id()
    if uid:
        auth = get_auth_service()
        if not auth.is_admin(auth.current_web_user(uid)):
            return uid
    return None


@tool("sales_detail", "销售单详情")
def sales_detail(sales_id: int) -> dict:
    try:
        owner = _sales_scope()
        service = _sales_service()
        if owner and not service.db.query(
            "SELECT id FROM sales_order WHERE id=%s AND created_by_user_id=%s", (sales_id, owner)
        ):
            return {"error": "仅可查看本人销售单"}
        return public_product_payload(service.detail(sales_id))
    except Exception as e:
        logger.error(f"native sales detail failed: {e}")
        return {"error": str(e)}


@tool("sales_list", "销售单列表")
def sales_list(keyword: str = None, customer_id: int = None, status: int = None, page: int = 1, page_size: int = 20) -> dict:
    try:
        owner = _sales_scope()
        cards, total = _sales_service().cards(
            **({"operator_id": owner} if owner else {}),
            keyword=keyword or "",
            page=page,
            page_size=page_size,
            status=status,
            customer_id=customer_id,
        )
        return {"code": 0, "data": {"list": public_product_payload(cards), "total": total, "page": page, "page_size": page_size}}
    except Exception as e:
        logger.error(f"native sales list failed: {e}")
        return {"error": str(e)}


@tool("warehouse_list", "仓库列表")
def warehouse_list() -> list[dict]:
    try:
        return public_product_payload(_inventory_service().warehouse_list())
    except Exception as e:
        logger.error(f"native warehouse list failed: {e}")
        return []
