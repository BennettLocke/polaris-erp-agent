"""Shared read-only tool implementations for restricted channels (WeCom / HTTP gateway).

All queries use explicit purpose-specific column projection in SQL AND Python-side
field whitelisting so cost/purchase/profit/margin/PII fields can never leave this
module even if a mock or future query returns extra columns.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import re

from src.core.channel_policy import (
    DENIED,
    INTERNAL,
    POLICIES,
    SENSITIVE,
    compact,
    contains_sensitive_leak,
    dispatch,
    dispatch_tool,
    is_denied_reply,
    normalize_policy,
    project_readonly_rows,
)
from src.engine.native_db import get_native_db_client

POLICY = "wecom_readonly"

WORKFLOW_ALLOWED_FIELDS = (
    "number",
    "status",
    "quantity",
    "goods_name",
    "color",
    "is_made",
    "is_delivered",
    "is_screen_print",
    "remark",
    "created_at",
)
SALES_ALLOWED_FIELDS = (
    "number",
    "status",
    "quantity",
    "sales_at",
)


def _shanghai_today_window() -> tuple[str, str]:
    try:
        from zoneinfo import ZoneInfo

        now = datetime.now(ZoneInfo("Asia/Shanghai"))
    except Exception:
        now = datetime.now(timezone(timedelta(hours=8)))
    start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    end = start + timedelta(days=1)
    return start.strftime("%Y-%m-%d %H:%M:%S"), end.strftime("%Y-%m-%d %H:%M:%S")


def query_product_price(query: str) -> str:
    """Only the catalog retail price and selling unit, never negotiated prices."""
    from src.skills.product_price import query_prices

    try:
        return query_prices(get_native_db_client(), query)
    except Exception:
        return "商品售价查询暂时不可用，请稍后再试。"


def query_inventory(query: str, *, warehouse: str = "", color: str = "") -> str:
    """Shared read-only inventory query reusing natural-language parsing and fallback."""
    from src.skills.inventory import InventoryWorkflow

    params = {}
    if warehouse:
        params["warehouse"] = warehouse
    if color:
        params["color"] = color
    return InventoryWorkflow.execute_readonly(query, get_native_db_client, params=params or None)


def stock(question: str, policy: str = POLICY) -> str:
    """Legacy export kept for backwards compatibility."""
    return query_inventory(question)


def query_workflow_orders(
    keyword: str = "",
    *,
    today_only: bool = False,
    include_remark: bool = True,
    limit: int = 10,
) -> str:
    """Read-only, strictly projected workflow/UV order summary."""
    safe_limit = max(1, min(int(limit or 10), 20))
    where = ["deleted_at IS NULL"]
    params: list = []

    if today_only:
        start_ts, end_ts = _shanghai_today_window()
        where.append("created_at >= %s AND created_at < %s")
        params.extend([start_ts, end_ts])

    kw = str(keyword or "").strip()
    if kw:
        like = f"%{kw.lower()}%"
        clauses = [
            "LOWER(COALESCE(workflow_no, '')) LIKE %s",
            "LOWER(COALESCE(goods_name_snapshot, '')) LIKE %s",
            "LOWER(COALESCE(color_snapshot, '')) LIKE %s",
            "LOWER(COALESCE(remark, '')) LIKE %s",
        ]
        params.extend([like, like, like, like])
        if kw.isdecimal():
            clauses.append("id=%s")
            params.append(int(kw))
        where.append("(" + " OR ".join(clauses) + ")")

    sql = (
        "SELECT workflow_no AS number, status, quantity, "
        "goods_name_snapshot AS goods_name, color_snapshot AS color, "
        "is_made, is_delivered, is_screen_print, "
        f"{'remark, ' if include_remark else ''}created_at "
        "FROM workflow_order "
        f"WHERE {' AND '.join(where)} "
        "ORDER BY id DESC LIMIT %s"
    )
    rows = get_native_db_client().query(sql, tuple([*params, safe_limit]))
    safe_rows = project_readonly_rows(rows, WORKFLOW_ALLOWED_FIELDS)
    if not safe_rows:
        return "没有找到匹配的工单记录。"

    lines: list[str] = []
    for row in safe_rows:
        number = str(row.get("number") or "").strip() or "-"
        status = str(row.get("status") or "").strip() or "-"
        qty = row.get("quantity", 0)
        goods = str(row.get("goods_name") or "").strip()
        color = str(row.get("color") or "").strip()
        parts = [number]
        if goods:
            parts.append(f"{goods} {color}".strip())
        parts.append(status)
        parts.append(f"数量 {qty}")
        flags = []
        if row.get("is_screen_print"):
            flags.append("丝印")
        if row.get("is_made"):
            flags.append("已制作")
        if row.get("is_delivered"):
            flags.append("已交付")
        if flags:
            parts.append("/".join(flags))
        remark = str(row.get("remark") or "").strip()
        if include_remark and remark and not contains_sensitive_leak(remark):
            parts.append(f"备注:{remark[:40]}")
        created = str(row.get("created_at") or "").strip()
        if created:
            parts.append(created[:16])
        lines.append(" · ".join(parts))
    return "\n".join(lines)


def query_sales_orders(keyword: str = "", *, limit: int = 10) -> str:
    """Read-only, strictly projected sales order summary (no prices/amounts/PII)."""
    safe_limit = max(1, min(int(limit or 10), 20))
    where = ["deleted_at IS NULL"]
    params: list = []

    kw = str(keyword or "").strip()
    if kw:
        match = re.search(r"[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*", kw)
        token = match.group() if match else kw
        like = f"%{token.lower()}%"
        from src.core.wecom_voice import current
        voice = current.get()
        if voice and not match and voice.customer_keyword(kw):
            # Exact bound predicate only. The projection remains the same.
            where.append("customer_name_snapshot=%s")
            params.append(kw)
        elif token.isdecimal():
            where.append("(sales_no=%s OR LOWER(COALESCE(sales_no, '')) LIKE %s OR id=%s)")
            params.extend([token, like, int(token)])
        else:
            where.append("(sales_no=%s OR LOWER(COALESCE(sales_no, '')) LIKE %s)")
            params.extend([token, like])

    sql = (
        "SELECT sales_no AS number, status, total_quantity AS quantity, sales_at "
        "FROM sales_order "
        f"WHERE {' AND '.join(where)} "
        "ORDER BY id DESC LIMIT %s"
    )
    rows = get_native_db_client().query(sql, tuple([*params, safe_limit]))
    safe_rows = project_readonly_rows(rows, SALES_ALLOWED_FIELDS)
    if not safe_rows:
        return "没有找到匹配的销售单记录。"

    lines: list[str] = []
    for row in safe_rows:
        number = str(row.get("number") or "").strip() or "-"
        status = str(row.get("status") or "").strip() or "-"
        qty = row.get("quantity", 0)
        line = f"{number} · {status} · 数量 {qty}"
        sales_at = str(row.get("sales_at") or "").strip()
        if sales_at:
            line += f" · {sales_at[:16]}"
        lines.append(line)
    return "\n".join(lines)


def orders(question: str, workflow: bool) -> str:
    """Legacy wrapper delegating to strictly projected order readers."""
    match = re.search(r"[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*", str(question or ""))
    keyword = match.group() if match else ""
    if workflow:
        return query_workflow_orders(keyword=keyword)
    return query_sales_orders(keyword=keyword)


def search_knowledge(query: str, *, customer: bool = False) -> str:
    """Search ONLY explicitly published channel knowledge snippets with sensitive filtering."""
    from src.knowledge.loader import KnowledgeLoader

    prefix = "customer/" if customer else "wecom/"
    docs = KnowledgeLoader().load()
    snippets: list[str] = []
    for key, doc in (docs or {}).items():
        if not str(key).replace("\\", "/").startswith(prefix):
            continue
        content = str((doc or {}).get("content") or "")
        for paragraph in content.split("\n\n"):
            para = paragraph.strip()
            if para and not contains_sensitive_leak(para):
                snippets.append(para[:600])

    if not snippets:
        return "知识库中暂无相关公开资料。"

    q = str(query or "").strip()
    terms = {q[i : i + 2] for i in range(max(0, len(q) - 1))} if len(q) >= 2 else ({q} if q else set())
    snippets.sort(key=lambda text: sum(term in text for term in terms), reverse=True)
    return "\n---\n".join(snippets[:5])[:2400]


def read_wiki_index() -> str:
    """Read `index.md` from `SJWIKI_DIR` (default `/opt/sjwiki`) with graceful degradation."""
    from src.knowledge.sjwiki import format_wiki_tool_result, read_wiki_index as _read_index

    return format_wiki_tool_result(_read_index())


def read_wiki_doc(path: str) -> str:
    """Direct-read a full `.md` document from `SJWIKI_DIR` with strict path security."""
    from src.knowledge.sjwiki import format_wiki_tool_result, read_wiki_doc as _read_doc

    return format_wiki_tool_result(_read_doc(path))


__all__ = [
    "DENIED",
    "INTERNAL",
    "POLICIES",
    "POLICY",
    "SALES_ALLOWED_FIELDS",
    "SENSITIVE",
    "WORKFLOW_ALLOWED_FIELDS",
    "compact",
    "dispatch",
    "dispatch_tool",
    "get_native_db_client",
    "is_denied_reply",
    "normalize_policy",
    "orders",
    "query_product_price",
    "query_inventory",
    "query_sales_orders",
    "query_workflow_orders",
    "read_wiki_doc",
    "read_wiki_index",
    "search_knowledge",
    "stock",
]
