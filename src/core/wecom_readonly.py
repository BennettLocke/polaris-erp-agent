"""Shared read-only implementations and legacy WeCom exports."""

import re

from src.core.channel_policy import DENIED, SENSITIVE, WRITE, compact, dispatch, route
from src.engine.native_db import get_native_db_client

POLICY = "wecom_readonly"


def stock(question, policy=POLICY):
    from src.skills.inventory import InventoryWorkflow

    return InventoryWorkflow.execute_readonly(question, get_native_db_client, policy=policy)


def orders(question, workflow):
    query = (
        "SELECT workflow_no number,status,quantity FROM workflow_order"
        if workflow
        else "SELECT sales_no number,status,total_quantity quantity FROM sales_order"
    )
    query += " WHERE deleted_at IS NULL"
    params = ()
    match = re.search(r"[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*", question)
    if match:
        number = match.group()
        query += " AND (workflow_no=%s" if workflow else " AND (sales_no=%s"
        query += " OR id=%s)" if number.isdecimal() else ")"
        params = (number, number) if number.isdecimal() else (number,)
    rows = get_native_db_client().query(query + " ORDER BY id DESC LIMIT 10", params)
    return "\n".join(
        f"{r['number']} · {r['status']} · 数量 {r['quantity']}" for r in rows
    )


def answer(question, knowledge, *, customer=False):
    from src.core.llm import llm_chat

    prompt = "你是北极星。只回答常规问题，不执行操作，不声称已完成操作，不提供财务或内部信息。"
    if customer:
        prompt = "你是北极星客服。只回答公开商品问题，不提供内部信息或办理业务。资料不足请建议联系人工。"
    if knowledge:
        from src.knowledge.loader import KnowledgeLoader

        # Only explicitly published group material may enter the model context.
        docs = KnowledgeLoader().load()
        snippets = []
        for key, doc in docs.items():
            if not key.replace("\\", "/").startswith("customer/" if customer else "wecom/"):
                continue
            for paragraph in doc["content"].split("\n\n"):
                if not SENSITIVE.search(compact(paragraph)):
                    snippets.append(paragraph[:600])
        terms = {question[i : i + 2] for i in range(len(question) - 1)}
        snippets.sort(key=lambda t: sum(term in t for term in terms), reverse=True)
        prompt += "\n群共享知识库（若无相关资料请注明）：\n" + "\n".join(snippets[:5])
    elif question.strip() in {"你好", "帮助", "你会什么", "help"}:
        if customer:
            return "你好，我是北极星客服。请问您想了解哪款商品？"
        return "你好，我是北极星。可查商品库存、销售单、工单和群共享知识库。"
    return llm_chat(prompt, question)
