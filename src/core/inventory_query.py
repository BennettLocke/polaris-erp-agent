"""Deterministic inventory language shared by Web and restricted channels."""
import re
import unicodedata
from dataclasses import dataclass

from src.core.colors import known_colors, normalize_color
from src.core.product_name import PRODUCT_SPECS, normalize_half_jin_aliases, normalize_small_box_aliases

WAREHOUSES = {
    "百鑫仓库": 2, "百鑫仓": 2, "百鑫": 2, "主仓库": 1, "主仓": 1,
    "自己店里": 1, "自己": 1, "本店": 1, "店里": 1,
}
SIZE_ALIASES = {
    "半斤": ("半斤", "0.5斤", "五两", "5两", "250g", "250克"),
    "一斤": ("一斤", "1斤", "500g", "500克"),
    "一两": ("一两", "1两", "50g", "50克"),
    "二两": ("二两", "2两", "100g", "100克", "二三两"),
    "三两": ("三两", "3两", "150g", "150克", "二三两"),
    "四两": ("四两", "4两", "200g", "200克"),
    "二三两": ("二三两", "2两3两"),
    "二小盒": ("二小盒", "2小盒"),
    "三小盒": ("三小盒", "3小盒"),
    "六小盒": ("六小盒", "6小盒"),
    "十小盒": ("十小盒", "10小盒"),
}
SIZES = {alias: size for size, aliases in SIZE_ALIASES.items() for alias in aliases}
for size in (*PRODUCT_SPECS, "泡袋", "提袋", "纸箱"):
    SIZES.setdefault(size, size)
SIZES["一斤盒"] = "一斤"
BASIC_COLORS = set("红蓝绿黄黑白金棕橙紫")
COLORS = set(known_colors()) | BASIC_COLORS | {c + "色" for c in BASIC_COLORS} | {"墨绿", "墨绿色"}
COLOR_TOKENS = sorted(COLORS, key=lambda c: (-len(c), c))
SIZE_TOKENS = sorted(SIZES, key=len, reverse=True)
WAREHOUSE_TOKENS = sorted((w for w in WAREHOUSES if w != "自己"), key=len, reverse=True)
_FOLLOWUP_PREFIX = re.compile(
    r"^(?:那么|那|再查一下|再查下|再查|再看看|再看下|再看|换成|换到|换个|换|"
    r"帮我查一下|帮我查下|帮我查|帮看看|帮看下|查一下|查下|看看|看下|请问|还有|有没有|有)+"
)
_FOLLOWUP_SUFFIX = re.compile(
    r"(?:还有没有货|还有没有|有没有货|有没有|还有多少套|还有多少|还剩多少|剩多少|"
    r"还有货|有库存|有存货|怎么样|多少套|有多少|够不够|还有|有货|还剩|"
    r"库存|存货|多少|有吗|有么|够|呢|吗|嘛|么|呀|啊|的)+$"
)
NOISE = re.compile(
    r"请帮我|帮我|帮忙|请问|帮看看|看看|查询|查一下|查下|查看|查|一下|"
    r"还有库存|还有存货|还有没有货?|有没有货?|有库存|有货|还剩|还有|剩下|剩|多少[套个件包]?|"
    r"库存|存货|有什么|哪些|够不够|够吗|有吗|有么|礼盒|盒子|茶盒|的|吗|嘛|呢|么|"
    r"inventory|stock|sku", re.I,
)
SKU = re.compile(r"[a-z]+[-_]?\d[a-z0-9_-]*", re.I)
STOCK_HINT = re.compile(
    r"库存|存货|有货|还剩|还有多少|剩多少|多少套|还有吗|有没有$|inventory|stock|百鑫仓|主仓|"
    r"半斤|[一二三四五12345]两|[一1]斤|(?:50|100|150|200|250|500)(?:克|g)|^sj\d+",
    re.I,
)


@dataclass(frozen=True)
class InventoryQuery:
    name: str
    size: str
    color: str
    sku: str
    warehouse_id: int | None

    @property
    def sizes(self):
        return SIZE_ALIASES.get(self.size, (self.size,) if self.size else ())

    @property
    def colors(self):
        value = self.color.removesuffix("色")
        if value in {"棕", "咖"}:
            return ("棕", "咖")
        if value in {"墨绿", "绿"}:
            return ("绿",)
        return (value,) if value else ()


def parse_inventory(text: str, params=None) -> InventoryQuery:
    params = params or {}
    text = unicodedata.normalize("NFKC", text).lower()
    text = re.sub(r"@北极星|\s+(?=克|g|斤|两)", "", text)
    warehouse = str(params.get("warehouse") or "")
    warehouse_id = next((wid for word, wid in WAREHOUSES.items() if word in text or word in warehouse), None)
    if str(params.get("warehouse_id")) in ("1", "2"):
        warehouse_id = int(params["warehouse_id"])
    for word in WAREHOUSES:
        text = text.replace(word, "")
    text = NOISE.sub("", text)
    text = normalize_small_box_aliases(normalize_half_jin_aliases(text))
    sku = SKU.search(text)
    if sku:
        text = text[:sku.start()] + " " + text[sku.end():]
    size = next((token for token in SIZE_TOKENS if token in text), "")
    if size:
        text = text.replace(size, " ")
    # A single colour character inside a name (大红袍、金骏眉) belongs to the name.
    text = re.sub(r"[^\w]+|_+", " ", text).strip()
    color = next((c for c in COLOR_TOKENS
                  if c in text and (len(c) > 1 or text.endswith(c) or f"{c} " in text)), "")
    if color:
        head, _, tail = text.rpartition(color)
        text = head + " " + tail
    name = " ".join(text.split())
    if not size and not sku and params.get("product_name") and name in ("", "这个", "这款", "它"):
        return parse_inventory(str(params["product_name"]), {**params, "product_name": "", "warehouse_id": warehouse_id})
    return InventoryQuery(
        name, SIZES.get(size, ""), normalize_color(color or params.get("color")),
        sku.group().upper() if sku else "", warehouse_id,
    )


def inventory_followup(question):
    """Recognize only a whole dimension request, even before a session is bound."""
    raw = unicodedata.normalize("NFKC", question or "").strip()
    raw = re.sub(r"^@\S+\s*", "", raw).lower()
    raw = re.sub(r"\s+(?=克|g|斤|两)", "", raw)
    text = re.sub(r"[^\w.]+", "", raw).strip(".")
    text = _FOLLOWUP_PREFIX.sub("", text)
    text = _FOLLOWUP_SUFFIX.sub("", text)
    if not text:
        return None
    if re.fullmatch(r"(?:其他|其它|别的|所有|全部|什么|哪些)(?:的)?颜色", text):
        return {"color": ""}
    if re.fullmatch(r"(?:其他|其它|别的|所有|全部|什么|哪些)(?:的)?(?:规格|克重)", text):
        return {"size": ""}
    if re.fullmatch(r"(?:其他|其它|别的|所有|全部|什么|哪些)(?:的)?仓库", text):
        return {"warehouse_id": None}
    text = normalize_small_box_aliases(normalize_half_jin_aliases(text))
    if text in COLORS:
        return {"color": normalize_color(text)}
    if text in SIZES:
        return {"size": SIZES[text]}
    if text in WAREHOUSES and text != "自己":
        return {"warehouse_id": WAREHOUSES[text]}
    changes = {}
    rem = text
    warehouse = next((token for token in WAREHOUSE_TOKENS if token in rem), "")
    if warehouse:
        changes["warehouse_id"] = WAREHOUSES[warehouse]
        rem = rem.replace(warehouse, "", 1)
    size = next((token for token in SIZE_TOKENS if token in rem), "")
    if size:
        changes["size"] = SIZES[size]
        rem = rem.replace(size, "", 1)
    color = next((token for token in COLOR_TOKENS if token in rem), "")
    if color:
        changes["color"] = normalize_color(color)
        rem = rem.replace(color, "", 1)
    rem = rem.replace("的", "")
    if changes and not rem:
        return changes
    return None
