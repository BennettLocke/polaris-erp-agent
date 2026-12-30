"""Live standard selling prices. Only the catalog fields below cross the DB boundary."""

import re
import unicodedata
from decimal import Decimal

from src.core.channel_policy import DENIED, contains_sensitive_leak
from src.core.colors import STANDARD_COLORS
from src.core.product_name import normalize_half_jin_aliases, normalize_small_box_aliases
from src.skills.base import BaseWorkflow

LIMIT = 12
SKU_LIMIT = 120
_SPEC_FIELDS = ("size_label", "bag_type", "tea_type", "material_type")
_FIELDS = ("spu_id", "title", *_SPEC_FIELDS, "color", "sku_no", "retail_price", "unit_name")
_FROM = """
    FROM product_spu p JOIN product_sku s ON s.spu_id = p.id
    LEFT JOIN product_unit u ON u.id = s.unit_id
    WHERE p.deleted_at IS NULL AND p.status='active'
      AND s.deleted_at IS NULL AND s.status='active'
      AND s.is_listed=1 AND s.is_sellable=1
"""
_TEXT = """LOWER(REPLACE(REPLACE(REPLACE(CONCAT_WS('|', p.title, p.series,
           p.size_label, s.color, s.sku_no, s.bag_type, s.tea_type, s.material_type),
           ' ', ''), '【', ''), '】', ''))"""
_BOXES = {"二小盒": "2小盒", "三小盒": "3小盒", "六小盒": "6小盒", "十小盒": "10小盒"}
_COLORS = "|".join(re.escape(c) for c in sorted(STANDARD_COLORS, key=len, reverse=True) if len(c) > 1)
_SPEC = re.compile(r"(\d+cm|半斤|[一二三四五12345]两|[二三六十]小盒|" + _COLORS + ")")


def _terms(query):
    # Split catalog attributes only after the Agent has selected the tool.
    text = re.sub(r"[【】]", "", query.lower()).replace("厘米", "cm")
    text = re.sub(r"(?<=\d)\s+(?=cm|两|小盒)", "", text)
    text = normalize_small_box_aliases(normalize_half_jin_aliases(text))
    terms = []
    for part in _SPEC.split(text):
        if not part:
            continue
        if part in _BOXES:
            terms.append((part, _BOXES[part]))
        elif re.fullmatch("[一二三四五12345]两", part):
            n = "一二三四五".find(part[0]) + 1 or int(part[0])
            terms.append((f"{n}两", "一二三四五"[n - 1] + "两"))
        else:
            terms.extend((word,) for word in part.split())
    return terms


def _condition(terms):
    clauses, params = [], []
    for alternatives in terms:
        choices = []
        for term in alternatives:
            if re.fullmatch(r"\d+(cm|两|小盒)", term):
                choices.append(f"{_TEXT} REGEXP %s")
                params.append("(^|[^0-9])" + term)
            else:
                choices.append(f"INSTR({_TEXT}, %s)>0")
                params.append(term)
        clauses.append("(" + " OR ".join(choices) + ")")
    return clauses, params


def lookup(db, query):
    """Return bounded, projected matches or unpriced near matches."""
    terms = _terms(query)
    if not terms or len(terms) > 8:
        return [], []
    clauses, params = _condition(terms)
    exact = "LOWER(s.sku_no)=%s"
    codes = [query.lower()]
    # Baseline schema has no spu_code. Support installations with this extension.
    if re.fullmatch(r"[a-zA-Z0-9_.-]+", query) and db.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() "
        "AND table_name='product_spu' AND column_name='spu_code' LIMIT 1"
    ):
        exact += " OR LOWER(p.spu_code)=%s"
        codes.append(query.lower())
    rows = db.query(f"""
        SELECT p.id AS spu_id, p.title, p.size_label, s.color, s.sku_no,
               s.bag_type, s.tea_type, s.material_type, s.retail_price, u.name AS unit_name,
               CASE WHEN LOWER(s.sku_no)=%s THEN 0 WHEN {exact} THEN 1 ELSE 2 END AS code_rank
        {_FROM} AND ({exact} OR ({" AND ".join(clauses)}))
        ORDER BY code_rank, CASE WHEN LOWER(p.title)=%s THEN 0 ELSE 1 END, p.id, s.id
        LIMIT {SKU_LIMIT + 1}
    """, [query.lower(), *codes, *codes, *params, query.lower()])
    if rows:
        best = rows[0].get("code_rank")
        return [{key: r.get(key) for key in _FIELDS} for r in rows if r.get("code_rank") == best], []

    # Rank partial overlaps without ever quoting a near match.
    if len(terms) == 1:
        word = terms[0][0]
        if len(word) < 3 or word.isascii():
            return [], []
        clauses, params = _condition([(word[:2],), (word[-2:],)])
    score = " + ".join(f"CASE WHEN {c} THEN 1 ELSE 0 END" for c in clauses)
    near = db.query(f"""
        SELECT p.id, p.title, MAX({score}) AS relevance
        {_FROM} AND ({" OR ".join(clauses)})
        GROUP BY p.id, p.title ORDER BY relevance DESC, p.id LIMIT 3
    """, params + params)
    return [], [r["title"] for r in near]


def _selling_price(row):
    value = row["retail_price"]
    return (Decimal(str(value)) if value is not None else None), row["unit_name"]


def _price_lines(rows):
    groups = {}
    for row in rows:
        key = (row["spu_id"], *(row[field] for field in _SPEC_FIELDS))
        groups.setdefault(key, []).append(row)

    for (_, *specs), variants in groups.items():
        first = variants[0]
        title = first["title"]
        label = " / ".join([title, *dict.fromkeys(s for s in specs if s and s not in title)])
        value, unit = _selling_price(first)
        if (len(variants) > 1 and unit and value is not None and value > 0
                and all(_selling_price(row) == (value, unit) for row in variants[1:])):
            yield f"{label}：{value:.2f} 元/{unit}"
            continue

        for row in variants:
            value, unit = _selling_price(row)
            if not unit:
                price = "计价单位缺失，暂无法提供售价"
            elif value is None or value <= 0:
                price = f"售价未设置（按{unit}计）"
            else:
                price = f"{value:.2f} 元/{unit}"
            detail = " / ".join(filter(None, (row["color"], row["sku_no"], price)))
            yield f"{label}：{detail}"


def format_prices(rows, candidates):
    if not rows:
        text = "未在商品库查到对应商品。"
        if candidates:
            text += "\n相近在售商品（请确认）：" + "、".join(candidates)
        return text
    items = list(_price_lines(rows))
    lines = ["标准售价", *items[:LIMIT]]
    if len(items) > LIMIT:
        lines.append(f"仅显示前 {LIMIT} 款，请缩小关键词或补充规格、颜色。")
    elif len(rows) > SKU_LIMIT:
        lines.append("匹配商品较多，结果可能不完整，请缩小关键词或补充规格、颜色。")
    return "\n".join(lines)


def query_prices(db, query):
    query = unicodedata.normalize("NFKC", query).strip()
    if not query or len(query) > 100:
        return "请提供简短的商品名、系列或 SKU 编码。"
    text = format_prices(*lookup(db, query))
    return DENIED if contains_sensitive_leak(text) else text


class ProductPriceWorkflow(BaseWorkflow):
    """查询在售商品标准售价与计价单位。"""

    skill_title = "标准售价查询"
    skill_description = "按品名、系列、规格、颜色或编码查询在售商品标准售价与计价单位。"
    skill_access = "readonly"

    def execute(self, user_input, params=None):
        from src.core.tools.caller import get_tool_caller

        query = (params or {}).get("query") or ""
        return self._reply(get_tool_caller().call("query_product_price", query=query))
