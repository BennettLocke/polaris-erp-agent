"""SPU-scoped printing options for validated pouch bindings only."""
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import flat_design, pouch
from .packaging_v3 import SEAL_CODE

PREFIX = "pouch_config_v1_"
Quantity = Annotated[int, Field(gt=0, le=2147483647)]
Amount = Annotated[float, Field(ge=0, le=100000000)]
Name = Annotated[str, Field(min_length=1, max_length=80)]


class Record(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class Color(Record):
    name: Name
    hex: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")


class Blank(Color):
    sku_id: int | None = Field(default=None, gt=0)
    stock_hint: str = Field(default="", max_length=120)


class Ink(Color):
    note: str = Field(default="", max_length=120)


class Tier(Record):
    min_qty: Quantity
    max_qty: Quantity | None = None


class MachineTier(Tier):
    single_side_price: Amount
    double_side_price: Amount


class FactoryTier(Tier):
    unit_price: Amount
    plate_fee: Amount = 0


class Channel(Record):
    enabled: bool

    @model_validator(mode="after")
    def ordered(self):
        last = 0
        for tier in self.tiers:
            if last is None or tier.min_qty <= last or (
                    tier.max_qty is not None and tier.max_qty < tier.min_qty):
                raise ValueError("数量档须递增且不能重叠，无上限档只能放在最后")
            last = tier.max_qty
        if self.enabled and not self.tiers:
            raise ValueError("已启用的工艺至少需要一档价格")
        return self


class Machine(Channel):
    safe_inset_mm: Amount = 5
    colors: list[Blank]
    tiers: list[MachineTier]


class Factory(Channel):
    min_qty: Quantity = 3000
    allow_custom_color: bool = True
    colors: list[Ink]
    tiers: list[FactoryTier]


class Config(Record):
    seal_style: str = Field(pattern=SEAL_CODE)
    small_machine: Machine
    factory_print: Factory


class Order(Record):
    spu_id: int = Field(gt=0)
    channel: Literal["small_machine", "factory_print"]
    sides: int = Field(ge=1, le=2)
    qty: Quantity
    draft: Config | None = None


def resolve(row, skus, palette, seal_style=None):
    from .model_proof import decode
    _, family = pouch.unpack(decode(row.get("materials_json"), []))
    v3 = family.get("schemaVersion") in (3, 4) and family["modelFamily"] == "pouch"
    if v3:
        seal_style = family["sealStyle"]
    raw = row.get("pouch_value")
    if raw is not None:
        saved = Config.model_validate_json(raw) if isinstance(raw, str) else Config.model_validate(raw)
        if v3:
            saved.seal_style = seal_style
        return saved
    if not seal_style:
        seal_style = family.get("sealStyle", "center_seal")
    if not v3 and "侧封" in (row.get("title") or ""):
        seal_style = "side_seal"
    return Config(
        seal_style=seal_style,
        small_machine=Machine(enabled=True, colors=[
            Blank(name=s["color"] or s["sku_no"], hex=palette[str(s["id"])], sku_id=s["id"])
            for s in skus if str(s["id"]) in palette
        ], tiers=[
            MachineTier(min_qty=1, max_qty=499, single_side_price=.65, double_side_price=.85),
            MachineTier(min_qty=500, max_qty=999, single_side_price=.55, double_side_price=.75),
            MachineTier(min_qty=1000, single_side_price=.45, double_side_price=.60),
        ]),
        factory_print=Factory(enabled=True, colors=[
            Ink(name="松针绿", hex="#29594C", note="哑膜"),
            Ink(name="琥珀金", hex="#C08C44", note="金属专色"),
            Ink(name="深海蓝", hex="#25476B", note="哑膜"),
        ], tiers=[
            FactoryTier(min_qty=3000, max_qty=4999, unit_price=.32, plate_fee=300),
            FactoryTier(min_qty=5000, max_qty=9999, unit_price=.28, plate_fee=200),
            FactoryTier(min_qty=10000, unit_price=.23),
        ]))


def settings(db, spu_id, body=None, actor=None):
    from . import model_proof as proof

    key = PREFIX + str(spu_id)
    lock = " FOR UPDATE" if body is not None else ""
    with db.transaction() as cur:
        cur.execute(proof.BOUND + proof.ACTIVE + "AND b.spu_id=%s" + lock, (spu_id,))
        row = cur.fetchone()
        family = pouch.unpack(proof.decode(row["materials_json"], []))[1] if row else {}
        if family.get("modelFamily") != "pouch":
            raise ValueError("请先保存定制泡袋模型绑定")
        cur.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s" + lock, (key,))
        row["pouch_value"] = (cur.fetchone() or {}).get("setting_value")
        cur.execute("""SELECT id,sku_no,color FROM product_sku WHERE spu_id=%s AND deleted_at IS NULL
                       AND status='active' AND is_listed=1 ORDER BY sku_no,id""", (spu_id,))
        skus = cur.fetchall()
        ids = {s["id"] for s in skus}
        if body is None:
            palette = flat_design.palette(None, proof.decode(row["model_config"], {}), ids)
            config = resolve(row, skus, palette)
        else:
            config = body
            if family.get("schemaVersion") in (3, 4) and config.seal_style != family["sealStyle"]:
                raise ValueError("封口类型须与 V3 泡袋模型一致")
            if family.get("schemaVersion") not in (3, 4) and config.seal_style not in pouch.SPECS:
                raise ValueError("封口类型须与旧版泡袋模型一致")
            if any(c.sku_id is not None and c.sku_id not in ids for c in config.small_machine.colors):
                raise ValueError("关联的空白袋 SKU 不属于当前商品或已下架")
            encoded = config.model_dump_json()
            now = datetime.now()
            cur.execute("""INSERT INTO system_setting
                (setting_key,setting_value,note,updated_by_user_id,created_at,updated_at)
                VALUES (%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE
                setting_value=VALUES(setting_value),updated_by_user_id=VALUES(updated_by_user_id),
                updated_at=VALUES(updated_at)""", (key, encoded, "定制泡袋", actor, now, now))
            cur.execute("""INSERT INTO system_setting_log
                (setting_key,old_value,new_value,changed_by_user_id,created_at) VALUES (%s,%s,%s,%s,%s)""",
                        (key, row["pouch_value"], encoded, actor, now))
        return config, dict(title=row["title"], asset_id=row["id"], skus=skus,
                            saved=body is not None or row["pouch_value"] is not None)


def quote(config, order):
    return channel_quote(getattr(config, order.channel), order)


def channel_quote(channel, order):
    if not channel.enabled:
        raise ValueError("此工艺已停用")
    if isinstance(channel, Factory) and order.qty < channel.min_qty:
        return dict(matched_tier=None, unit_price=None, plate_fee=0, total_price=None,
                    min_qty_warning=f"大厂满版印 {channel.min_qty} 个起订")
    for tier in channel.tiers:
        if order.qty < tier.min_qty or (tier.max_qty is not None and order.qty > tier.max_qty):
            continue
        if isinstance(tier, FactoryTier):
            unit, fee = tier.unit_price, tier.plate_fee
        else:
            unit = tier.single_side_price if order.sides == 1 else tier.double_side_price
            fee = 0
        total = Decimal(str(unit)) * order.qty + Decimal(str(fee))
        return dict(matched_tier=tier.model_dump(), unit_price=unit, plate_fee=fee,
                    total_price=float(total.quantize(Decimal(".01"), rounding=ROUND_HALF_UP)))
    raise ValueError("数量未命中价格档，请检查阶梯范围")
