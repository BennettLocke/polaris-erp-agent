"""Closed set of WeCom tools. Never call generic ERP workflows or arbitrary SQL."""

import re
import unicodedata

from src.engine.native_db import get_native_db_client

POLICY = "wecom_readonly"
DENIED = "当前企微群已开放只读查询，建单/写操作将在二期受控开放或请前往后台操作"
SENSITIVE = re.compile(
    r"成本|利[润潤]|毛利|净利|盈利|采购价|进价|底价|单价|报价|金额|收入|销售额|营收|业绩|财务|收款|付款|应收|应付|"
    r"欠款|账|帐|余额|供[货应]商|电话|手机|地址|密码|密钥|管理|配置|设置|数据库|路径|权限|"
    r"环境变量|口令|后台|服务器|系统信息|内部信息|敏感|env$|ssh|私钥|dbquery|database|wikipath|admin|password|secret|token|apikey|cost|profit|margin|sql|config",
    re.IGNORECASE,
)
WRITE = re.compile(
    r"开.{0,5}单|调库存|清空|关闭|结算|支付|作廢|刪|建.{0,4}单|删|改|写|下单|开票|新[建增开]|创建|生成|录入|添加|做单|取消|撤|作废|确认|"
    r"盘[点库]|调[拨货仓整]|移库|转仓|[进出入退补]货|[出入清]库|扣|增|减|设为|更新|保存|记到|记录到|"
    r"打印|导出|推送|发货|标记|完成工单|delete|update|insert|drop|create|transfer",
    re.IGNORECASE,
)


def compact(text):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", text)).lower()


def route(question):
    q = compact(question)
    if not q or ".env" in question.lower() or SENSITIVE.search(q) or WRITE.search(q):
        return "deny"
    if re.search("库存|存货|有货|还剩|多少套", q):
        return "stock"
    if re.search("工作流|工单|生产单", q):
        return "workflow"
    if re.search("订单|销售单|查单|单号", q):
        return "sales"
    if re.search("知识库|工艺|烫金|印刷|包装|材质|纸张|礼盒", q):
        return "knowledge"
    return "chat"


def stock(question):
    key = re.sub(
        r"帮我|请问|查询|查一下|查下|查看|查|一下|还有|有没有|有货吗?|库存|存货|还剩|多少套?|的|[？?吗\s]",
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
        ORDER BY s.id,w.id LIMIT 10""",
        (key, key),
    )
    return "\n".join(
        f"{r['title']} {r['color'] or ''} {r['sku_no']} · {r['warehouse']} 可用 {r['available_qty']}{r['unit'] or ''}"
        for r in rows
    )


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


def answer(question, knowledge):
    from src.core.llm import llm_chat

    prompt = "你是北极星。只回答常规问题，不执行操作，不声称已完成操作，不提供财务或内部信息。"
    if knowledge:
        from src.knowledge.loader import KnowledgeLoader

        # Only explicitly published group material may enter the model context.
        docs = KnowledgeLoader().load()
        snippets = []
        for key, doc in docs.items():
            if not key.replace("\\", "/").startswith("wecom/"):
                continue
            for paragraph in doc["content"].split("\n\n"):
                if not SENSITIVE.search(compact(paragraph)):
                    snippets.append(paragraph[:600])
        terms = {question[i : i + 2] for i in range(len(question) - 1)}
        snippets.sort(key=lambda t: sum(term in t for term in terms), reverse=True)
        prompt += "\n群共享知识库（若无相关资料请注明）：\n" + "\n".join(snippets[:5])
    elif question.strip() in {"你好", "帮助", "你会什么", "help"}:
        return "你好，我是北极星。可查商品库存、销售单、工单和群共享知识库。"
    return llm_chat(prompt, question)


def dispatch(policy, tool, *, question="", **extra):
    if policy != POLICY or extra or tool != route(question):
        return DENIED
    if tool == "stock":
        result = stock(question)
    elif tool in {"workflow", "sales"}:
        result = orders(question, tool == "workflow")
    elif tool in {"knowledge", "chat"}:
        result = answer(question, tool == "knowledge")
    else:
        return DENIED
    if SENSITIVE.search(compact(result)):
        return DENIED
    return result or "没有找到匹配记录。"
