"""True multi-turn Function/Tool-Calling Agent for restricted channels.

Every message arriving from WeCom or the unified HTTP channel gateway passes
through this real Agent:
  1. Loads the configured window (default 20 turns) of real policy-isolated conversation history (user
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
from src.core import wecom_voice
from src.core.tools import wecom_tools
from src.core.channel_policy import (
    DENIED,
    MCP,
    WEB_ADMIN,
    WEB_ADMIN_CONTROLLED_TOOLS,
    WEB_ADMIN_READONLY_TOOLS,
    WEB_ADMIN_TOOLS,
    allowed_tools,
    contains_sensitive_leak,
    dispatch_web_admin_tool,
    get_policy_tool_schemas,
    get_web_admin_tool_schemas,
    is_customer_policy,
    is_denied_reply,
    is_tool_allowed,
    is_web_admin_policy,
    normalize_policy,
    sanitize_web_admin_text,
    strip_tool_xml,
)
from src.core.session import (
    EXPIRED_PENDING_REPLY,
    SessionManager,
    session_operation_lock,
)
from src.core.tools.caller import ToolCaller, get_tool_caller
from src.utils import get_logger

logger = get_logger("sjagent.channel_agent")

MAX_TOOL_ROUNDS = 6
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

WEB_ADMIN_SYSTEM_PROMPT = """你是肆计包装的北极星智能体主脑，当前运行在已认证的网站管理后台工作台对话框（web_admin）。

必须严格遵守以下规则：
1. 事实必须先查工具（严禁幻觉），天然支持一句话多工具组合查询：
   - 凡涉及实时库存、仓库分布、是否有货，必须调用 query_inventory。
   - 凡涉及商品标准售价、计价单位，必须调用 query_product_price。
   - 凡涉及生产/UV/丝印工单、销售单摘要、进货/未打单/发货/包茶/泡袋/客户/设计记录，分别调用 query_workflow_orders、query_sales_orders、query_business_records。
   - 凡涉及静态业务规则、加工厂实操、客服 SOP、定价例外条款等，先调用 read_wiki_index 读取 index.md 定位文档，再调用 read_wiki_doc 整篇读取目标 .md 文档全文后作答，避免遗漏末尾例外条款；也可按需调用 search_knowledge。
   - 用户一句话同时问多个问题（如「查库存 + 查售价 + 查今日工单 + 查业务规则」）时，请主动在同轮或连续工具轮次中调用所需的全部只读工具，最后综合整理成清晰完整的回复。
2. 受控写操作二次确认红线：
   - 开销售单、创建/删除工作流订单、进货、调货、盘点、删单/改单、新建客户、打印等写操作，必须先调用 prepare_erp_write_action 生成待确认单。
   - 用户的确认、取消和修改由系统接管，禁止代替用户确认或重复提交。
3. 密钥与系统安全红线：
   - 严禁泄露任何密码、API Key、Token、.env 配置、WECOM_BOT_SECRET 或数据库凭据。
4. 表达清晰高效：
   - 结合多轮上下文自然理解追问，给出准确、条理清晰、无冗余套话的业务回复。"""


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

    def run(
        self,
        user_input: str,
        *,
        session_id: str = "default",
        policy: str,
    ) -> ChannelRunResult:
        is_web_admin = is_web_admin_policy(policy)
        canonical_policy = WEB_ADMIN if is_web_admin else normalize_policy(policy)
        if not canonical_policy:
            logger.warning(f"channel_agent rejected unknown policy={policy!r}")
            return ChannelRunResult(reply=DENIED, denied=True, reason="policy_denied")

        clean_input = str(user_input or "").strip()
        if not clean_input:
            return ChannelRunResult(reply=DENIED, denied=True, reason="policy_denied")

        with session_operation_lock(session_id):
            session = SessionManager(session_id)
            if is_web_admin and session.expired_confirmation(clean_input):
                session.save_turn(clean_input, EXPIRED_PENDING_REPLY)
                session.save_channel_turn(canonical_policy, clean_input, EXPIRED_PENDING_REPLY)
                return ChannelRunResult(reply=EXPIRED_PENDING_REPLY, reason="pending_expired")
            had_pending_before_turn = session.has_pending() if is_web_admin else False
            history_turns = session.get_channel_history(canonical_policy)
            if is_web_admin:
                system_prompt = WEB_ADMIN_SYSTEM_PROMPT
                if had_pending_before_turn:
                    # Only side queries reach the model with an active web pending.
                    system_prompt += "\n本轮仅允许只读查询，保留原待办。"
                    tool_schemas = get_policy_tool_schemas(MCP)
                    allowed = WEB_ADMIN_READONLY_TOOLS
                else:
                    tool_schemas = get_web_admin_tool_schemas()
                    allowed = WEB_ADMIN_TOOLS
            else:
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
            todo_access = frozenset() if had_pending_before_turn else wecom_tools.permitted(canonical_policy, session_id)
            if todo_access:
                tool_schemas = [*tool_schemas, *wecom_tools.schemas(todo_access)]
                allowed = allowed.union(todo_access)
                create_only = todo_access == wecom_tools.CREATE_ONLY
                label = "员工私聊通道" if create_only else "管理员私聊通道"
                system_prompt = system_prompt.replace("受限只读查询通道", label).replace(
                    "当前通道仅允许只读查询，物理禁止一切写操作", "ERP仅允许只读查询，物理禁止一切ERP写操作"
                )
                system_prompt += wecom_tools.build_prompt(create_only=create_only)
            if todo_access != wecom_tools.FULL_ACCESS:
                # Do not replay privileged replies after an operator loses access.
                history_turns = [
                    turn for turn in history_turns if isinstance(turn, dict) and not any(
                        event.get("tool") in wecom_tools.TOOLS
                        for step in turn.get("tool_steps") or [] if isinstance(step, list)
                        for event in step if isinstance(event, dict)
                    )
                ]
            voice = wecom_voice.current.get()
            if voice:
                system_prompt += voice.prompt(staff=bool(todo_access))
            context = llm_module.ModelContext(
                _build_channel_messages(system_prompt, history_turns, clean_input, allowed)
            )

            price_results: list[str] = []
            tools_called: list[str] = []
            blocked_tools: list[str] = []
            tool_steps: list[list[dict[str, Any]]] = []
            last_tool_output = ""
            final_text = ""

            for step_idx in range(MAX_TOOL_ROUNDS):
                try:
                    ai_msg = context.invoke(llm_module.llm_chat_with_tools, tools=tool_schemas)
                except llm_module.ContextTooLong:
                    return ChannelRunResult(
                        reply=llm_module.CONTEXT_LIMIT_REPLY, reason="context_length_exceeded",
                        tools_called=tuple(tools_called), blocked_tools=tuple(blocked_tools),
                    )
                messages = context.messages
                tool_calls = _extract_tool_calls(ai_msg)
                if not tool_calls:
                    final_text = _extract_text(ai_msg)
                    if not blocked_tools and set(tools_called) == {"query_product_price"}:
                        final_text = "\n\n".join(dict.fromkeys(price_results))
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
                    if t_name in wecom_tools.TOOLS:
                        if t_name not in todo_access:
                            blocked_tools.append(t_name)
                            final_text = DENIED
                            break
                        outcome = wecom_tools.dispatch(canonical_policy, session_id, clean_input, t_name, t_args)
                        tool_output = outcome.text
                        stored = f"todo_id={outcome.todo_id} {tool_output}" if outcome.todo_id else tool_output
                        tools_called.append(t_name)
                        last_tool_output = tool_output
                        step_events.append({"tool": t_name, "args": t_args,
                                            "result": stored[:MAX_STORED_TOOL_RESULT_CHARS]})
                        # Never replay an uncertain write, even in sibling calls.
                        if outcome.terminal:
                            final_text = tool_output
                            break
                    elif is_web_admin:
                        if had_pending_before_turn and t_name in WEB_ADMIN_CONTROLLED_TOOLS:
                            blocked_tools.append(t_name)
                            final_text = "已有待确认操作，本轮只允许查询，原操作已保留。"
                            break
                        tool_output, is_blocked = dispatch_web_admin_tool(
                            t_name,
                            session_id=session_id,
                            user_input=clean_input,
                            had_pending_before_turn=had_pending_before_turn,
                            **t_args,
                        )
                        if is_blocked:
                            blocked_tools.append(t_name)
                        else:
                            tools_called.append(t_name)
                            last_tool_output = tool_output
                            if t_name == "query_product_price":
                                price_results.append(tool_output)
                            step_events.append({
                                "tool": t_name,
                                "args": t_args,
                                "result": tool_output[:MAX_STORED_TOOL_RESULT_CHARS],
                            })
                        if t_name in WEB_ADMIN_CONTROLLED_TOOLS:
                            # Return the card verbatim. Ignore even sibling calls in this response.
                            final_text = "请先核对待办并明确确认或取消。" if is_blocked else tool_output
                            break
                    else:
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
                            last_tool_output = tool_output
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
                if final_text:
                    break
            else:
                final_text = "本次查询步骤较多，暂时无法完成，请缩小查询范围后重试。"

            final_text = strip_tool_xml(final_text)
            denied = False
            if is_web_admin:
                final_text = sanitize_web_admin_text(final_text).strip()
                if not final_text and last_tool_output:
                    final_text = sanitize_web_admin_text(last_tool_output).strip()
                if blocked_tools and not tools_called:
                    denied = True
                    if not final_text:
                        final_text = "该写操作必须经过您的明确二次确认后才能执行，本次未写入系统。"
                elif not final_text:
                    final_text = "未查到结果，请稍后再试。"
            else:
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

            # Reload session from disk so pending write-state updates made by tools
            # during this turn are preserved when persisting conversation history.
            session = SessionManager(session_id)
            session.save_channel_turn(
                canonical_policy,
                clean_input,
                final_text,
                tool_steps=tool_steps,
                input_type=("quote.voice" if voice.quoted else "voice") if voice else "",
            )
            if is_web_admin:
                session.save_turn(clean_input, final_text, wecom_admin=bool(wecom_tools.TOOLS.keys() & set(tools_called)))
            return ChannelRunResult(
                reply=final_text,
                denied=denied,
                reason="confirmation_required" if (is_web_admin and denied) else ("policy_denied" if denied else ""),
                tools_called=tuple(tools_called),
                blocked_tools=tuple(blocked_tools),
            )
