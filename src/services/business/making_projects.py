"""Standalone printing projects. Model links are read from existing pouch bindings."""
from datetime import datetime
from decimal import Decimal
import json

from pydantic import Field

from . import flat_design, pouch, pouch_config as pc

PREFIX = "making_project_v1_"
SMALL = "pouch_hotstamp_small"
FACTORY = "pouch_hotstamp_factory"
PROJECTS = {SMALL: ("小机器烫金泡袋", pc.Machine), FACTORY: ("厂家烫金泡袋", pc.Factory)}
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
    for tier in cfg.tiers:
        for key, value in tier.model_dump().items():
            if key.endswith(("price", "fee")) and Decimal(str(value)).as_tuple().exponent < -2:
                raise ValueError("订单单价和版费最多保留两位小数")
    return dict(bag_styles=data.bag_styles, config=cfg.model_dump())


def projects(cur, save=None, actor=None, lock=False):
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
        cur.execute("""SELECT id,sku_no,color FROM product_sku WHERE spu_id=%s AND deleted_at IS NULL
                       AND status='active' AND is_listed=1 ORDER BY id""", (row["spu_id"],))
        variants = list(cur.fetchall())
        palette = flat_design.palette(None, proof.decode(row["model_config"], {}), [s["id"] for s in variants])
        config = pc.resolve(row, variants, palette, seal_style=family.get("sealStyle"))
        bag_style = family["sealStyle"] if family.get("sealStyle") == "side_seal" else config.seal_style
        models.setdefault(bag_style, dict(asset_id=row["id"], spu_id=row["spu_id"], url=row["url"]))
        for sku in variants:
            skus[sku["id"]] = dict(sku, bag_style=bag_style)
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
        result.append(dict(code=code, name=name, models=models, saved=bool(old),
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
    result = pc.channel_quote(cfg, order)
    sku = color.sku_id if small and color else None
    if sku and not any(s["id"] == sku for s in project["skus"]):
        raise ValueError("该空白袋 SKU 已失效，请重新配置")
    if sku and not any(s["id"] == sku and s["bag_style"] == order.bag_style for s in project["skus"]):
        raise ValueError("当前颜色关联了其他袋型的库存，请选择未关联色或添加相应袋型的颜色")
    face = ("单面" if order.sides == 1 else "正反双面") if small else "满版含正背"
    title = f"{project['name']} · {STYLES[order.bag_style]} · {face}"
    if result["plate_fee"]:
        title += f" · 含版费 ¥{result['plate_fee']:g}"
    return dict(result, title=title, sku_id=sku)


def sales_line(items, item):
    order = Selection.model_validate(item["making"])
    result = calculate(items, order)
    if not order.color_name or not result["matched_tier"] or not result["total_price"]:
        raise ValueError("请检查制作颜色、数量和报价")
    if (order.qty != item.get("buy_number") or result["unit_price"] != item.get("price")
            or result["total_price"] != item.get("making_total") or (result["sku_id"] or 0) != item.get("product_id")):
        raise ValueError("制作报价或库存关联已变化，请重新加入订单")
    return result