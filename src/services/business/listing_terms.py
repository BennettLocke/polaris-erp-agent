"""Shared purchase terms for the gift and bag listing drafts."""
import re

from .supplier_accounts import _log, _series


def cost_value(value):
    if value is None or value == "":
        return None
    if not re.fullmatch(r"[0-9]{1,8}(?:\.[0-9]{1,2})?", str(value)) or float(value) <= 0:
        raise ValueError("进货价请留空或填写正数，最多两位小数")
    return float(value)


def supplier_id(value):
    if value is None or value == "":
        return 0
    if not re.fullmatch(r"[0-9]{1,16}", str(value)):
        raise ValueError("请选择有效供货商")
    return int(value)


def check_supplier(cur, value):
    supplier = supplier_id(value)
    if supplier:
        cur.execute("""SELECT id FROM party WHERE id=%s AND status='active'
            AND deleted_at IS NULL AND kind IN ('supplier','both')""", (supplier,))
        if not cur.fetchone():
            raise ValueError("供货商已停用或不存在，请重新选择")
    return supplier


def gift_suppliers(cur):
    # As in supplier accounts, explicit series bindings win over inferred defaults.
    cur.execute("""SELECT DISTINCT p.id, p.title, p.series, p.default_supplier_id
        FROM product_spu p JOIN product_sku s ON s.spu_id=p.id AND s.deleted_at IS NULL
        WHERE p.deleted_at IS NULL AND p.product_type='gift_box' AND p.default_supplier_id IS NOT NULL""")
    rules = {}
    for row in cur.fetchall():
        key, name = _series(row["id"], "gift_box", row["title"], row["series"])
        supplier = row["default_supplier_id"]
        if key.startswith("gift:") and supplier:
            rules[name] = supplier if rules.get(name, supplier) == supplier else 0
    cur.execute("SELECT series_key,supplier_id FROM supplier_series WHERE series_key LIKE %s", ("gift:%",))
    for row in cur.fetchall():
        rules[row["series_key"][5:]] = row["supplier_id"]
    return rules


def resolve_gift_supplier(cur, form):
    key, name = _series(0, "gift_box", form["title"], None)
    fixed = gift_suppliers(cur).get(name) if key.startswith("gift:") else None
    if fixed == 0:
        raise ValueError(f"【{name}】已有多个厂家，请先在供货商页面统一绑定")
    selected = supplier_id(form.get("supplier"))
    if fixed and selected and selected != fixed:
        raise ValueError(f"【{name}】已有固定供货商，请重新核对")
    form["supplier"] = check_supplier(cur, fixed or selected)


def apply_bag_terms(payload, data):
    supplier = supplier_id(data.get("supplier"))
    if supplier:
        payload["default_supplier_id"] = supplier
    cost = cost_value(data.get("cost_price"))
    if cost is None:
        return
    # With an SJ update the payload also contains siblings. Never price those.
    base = payload["base"]
    target = data.get("target_product")
    if target:
        spec = base.get(str(target["id"]))
        if spec is None:
            raise ValueError("泡袋规格已改变，请重新添加")
    else:
        spec = next(iter(base.values()))
    for unit in spec["unit"].values():
        unit["cost_price"] = cost


def sync_bag_binding(cur, spu, supplier, owner):
    key = f"spu:{spu}"
    cur.execute("SELECT supplier_id FROM supplier_series WHERE series_key=%s FOR UPDATE", (key,))
    previous = cur.fetchone()
    if previous and previous["supplier_id"] != supplier:
        cur.execute("UPDATE supplier_series SET supplier_id=%s,updated_at=NOW() WHERE series_key=%s", (supplier, key))
        _log(cur, owner, "series", key, previous["supplier_id"], supplier)
