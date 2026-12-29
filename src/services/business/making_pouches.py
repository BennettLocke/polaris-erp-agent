"""Service-owned V3 pouch assets. No product, SKU or product binding is written."""
from dataclasses import dataclass
from datetime import datetime
import json

from . import packaging_v3, pouch


@dataclass(frozen=True)
class Spec:
    # Stable, projection-only numeric identities for Studio's existing SPU/variant fields.
    studio_id: int
    label: str
    seal: str
    dimensions: tuple[int, int, int]
    back: tuple[float, float]


SPECS = {
    "center_seal": Spec(2000000001, "15CM 中封泡袋", "center_seal", (55, 25, 150), (22.5, 27.5)),
    "side_seal": Spec(2000000002, "15CM 侧封泡袋", "side_seal", (55, 25, 150), (39, 11)),
    "center_seal_11cm": Spec(2000000003, "11CM 中封泡袋", "center_seal", (52, 20, 110), (21, 26)),
    "side_seal_11cm": Spec(2000000004, "11CM 侧封泡袋", "side_seal", (52, 20, 110), (36, 11)),
    "center_seal_13cm_wide": Spec(2000000005, "13CM 宽版中封泡袋", "center_seal", (65, 25, 130), (27.5, 32.5)),
    "side_seal_13cm_wide": Spec(2000000006, "13CM 宽版侧封泡袋", "side_seal", (65, 25, 130), (49, 11)),
}
PREFIX = "making_pouch_model_v1_"
FILM = [0, 1, 2, 3, 4, 5]


def validate(style, asset):
    spec = SPECS.get(style)
    if not spec or asset.get("schemaVersion") != 3 or asset.get("packageType") != "pouch":
        raise ValueError("请选择对应袋型的 V3 标准版泡袋")
    w, d, h = spec.dimensions
    areas = asset["designRegions"]
    if (asset["sealStyle"] != spec.seal or asset.get("flat_mm") != [w, h] or asset.get("gusset_mm") != d
            or asset.get("fin", {}).get("width_mm") != 5
            or asset["fin"].get("back_layout_mm") != [spec.back[0], 5, spec.back[1]]
            or [(a["widthMm"], a["heightMm"]) for a in areas] != [(x, h) for x in (w, *spec.back, d, d)]
            or [a["materialIndex"] for a in areas] != [0, 1, 2, 3, 7]
            or not set(FILM) <= set(asset["paperFinish"]["skuMaterials"])):
        raise ValueError(f"封口、尺寸、材质或五面设计区与{spec.label}不匹配")


def load(cur):
    from .model_proof import decode

    keys = tuple(PREFIX + s for s in SPECS)
    cur.execute("SELECT setting_key,setting_value FROM system_setting WHERE setting_key IN ("
                + ",".join(["%s"] * len(keys)) + ")", keys)
    bindings = {r["setting_key"][len(PREFIX):]: decode(r["setting_value"], {}) for r in cur.fetchall()}
    if not bindings:
        return {}
    ids = tuple(b["asset_id"] for b in bindings.values())
    cur.execute("SELECT * FROM product_model_asset WHERE deleted_at IS NULL AND id IN ("
                + ",".join(["%s"] * len(ids)) + ")", ids)
    assets = {a["id"]: a for a in cur.fetchall()}
    result = {}
    for style, spec in SPECS.items():
        binding = bindings.get(style)
        if not binding or not (row := assets.get(binding["asset_id"])):
            continue
        stored = decode(row["materials_json"], {})
        if stored.get("making_style") != style:
            raise ValueError("泡袋模型归属异常")
        materials, meta = pouch.unpack(stored)
        # Slot 7 is the right gusset's UV0 artwork target, not part of the tint whitelist.
        meta.update(auto_material_indices=FILM, linkedMaterialIndices=FILM)
        config = packaging_v3.defaults(dict(meta, id=row["id"]))
        key = str(spec.studio_id)
        config.update(sku_colors={key: meta["paperFinish"]["base"]}, default_sku_key=key, pouch_shared_side=False)
        result[style] = dict(row, **meta, materials=materials, title=spec.label, spu_id=spec.studio_id,
                             model_config=config, previous_ids=binding["previous_ids"], asset_created=row["created_at"])
    return result


def model(style, row):
    spec = SPECS[style]
    return dict(style_code=style, label=spec.label, seal_style=spec.seal, asset_id=row["id"],
                id=row["id"], modelFamily="pouch", sealStyle=spec.seal, auto_config=row["model_config"],
                materials=row["materials"], animation_count=row["animation_count"], auto_material_indices=FILM,
                model_asset_id=row["id"], spu_id=spec.studio_id, url=row["url"], sku_ids=[spec.studio_id],
                sku_colors=row["model_config"]["sku_colors"], dimensions_mm=list(spec.dimensions),
                material_indices=FILM, default_color=row["paperFinish"]["base"], file_name=row["file_name"],
                byte_size=row["byte_size"], sha256=row["sha256"], designRegions=row["designRegions"],
                flat_mm=row["flat_mm"], gusset_mm=row["gusset_mm"], fin=row["fin"], schemaVersion=3)


def bind(cur, style, asset, actor, *, apply, expected=None):
    """Seed once, or replace a specific revision. Preserve all published assets."""
    from .model_proof import decode

    validate(style, asset)
    key = PREFIX + style
    cur.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s FOR UPDATE", (key,))
    raw = (cur.fetchone() or {}).get("setting_value")
    binding = decode(raw, {})
    current = binding.get("asset_id")
    if expected is not None and current != expected:
        raise ValueError("泡袋模型已更新，请刷新后重试")
    history = binding.get("previous_ids", [])
    if current:
        cur.execute("SELECT sha256,materials_json FROM product_model_asset WHERE id=%s AND deleted_at IS NULL FOR UPDATE",
                    (current,))
        old = cur.fetchone()
        if not old or decode(old["materials_json"], {}).get("making_style") != style:
            raise ValueError(f"{style} 绑定异常，请先核查")
        if expected is None or old["sha256"] == asset["sha256"]:
            return None
        history = [*history, current]
    cur.execute("SELECT id FROM product_model_asset WHERE oss_key=%s FOR UPDATE", (asset["oss_key"],))
    if cur.fetchone():
        raise ValueError(f"{style} OSS 路径已被占用，请先核查")
    if not apply:
        return True
    now = datetime.now()
    stored = dict(pouch.pack(asset["materials"], asset), making_style=style)
    cur.execute("""INSERT INTO product_model_asset
        (oss_key,url,file_name,byte_size,sha256,animation_count,materials_json,uploaded_by,created_at,updated_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        (asset["oss_key"], asset["url"], asset["file_name"], asset["byte_size"], asset["sha256"],
         asset["animation_count"], json.dumps(stored, ensure_ascii=False), actor, now, now))
    cur.execute("SELECT id FROM product_model_asset WHERE oss_key=%s", (asset["oss_key"],))
    asset_id = cur.fetchone()["id"]
    encoded = json.dumps(dict(asset_id=asset_id, previous_ids=history))
    if current:
        cur.execute("""UPDATE system_setting SET setting_value=%s,updated_by_user_id=%s,updated_at=%s
                       WHERE setting_key=%s""", (encoded, actor, now, key))
    else:
        cur.execute("""INSERT INTO system_setting
            (setting_key,setting_value,note,updated_by_user_id,created_at,updated_at)
            VALUES (%s,%s,%s,%s,%s,%s)""", (key, encoded, SPECS[style].label, actor, now, now))
    cur.execute("""INSERT INTO system_setting_log
        (setting_key,old_value,new_value,changed_by_user_id,created_at) VALUES (%s,%s,%s,%s,%s)""",
        (key, raw, encoded, actor, now))
    return asset_id
