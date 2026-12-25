"""Closed tool lists for untrusted channel text. Never enter default ERP routing."""

import re
import unicodedata

from src.core.inventory_query import STOCK_HINT, inventory_followup

DENIED = "当前通道不支持此请求，请联系工作人员。"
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
    if re.search("库存|存货|有货|还剩|多少套|inventory|stock", q):
        return "stock"
    if re.search("工作流|工单|生产单|workflow", q):
        return "workflow"
    if re.search("订单|销售单|查单|单号|单据|order", q):
        return "sales"
    if re.search("知识库|工艺|烫金|印刷|包装|材质|纸张|礼盒", q):
        return "knowledge"
    if STOCK_HINT.search(q) or inventory_followup(question):
        return "stock"
    return "chat"


INTERNAL = "internal_readonly"
PUBLIC_TOOLS = frozenset({"knowledge", "chat"})
READ_TOOLS = PUBLIC_TOOLS | {"stock", "sales", "workflow"}
POLICIES = {
    INTERNAL: READ_TOOLS,
    "external_admin": READ_TOOLS,
    "external_customer": PUBLIC_TOOLS,
    "qianniu_cs": PUBLIC_TOOLS,
}


def dispatch(policy, tool, *, question="", **extra):
    from src.core import wecom_readonly as readonly

    if policy == readonly.POLICY:
        policy = INTERNAL
    allowed = POLICIES.get(policy, ())
    if extra or tool not in allowed or tool != route(question):
        return DENIED
    if tool == "stock":
        result = readonly.stock(question, policy)
    elif tool in {"workflow", "sales"}:
        result = readonly.orders(question, tool == "workflow")
    elif tool in PUBLIC_TOOLS:
        result = readonly.answer(question, tool == "knowledge", customer="stock" not in allowed)
    else:
        return DENIED
    result = (result or "").strip()
    if SENSITIVE.search(compact(result)):
        return DENIED
    return result or "没有找到匹配记录。"
