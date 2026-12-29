"""Independent processing services. Model links are read from existing pouch bindings."""
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
import json
import re

from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator

from . import flat_design, pouch, pouch_config as pc

PREFIX = "making_project_v1_"
SMALL = "pouch_hotstamp_small"
FACTORY = "pouch_hotstamp_factory"
UV = "pouch_uv"
BATCH = "pouch_hotstamp_small_batch"
POUCH_FINISH = {SMALL: "flat", UV: "uv_color", BATCH: "hotstamp_foil", FACTORY: "hotstamp_foil"}
SIDES_PRICING = (SMALL, BATCH)
WRAP = "shrink_wrap"
BAG_UV = "bag_uv"
LABEL = "label_print"
TEA_MACHINE = "tea_packing_machine"
TEA_MANUAL = "tea_packing_manual"
TEA_CODES = (TEA_MACHINE, TEA_MANUAL)
UNIT_TIERS = (*TEA_CODES, LABEL)
Price = Annotated[float, Field(ge=0, le=9999999999.99, multiple_of=.01)]
Weight = Annotated[float, Field(ge=0, lt=1_000_000_000, multiple_of=.001)]


class SmallTier(pc.Tier):
    single_side_price: Price
    double_side_price: Price


class UnitTier(pc.Tier):
    unit_price: Price


class FactoryTier(UnitTier):
    # unit_price remains the single-color price for legacy settings and clients.
    double_color_price: Price = 0
    triple_color_price: Price = 0


class TeaTier(pc.Record):
    min_qty: Weight
    unit_price: Price


class Options(pc.Record):
    enabled: bool

    @model_validator(mode="after")
    def normalize(self):
        self.tiers.sort(key=lambda t: t.min_qty)
        if len({t.min_qty for t in self.tiers}) != len(self.tiers):
            raise ValueError("起订数量不能重复")
        if isinstance(self, FactoryOptions):
            self.min_qty = self.tiers[0].min_qty
        if not isinstance(self, TeaOptions):
            for i, tier in enumerate(self.tiers):
                tier.max_qty = self.tiers[i+1].min_qty - 1 if i+1 < len(self.tiers) else None
        return self


class SmallOptions(Options):
    safe_inset_mm: pc.Amount = 5
    colors: list[pc.Blank]
    tiers: list[SmallTier] = Field(min_length=1)


class FactoryOptions(Options):
    safe_inset_mm: pc.Amount = 5
    allow_custom_color: bool = True
    colors: list[pc.Ink]
    min_qty: pc.Quantity | None = None
    tiers: list[UnitTier] = Field(min_length=1)


class HotstampOptions(FactoryOptions):
    tiers: list[FactoryTier] = Field(min_length=1)


class BatchOptions(FactoryOptions):
    tiers: list[SmallTier] = Field(min_length=1)


class TeaOptions(Options):
    unit: str = Field(min_length=1, max_length=12)
    note: str = Field(default="", max_length=500)
    tiers: list[TeaTier] = Field(min_length=1)


class LabelOptions(Options):
    unit: str = Field(min_length=1, max_length=12)
    note: str = Field(default="", max_length=500)
    tiers: list[UnitTier] = Field(min_length=1)


class ServiceSpec(pc.Record):
    code: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=60)
    unit_price: Price


class SpecOptions(pc.Record):
    enabled: bool
    unit: str = Field(min_length=1, max_length=12)
    note: str = Field(default="", max_length=500)
    specs: list[ServiceSpec] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_specs(self):
        if len({s.code for s in self.specs}) != len(self.specs):
            raise ValueError("规格编号不能重复")
        if len({s.name for s in self.specs}) != len(self.specs):
            raise ValueError("规格名称不能重复")
        return self


class SpecSettings(pc.Record):
    config: SpecOptions


class SpecSelection(pc.Record):
    project_code: Literal[WRAP, BAG_UV]
    spec_code: str = Field(min_length=1, max_length=64)
    spec_name: str | None = None
    qty: pc.Quantity = Field(le=999_999_999)
    unit: str | None = None
    note: str = Field(default="", max_length=500)


DEFAULT_SPECS = {
    WRAP: [("three", "3小盒"), ("six", "6小盒"), ("half", "半斤"), ("single", "单独小盒子")],
    BAG_UV: [("single", "单面UV"), ("double", "双面UV")],
}
PROJECTS = {SMALL: ("店里烫金", SmallOptions), FACTORY: ("大批量烫金", HotstampOptions),
            TEA_MACHINE: ("机器包茶", TeaOptions), TEA_MANUAL: ("手工包茶", TeaOptions),
            WRAP: ("烫膜", SpecOptions), BAG_UV: ("提袋UV", SpecOptions), LABEL: ("标签", LabelOptions),
            UV: ("UV泡袋", FactoryOptions), BATCH: ("小批量烫金", BatchOptions)}
DEFAULT_TIERS = {
    SMALL: [dict(min_qty=1, single_side_price=.25, double_side_price=.30),
            dict(min_qty=500, single_side_price=.20, double_side_price=.25)],
    UV: [dict(min_qty=1, unit_price=0)],
    BATCH: [dict(min_qty=1, single_side_price=0, double_side_price=0)],
    FACTORY: [dict(min_qty=n, unit_price=p) for n, p in
              [(1000, .56), (2000, .38), (3000, .30), (5000, .23), (10000, .18)]],
    TEA_MACHINE: [dict(min_qty=0, unit_price=3)],
    TEA_MANUAL: [dict(min_qty=0, unit_price=0)],
    LABEL: [dict(min_qty=1, unit_price=5), dict(min_qty=20, unit_price=4)],
}
STYLES = {"center_seal": "15CM 中封泡袋", "side_seal": "15CM 侧封泡袋"}


class LabelSettings(pc.Record):
    config: LabelOptions


class LabelSelection(pc.Record):
    project_code: Literal[LABEL]
    qty: pc.Quantity = Field(le=999_999_999)
    note: str = Field(default="", max_length=500)
    unit: str | None = None
    unit_price: Price | None = None

    @field_validator("unit_price", mode="before")
    @classmethod
    def validate_label_price(cls, value):
        if (type(value) not in (int, float) or not 0 < value < 10_000_000_000
                or Decimal(str(value)).as_tuple().exponent < -2):
            raise ValueError("标签单价必须为正数，最多两位小数")
        return value


class TeaSettings(pc.Record):
    config: TeaOptions


class TeaSelection(pc.Record):
    project_code: Literal[TEA_MACHINE, TEA_MANUAL]
    qty: Weight = Field(gt=0)
    note: str = Field(default="", max_length=500)
    unit: str | None = None


class Settings(pc.Record):
    bag_styles: list[str] = Field(min_length=1)
    config: dict


class Selection(pc.Record):
    project_code: str
    bag_style: str
    color_name: str = Field(default="", max_length=60)
    sides: int = Field(ge=1, le=2)
    qty: pc.Quantity = Field(le=999_999_999)


class FactorySelection(Selection):
    color_count: int = Field(default=1, strict=True, ge=1, le=3)


FACTORY_COLORS = {
    1: ("单色", "unit_price"),
    2: ("双色", "double_color_price"),
    3: ("三色", "triple_color_price"),
}


def selection(raw):
    code = raw.get("project_code") if isinstance(raw, dict) else None
    if code in (WRAP, BAG_UV):
        return SpecSelection.model_validate(raw)
    if code == LABEL:
        return LabelSelection.model_validate(raw)
    if code == FACTORY:
        return FactorySelection.model_validate(raw)
    model = TeaSelection if code in TEA_CODES else Selection
    return model.model_validate(raw)


def validate(code, raw, skus):
    if code in DEFAULT_SPECS:
        return SpecSettings.model_validate(raw).model_dump()
    if code == LABEL:
        return LabelSettings.model_validate(raw).model_dump()
    if code in TEA_CODES:
        return TeaSettings.model_validate(raw).model_dump()
    if code not in PROJECTS:
        raise ValueError("未知加工服务")
    data = Settings.model_validate(raw)
    if not set(data.bag_styles) <= STYLES.keys() or len(set(data.bag_styles)) != len(data.bag_styles):
        raise ValueError("请选择有效且不重复的袋型")
    cfg = PROJECTS[code][1].model_validate(data.config)
    names = [c.name for c in cfg.colors]
    if len(names) != len(set(names)) or any(len(n) > 60 for n in names):
        raise ValueError("色名不能重复或超过 60 字")
    if code == SMALL and cfg.enabled and not names:
        raise ValueError("请添加可用颜色")
    if code == SMALL and any(c.sku_id and c.sku_id not in skus for c in cfg.colors):
        raise ValueError("请关联有效的空白袋 SKU")
    return dict(bag_styles=data.bag_styles, config=cfg.model_dump())


def projects(cur, save=None, actor=None, lock=False):
    from src.engine.native_db import NativeDBClient
    from . import model_proof as proof

    cur.execute(proof.BOUND + proof.ACTIVE + "AND sp.status='active' ORDER BY a.id DESC", ())
    models, skus, defaults = {}, {}, None
    def add_sku(sku, bag_style):
        color = (sku["color"] or "").strip()
        if not color or color == "默认颜色":
            color = re.sub(r"^\s*(?:【[^】]+】|\[[^\]]+\])", "", sku["title"] or "").strip()
        skus[sku["id"]] = dict(id=sku["id"], sku_no=sku["sku_no"], color=color, bag_style=bag_style,
                               is_stock_item=int(NativeDBClient._sku_tracks_inventory(sku)))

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
            add_sku(sku, bag_style)
        if defaults is None or bag_style == "center_seal":
            defaults = config
    # Model bindings take precedence. Catalog-only blanks fit either seal style.
    cur.execute("""SELECT s.id,s.sku_no,s.color,s.inventory_policy,s.is_stock_item,sp.product_type,sp.title
                   FROM product_sku s JOIN product_spu sp ON sp.id=s.spu_id
                   WHERE sp.product_type='bag' AND sp.deleted_at IS NULL AND s.deleted_at IS NULL
                   AND sp.status='active' AND s.status='active' AND s.is_listed=1
                   AND (sp.title LIKE %s OR sp.title LIKE %s) ORDER BY s.sku_no,s.id""",
                ("%纯色泡袋%", "%空白泡袋%"))
    for sku in cur.fetchall():
        if sku["id"] not in skus:
            add_sku(sku, "")
    if defaults is None:
        defaults = pc.resolve(dict(title=""), [], {})
    if not defaults.small_machine.colors:
        defaults.small_machine.colors = [pc.Blank(name="胭脂红", hex="#A33241"), pc.Blank(name="米杏白", hex="#E9D9BB")]
    if all(c.sku_id for c in defaults.small_machine.colors):
        names = {c.name for c in defaults.small_machine.colors}
        if "原色（未关联）" not in names:
            defaults.small_machine.colors.append(pc.Blank(name="原色（未关联）", hex="#F0EBDF"))

    def read_setting(code):
        cur.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s" +
                    (" FOR UPDATE" if lock or save else ""), (PREFIX + code,))
        return (cur.fetchone() or {}).get("setting_value")

    def write_setting(code, name, old, data):
        key = PREFIX + code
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
        return value

    # Lock in the same order for settings changes and final sales validation.
    shared_raw = read_setting("pouch_common")
    records = {code: read_setting(code) for code in PROJECTS}
    shared = proof.decode(shared_raw, {})
    if not shared:
        # Legacy records remain untouched on read. Keep every previously enabled style.
        store = proof.decode(records[SMALL], {})
        factory = proof.decode(records[FACTORY], {})
        styles = store.get("bag_styles", []) + factory.get("bag_styles", [])
        shared = dict(bag_styles=list(dict.fromkeys(styles)) or list(STYLES),
                      safe_inset_mm=store.get("config", {}).get("safe_inset_mm", defaults.small_machine.safe_inset_mm))
        ink = factory.get("config", {})
        default_ink = defaults.factory_print.model_dump()
        for field in ("colors", "allow_custom_color"):
            shared[field] = ink.get(field, default_ink[field])

    if save:
        code, raw = save
        data = validate(code, raw, skus)
        if code in POUCH_FINISH:
            config = data["config"]
            shared["bag_styles"] = data.pop("bag_styles")
            inset = config.pop("safe_inset_mm")
            if "safe_inset_mm" in raw["config"]:
                shared["safe_inset_mm"] = inset
            if code != SMALL:
                for field in ("colors", "allow_custom_color"):
                    shared[field] = config.pop(field)
            if shared != proof.decode(shared_raw, {}):
                write_setting("pouch_common", "泡袋公共配置", shared_raw, shared)
        records[code] = write_setting(code, PROJECTS[code][0], records[code], data)

    result = []
    for code, (name, _) in PROJECTS.items():
        old = records[code]
        if code in DEFAULT_SPECS:
            specs = [dict(code=k, name=n, unit_price=0) for k, n in DEFAULT_SPECS[code]]
            data = proof.decode(old, dict(config=dict(enabled=True, unit="个", specs=specs)))
            result.append(dict(code=code, name=name, saved=bool(old), **validate(code, data, skus)))
            continue
        # Carry forward a single-service configuration only until the first machine save.
        if code == TEA_MACHINE and not old:
            for legacy in ("tea", "tea_packing"):
                cur.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s", (PREFIX + legacy,))
                old = (cur.fetchone() or {}).get("setting_value")
                if old:
                    break
        if code in UNIT_TIERS:
            data = proof.decode(old, dict(config=dict(enabled=True, unit="张" if code == LABEL else "斤")))
            extra = {}
        else:
            cfg = defaults.small_machine if code == SMALL else defaults.factory_print
            data = proof.decode(old, dict(config=cfg.model_dump(exclude={"tiers", "min_qty"})))
            data["bag_styles"] = shared["bag_styles"]
            data["config"]["safe_inset_mm"] = shared["safe_inset_mm"]
            if code != SMALL:
                data["config"].update(colors=shared["colors"], allow_custom_color=shared["allow_custom_color"])
            if code in (UV, BATCH) and not old:
                data["config"]["enabled"] = True
            extra = dict(category="pouch", allows_side=code != SMALL, craft_finish=POUCH_FINISH[code],
                         uses_store_blank_bag=code == SMALL, supports_sides_pricing=code in SIDES_PRICING,
                         models=models, skus=list(skus.values()) if code == SMALL else [])
        # Earlier settings may contain just the palette, or legacy factory plate fees.
        config = data["config"]
        config.setdefault("tiers", DEFAULT_TIERS[code])
        if code == FACTORY:
            config["tiers"] = [{k: v for k, v in t.items() if k != "plate_fee"} for t in config["tiers"]]
        data["config"] = PROJECTS[code][1].model_validate(config).model_dump()
        result.append(dict(code=code, name=name, saved=bool(old), tiers=data["config"]["tiers"], **extra, **data))
    return result


def amount(price, qty):
    total = (Decimal(str(price)) * Decimal(str(qty))).quantize(Decimal(".01"), rounding=ROUND_HALF_UP)
    if total >= 10_000_000_000:
        raise ValueError("加工服务金额超出范围")
    return total


def calculate(items, order, draft=None):
    project = next((p for p in items if p["code"] == order.project_code), None)
    if not project:
        raise ValueError("未知加工服务")
    code = order.project_code
    data = validate(code, draft, {s["id"] for s in project.get("skus", [])}) if draft is not None else project
    cfg = PROJECTS[code][1].model_validate(data["config"])
    if not cfg.enabled:
        raise ValueError("此加工服务已停用")
    if code in DEFAULT_SPECS:
        spec = next((s for s in cfg.specs if s.code == order.spec_code), None)
        if not spec or (order.spec_name is not None and order.spec_name != spec.name):
            raise ValueError(f"{project['name']}规格已变更，请重新选择")
        if order.unit is not None and order.unit != cfg.unit:
            raise ValueError("计价单位已变化，请重新加入订单")
        if spec.unit_price <= 0:
            raise ValueError("该规格暂未设置单价，请先在加工服务页设置价格")
        return dict(project_code=code, title=f"{project['name']}（{spec.name}） · 按{cfg.unit}计价",
                    matched_spec=spec.model_dump(), unit=cfg.unit, unit_price=spec.unit_price,
                    total_price=float(amount(spec.unit_price, order.qty)), note=order.note,
                    sku_id=None, is_stock_item=0)
    tiers = data["config"]["tiers"]
    tier = next((t for t in reversed(tiers) if order.qty >= t["min_qty"]), None)
    unit = cfg.unit if code in UNIT_TIERS else "个"
    if not tier:
        return dict(matched_tier=None, unit_price=None, plate_fee=0, total_price=None, sku_id=None,
                    min_qty_warning=f"{project['name']} {tiers[0]['min_qty']} {unit}起订", tiers=tiers)
    small = code == SMALL
    field = ("single_side_price" if order.sides == 1 else "double_side_price") if code in SIDES_PRICING else "unit_price"
    service = project["name"]
    if code == FACTORY:
        color_label, field = FACTORY_COLORS[order.color_count]
        service += f"（{color_label}）"
    price = order.unit_price if code == LABEL and order.unit_price is not None else tier[field]
    if price <= 0:
        raise ValueError(f"{service}暂未设置单价，请先在加工服务页设置价格")
    total = amount(price, order.qty)
    result = dict(project_code=code, matched_tier=tier, tiers=tiers, unit_price=price,
                  plate_fee=0, total_price=float(total))
    if code in UNIT_TIERS:
        if total == 0:
            raise ValueError("包茶金额不足一分，请增加数量")
        if order.unit is not None and order.unit != unit:
            raise ValueError("计价单位已变化，请重新加入订单")
        title = project["name"] if code == LABEL else f"{project['name']} · 按{unit}计价"
        return dict(result, title=title, unit=unit, note=order.note, sku_id=None, is_stock_item=0)
    if order.bag_style not in data["bag_styles"]:
        raise ValueError("此项目未启用该袋型")
    color = next((c for c in cfg.colors if c.name == order.color_name), None)
    if order.color_name and not color and (small or not cfg.allow_custom_color):
        raise ValueError("请选择该加工服务的颜色")
    sku = color.sku_id if small and color else None
    blank = next((s for s in project["skus"] if s["id"] == sku), None)
    if sku and not blank:
        raise ValueError("该空白袋 SKU 已失效，请重新配置")
    if blank and blank["bag_style"] and blank["bag_style"] != order.bag_style:
        raise ValueError("当前颜色关联了其他袋型的库存，请添加相应袋型的颜色")
    parts = [project["name"]]
    if code in SIDES_PRICING:
        parts.append("单面" if order.sides == 1 else "双面")
    if code == FACTORY:
        parts.append(color_label)
    if order.color_name:
        parts.append(order.color_name)
    title = f"定制泡袋（{'·'.join(parts)}）"
    return dict(result, title=title, color_name=order.color_name, bag_style=STYLES[order.bag_style],
                sku_id=sku if small else 0,
                is_stock_item=blank["is_stock_item"] if blank else 0)


def sales_line(items, item):
    order = selection(item["making"])
    result = calculate(items, order)
    if result["total_price"] is None or (order.project_code == SMALL and not order.color_name):
        raise ValueError("请检查加工服务的颜色、数量和报价")
    if order.project_code == SMALL and not result["sku_id"]:
        raise ValueError("请先为当前颜色关联空白袋 SKU")
    if order.project_code == LABEL and type(item.get("price")) not in (int, float):
        raise ValueError("标签单价无效")
    if (order.qty != item.get("buy_number") or result["unit_price"] != item.get("price")
            or result["total_price"] != item.get("making_total")
            or (result["sku_id"] or 0) != (item.get("product_id") or 0)):
        raise ValueError("加工服务报价或库存关联已变化，请重新加入订单")
    return result
