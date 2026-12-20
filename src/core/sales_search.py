"""Compile sales keywords against one order and one historical product line."""
import re
import unicodedata

from src.core.colors import known_colors, normalize_color
from src.core.product_name import normalize_liang_aliases, normalize_small_box_aliases

_IGNORED = "【】[]()（） -_　"
_COLORS = sorted(set(known_colors()) | {"咖", "蓝", "橙", "紫", "粉", "金", "银"}, key=len, reverse=True)


def _literal(value):
    return "%" + value.replace("=", "==").replace("%", "=%").replace("_", "=_") + "%"


def _title(value):
    clean = value.translate(str.maketrans("", "", _IGNORED))
    clean = normalize_small_box_aliases(clean)
    clean = normalize_liang_aliases(clean.replace("2两3两", "二三两"))
    return clean.replace("1斤", "一斤")


def _title_column():
    column = "i.title_snapshot"
    for char in _IGNORED:
        column = f"REPLACE({column},'{char}','')"
    for old, new in (("10小盒", "十小盒"), ("6小盒", "六小盒"), ("3小盒", "三小盒"),
                     ("2小盒", "二小盒"), ("两小盒", "二小盒"), ("1斤", "一斤"),
                     ("2两3两", "二三两"), ("2两", "二三两"), ("3两", "二三两")):
        column = f"REPLACE({column},'{old}','{new}')"
    return column


_TITLE = _title_column()


def _color_names(token):
    color = normalize_color(token)
    if len(color) == 1:
        color += "色"
    return sorted({color, token, *[v for v in _COLORS if normalize_color(v) == color]})


def _item_term(raw):
    literal = _literal(raw)
    value = _title(raw)
    clauses = ["i.sku_no_snapshot LIKE %s ESCAPE '='", "i.color_snapshot LIKE %s ESCAPE '='"]
    params = [literal, literal]
    if value:
        clauses.append(f"{_TITLE} LIKE %s ESCAPE '='")
        params.append(_literal(value))
    else:
        clauses.append("i.title_snapshot LIKE %s ESCAPE '='")
        params.append(literal)

    # Keep the unsplit name path for titles such as 大红袍. Try longer colors first.
    for color in _COLORS:
        if not color or color not in value:
            continue
        rest = value.replace(color, "", 1)
        names = _color_names(color)
        choices = ",".join(["%s"] * len(names))
        match = f"i.color_snapshot IN ({choices})"
        params.extend(names)
        if rest:
            match += f" AND {_TITLE} LIKE %s ESCAPE '='"
            params.append(_literal(rest))
        clauses.append(f"({match})")
        break
    return "(" + " OR ".join(clauses) + ")", params


def sales_search(keyword):
    """The same predicates filter before pagination and identify rows for the summary."""
    words = unicodedata.normalize("NFKC", keyword or "").strip()
    terms = list(dict.fromkeys(re.split(r"\s+", words, maxsplit=11))) if words else []
    filters, params, items, item_params = [], [], [], []
    for term in terms:
        clause, values = _item_term(term)
        # Every term must match the header or this very same line, never another SKU.
        filters.append(f"(s.sales_no LIKE %s ESCAPE '=' OR s.customer_name_snapshot LIKE %s ESCAPE '=' OR {clause})")
        params.extend([_literal(term), _literal(term), *values])
        items.append(clause)
        item_params.extend(values)
    where = " AND ".join(filters)
    if not where:
        return "", [], "0", []
    matched = f"({where}) AND ({' OR '.join(items)})"
    return where, params, matched, params + item_params
