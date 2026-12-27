"""Standalone printing projects. Model links are read from existing pouch bindings."""
from datetime import datetime
from decimal import Decimal, InvalidOperation
import json

from pydantic import Field

from . import flat_design, pouch, pouch_config as pc

PREFIX = "making_project_v1_"
SMALL = "pouch_hotstamp_small"
FACTORY = "pouch_hotstamp_factory"


class SmallOptions(pc.Record):
    enabled: bool
    safe_inset_mm: pc.Amount = 5
    colors: list[pc.Blank]


class FactoryOptions(pc.Record):
    enabled: bool
    allow_custom_color: bool = True
    colors: list[pc.Ink]


PROJECTS = {SMALL: ("小机器烫金泡袋", SmallOptions), FACTORY: ("厂里烫金泡袋", FactoryOptions)}
# Each lower bound maps to one all-inclusive service, or front / both sides.
SERVICES = {
    SMALL: (481, [(1, "SJ1512", "SJ1513"), (500, "SJ1514", "SJ1515")]),
    FACTORY: (482, [(1000, "SJ1507"), (2000, "SJ1508"), (3000, "SJ1509"),
                    (5000, "SJ1510"), (10000, "SJ1511")]),
}
STYLES = {"center_seal": "15CM 中封泡袋", "side_seal": "15CM 侧封泡袋"}


class Settings(pc.Record):
    bag_styles: list[str] = Field(min_length=1)
    config: dict


class Selection(pc.Record):
    project_code: str
    bag_style: str
    color_name: str = Field(default="", max_length=60)
    sides: int = Field(ge=1, le=2)
    qty: pc.Quantity


def validate(code, raw, skus):
    if code not in PROJECTS:
        raise ValueError("未知制作项目")
    data = Settings.model_validate(raw)
    if not set(data.bag_styles) <= STYLES.keys() or len(set(data.bag_styles)) != len(data.bag_styles):
        raise ValueError("请选择有效且不重复的袋型")
    cfg = PROJECTS[code][1].model_validate(data.config)
    names = [c.name for c in cfg.colors]
    if len(names) != len(set(names)) or any(len(n) > 60 for n in names):
        raise ValueError("色名不能重复或超过 60 字")
    if cfg.enabled and not names and not getattr(cfg, "allow_custom_color", False):
        raise ValueError("请添加可用颜色")
    if code == SMALL and any(c.sku_id and c.sku_id not in skus for c in cfg.colors):
        raise ValueError("请关联有效的空白袋 SKU")
    return dict(bag_styles=data.bag_styles, config=cfg.model_dump())


def service_tiers(cur, code, lock):
    spu_id, bindings = SERVICES[code]
    numbers = [number for _, *codes in bindings for number in codes]
    placeholders = ",".join(["%s"] * len(numbers))
    cur.execute(f"""SELECT s.id AS sku_id,s.sku_no,sp.title,s.color,s.retail_price
                    FROM product_sku s JOIN product_spu sp ON sp.id=s.spu_id
                    WHERE s.spu_id=%s AND s.sku_no IN ({placeholders})
                    AND s.deleted_at IS NULL AND sp.deleted_at IS NULL""" +
                (" FOR UPDATE" if lock else ""), (spu_id, *numbers))
    rows = {r["sku_no"]: r for r in cur.fetchall()}

    def resolve(number):
        row = rows.get(number)
        if not row:
            return dict(sku_no=number, retail_price=None, error=f"{number} 缺失或已删除，请检查商品库")
        try:
            price = Decimal(str(row["retail_price"]))
            if price.is_finite() and 0 < price <= Decimal("9999999999.99") and price == price.quantize(Decimal(".01")):
                return dict(row, retail_price=float(price))
        except InvalidOperation:
            pass
        return dict(row, retail_price=None, error=f"{number} 售价无效，请在商品库维护正数售价")

    return [dict(min_qty=start, max_qty=bindings[i+1][0]-1 if i+1 < len(bindings) else None,
                 services=[resolve(number) for number in codes])
            for i, (start, *codes) in enumerate(bindings)]


def projects(cur, save=None, actor=None, lock=False):
    from src.engine.native_db import NativeDBClient
    from . import model_proof as proof

    cur.execute(proof.BOUND + proof.ACTIVE + "AND sp.status='active' ORDER BY a.id DESC", ())
    models, skus, defaults = {}, {}, None
    for row in cur.fetchall():
        _, family = pouch.unpack(proof.decode(row["materials_json"], []))
        if family["modelFamily"] != "pouch":
            continue
        cur.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s",
                    (pc.PREFIX + str(row["spu_id"]),))
        row["pouch_value"] = (cur.fetchone() or {}).get("setting_value")
        cur.execute("""SELECT s.id,s.sku_no,s.color,s.inventory_policy,s.is_stock_item,sp.product_type,sp.title
                       FROM product_sku s JOIN product_spu sp ON sp.id=s.spu_id
                       WHERE s.spu_id=%s AND s.deleted_at IS NULL
                       AND s.status='active' AND s.is_listed=1 ORDER BY s.id""", (row["spu_id"],))
        variants = list(cur.fetchall())
        palette = flat_design.palette(None, proof.decode(row["model_config"], {}), [s["id"] for s in variants])
        config = pc.resolve(row, variants, palette, seal_style=family.get("sealStyle"))
        bag_style = family["sealStyle"] if family.get("sealStyle") == "side_seal" else config.seal_style
        models.setdefault(bag_style, dict(asset_id=row["id"], spu_id=row["spu_id"], url=row["url"]))
        for sku in variants:
            skus[sku["id"]] = dict(id=sku["id"], sku_no=sku["sku_no"], color=sku["color"], bag_style=bag_style,
                                   is_stock_item=int(NativeDBClient._sku_tracks_inventory(sku)))
        if defaults is None or bag_style == "center_seal":
            defaults = config
    if defaults is None:
        defaults = pc.resolve(dict(title=""), [], {})
    if not defaults.small_machine.colors:
        defaults.small_machine.colors = [pc.Blank(name="胭脂红", hex="#A33241"), pc.Blank(name="米杏白", hex="#E9D9BB")]
    if all(c.sku_id for c in defaults.small_machine.colors):
        names = {c.name for c in defaults.small_machine.colors}
        if "原色（未关联）" not in names:
            defaults.small_machine.colors.append(pc.Blank(name="原色（未关联）", hex="#F0EBDF"))
    result = []
    for code, (name, _) in PROJECTS.items():
        key = PREFIX + code
        cur.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s" +
                    (" FOR UPDATE" if lock or save else ""), (key,))
        old = (cur.fetchone() or {}).get("setting_value")
        if save and code == save[0]:
            data = validate(code, save[1], skus)
            value = json.dumps(data, ensure_ascii=False)
            now = datetime.now()
            cur.execute("""INSERT INTO system_setting
                (setting_key,setting_value,note,updated_by_user_id,created_at,updated_at)
                VALUES (%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE
                setting_value=VALUES(setting_value),updated_by_user_id=VALUES(updated_by_user_id),
                updated_at=VALUES(updated_at)""", (key, value, name, actor, now, now))
            cur.execute("""INSERT INTO system_setting_log
                (setting_key,old_value,new_value,changed_by_user_id,created_at) VALUES (%s,%s,%s,%s,%s)""",
                        (key, old, value, actor, now))
            old = value
        cfg = defaults.small_machine if code == SMALL else defaults.factory_print
        data = proof.decode(old, dict(bag_styles=list(STYLES), config=cfg.model_dump()))
        # Preserve legacy palette and bindings, discard editable prices and minimums.
        data["config"] = {k: v for k, v in data["config"].items() if k not in ("tiers", "min_qty")}
        result.append(dict(code=code, name=name, models=models, saved=bool(old),
                           tiers=service_tiers(cur, code, lock),
                           skus=list(skus.values()) if code == SMALL else [], **data))
    return result


def calculate(items, order, draft=None):
    project = next((p for p in items if p["code"] == order.project_code), None)
    if not project:
        raise ValueError("未知制作项目")
    data = validate(order.project_code, draft, {s["id"] for s in project["skus"]}) if draft is not None else project
    if order.bag_style not in data["bag_styles"]:
        raise ValueError("此项目未启用该袋型")
    small = order.project_code == SMALL
    cfg = PROJECTS[order.project_code][1].model_validate(data["config"])
    color = next((c for c in cfg.colors if c.name == order.color_name), None)
    if order.color_name and not color and (small or not cfg.allow_custom_color):
        raise ValueError("请选择该制作项目的颜色")
    if not cfg.enabled:
        raise ValueError("此工艺已停用")
    tiers = project["tiers"]
    tier = next((t for t in reversed(tiers) if order.qty >= t["min_qty"]), None)
    if not tier:
        return dict(matched_tier=None, unit_price=None, plate_fee=0, total_price=None, sku_id=None,
                    min_qty_warning=f"厂里烫金 {tiers[0]['min_qty']} 个起订", tiers=tiers)
    service = tier["services"][order.sides - 1 if small else 0]
    if service.get("error"):
        raise ValueError(service["error"])
    sku = color.sku_id if small and color else None
    blank = next((s for s in project["skus"] if s["id"] == sku), None)
    if sku and not blank:
        raise ValueError("该空白袋 SKU 已失效，请重新配置")
    if blank and blank["bag_style"] != order.bag_style:
        raise ValueError("当前颜色关联了其他袋型的库存，请添加相应袋型的颜色")
    face = ("单面" if order.sides == 1 else "正反双面") if small else "满版含正背"
    title = f"{project['name']} · {STYLES[order.bag_style]} · {face}"
    unit = service["retail_price"]
    stock = blank["is_stock_item"] if blank else 0
    return dict(title=title, project_code=order.project_code, is_stock_item=stock,
                sku_id=sku if small else service["sku_id"], matched_tier=tier, tiers=tiers,
                pricing_sku_id=service["sku_id"], pricing_sku_no=service["sku_no"], unit_price=unit,
                plate_fee=0, total_price=float(Decimal(str(unit)) * order.qty))


def sales_line(items, item):
    order = Selection.model_validate(item["making"])
    result = calculate(items, order)
    if not order.color_name or not result["matched_tier"] or not result["total_price"]:
        raise ValueError("请检查制作颜色、数量和报价")
    if not result["sku_id"]:
        raise ValueError("请先为当前颜色关联空白袋 SKU")
    if (order.qty != item.get("buy_number") or result["unit_price"] != item.get("price")
            or result["total_price"] != item.get("making_total") or result["sku_id"] != item.get("product_id")):
        raise ValueError("制作报价或库存关联已变化，请重新加入订单")
    return result
