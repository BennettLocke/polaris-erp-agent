"""Cross-check the registry adapters against the live skill call paths."""
from unittest.mock import Mock, call

import pytest

from src.core.nodes.inventory import inventory_decision_node
from src.core.tools import erp_tools
from src.core.tools.caller import get_tool_caller, trace_tool_calls
from src.services.business.inventory import InventoryService
from src.services.business.products import ProductService
from src.skills.order_flow.workflow import OrderFlowWorkflow
from src.skills.purchase.workflow import PurchaseWorkflow
from src.skills.sales_manage.workflow import SalesManageWorkflow
from src.skills.workflow_order.workflow import WorkflowOrderWorkflow
from src.utils.formatters import fmt_inventory


@pytest.fixture
def db(monkeypatch):
    db = Mock()
    monkeypatch.setattr(erp_tools, "get_inventory_service", lambda: InventoryService(db))
    monkeypatch.setattr(erp_tools, "get_product_service", lambda: ProductService(db))
    return db


def test_inventory_queries_keep_distinct_predicates_and_exact_sku_rows(db):
    rows = [{"product_id": 73, "产品名称": "喜悦", "【颜色】": "红", "【仓库】": "百鑫",
             "库存数量": "0", "available_qty": "0", "unit_id": 5}]
    db.get_product_inventory.return_value = rows
    db.get_warehouse_inventory.return_value = [{"product_id": 74}]
    db.search_inventory.return_value = [{"product_id": 75}]
    db.warehouse_list.return_value = [{"id": 2}]
    caller = get_tool_caller()
    assert caller.call("inventory_query_by_id", product_id=73) is rows
    with trace_tool_calls() as calls:
        assert OrderFlowWorkflow()._query_inventory(73) == {"百鑫": 0}
    assert calls == ["inventory_query_by_id"]
    assert db.get_product_inventory.call_args_list == [call(73), call(73)]
    assert caller.call("inventory_query_by_warehouse", warehouse_id=2) == [{"product_id": 74}]
    db.get_warehouse_inventory.assert_called_once_with(2)
    assert caller.call("inventory_search", keyword="喜悦长半斤", color="红", warehouse_id=2,
                       only_in_stock=True, limit=60) == [{"product_id": 75}]
    db.search_inventory.assert_called_once_with(keyword="喜悦 半斤", color="红", warehouse_id=2,
                                                only_in_stock=True, limit=60)
    assert caller.call("warehouse_list") == [{"id": 2}]
    db.warehouse_list.assert_called_once_with()
    assert fmt_inventory(rows) == "喜悦 | 【红】 | 【百鑫】 | 0"
    assert fmt_inventory([{"title": "喜悦", "color": "红", "warehouse_name": "百鑫", "stock": 6}]) == "喜悦 | 【红】 | 【百鑫】 | 6"
    assert fmt_inventory([], product_id=73) == "product_id=73 未查到库存数据"


def test_inventory_node_and_order_search_preserve_sku_fields(db):
    row = {"id": 73, "name": "喜悦", "color": "红", "piece_text": "20套/件", "coding": "AB",
           "unit_id": 5, "unit_name": "套", "price": 8, "purchase_policy": "one_case"}
    db.product_search.return_value = [row]
    db.get_product_inventory.return_value = [{"【仓库】": "百鑫", "库存数量": 8}]
    with trace_tool_calls() as calls:
        state = inventory_decision_node({"intent": "inventory_query", "input": "查喜悦库存"})
    assert calls == ["product_search", "inventory_query_by_id"]
    assert state["output"] == "库存查询结果：\n【喜悦】\n  百鑫: 8"
    db.product_search.assert_called_once_with("喜悦", limit=20, listed_only=False)
    assert OrderFlowWorkflow()._search_product_candidates("喜悦") == [
        {**row, "title": "喜悦", "spec": "红", "simple_desc": "20套/件", "sku_no": "AB"}
    ]
    db.product_search.assert_called_with("喜悦", limit=80, listed_only=False)


def test_search_keeps_native_empty_spec_and_case_pack(db):
    row = {"id": 73, "title": "喜悦", "spec": "", "color": "", "simple_desc": "1件20套",
           "sku_no": "AB", "unit_id": 5, "unit_name": "套", "price": 0, "is_sellable": 0}
    db.product_search.return_value = [row]
    assert get_tool_caller().call("product_search", keyword="喜悦") == [row]


@pytest.mark.parametrize(("options", "warehouse", "note"), [
    ({"company_id": 6}, 1, "供应商#6 采购入库"),
    ({"company_id": 6, "note": "送至本店"}, 1, "送至本店"),
    ({"warehouse_id": 2}, 2, "智能体进货"),
    ({"warehouse_id": 2, "note": ""}, 2, ""),
])
def test_stock_in_preserves_supplier_and_explicit_destination(db, options, warehouse, note):
    products = [{"product_id": 73}, {"warehouse_id": "1"}, {"warehouse_id": 2}]
    db.create_stock_in.return_value = {"code": 0}
    assert get_tool_caller().call("other_enter_add", products=products, **options) == {"code": 0}
    db.create_stock_in.assert_called_once_with(warehouse_id=warehouse, products=products, note=note,
                                               operator_user_id=None)


def test_stock_in_default_warehouse_only_for_supplier(db):
    products = [{"product_id": 73}]
    caller = get_tool_caller()
    assert caller.call("other_enter_add", products=products).get("error")
    db.create_stock_in.assert_not_called()
    caller.call("other_enter_add", company_id=6, products=products, note="")
    db.create_stock_in.assert_called_once_with(warehouse_id=2, products=products, note="供应商#6 采购入库",
                                               operator_user_id=None)


def test_purchase_enter_requires_confirmation_and_converts_cases(db):
    state = {"pending_action": "confirm_purchase_enter", "warehouse_id": 1, "items": [
        {"product_id": 73, "unit_id": 5, "purchase_qty": 2, "purchase_unit": "件", "purchase_per_piece": 20}
    ]}
    workflow = PurchaseWorkflow()
    assert "取消" in workflow.resume("取消", state)["reply"]
    db.create_stock_in.assert_not_called()
    workflow.resume("确认", state)
    db.create_stock_in.assert_called_once_with(warehouse_id=1, note="智能体进货", operator_user_id=None,
                                               products=[{"product_id": 73, "unit_id": 5, "buy_number": 40}])


@pytest.mark.parametrize("skill", [SalesManageWorkflow, WorkflowOrderWorkflow])
def test_workflow_delete_requires_confirmation_and_continues_after_errors(skill):
    workflow = skill()
    workflow.caller = Mock()
    ids = ["6", "7", "8", "9"]
    prompt = (workflow._ask_confirm_workflow(ids) if skill is SalesManageWorkflow
              else workflow._confirm_delete(ids))
    assert prompt["status"] == "ask"
    assert "取消" in workflow.resume("取消", prompt["state"])["reply"]
    workflow.caller.call.assert_not_called()
    workflow.caller.call.side_effect = [{"error": "失败"}, {"code": 1, "msg": "锁定"}, ValueError("异常"), {"code": 0}]
    reply = workflow.resume("确认", prompt["state"])["reply"]
    assert reply == "已删除 1 个工作流订单：9。\n以下删除失败：\n6: 失败\n7: 锁定\n8: 异常"
    assert workflow.caller.call.call_args_list == [call("workflow_order_delete", ids=wid) for wid in ids]


def test_sales_delete_keeps_stock_restore_path_separate():
    workflow = SalesManageWorkflow()
    workflow.caller = Mock()
    prompt = workflow._ask_confirm(["6"])
    assert "取消" in workflow.resume("取消", prompt["state"])["reply"]
    workflow.caller.call.assert_not_called()
    assert "库存已自动恢复" in workflow.resume("确认", prompt["state"])["reply"]
    workflow.caller.call.assert_called_once_with("sales_delete", ids="6")
