"""Reusable design-image order draft service (extract -> review/edit -> confirm -> commit).

Designed for the unified Website Workbench Agent and directly reusable by future
channels (such as WeCom image-order intake) without coupling to Flask routes.

Hard safety invariant:
- Staging or editing a design-image draft NEVER writes to ERP tables.
- Workflow orders are only persisted after explicit user confirmation.
"""

from __future__ import annotations

from copy import deepcopy
from typing import Any
import uuid

from src.core.customer_name import normalize_customer_name
from src.core.session import SessionManager
from src.utils import get_logger

logger = get_logger("sjagent.services.design_order_draft")

VALID_UNITS = frozenset({"套", "件", "个", "只", "盒", "张", "捆", "斤"})


def _text(*values: Any) -> str:
    for value in values:
        text = str(value or "").strip()
        if text:
            return text
    return ""


def _int_qty(value: Any, default: int = 1) -> int:
    try:
        parsed = int(float(value))
        return parsed if parsed > 0 else default
    except (TypeError, ValueError):
        return default


def image_result_items(result: dict) -> list[dict]:
    items = result.get("items") or []
    if items:
        return [item for item in items if isinstance(item, dict)]
    return [result]


def lookup_stock_reference(goods_name: str, color: str = "") -> str:
    """Best-effort read-only inventory reference for a draft item (never raises)."""
    query = _text(goods_name)
    if not query:
        return ""
    try:
        from src.core import wecom_readonly

        raw = str(wecom_readonly.query_inventory(query=query, color=_text(color)) or "").strip()
        if not raw or "未找到" in raw or "暂时不可用" in raw or "失败" in raw:
            return ""
        lines = [line.strip() for line in raw.splitlines() if line.strip()]
        return "；".join(lines[:3])[:180]
    except Exception:
        return ""


def build_order_params_from_rows(rows: list[dict]) -> dict:
    products: list[dict] = []
    customers: list[str] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        goods_name = _text(row.get("goods_name"), row.get("product_name"), row.get("name"))
        if not goods_name:
            continue
        customer = _text(row.get("customer"), row.get("customer_name"))
        if customer and customer not in customers:
            customers.append(customer)
        qty = _int_qty(row.get("quantity", row.get("qty")), 1)
        product: dict[str, Any] = {
            "name": goods_name,
            "qty": qty,
            "quantity": qty,
            "unit": _text(row.get("unit"), "套"),
            "color": _text(row.get("color")),
        }
        if row.get("product_id"):
            product["product_id"] = row["product_id"]
        products.append(product)
    return {
        "customer": customers[0] if customers else "",
        "customer_name": customers[0] if customers else "",
        "customers": customers,
        "products": products,
    }


def build_correction_state(result: dict) -> dict:
    """Build an all-or-nothing correction form for an incomplete image batch (zero DB writes)."""
    result_files = result.get("files") or []
    files_by_index = {
        index: row for index, row in enumerate(result_files) if isinstance(row, dict)
    }
    batch_id = str(result.get("correction_batch_id") or uuid.uuid4().hex)
    rows: list[dict] = []
    customers: list[str] = []

    for index, item in enumerate(image_result_items(result)):
        parsed = item.get("parsed") or {}
        payload = item.get("workflow_order_payload") or {}
        source_index = int(item.get("source_image_index") or 0)
        file_result = files_by_index.get(source_index, result if not result_files else {})
        customer = _text(parsed.get("customer_name"), payload.get("customer"))
        if customer and customer not in customers:
            customers.append(customer)
        product_id = parsed.get("product_id") or (parsed.get("product_info") or {}).get("id")
        status = (
            "success"
            if product_id and _text(parsed.get("color")) and payload.get("goods_name") and not item.get("error")
            else "failed"
        )
        error = _text(
            item.get("error"),
            file_result.get("error") if status == "failed" else "",
        )
        if status == "failed" and not error:
            error = "未匹配到商品或颜色，请搜索选择"
        filename = str(file_result.get("filename") or f"设计稿-{source_index + 1}").strip()
        if sum(1 for row in rows if row.get("source_filename") == filename):
            filename = f"{filename} · 设计稿 {index + 1}"
        try:
            qty = int(float(parsed.get("quantity", payload.get("quantity", 0)) or 0))
        except (TypeError, ValueError):
            qty = 0
        try:
            raw_qty = int(float(parsed.get("raw_quantity", parsed.get("quantity", payload.get("quantity", 0))) or 0))
        except (TypeError, ValueError):
            raw_qty = qty
        row: dict[str, Any] = {
            "correction_id": uuid.uuid5(uuid.NAMESPACE_URL, f"{batch_id}:{index}").hex,
            "original_goods_name": str(
                parsed.get("original_goods_name", parsed.get("goods_name") or payload.get("goods_name") or "")
            ),
            "original_color": str(
                parsed.get("original_color", parsed.get("color") or payload.get("color") or "")
            ),
            "customer": customer,
            "customer_name": customer,
            "goods_name": _text(parsed.get("goods_name"), payload.get("goods_name")),
            "color": _text(parsed.get("color"), payload.get("color")),
            "quantity": qty,
            "unit": _text(parsed.get("unit"), "套"),
            "raw_quantity": raw_qty,
            "raw_unit": _text(parsed.get("raw_unit"), parsed.get("unit"), "套"),
            "remark": _text(parsed.get("craft"), payload.get("remark")),
            "is_screen_print": bool(payload.get("is_screen_print")),
            "order_images": list(payload.get("order_images") or []),
            "source_filename": filename,
            "preview_url": _text(item.get("preview_url"), file_result.get("preview_url")),
            "source_image_path": _text(item.get("source_image_path"), file_result.get("image_path")),
            "recognition_status": status,
            "recognition_error": error,
        }
        if product_id and status == "success":
            row["product_id"] = product_id
            row["selected_sku_id"] = product_id
        rows.append(row)

    return {
        "pending_action": "confirm_image_workflow_correction",
        "correction_batch_id": batch_id,
        "customer_name": customers[0] if len(customers) == 1 else "",
        "customer_candidates": customers,
        "parsed_list": rows,
        "correction_required": True,
    }


def format_correction_prompt(state: dict) -> str:
    rows = state.get("parsed_list") or []
    lines = ["本批设计稿尚未全部识别完整，暂未创建任何订单。"]
    for index, row in enumerate(rows, 1):
        if row.get("recognition_status") != "failed":
            continue
        filename = row.get("source_filename") or f"设计稿 {index}"
        error = row.get("recognition_error") or "信息不完整"
        lines.append(f"第 {index} 张（{filename}）：{error}")
    lines.append("请在校准弹窗中逐张搜索并选择商品及颜色，核对客户、数量和备注；全部确认后才会统一创建订单。")
    lines.append("取消校准则本批工作流订单和销售单都不会创建。")
    return "\n".join(lines)


def format_draft_summary(state: dict, *, heading: str = "【待确认设计稿草稿（尚未落库）】") -> str:
    rows = state.get("parsed_list") or []
    lines = [heading]
    for idx, row in enumerate(rows, 1):
        customer = _text(row.get("customer"), row.get("customer_name"), "散客")
        goods = _text(row.get("goods_name"), "未识别商品")
        color = _text(row.get("color"))
        qty = _int_qty(row.get("quantity"), 1)
        unit = _text(row.get("unit"), "套")
        remark = _text(row.get("remark"))
        parts = [
            f"{idx}. 客户：{customer}",
            f"商品：{goods}" + (f"（{color}）" if color else ""),
            f"数量：{qty}{unit}",
        ]
        if remark:
            parts.append(f"工艺/备注：{remark}")
        lines.append(" | ".join(parts))
        stock_ref = _text(row.get("stock_summary"))
        if stock_ref:
            lines.append(f"   库存参考：{stock_ref}")
    customers = [
        c for c in dict.fromkeys(_text(r.get("customer"), r.get("customer_name")) for r in rows)
        if c
    ]
    if len(customers) > 1:
        lines.append("提示：识别到多个客户，确认后将分别创建工作流订单，不会合并成一张销售单。")
    lines.append(
        "当前尚未写入系统（零落库）。您可以直接回复修改数量、颜色、客户或顺便查库存；"
        "核对无误后回复「确认」或点击「确认执行」才会正式创建工作流订单。"
    )
    return "\n".join(lines)


def stage_design_order_draft(
    session: SessionManager,
    result: dict,
    base_response: str = "",
    *,
    allow_sales: bool = True,
) -> str:
    """Stage OCR design-image results as a pending draft with ZERO database writes."""
    result.setdefault("correction_batch_id", uuid.uuid4().hex)
    items = image_result_items(result)

    # Incomplete or unmatched designs stay in the strict atomic correction dialog (zero DB writes).
    if any(
        not (item.get("parsed") or {}).get("product_id")
        or not _text((item.get("parsed") or {}).get("color"))
        or item.get("error")
        for item in items
    ):
        correction_state = build_correction_state(result)
        correction_state["correction_session_id"] = getattr(session, "session_id", "")
        session.save_pending("workflow", correction_state)
        prefix = f"{base_response}\n\n" if base_response else ""
        return prefix + format_correction_prompt(correction_state)

    batch_id = str(result["correction_batch_id"])
    result_files = result.get("files") or []
    files_by_index = {
        idx: row for idx, row in enumerate(result_files) if isinstance(row, dict)
    }

    parsed_list: list[dict] = []
    for index, item in enumerate(items):
        parsed = item.get("parsed") or {}
        payload = item.get("workflow_order_payload")
        if not isinstance(payload, dict) or not _text(payload.get("goods_name")):
            continue
        source_index = int(item.get("source_image_index") or 0)
        file_result = files_by_index.get(source_index, result if not result_files else {})
        customer = _text(payload.get("customer"), parsed.get("customer_name"), "散客")
        goods_name = _text(payload.get("goods_name"), parsed.get("goods_name"))
        color = _text(payload.get("color"), parsed.get("color"))
        qty = _int_qty(payload.get("quantity", parsed.get("quantity")), 1)
        unit = _text(parsed.get("unit"), "套")
        row: dict[str, Any] = {
            "correction_id": uuid.uuid5(uuid.NAMESPACE_URL, f"{batch_id}:{index}").hex,
            "customer": customer,
            "customer_name": customer,
            "goods_name": goods_name,
            "color": color,
            "quantity": qty,
            "unit": unit,
            "raw_quantity": _int_qty(parsed.get("raw_quantity", qty), qty),
            "raw_unit": _text(parsed.get("raw_unit"), unit),
            "product_id": parsed.get("product_id") or (parsed.get("product_info") or {}).get("id"),
            "remark": _text(payload.get("remark"), parsed.get("craft")),
            "is_screen_print": bool(payload.get("is_screen_print")),
            "order_images": list(payload.get("order_images") or []),
            "preview_url": _text(item.get("preview_url"), file_result.get("preview_url")),
            "source_filename": _text(file_result.get("filename"), result.get("filename"), f"设计稿-{index + 1}"),
            "source_image_path": _text(item.get("source_image_path"), file_result.get("image_path")),
            "stock_summary": lookup_stock_reference(goods_name, color),
        }
        parsed_list.append(row)

    # Edge case: OCR produced parsed products without workflow_order_payload (legacy unit tests).
    if not parsed_list:
        fallback_rows: list[dict] = []
        for item in items:
            parsed = item.get("parsed") or {}
            goods_name = _text(parsed.get("goods_name"))
            if not goods_name:
                continue
            fallback_rows.append({
                "customer": _text(parsed.get("customer_name"), "散客"),
                "customer_name": _text(parsed.get("customer_name"), "散客"),
                "goods_name": goods_name,
                "color": _text(parsed.get("color")),
                "quantity": _int_qty(parsed.get("quantity"), 1),
                "unit": _text(parsed.get("unit"), "套"),
                "product_id": parsed.get("product_id") or (parsed.get("product_info") or {}).get("id"),
            })
        params = build_order_params_from_rows(fallback_rows)
        if not params.get("products"):
            return base_response
        if not allow_sales or len(params.get("customers") or []) > 1:
            return base_response
        from src.skills.order_flow.workflow import OrderFlowWorkflow

        order_result = OrderFlowWorkflow().execute("图片识别结果确认开单", params=params)
        if order_result.get("status") == "ask":
            session.save_pending(order_result.get("intent") or "order", dict(order_result.get("state") or {}))
            prefix = f"{base_response}\n\n" if base_response else ""
            return prefix + "下面确认是否按识别内容开销售单：\n" + str(order_result.get("question") or "")
        reply = str(order_result.get("reply") or "")
        return f"{base_response}\n\n{reply}".strip() if base_response else reply

    order_params = build_order_params_from_rows(parsed_list)
    customers = order_params.get("customers") or []
    draft_state: dict[str, Any] = {
        "pending_action": "confirm_image_workflow_orders",
        "correction_batch_id": batch_id,
        "allow_sales": bool(allow_sales),
        "customer_name": customers[0] if len(customers) == 1 else "",
        "customers": customers,
        "parsed_list": parsed_list,
        "order_params": order_params if (allow_sales and len(customers) <= 1) else {},
        "draft_mode": True,
    }
    session.save_pending("workflow", draft_state)

    summary = format_draft_summary(draft_state)
    return f"{base_response}\n\n{summary}".strip() if base_response else summary


def get_design_order_draft(session_id: str) -> dict[str, Any]:
    """Read the current session's pending design-image draft (read-only)."""
    session = SessionManager(session_id)
    if not session.has_pending():
        return {"has_draft": False, "summary_text": "当前会话没有待确认的设计稿草稿。"}
    state = session.get_state() or {}
    pending_action = str(state.get("pending_action") or "")
    if pending_action not in {"confirm_image_workflow_orders", "confirm_image_workflow_correction"}:
        return {"has_draft": False, "summary_text": "当前会话没有待确认的设计稿草稿。"}
    summary = (
        format_draft_summary(state)
        if pending_action == "confirm_image_workflow_orders"
        else format_correction_prompt(state)
    )
    return {
        "has_draft": True,
        "pending_action": pending_action,
        "customer_name": state.get("customer_name") or "",
        "items": deepcopy(state.get("parsed_list") or []),
        "summary_text": summary,
    }


def update_design_order_draft(
    session_id: str,
    *,
    item_index: int = 0,
    customer: str | None = None,
    goods_name: str | None = None,
    color: str | None = None,
    quantity: int | None = None,
    unit: str | None = None,
    remark: str | None = None,
) -> dict[str, Any]:
    """Modify fields on the pending design-image draft in session ONLY (ZERO DB writes)."""
    session = SessionManager(session_id)
    if not session.has_pending():
        return {"ok": False, "message": "当前没有待修改的设计稿草稿，请先上传设计稿截图。"}
    intent = session.get_pending_intent()
    state = deepcopy(session.get_state() or {})
    pending_action = str(state.get("pending_action") or "")
    if pending_action != "confirm_image_workflow_orders":
        if pending_action == "confirm_image_workflow_correction":
            return {
                "ok": False,
                "message": "当前批次存在未识别商品，请在校准弹窗中选择真实商品与颜色后再确认。",
            }
        return {"ok": False, "message": "当前会话没有可编辑的设计稿草稿。"}

    rows = state.get("parsed_list") or []
    if not isinstance(rows, list) or not rows:
        return {"ok": False, "message": "设计稿草稿明细为空，请重新上传设计稿。"}

    idx = int(item_index or 0)
    if idx < 0 or idx >= len(rows):
        return {"ok": False, "message": f"草稿项序号 {idx + 1} 超出范围（共 {len(rows)} 项）。"}

    row = dict(rows[idx])
    changes: list[str] = []

    if customer is not None and str(customer).strip():
        clean_customer = normalize_customer_name(str(customer).strip()) or str(customer).strip()
        row["customer"] = clean_customer
        row["customer_name"] = clean_customer
        # If there is only one item, keep top-level customer_name aligned.
        if len(rows) == 1:
            state["customer_name"] = clean_customer
        changes.append(f"客户改为「{clean_customer}」")

    sku_fields_changed = False
    if goods_name is not None and str(goods_name).strip():
        clean_goods = str(goods_name).strip()
        if clean_goods != row.get("goods_name"):
            row["goods_name"] = clean_goods
            sku_fields_changed = True
            changes.append(f"商品改为「{clean_goods}」")

    if color is not None and str(color).strip():
        clean_color = str(color).strip()
        if clean_color != row.get("color"):
            row["color"] = clean_color
            sku_fields_changed = True
            changes.append(f"颜色改为「{clean_color}」")

    if quantity is not None:
        try:
            clean_qty = int(float(quantity))
        except (TypeError, ValueError):
            return {"ok": False, "message": "数量必须是大于 0 的整数。"}
        if clean_qty <= 0:
            return {"ok": False, "message": "数量必须大于 0。"}
        row["quantity"] = clean_qty
        row["raw_quantity"] = clean_qty
        changes.append(f"数量改为 {clean_qty}{_text(unit, row.get('unit'), '套')}")

    if unit is not None and str(unit).strip():
        clean_unit = str(unit).strip()
        if clean_unit not in VALID_UNITS:
            return {"ok": False, "message": f"不支持的单位「{clean_unit}」，可选：套、件、个、只、盒、张、捆。"}
        row["unit"] = clean_unit
        row["raw_unit"] = clean_unit
        changes.append(f"单位改为「{clean_unit}」")

    if remark is not None:
        clean_remark = str(remark).strip()
        row["remark"] = clean_remark
        row["is_screen_print"] = any(word in clean_remark for word in ("丝印", "印刷"))
        changes.append(f"备注改为「{clean_remark or '无'}」")

    if not changes:
        return {
            "ok": True,
            "summary_text": format_draft_summary(state),
            "items": rows,
        }

    # Refresh SKU match (read-only) if goods_name or color changed so stale product_id is never committed.
    if sku_fields_changed:
        row.pop("product_id", None)
        try:
            from src.core.nodes.image_workflow import find_product_by_goods_name
            from src.core.tools.caller import get_tool_caller

            matched = find_product_by_goods_name(row["goods_name"], get_tool_caller(), row.get("color") or "")
            if isinstance(matched, dict) and matched.get("id"):
                row["product_id"] = matched["id"]
        except Exception:
            pass
        row["stock_summary"] = lookup_stock_reference(row.get("goods_name", ""), row.get("color", ""))
    elif not row.get("stock_summary"):
        row["stock_summary"] = lookup_stock_reference(row.get("goods_name", ""), row.get("color", ""))

    rows[idx] = row
    state["parsed_list"] = rows

    # Sync order_params & customer list
    order_params = build_order_params_from_rows(rows)
    customers = order_params.get("customers") or []
    state["customers"] = customers
    state["customer_name"] = customers[0] if len(customers) == 1 else ""
    allow_sales = bool(state.get("allow_sales", True))
    if allow_sales and len(customers) <= 1:
        state["order_params"] = order_params
    else:
        state["order_params"] = {}

    session.save_pending(intent or "workflow", state)
    change_note = "已更新草稿：" + "，".join(changes) + "（尚未写入系统）。"
    return {
        "ok": True,
        "changes": changes,
        "summary_text": f"{change_note}\n\n{format_draft_summary(state)}",
        "items": rows,
    }


def confirm_design_order_draft(session_id: str) -> dict[str, Any]:
    """Commit the staged design-image draft into real workflow orders in the DB."""
    session = SessionManager(session_id)
    if not session.has_pending():
        return {"ok": False, "reply": "当前没有待确认的设计稿草稿。"}
    state = deepcopy(session.get_state() or {})
    pending_action = str(state.get("pending_action") or "")
    if pending_action != "confirm_image_workflow_orders":
        return {"ok": False, "reply": "当前待办不是设计稿确认草稿，请使用对应确认入口。"}

    parsed_list = state.get("parsed_list") or []
    if not parsed_list:
        session.clear_pending()
        return {"ok": False, "reply": "草稿中没有可创建的工作流订单。"}

    batch_id = str(state.get("correction_batch_id") or uuid.uuid4().hex)
    use_atomic = all(bool(row.get("product_id")) for row in parsed_list)

    from src.skills.workflow_order.workflow import WorkflowOrderWorkflow

    wf = WorkflowOrderWorkflow()
    if use_atomic:
        create_result = wf._create_many(parsed_list, atomic=True, batch_id=batch_id)
    else:
        create_result = wf._create_many(parsed_list)

    created_ids = create_result.get("workflow_order_ids") or []
    create_reply = str(create_result.get("reply") or "").strip()

    if create_result.get("already_saved"):
        session.clear_pending()
        return {
            "ok": True,
            "workflow_order_ids": created_ids,
            "reply": create_reply or "本批工作流订单已创建，没有重复创建。",
        }

    if len(created_ids) != len(parsed_list):
        # Keep draft staged so the user can fix/retry without re-uploading.
        msg = create_reply or "工作流订单未能全部创建成功，草稿已保留，请核对后重试。"
        return {"ok": False, "workflow_order_ids": created_ids, "reply": msg}

    # Record last created workflow order metadata
    first_row = parsed_list[0]
    session.set_meta("last_order", {
        "type": "workflow",
        "id": str(created_ids[0]),
        "customer": _text(first_row.get("customer"), first_row.get("customer_name")),
        "goods_name": _text(first_row.get("goods_name")),
    })

    allow_sales = bool(state.get("allow_sales", True))
    params = build_order_params_from_rows(parsed_list)
    customers = params.get("customers") or []
    products = params.get("products") or []

    if not allow_sales or not products:
        session.clear_pending()
        return {
            "ok": True,
            "workflow_order_ids": created_ids,
            "reply": create_reply or f"已创建 {len(created_ids)} 个工作流订单。",
        }

    if len(customers) > 1:
        session.clear_pending()
        reply = "\n\n".join(filter(None, [
            create_reply,
            "开单提示：识别到多个客户，不能合并成一张销售单。工作流订单已保留，请分别开单。",
        ]))
        return {"ok": True, "workflow_order_ids": created_ids, "reply": reply}

    # Checkpoint created workflow IDs before preparing optional sales confirmation (still zero sales DB write!)
    session.save_pending("workflow", {
        "pending_action": "image_workflows_created",
        "workflow_order_ids": created_ids,
    })
    params["workflow_order_id"] = created_ids[0]
    params["workflow_order_ids"] = created_ids

    from src.skills.order_flow.workflow import OrderFlowWorkflow

    try:
        order_result = OrderFlowWorkflow().execute("图片识别结果确认开单", params=params)
    except Exception:
        logger.exception("工作流已创建，但销售单准备失败")
        session.clear_pending()
        return {
            "ok": True,
            "workflow_order_ids": created_ids,
            "reply": "\n\n".join(filter(None, [
                create_reply,
                "工作流订单已创建，销售单准备失败；请到订单页核对后继续开单。",
            ])),
        }

    if order_result.get("status") == "ask":
        next_state = dict(order_result.get("state") or {})
        next_state.setdefault("workflow_order_id", created_ids[0])
        next_state.setdefault("workflow_order_ids", created_ids)
        session.save_pending(order_result.get("intent") or "order", next_state)
        reply = "\n\n".join(filter(None, [
            create_reply,
            "工作流已创建，下面确认是否按识别内容开销售单：",
            str(order_result.get("question") or ""),
        ]))
        return {"ok": True, "workflow_order_ids": created_ids, "reply": reply}

    session.clear_pending()
    extra = str(order_result.get("reply") or "").strip()
    return {
        "ok": True,
        "workflow_order_ids": created_ids,
        "reply": "\n\n".join(filter(None, [create_reply, extra])),
    }


def cancel_design_order_draft(session_id: str) -> dict[str, Any]:
    """Discard the pending design-image draft without any database writes."""
    session = SessionManager(session_id)
    if not session.has_pending():
        return {"ok": True, "reply": "当前没有待取消的设计稿草稿。"}
    session.clear_pending()
    return {"ok": True, "reply": "已取消创建工作流订单，系统未写入任何数据。"}


def format_pending_context_for_prompt(session: SessionManager) -> str:
    """Format active pending draft or write-confirmation state for the Agent system prompt."""
    if not session.has_pending():
        return ""
    intent = session.get_pending_intent() or ""
    state = session.get_state() or {}
    pending_action = str(state.get("pending_action") or "")

    if pending_action == "confirm_image_workflow_orders":
        rows = state.get("parsed_list") or []
        lines = [
            "\n\n【当前会话存在待确认的设计稿工作流草稿（尚未落库）】",
            "以下草稿尚未写入数据库：",
        ]
        for idx, row in enumerate(rows, 1):
            lines.append(
                f"- 第 {idx} 项 (item_index={idx - 1})：客户={_text(row.get('customer'), '散客')}，"
                f"商品={_text(row.get('goods_name'))}，颜色={_text(row.get('color'), '未指定')}，"
                f"数量={_int_qty(row.get('quantity'), 1)}{_text(row.get('unit'), '套')}，"
                f"备注={_text(row.get('remark'), '无')}"
            )
        lines.append(
            "处理规则：\n"
            "1. 如果用户想修改数量、颜色、客户、商品或备注，调用 update_design_order_draft（可同时调用 query_inventory/query_product_price 查库存或价格），绝对不要落库。\n"
            "2. 如果用户只是顺便查库存/售价/订单/规则，直接调用对应只读工具回答并保留这份草稿不要取消。\n"
            "3. 只有当用户本轮明确表示确认创建/确认下单（如「确认」「好的」「确认创建」）时，才调用 confirm_design_order_draft 正式落库。\n"
            "4. 如果用户明确说取消/不要了，调用 cancel_design_order_draft。"
        )
        return "\n".join(lines)

    if pending_action == "confirm_image_workflow_correction":
        return (
            "\n\n【当前会话存在待校准的设计稿批次（尚未落库）】\n"
            "本批设计稿存在未匹配商品，等待用户在前端校准弹窗中选择商品与颜色并确认。"
            "若用户顺便查库存/价格/规则，直接调用对应只读工具回答，不要删除校准状态。"
        )

    return (
        f"\n\n【当前会话存在待确认的受控写操作】\n"
        f"意图：{intent}，待确认动作：{pending_action or 'pending'}。\n"
        f"若用户本轮明确回复「确认」/「执行」，调用 execute_pending_write_action(decision='confirm')；\n"
        f"若用户回复「取消」/「算了」，调用 execute_pending_write_action(decision='cancel')；\n"
        f"若用户先顺便查库存/查价/查单/查规则，直接调用对应只读工具回答并保留当前待确认状态。"
    )
