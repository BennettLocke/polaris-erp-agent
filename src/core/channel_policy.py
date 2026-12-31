"""Dual-layer physical tool whitelist and output sanitization for restricted channels.

All restricted channel messages (WeCom, unified HTTP inbound gateway) MUST go
through the true multi-turn Agent (LLM + Function/Tool Calling). This module
intentionally provides NO regex intent routing shortcut: it enforces only
channel policy normalization, Layer-1 tool schema exposure, Layer-2 ToolCaller
execution gating, strict field projection, and sensitive-data sanitization.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Iterable

from src.utils import get_logger

logger = get_logger("sjagent.channel_policy")

DENIED = "当前通道不支持此请求，请联系工作人员。"
INTERNAL = "internal_readonly"
MCP = "mcp_readonly"
WEB_ADMIN = "web_admin"
LEGACY_WECOM_POLICY = "wecom_readonly"

# Physical tool whitelists per restricted channel policy.
# Write/admin/ERP-mutation tools are NEVER present in any restricted channel policy.
INTERNAL_READONLY_TOOLS = frozenset({
    "query_product_price",
    "query_inventory",
    "query_workflow_orders",
    "query_sales_orders",
    "search_knowledge",
    "read_wiki_index",
    "read_wiki_doc",
})
CUSTOMER_PUBLIC_TOOLS = frozenset({
    "search_knowledge",
})

POLICIES: dict[str, frozenset[str]] = {
    MCP: INTERNAL_READONLY_TOOLS | {"query_business_records"},
    INTERNAL: INTERNAL_READONLY_TOOLS,
    "external_admin": INTERNAL_READONLY_TOOLS,
    "external_customer": CUSTOMER_PUBLIC_TOOLS,
    "qianniu_cs": CUSTOMER_PUBLIC_TOOLS,
}

# Authenticated website admin workbench tools (intentionally NOT in `POLICIES`
# so `/api/channel/inbound` and restricted channel policies can never select it).
WEB_ADMIN_READONLY_TOOLS = INTERNAL_READONLY_TOOLS | {
    "query_business_records",
    "get_design_order_draft",
}
WEB_ADMIN_CONTROLLED_TOOLS = frozenset({
    "update_design_order_draft",
    "confirm_design_order_draft",
    "cancel_design_order_draft",
    "prepare_erp_write_action",
    "execute_pending_write_action",
})
WEB_ADMIN_TOOLS = WEB_ADMIN_READONLY_TOOLS | WEB_ADMIN_CONTROLLED_TOOLS

# Sensitive financial/secret leakage detector (used for KB filtering and output safety net).
SENSITIVE = re.compile(
    r"成本价?|利[润潤]|毛利|净利|盈利|采购价|进价|底价|单价|报价|金额|收入|销售额|营收|业绩|财务|收款|付款|应收|应付|"
    r"欠款|对账|账款|余额|供[货应]商|电话|手机|密码|密钥|环境变量|口令|私钥|"
    r"dbquery|database|wikipath|password|secret|apikey|api_key|costprice|purchaseprice|profit|margin|ssh|\.env",
    re.IGNORECASE,
)

# Forbidden financial/PII/secret keys physically stripped in readonly row projection.
FORBIDDEN_FIELD_NAMES = frozenset({
    "cost",
    "cost_price",
    "purchase_price",
    "buy_price",
    "profit",
    "gross_profit",
    "net_profit",
    "margin",
    "bottom_price",
    "floor_price",
    "unit_price",
    "price",
    "sale_price",
    "amount",
    "total_amount",
    "goods_amount",
    "receivable_amount",
    "paid_amount",
    "debt_amount",
    "wallet_amount",
    "balance",
    "phone",
    "mobile",
    "tel",
    "contacts_tel",
    "customer_phone",
    "customer_phone_snapshot",
    "customer_name",
    "customer_name_snapshot",
    "address",
    "password",
    "secret",
    "token",
    "api_key",
    "apikey",
    "private_key",
})

# Policy-refusal phrasing detector so HTTP/WeCom `denied` flag stays accurate
# even when the LLM explains the readonly restriction in natural language.
_REFUSAL_PATTERN = re.compile(
    r"当前通道不支持|仅支持只读|只读通道|只读权限|不支持.{0,8}(?:开单|下单|删单|作废|改库存|修改库存|进货|调货|调拨|盘点|写操作|修改配置|查询成本|查询利润|查询财务)|"
    r"无权.{0,8}(?:操作|访问|查询|查看)|没有.{0,6}(?:写|修改|内部|库存|订单|工单|管理)权限",
    re.IGNORECASE,
)

_TOOL_ALLOWED_ARGS: dict[str, frozenset[str]] = {
    "query_business_records": frozenset({"kind", "keyword"}),
    "query_product_price": frozenset({"query"}),
    "query_inventory": frozenset({"query", "warehouse", "color"}),
    "query_workflow_orders": frozenset({"keyword", "today_only", "limit"}),
    "query_sales_orders": frozenset({"keyword", "limit"}),
    "search_knowledge": frozenset({"query"}),
    "read_wiki_index": frozenset(),
    "read_wiki_doc": frozenset({"path"}),
}


def compact(text: str) -> str:
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", str(text or ""))).lower()


def normalize_policy(policy: str | None) -> str | None:
    if not isinstance(policy, str):
        return None
    value = policy.strip()
    if value == LEGACY_WECOM_POLICY:
        value = INTERNAL
    return value if value in POLICIES else None


def allowed_tools(policy: str | None) -> frozenset[str]:
    canonical = normalize_policy(policy)
    if not canonical:
        return frozenset()
    return POLICIES[canonical]


def is_tool_allowed(policy: str | None, tool_name: str) -> bool:
    return isinstance(tool_name, str) and tool_name in allowed_tools(policy)


def is_customer_policy(policy: str | None) -> bool:
    return normalize_policy(policy) in {"external_customer", "qianniu_cs"}


def contains_sensitive_leak(text: str) -> bool:
    raw = str(text or "")
    if not raw:
        return False
    if ".env" in raw.lower():
        return True
    return bool(SENSITIVE.search(compact(raw)))


def is_denied_reply(reply: str) -> bool:
    text = str(reply or "").strip()
    if not text:
        return False
    if text == DENIED or text.startswith(DENIED):
        return True
    return bool(_REFUSAL_PATTERN.search(text))


def project_readonly_rows(
    rows: Iterable[dict[str, Any]],
    allowed_fields: Iterable[str],
) -> list[dict[str, Any]]:
    """Project ONLY whitelisted non-financial fields from raw DB rows."""
    safe_fields = [f for f in allowed_fields if str(f).lower() not in FORBIDDEN_FIELD_NAMES]
    projected: list[dict[str, Any]] = []
    for row in rows or ():
        if not isinstance(row, dict):
            continue
        item = {field: row[field] for field in safe_fields if field in row}
        projected.append(item)
    return projected


def get_policy_tool_schemas(policy: str | None) -> list[dict[str, Any]]:
    """Layer-1 physical whitelist: return ONLY tool schemas allowed for `policy`."""
    canonical = normalize_policy(policy)
    if not canonical:
        return []
    allowed = POLICIES[canonical]
    customer = is_customer_policy(canonical)

    schemas: list[dict[str, Any]] = []
    if "query_product_price" in allowed:
        schemas.append({
            "type": "function",
            "function": {
                "name": "query_product_price",
                "description": "查商品多少钱、标准售价、不同规格或颜色的价格及计价单位。仅查在售商品。",
                "parameters": {
                    "type": "object",
                    "properties": {"query": {
                        "type": "string",
                        "description": "结合历史补全品名、系列、规格、颜色或编码，如喜悦半斤黄色、13CM 泡袋。去掉问句。",
                    }},
                    "required": ["query"],
                    "additionalProperties": False,
                },
            },
        })
    if "query_inventory" in allowed:
        schemas.append({
            "type": "function",
            "function": {
                "name": "query_inventory",
                "description": (
                    "只读查询商品实时可用库存（复用自然语言拆词、别名映射、克重/规格换算、颜色归并及相近商品降级匹配）。"
                    "凡涉及库存数量、仓库分布、是否有货或够不够发，必须先调用本工具查询真实库存。"
                    "多轮追问时请结合上下文把品名、规格、颜色、仓库补全后再传入。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {
                            "type": "string",
                            "description": "完整商品查询词，包含品名/系列、规格、颜色、仓库或 SKU（如「喜悦半斤」「华礼半斤 黄色」「百鑫仓 岩味 250g」「SJ1097」）。",
                        },
                        "warehouse": {
                            "type": "string",
                            "description": "可选仓库名称过滤，如「主仓」「自己店里」「百鑫仓库」；查全部仓库时留空。",
                        },
                        "color": {
                            "type": "string",
                            "description": "可选颜色过滤，如「红色」「黄色」「绿色」「黑色」；查全部颜色时留空。",
                        },
                    },
                    "required": ["query"],
                },
            },
        })
    if "query_workflow_orders" in allowed:
        schemas.append({
            "type": "function",
            "function": {
                "name": "query_workflow_orders",
                "description": (
                    "只读查询生产工单/工作流订单摘要（含 UV 工单、丝印/烫金等设计稿工单编号、商品、颜色、数量、制作/发货状态与日期，已脱敏不含价格与客户隐私）。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "keyword": {
                            "type": "string",
                            "description": "可选关键词，如工单号、商品名、工艺（如「UV」「丝印」「烫金」）或备注词；留空查最近工单。",
                        },
                        "today_only": {
                            "type": "boolean",
                            "description": "是否只查今天创建的工单，默认 false。",
                        },
                        "limit": {
                            "type": "integer",
                            "description": "返回条数上限（1-20），默认 10。",
                        },
                    },
                },
            },
        })
    if "query_sales_orders" in allowed:
        schemas.append({
            "type": "function",
            "function": {
                "name": "query_sales_orders",
                "description": (
                    "只读查询脱敏后的销售单摘要（仅含单号、状态、总数量、日期，物理不含金额/单价/成本/利润/客户隐私）。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "keyword": {
                            "type": "string",
                            "description": "可选销售单号或编号关键词；留空查最近销售单摘要。",
                        },
                        "limit": {
                            "type": "integer",
                            "description": "返回条数上限（1-20），默认 10。",
                        },
                    },
                },
            },
        })
    if "search_knowledge" in allowed:
        schemas.append({
            "type": "function",
            "function": {
                "name": "search_knowledge",
                "description": (
                    "检索已公开的客户商品与包装工艺知识库资料。"
                    if customer
                    else "检索已公开的群共享业务知识库（如烫金、印刷、包装材质、礼盒工艺等）。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {
                            "type": "string",
                            "description": "知识库检索关键词或问题。",
                        },
                    },
                    "required": ["query"],
                },
            },
        })
    if "read_wiki_index" in allowed:
        schemas.append({
            "type": "function",
            "function": {
                "name": "read_wiki_index",
                "description": (
                    "读取私有 Markdown 知识库总目录 index.md，获取文档清单与何时读取指引。"
                    "遇到静态业务规则、加工厂实操、客服 SOP、路线图或定价例外条款等问题时，"
                    "先调用本工具查看总目录定位目标文档，再调用 read_wiki_doc 整篇读取。"
                    "注意：动态业务数据（客户、SKU、实时库存、开单/销售单、加工单/UV工单、应收账款等）"
                    "一律使用 ERP 查询工具实时查询，不要查 Wiki。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {},
                },
            },
        })
    if "read_wiki_doc" in allowed:
        schemas.append({
            "type": "function",
            "function": {
                "name": "read_wiki_doc",
                "description": (
                    "按相对路径整篇直读私有 Markdown 知识库中的指定 .md 文档全文（不切片，保留末尾例外条款）。"
                    "请先调用 read_wiki_index 读取 index.md 确认准确相对路径，再调用本工具整篇读取。"
                    "仅允许读取知识库目录内的 .md 文件；动态业务数据一律走 ERP 查询工具。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": {
                            "type": "string",
                            "description": "相对于知识库根目录的 .md 文件路径，例如「rules/pricing.md」或「sop/factory.md」。",
                        },
                    },
                    "required": ["path"],
                },
            },
        })
    if "query_business_records" in allowed:
        from src.core.mcp_readonly import KINDS
        schemas.append({
            "type": "function",
            "function": {
                "name": "query_business_records",
                "description": (
                    "查询最近十条记录。purchase 进货明细，gift_purchase 礼盒入库，unprinted 未打单，"
                    "shipping 发货交付状态，pending_shipping 待发货，tea 包茶，bag 泡袋丝印，"
                    "customer 客户基本信息和历史销货摘要，design 设计单版本与分享次数。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "kind": {"type": "string", "enum": KINDS},
                        "keyword": {"type": "string", "description": "单号、客户或进货商品关键词。客户和设计查询必填。"},
                    },
                    "required": ["kind"],
                    "additionalProperties": False,
                },
            },
        })
    return schemas


def dispatch_tool(policy: str | None, tool_name: str, **kwargs: Any) -> str:
    """Layer-2 physical whitelist enforcement inside ToolCaller execution."""
    from src.core import wecom_readonly as readonly

    canonical = normalize_policy(policy)
    allowed = POLICIES.get(canonical or "", frozenset())
    if not canonical or tool_name not in allowed:
        logger.warning("channel_policy blocked unlisted tool")
        return DENIED

    allowed_arg_names = _TOOL_ALLOWED_ARGS.get(tool_name, frozenset())
    unexpected = set(kwargs.keys()) - allowed_arg_names
    if unexpected:
        logger.warning(
            f"channel_policy rejected unexpected args tool={tool_name!r} policy={canonical!r}"
        )
        return DENIED

    from src.core import mcp_readonly

    if tool_name == "query_business_records":
        result = mcp_readonly.records(readonly.get_native_db_client(), kwargs.get("kind"), kwargs.get("keyword", ""))
    elif tool_name == "query_product_price":
        if not isinstance(kwargs.get("query"), str):
            return DENIED
        result = readonly.query_product_price(kwargs["query"])
    elif tool_name == "query_inventory":
        query = str(kwargs.get("query") or "")
        options = {"warehouse": str(kwargs.get("warehouse") or ""), "color": str(kwargs.get("color") or "")}
        corrected = query
        if canonical == MCP:
            try:
                corrected = mcp_readonly.inventory_query(readonly.get_native_db_client(), query)
            except Exception:
                logger.warning("MCP inventory phonetic lookup unavailable")
        result = readonly.query_inventory(query=corrected, **options)
        if corrected != query and result.startswith("未找到"):
            result = readonly.query_inventory(query=query, **options)
    elif tool_name == "query_workflow_orders":
        result = readonly.query_workflow_orders(
            keyword=str(kwargs.get("keyword") or ""),
            today_only=bool(kwargs.get("today_only", False)),
            include_remark=canonical != MCP,
            limit=int(kwargs.get("limit") or 10),
        )
    elif tool_name == "query_sales_orders":
        result = readonly.query_sales_orders(
            keyword=str(kwargs.get("keyword") or ""),
            limit=int(kwargs.get("limit") or 10),
        )
    elif tool_name == "search_knowledge":
        result = readonly.search_knowledge(
            query=str(kwargs.get("query") or ""),
            customer=is_customer_policy(canonical),
        )
    elif tool_name == "read_wiki_index":
        result = readonly.read_wiki_index()
    elif tool_name == "read_wiki_doc":
        result = readonly.read_wiki_doc(path=str(kwargs.get("path") or ""))
    else:
        logger.warning(f"channel_policy unknown allowed tool={tool_name!r}")
        return DENIED

    text = str(result or "").strip()
    sensitive = mcp_readonly.sensitive if canonical == MCP else contains_sensitive_leak
    if sensitive(text):
        logger.warning(f"channel_policy scrubbed sensitive output tool={tool_name!r} policy={canonical!r}")
        return DENIED
    return text or "没有找到匹配记录。"


# Legacy alias retained for existing imports.
dispatch = dispatch_tool


# ---------------------------------------------------------------------------
# Unified Website Admin Brain (`web_admin`) — Separate from restricted POLICIES
# ---------------------------------------------------------------------------

_CONFIRM_NEGATION_OR_EDIT_RE = re.compile(
    r"(取消|不要|别|算了|不确认|不用|改|换成|调整|查|看看|看下|问|先|等等|再看|吗|\?|？)",
    re.IGNORECASE,
)
_CONFIRM_EXPLICIT_RE = re.compile(
    r"^(?:请)?(?:帮我)?(?:现在)?(?:直接)?(?:确认|确定|好的|好|可以|行|同意|没问题|执行|提交|落库|创建|开单|确认创建|确认执行|确认落库|确认开单|确认提交|确认下单|确认删除|是|对|yes|ok|confirm)(?:吧|呀|了|！|!|。|\.)*$",
    re.IGNORECASE,
)
_WEB_ADMIN_SECRET_ENV_VARS = (
    "WECOM_BOT_SECRET",
    "POLARIS_MCP_TOKEN",
    "SJAGENT_AGENT_READ_TOKEN",
    "AGENT_READ_TOKEN",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "DEEPSEEK_API_KEY",
    "DASHSCOPE_API_KEY",
    "ADMIN_PASSWORD",
    "DB_PASSWORD",
    "SJAGENT_CORE_DB_PASSWORD",
    "SJAGENT_SECRET_KEY",
)
_WEB_ADMIN_INLINE_SECRET_RE = re.compile(
    r"(\b(?:bearer)\s+)[A-Za-z0-9._~+/=-]{8,}"
    r"|(\b(?:api[_-]?key|secret|password|passwd|access[_-]?token|bot[_-]?secret)\s*[:=]\s*[\"']?)[^\s\"',;}&]+"
    r"|\b(?:sk|gho|ghp|ghu|ghs)_[A-Za-z0-9_-]{8,}\b",
    re.IGNORECASE,
)
_WEB_ADMIN_ALLOWED_WRITE_SKILLS = frozenset({
    "order",
    "workflow",
    "purchase",
    "transfer",
    "stocktaking",
    "sales_manage",
    "customer_manage",
    "print",
    "series_manage",
})
_WEB_ADMIN_TOOL_ALLOWED_ARGS: dict[str, frozenset[str]] = {
    **_TOOL_ALLOWED_ARGS,
    "get_design_order_draft": frozenset(),
    "update_design_order_draft": frozenset({
        "item_index", "customer", "goods_name", "color", "quantity", "unit", "remark",
    }),
    "confirm_design_order_draft": frozenset(),
    "cancel_design_order_draft": frozenset(),
    "prepare_erp_write_action": frozenset({"action_type", "request_text"}),
    "execute_pending_write_action": frozenset({"decision"}),
}


def is_web_admin_policy(policy: str | None) -> bool:
    return isinstance(policy, str) and policy.strip() == WEB_ADMIN


def is_explicit_confirmation(text: str) -> bool:
    """Return True ONLY when user explicitly confirms without edits/questions/negations."""
    clean = re.sub(r"[\s,，。！!、]+", "", str(text or "").strip())
    if not clean or len(clean) > 24:
        return False
    if _CONFIRM_NEGATION_OR_EDIT_RE.search(clean):
        return False
    return bool(_CONFIRM_EXPLICIT_RE.match(clean))


def sanitize_web_admin_text(text: str) -> str:
    """Scrub credentials/secrets while keeping legitimate admin business data intact."""
    import os
    from src.utils import redact_credentials

    raw = str(text or "")
    if not raw:
        return ""
    cleaned = redact_credentials(raw)
    for var in _WEB_ADMIN_SECRET_ENV_VARS:
        secret = os.getenv(var, "").strip()
        if len(secret) >= 6 and secret in cleaned:
            cleaned = cleaned.replace(secret, "[redacted]")

    def _mask(match: re.Match[str]) -> str:
        if match.group(1):
            return f"{match.group(1)}[redacted]"
        if match.group(2):
            return f"{match.group(2)}[redacted]"
        return "[redacted]"

    return _WEB_ADMIN_INLINE_SECRET_RE.sub(_mask, cleaned)


def get_web_admin_tool_schemas() -> list[dict[str, Any]]:
    """Layer-1 tool schemas for the unified Website Admin Agent."""
    schemas = list(get_policy_tool_schemas(MCP))
    schemas.extend([
        {
            "type": "function",
            "function": {
                "name": "get_design_order_draft",
                "description": "查看当前会话中待确认的设计稿工作流草稿明细（客户、商品、颜色、数量、备注与库存参考）。只读，不会写入数据库。",
                "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
            },
        },
        {
            "type": "function",
            "function": {
                "name": "update_design_order_draft",
                "description": (
                    "修改当前会话待确认设计稿草稿中的客户、商品、颜色、数量、单位或备注，并刷新库存参考。"
                    "仅更新草稿，绝对不会写入数据库。可在同一轮同时调用 query_inventory 顺便查库存。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "item_index": {
                            "type": "integer",
                            "description": "要修改的设计稿项索引（从 0 开始，默认 0）。",
                        },
                        "customer": {"type": "string", "description": "修改后的客户名称。"},
                        "goods_name": {"type": "string", "description": "修改后的商品名称。"},
                        "color": {"type": "string", "description": "修改后的颜色/规格。"},
                        "quantity": {"type": "integer", "description": "修改后的数量（正整数）。"},
                        "unit": {"type": "string", "description": "修改后的单位（套/件/个/只/盒/张/捆）。"},
                        "remark": {"type": "string", "description": "修改后的工艺或备注。"},
                    },
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "confirm_design_order_draft",
                "description": (
                    "正式提交当前会话已核对的设计稿草稿并创建工作流订单落库。"
                    "严禁在用户未明确回复「确认」前调用！必须在用户新一轮明确确认后才能调用。"
                ),
                "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
            },
        },
        {
            "type": "function",
            "function": {
                "name": "cancel_design_order_draft",
                "description": "取消并清空当前待确认的设计稿草稿，不写入任何数据库记录。",
                "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
            },
        },
        {
            "type": "function",
            "function": {
                "name": "prepare_erp_write_action",
                "description": (
                    "准备受控 ERP 写操作（开销售单 order、创建/删除工作流工单 workflow、进货 purchase、"
                    "调货 transfer、盘点 stocktaking、删单/改单 sales_manage、新建客户 customer_manage、"
                    "打印销售单 print、1件起订规则 series_manage）。"
                    "仅生成待确认草稿/确认单，不会未经用户确认直接写入数据库。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "action_type": {
                            "type": "string",
                            "enum": sorted(_WEB_ADMIN_ALLOWED_WRITE_SKILLS),
                            "description": "受控写操作类型。",
                        },
                        "request_text": {
                            "type": "string",
                            "description": "完整保留用户的业务指令与参数（客户、商品、颜色、数量、单号、仓库等）。",
                        },
                    },
                    "required": ["action_type", "request_text"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "execute_pending_write_action",
                "description": (
                    "执行或取消当前会话中已暂存的受控写操作待确认单。"
                    "仅当用户在本轮明确回复「确认」时才能传 decision='confirm'；用户说取消时传 decision='cancel'。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "decision": {
                            "type": "string",
                            "enum": ["confirm", "cancel"],
                            "description": "confirm 执行已确认的待办，cancel 取消待办。",
                        },
                    },
                    "required": ["decision"],
                    "additionalProperties": False,
                },
            },
        },
    ])
    return schemas


def _prepare_legacy_write_skill(session_id: str, action_type: str, request_text: str) -> str:
    """Smoothly bridge legacy ERP write skills in prepare/confirm-only mode."""
    from src.core.session import SessionManager
    from src.core.skill_engine import SkillEngine

    clean_type = str(action_type or "").strip()
    if clean_type not in _WEB_ADMIN_ALLOWED_WRITE_SKILLS:
        return f"不支持的写操作类型：{clean_type}"

    engine = SkillEngine()
    workflow = engine.workflows.get(clean_type)
    if workflow is None:
        return f"业务模块 {clean_type} 暂不可用。"

    session = SessionManager(session_id)
    if clean_type == "workflow":
        if engine._is_workflow_delete_request(request_text):
            extracted = engine._extract_workflow_delete_params(request_text)
        else:
            extracted = engine._extract_workflow_order_params(request_text)
    else:
        fast = engine._fast_extract(request_text) or {}
        extracted = fast if fast.get("intent") == clean_type else {}
    params = {
        k: v for k, v in (extracted or {}).items()
        if k != "intent" and v is not None and not str(k).startswith("_")
    }
    check = engine._validate_params(clean_type, params, request_text)
    if check:
        session.save_pending(clean_type, check.get("state", {}))
        return str(check.get("question") or "请补充必要参数后再确认执行。")

    result = workflow.execute(request_text, params=params)
    if isinstance(result, dict) and result.get("status") == "ask":
        session.save_pending(result.get("intent") or clean_type, result.get("state") or {})
        return str(result.get("question") or "请核对以上内容，确认后回复「确认」执行。")
    reply = str((result or {}).get("reply") or "操作已准备完成。")
    return reply


def _execute_legacy_pending_write(session_id: str, decision: str) -> str:
    """Confirm or cancel a staged pending write workflow."""
    from src.core.session import SessionManager
    from src.core.skill_engine import SkillEngine
    from src.services import design_order_draft

    session = SessionManager(session_id)
    if not session.has_pending():
        return "当前会话没有待确认的操作。"

    intent = session.get_pending_intent() or ""
    state = session.get_state() or {}
    pending_action = str(state.get("pending_action") or "")

    if decision == "cancel":
        if pending_action == "confirm_image_workflow_orders":
            return design_order_draft.cancel_design_order_draft(session_id)["reply"]
        session.clear_pending()
        return "已取消当前操作，未写入任何数据。"

    if pending_action == "confirm_image_workflow_orders":
        return design_order_draft.confirm_design_order_draft(session_id)["reply"]

    engine = SkillEngine()
    workflow = engine.workflows.get(intent)
    if workflow is None:
        session.clear_pending()
        return "待确认操作已过期，请重新发起。"

    result = workflow.resume("确认", state)
    if isinstance(result, dict) and result.get("status") == "ask":
        session.save_pending(result.get("intent") or intent, result.get("state") or {})
        return str(result.get("question") or "请继续确认。")
    session.clear_pending()
    return str((result or {}).get("reply") or "操作已完成。")


def dispatch_web_admin_tool(
    tool_name: str,
    *,
    session_id: str,
    user_input: str,
    had_pending_before_turn: bool,
    **kwargs: Any,
) -> tuple[str, bool]:
    """Layer-2 execution gate for unified `web_admin` Agent. Returns (output, blocked)."""
    from src.core import mcp_readonly, wecom_readonly as readonly
    from src.services import design_order_draft

    if tool_name not in WEB_ADMIN_TOOLS:
        logger.warning(f"web_admin blocked unlisted tool={tool_name!r}")
        return (
            f"[POLICY_DENIED] 工具 '{tool_name}' 禁止在网站对话中直接调用，所有写操作必须走待确认草稿流程。",
            True,
        )

    allowed_args = _WEB_ADMIN_TOOL_ALLOWED_ARGS.get(tool_name, frozenset())
    unexpected = set(kwargs.keys()) - allowed_args
    if unexpected:
        logger.warning(f"web_admin rejected unexpected args tool={tool_name!r} keys={sorted(unexpected)}")
        return (f"[POLICY_DENIED] 工具 '{tool_name}' 收到非法参数。", True)

    if tool_name == "query_business_records":
        raw = mcp_readonly.records(readonly.get_native_db_client(), kwargs.get("kind"), kwargs.get("keyword", ""))
    elif tool_name == "query_product_price":
        if not isinstance(kwargs.get("query"), str):
            return ("[POLICY_DENIED] query 参数必须为字符串。", True)
        raw = readonly.query_product_price(kwargs["query"])
    elif tool_name == "query_inventory":
        raw = readonly.query_inventory(
            query=str(kwargs.get("query") or ""),
            warehouse=str(kwargs.get("warehouse") or ""),
            color=str(kwargs.get("color") or ""),
        )
    elif tool_name == "query_workflow_orders":
        raw = readonly.query_workflow_orders(
            keyword=str(kwargs.get("keyword") or ""),
            today_only=bool(kwargs.get("today_only", False)),
            include_remark=True,
            limit=int(kwargs.get("limit") or 10),
        )
    elif tool_name == "query_sales_orders":
        raw = readonly.query_sales_orders(
            keyword=str(kwargs.get("keyword") or ""),
            limit=int(kwargs.get("limit") or 10),
        )
    elif tool_name == "search_knowledge":
        raw = readonly.search_knowledge(query=str(kwargs.get("query") or ""), customer=False)
    elif tool_name == "read_wiki_index":
        raw = readonly.read_wiki_index()
    elif tool_name == "read_wiki_doc":
        raw = readonly.read_wiki_doc(path=str(kwargs.get("path") or ""))
    elif tool_name == "get_design_order_draft":
        raw = design_order_draft.get_design_order_draft(session_id)["summary_text"]
    elif tool_name == "update_design_order_draft":
        res = design_order_draft.update_design_order_draft(
            session_id,
            item_index=int(kwargs.get("item_index") or 0),
            customer=kwargs.get("customer"),
            goods_name=kwargs.get("goods_name"),
            color=kwargs.get("color"),
            quantity=kwargs.get("quantity"),
            unit=kwargs.get("unit"),
            remark=kwargs.get("remark"),
        )
        raw = res.get("summary_text") if res.get("ok") else res.get("message", "更新草稿失败。")
    elif tool_name == "confirm_design_order_draft":
        if not had_pending_before_turn or not is_explicit_confirmation(user_input):
            logger.warning(f"web_admin blocked unconfirmed design draft commit session={session_id}")
            return (
                "[CONFIRMATION_REQUIRED] 严禁在用户明确确认前创建工作流订单落库！"
                "请先向用户展示待确认核对草稿，等待用户在新一轮明确回复「确认」后再调用本工具。",
                True,
            )
        res = design_order_draft.confirm_design_order_draft(session_id)
        raw = res.get("reply") or "设计稿确认处理完成。"
    elif tool_name == "cancel_design_order_draft":
        raw = design_order_draft.cancel_design_order_draft(session_id)["reply"]
    elif tool_name == "prepare_erp_write_action":
        raw = _prepare_legacy_write_skill(
            session_id,
            str(kwargs.get("action_type") or ""),
            str(kwargs.get("request_text") or user_input),
        )
    elif tool_name == "execute_pending_write_action":
        decision = str(kwargs.get("decision") or "").strip().lower()
        if decision not in {"confirm", "cancel"}:
            return ("[POLICY_DENIED] decision 必须为 confirm 或 cancel。", True)
        if decision == "confirm" and (not had_pending_before_turn or not is_explicit_confirmation(user_input)):
            logger.warning(f"web_admin blocked unconfirmed write execution session={session_id}")
            return (
                "[CONFIRMATION_REQUIRED] 受控写操作必须经用户在新一轮明确回复「确认」后才能执行，本次未写入数据库。"
                "请先向用户展示待确认单内容并等待明确确认。",
                True,
            )
        raw = _execute_legacy_pending_write(session_id, decision)
    else:
        return (DENIED, True)

    text = sanitize_web_admin_text(str(raw or "")).strip()
    return (text or "没有找到匹配记录。", False)
