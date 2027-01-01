"""Physical rock-tea bag labels and the catalog's spoken search variants."""
import re
from decimal import Decimal

CM_SUFFIX = re.compile(r"(\d+(?:\.\d+)?)cm泡袋$", re.I)
BAG_SUFFIXES = re.compile(r"(?:[-_\s]*(?:长款?|短|宽版|\d+(?:\.\d+)?cm)?泡袋)+$", re.I)


def cm_label(height_mm):
    cm = Decimal(str(height_mm)) / 10
    return f"{cm.normalize():f}cm泡袋"


def normalized_alias(value):
    return re.sub(r"[\s【】_-]", "", value).lower()


def bag_aliases(title, label):
    """Keep generic long-bag queries independent of the physical height."""
    cm = label.removesuffix("cm泡袋")
    name = re.sub(r"^【[^】]+】", "", title).removesuffix(label).rstrip("-_ ")
    variants = ["长泡袋", f"{cm}厘米泡袋", f"{cm}CM泡袋"]
    if cm == "15":
        variants.append("长款泡袋")
    for suffix in variants:
        yield suffix
        yield name + suffix
    yield f"{cm}厘米"
    yield f"{cm}CM"


def alias_changes(existing, names):
    """Return inserts and reactivations, deduplicated across alias types."""
    by_key = {}
    for row in existing:
        key = row["normalized_alias"]
        if key not in by_key or row["is_enabled"]:
            by_key[key] = row
    for alias in names:
        key = normalized_alias(alias)
        if not key or len(alias) > 160 or len(key) > 160:
            raise ValueError("泡袋别名为空或超过 160 字符")
        row = by_key.get(key)
        if not row or not row["is_enabled"]:
            yield alias, key, row
            by_key[key] = {"is_enabled": True}


INSERT_ALIAS = """INSERT INTO product_alias
    (target_type,target_id,alias,normalized_alias,alias_type,weight,is_enabled,source,created_at,updated_at)
    VALUES ('sku',%s,%s,%s,'spoken_name',90,1,'bag_cm',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"""


def sync_bag_aliases(cursor, sku_id, title, label):
    cursor.execute("""SELECT id, normalized_alias, is_enabled, source FROM product_alias
                      WHERE target_type='sku' AND target_id=%s FOR UPDATE""", (sku_id,))
    rows = cursor.fetchall()
    names = list(bag_aliases(title, label))
    desired = {normalized_alias(name) for name in names}
    for row in rows:
        key = row["normalized_alias"]
        if (row["source"] == "bag_cm" and row["is_enabled"] and key not in desired
                and re.search(r"\d(?:cm|厘米)", key)):
            cursor.execute("UPDATE product_alias SET is_enabled=0,updated_at=CURRENT_TIMESTAMP WHERE id=%s",
                           (row["id"],))
    for alias, key, row in alias_changes(rows, names):
        if row:
            cursor.execute("UPDATE product_alias SET is_enabled=1,updated_at=CURRENT_TIMESTAMP WHERE id=%s",
                           (row["id"],))
        else:
            cursor.execute(INSERT_ALIAS, (sku_id, alias, key))
