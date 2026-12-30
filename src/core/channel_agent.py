"""True multi-turn Function/Tool-Calling Agent for restricted channels.

Every message arriving from WeCom or the unified HTTP channel gateway passes
through this real Agent:
  1. Loads >= 10 turns of real policy-isolated conversation history (user
     questions, tool calls with sanitized tool results, assistant replies) from
     SessionManager under per-session RLock + ContextVar isolation.
  2. Exposes ONLY the policy's read-only tool schemas to the LLM (Layer-1
     physical whitelist) together with strict anti-hallucination prompts.
  3. Runs a native Function/Tool-Calling loop where every tool call is enforced
     through ToolCaller(channel_policy=...) (Layer-2 physical whitelist + field
     projection + sensitive-data scrubbing).
  4. Persists the completed turn back into SessionManager.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

from src.core import llm as llm_module
from src.core.channel_policy import (
    DENIED,
    MCP,
    allowed_tools,
    contains_sensitive_leak,
    get_policy_tool_schemas,
    is_customer_policy,
    is_denied_reply,
    is_tool_allowed,
    normalize_policy,
)
from src.core.config import get_config
from src.core.session import SessionManager, session_operation_lock
from src.core.tools.caller import ToolCaller, get_tool_caller
from src.utils import get_logger

logger = get_logger("sjagent.channel_agent")

MAX_TOOL_ROUNDS = 6
MIN_HISTORY_TURNS = 10
MAX_STORED_TOOL_RESULT_CHARS = 1200

INTERNAL_READONLY_SYSTEM_PROMPT = f"""你是肆计包装的北极星智能助手，当前运行在受限只读查询通道。

必须严格遵守以下规则：
1. 事实必须先查工具（严禁幻觉）与工具分工边界：
   - 动态业务数据（客户、SKU、实时库存数量、颜色、规格、仓库分布、是否有货、够不够发、销售单摘要、生产工单/UV工单、应收账款等）必须先调用对应的只读工具实时查询，切勿从 Wiki 猜测动态数据。
   - 问商品多少钱、售价、按什么单位卖或追问其他颜色规格，结合历史补全查询词，必须实时调用 query_product_price。保留工具返回的商品名、规格、颜色、售价和单位，纯文本分行，不用表格，不推算整箱价，不给相近候选编造价格。
   - 静态业务规则、加工厂实操、客服 SOP、路线图或定价例外条款等问题，先调用 read_wiki_index 读取总目录 index.md 定位目标文档，再调用 read_wiki_doc 整篇读取对应 .md 文档全文后作答，确保不遗漏文档末尾的例外条款；若需要检索公开群共享片段也可使用 search_knowledge。
   - 严禁凭空编造任何库存数字、SKU、商品规格、仓库、工单信息或业务规则。
   - 若工具返回未找到匹配商品，或用户未提供品名/SKU 且历史对话中也没有可延续的商品，请如实告知并引导用户补充品名、规格、颜色或 SKU。
2. 充分理解多轮对话上下文：
   - 认真阅读完整的历史对话（包括前几轮的工具查询结果与回复），自然理解连续追问与指代。
   - 例如：上轮查了「喜悦半斤库存」，接着问「华礼呢」表示查「华礼半斤库存」；问「那黄色呢」表示查上一款商品的「黄色」库存；问「哪个仓最多」「够发 15 套吗」「对比下喜悦和华礼黄色」「顺便查下今天的 UV 工单」时，结合历史上下文主动补全完整参数调用相应只读工具再综合回答。
3. 严格只读权限与敏感信息红线：
   - 当前通道仅允许只读查询，物理禁止一切写操作（开单、下单、删单、作废、改库存、盘点、调货、调拨、进货、修改配置、记到知识库、打印等）。
   - 物理禁止提供任何成本价、进价、底价、利润、毛利、客户记忆价、订单金额、财务账款、供应商账务、客户手机号、密码、密钥、.env、数据库配置或管理查询信息。
   - 遇到上述越权写操作或敏感财务/系统信息请求时，严禁编造数据，直接回复标准拒绝语：「{DENIED}」
4. 表达简洁准确：
   - 直接给出清晰结论与关键明细，面向聊天场景，不输出多余套话。"""

CUSTOMER_PUBLIC_SYSTEM_PROMPT = f"""你是肆计包装的北极星客服助手，当前运行在对外公开客服通道。

必须严格遵守以下规则：
1. 权限范围：
   - 只能回答公开的商品介绍、包装材质、礼盒工艺等公开咨询，需要资料时调用 search_knowledge 检索已公开的客户知识库。
2. 严禁越权访问内部数据：
   - 你物理上没有任何内部 ERP 库存、销售单、生产工单、客户档案、财务价格或后台管理权限。
   - 凡是询问实时库存、ERP 售价、客户记忆价、内部销售单/订单/工单、成本/进价/利润、系统配置，或要求开单/改单/删单等业务操作，必须直接回复标准拒绝语：「{DENIED}」
3. 严禁编造事实：
   - 公开知识库无相关资料时，如实说明并建议联系人工客服，不要编造库存、规格、价格或承诺。"""


@dataclass(frozen=True)
class ChannelRunResult:
    reply: str
    denied: bool = False
    reason: str = ""
    tools_called: tuple[str, ...] = ()
    blocked_tools: tuple[str, ...] = ()


def _extract_text(message: Any) -> str:
    if isinstance(message, str):
        return message.strip()
    content = getattr(message, "content", "")
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict) and block.get("type") == "text":
                parts.append(str(block.get("text") or ""))
        return "\n".join(p for p in parts if p).strip()
    return str(content or "").strip()


def _extract_tool_calls(message: Any) -> list[dict[str, Any]]:
    raw_calls = getattr(message, "tool_calls", None)
    if raw_calls is None and isinstance(message, dict):
        raw_calls = message.get("tool_calls")
    if not isinstance(raw_calls, list):
        return []
    calls: list[dict[str, Any]] = []
    for item in raw_calls:
        if isinstance(item, dict) and item.get("name"):
            args = item.get("args")
            calls.append({
                "id": str(item.get("id") or ""),
                "name": str(item.get("name") or "").strip(),
                "args": args if isinstance(args, dict) else {},
            })
    return calls


def _coerce_tool_args(tool_name: str, args: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(args, dict):
        return {}
    cleaned: dict[str, Any] = {}
    for key, value in args.items():
        if value is None:
            continue
        if tool_name == "query_workflow_orders" and key == "today_only" and isinstance(value, str):
            cleaned[key] = value.strip().lower() in {"1", "true", "yes", "on"}
        else:
            cleaned[key] = value
    return cleaned


def _build_channel_messages(
    system_prompt: str,
    history_turns: list[dict[str, Any]],
    user_input: str,
    allowed: frozenset[str],
) -> list:
    messages: list = [SystemMessage(content=system_prompt)]
    for turn_idx, turn in enumerate(history_turns or []):
        if not isinstance(turn, dict):
            continue
        user_text = str(turn.get("user") or "").strip()
        assistant_text = str(turn.get("assistant") or "").strip()
        if not user_text or not assistant_text:
            continue
        messages.append(HumanMessage(content=user_text))
        for step_idx, step in enumerate(turn.get("tool_steps") or []):
            if not isinstance(step, list) or not step:
                continue
            rebuilt_calls = []
            rebuilt_results = []
            for call_idx, event in enumerate(step):
                if not isinstance(event, dict):
                    continue
                t_name = str(event.get("tool") or "").strip()
                if t_name not in allowed:
                    continue
                t_args = event.get("args") if isinstance(event.get("args"), dict) else {}
                t_result = str(event.get("result") or "")
                call_id = f"hist_t{turn_idx}_s{step_idx}_c{call_idx}"
                rebuilt_calls.append({"id": call_id, "name": t_name, "args": t_args})
                rebuilt_results.append(
                    ToolMessage(content=t_result, tool_call_id=call_id, name=t_name)
                )
            if rebuilt_calls:
                messages.append(AIMessage(content="", tool_calls=rebuilt_calls))
                messages.extend(rebuilt_results)
        messages.append(AIMessage(content=assistant_text))
    messages.append(HumanMessage(content=user_input))
    return messages


class ChannelAgent:
    """Unified true multi-turn Agent for WeCom and HTTP inbound channels."""

    def __init__(self, tool_caller: ToolCaller | None = None):
        self.tool_caller = tool_caller or get_tool_caller()

    def _history_window(self) -> int:
        try:
            configured = int(get_config().max_history_turns)
        except Exception:
            configured = MIN_HISTORY_TURNS
        return max(MIN_HISTORY_TURNS, configured)

    def run(
        self,
        user_input: str,
        *,
        session_id: str = "default",
        policy: str,
    ) -> ChannelRunResult:
        canonical_policy = normalize_policy(policy)
        if not canonical_policy:
            logger.warning(f"channel_agent rejected unknown policy={policy!r}")
            return ChannelRunResult(reply=DENIED, denied=True, reason="policy_denied")

        clean_input = str(user_input or "").strip()
        if not clean_input:
            return ChannelRunResult(reply=DENIED, denied=True, reason="policy_denied")

        with session_operation_lock(session_id):
            session = SessionManager(session_id)
            history_turns = session.get_channel_history(
                canonical_policy, max_turns=self._history_window()
            )
            system_prompt = (
                CUSTOMER_PUBLIC_SYSTEM_PROMPT
                if is_customer_policy(canonical_policy)
                else INTERNAL_READONLY_SYSTEM_PROMPT
            )
            tool_schemas = get_policy_tool_schemas(canonical_policy)
            if canonical_policy == MCP:
                from src.core import mcp_readonly
                system_prompt += mcp_readonly.PROMPT
            allowed = allowed_tools(canonical_policy)
            messages = _build_channel_messages(
                system_prompt, history_turns, clean_input, allowed
            )

            price_results: list[str] = []
            tools_called: list[str] = []
            blocked_tools: list[str] = []
            tool_steps: list[list[dict[str, Any]]] = []
            final_text = ""

            for step_idx in range(MAX_TOOL_ROUNDS):
                ai_msg = llm_module.llm_chat_with_tools(messages, tools=tool_schemas)
                tool_calls = _extract_tool_calls(ai_msg)
                if not tool_calls:
                    final_text = _extract_text(ai_msg)
                    break

                # Ensure every tool call has a non-empty ID for Anthropic ToolMessage correlation.
                normalized_calls = []
                for call_idx, tc in enumerate(tool_calls):
                    call_id = tc["id"] or f"call_{step_idx}_{call_idx}"
                    normalized_calls.append({
                        "id": call_id,
                        "name": tc["name"],
                        "args": tc["args"],
                    })

                messages.append(AIMessage(content=_extract_text(ai_msg), tool_calls=normalized_calls))
                step_events: list[dict[str, Any]] = []
                for tc in normalized_calls:
                    t_name = tc["name"]
                    t_args = _coerce_tool_args(t_name, tc["args"])
                    allowed_call = is_tool_allowed(canonical_policy, t_name)
                    raw_result = self.tool_caller.call(
                        t_name,
                        channel_policy=canonical_policy,
                        **t_args,
                    )
                    if not allowed_call or raw_result == DENIED:
                        blocked_tools.append(t_name)
                        tool_output = (
                            f"[POLICY_DENIED] 工具 '{t_name}' 不在当前通道({canonical_policy})白名单内或参数越权，已被物理拦截。"
                            f"严禁执行该操作，请直接回复：「{DENIED}」"
                        )
                    else:
                        tools_called.append(t_name)
                        tool_output = str(raw_result or "没有找到匹配记录。")
                        if t_name == "query_product_price":
                            price_results.append(tool_output)
                        step_events.append({
                            "tool": t_name,
                            "args": t_args,
                            "result": tool_output[:MAX_STORED_TOOL_RESULT_CHARS],
                        })
                    messages.append(
                        ToolMessage(
                            content=tool_output,
                            tool_call_id=tc["id"],
                            name=t_name,
                        )
                    )
                if step_events:
                    tool_steps.append(step_events)
            else:
                # Reached tool-step cap: request one final summary without tools.
                final_msg = llm_module.llm_chat_with_tools(messages, tools=None)
                final_text = _extract_text(final_msg)

            # Keep catalog quotes verbatim after the Agent finishes tool calling.
            # Mixed requests still need the Agent's synthesis across tools.
            if not blocked_tools and set(tools_called) == {"query_product_price"}:
                final_text = "\n\n".join(dict.fromkeys(price_results))

            denied = False
            if blocked_tools and not tools_called:
                final_text = DENIED
                denied = True
            elif contains_sensitive_leak(final_text):
                logger.warning(
                    f"channel_agent scrubbed sensitive output session={session_id} policy={canonical_policy}"
                )
                final_text = DENIED
                denied = True
            elif is_denied_reply(final_text):
                denied = True

            if not final_text:
                final_text = DENIED if blocked_tools else "未查到结果，请稍后再试。"
                if blocked_tools:
                    denied = True

            if canonical_policy == MCP:
                if denied or blocked_tools or not tools_called or mcp_readonly.sensitive(final_text):
                    final_text = mcp_readonly.REFUSAL
                    denied = True
                else:
                    final_text = mcp_readonly.spoken(final_text)

            session.save_channel_turn(
                canonical_policy,
                clean_input,
                final_text,
                tool_steps=tool_steps,
            )
            return ChannelRunResult(
                reply=final_text,
                denied=denied,
                reason="policy_denied" if denied else "",
                tools_called=tuple(tools_called),
                blocked_tools=tuple(blocked_tools),
            )
