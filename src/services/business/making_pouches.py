"""Service-owned V3 pouch assets. No product, SKU or product binding is written."""
from dataclasses import dataclass
from datetime import datetime
from io import BytesIO
from uuid import uuid4
import json

from pydantic import Field

from . import packaging_v3, pouch, pouch_config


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
REQUIRED_FILM = frozenset(range(6))
STANDARD_ASSETS = {
    "center_seal": ("3720452d4d99427d9d02518334b7d131", "904400c3569eaee033927959855eb4c4630887d01a4d9f4bcf91675533efc90b"),
    "side_seal": ("84dc9f1a918b44d0b958cd4c616ec00a", "89ea153b49ce6a9df76cb3d0b3bab2c14def6826b139e7b43ff3448b11e4498f"),
    "center_seal_11cm": ("30ef2f35427b49a9be6b1fcb9de95d4a", "a44e4a56c223a6e1fe8a3dc8f212c35744a557ac6f63175771adcce5dd62e9ef"),
    "side_seal_11cm": ("5287459a5bcd4dd9b2ef4b11a14b0706", "fae676344699a3b954954c40321cf8e0ab4d66baebd3f3149452b22cf82b86d3"),
    "center_seal_13cm_wide": ("9637d8da5c104634a5cc690d4f343020", "f6c20791625e9331fd3cfa1a8a5b2f9791ea614683da1beb4dbd2ede50ebaf0c"),
    "side_seal_13cm_wide": ("2f3add81a2b6430b888c105e8a99726f", "d08792c276a649884b3ecb22d3d3291a3b8b1088c7cc932e1a0cfed6f1fa9399"),
}


def film_slots(finish, materials, mesh_slots):
    indices = finish["skuMaterials"]
    allowed = set(mesh_slots).difference(finish.get("fixedMaterials", []), finish.get("liningMaterials", []))
    if (not all(type(i) is int and 0 <= i < len(materials) and i in allowed for i in indices)
            or len(set(indices)) != len(indices) or not REQUIRED_FILM.issubset(indices)):
        raise ValueError("泡袋外膜必须包含实体联动材质槽 0–5，且不能包含固定或辅助槽")
    return list(indices)


def validate(style, asset):
    spec = SPECS.get(style)
    if not spec or asset.get("schemaVersion") not in (3, 4) or asset.get("packageType") != "pouch":
        raise ValueError("请选择对应袋型的 V3 标准版泡袋")
    w, d, h = spec.dimensions
    areas = asset["designRegions"]
    if (asset["sealStyle"] != spec.seal or asset.get("flat_mm") != [w, h] or asset.get("gusset_mm") != d
            or asset.get("fin", {}).get("width_mm") != 5
            or asset["fin"].get("back_layout_mm") != [spec.back[0], 5, spec.back[1]]
            or [(a["widthMm"], a["heightMm"]) for a in areas] != [(x, h) for x in (w, *spec.back, d, d)]
            or [a["materialIndex"] for a in areas] != [0, 1, 2, 3, 7]
            or not REQUIRED_FILM.issubset(asset["paperFinish"]["skuMaterials"])):
        raise ValueError(f"封口、尺寸、材质或五面设计区与{spec.label}不匹配")


REGISTRY = "making_pouch_templates_v1"


def _seed(cur):
    from . import making_projects as mp
    from .model_proof import decode

    def read(code):
        cur.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s", (mp.PREFIX + code,))
        return decode((cur.fetchone() or {}).get("setting_value"), {})

    common = read("pouch_common")
    selected = common.get("bag_styles")
    if selected is None:
        selected = (read(mp.SMALL).get("bag_styles", []) + read(mp.FACTORY).get("bag_styles", [])) or list(mp.STYLES)
    disabled = set(common.get("disabled_styles", []))
    templates = {}
    for index, (style, spec) in enumerate(SPECS.items()):
        templates[style] = dict(bag_style=style, spu_id=spec.studio_id, label=spec.label,
                                dimensions_mm=list(spec.dimensions), seal_style=spec.seal, sort_order=index,
                                enabled=style in selected or (style not in mp.STYLES and style not in disabled))
    return dict(next_spu_id=max(s.studio_id for s in SPECS.values())+1, templates=templates)


def registry(cur, *, lock=False):
    # Keep the original per-style binding and asset envelopes as the only source of
    # GLB metadata. A concurrent initializer must never overwrite allocated IDs.
    sql = "SELECT setting_value FROM system_setting WHERE setting_key=%s"
    cur.execute(sql, (REGISTRY,))
    row = cur.fetchone()
    if not row:
        seed = _seed(cur)
        now = datetime.now()
        cur.execute("""INSERT INTO system_setting (setting_key,setting_value,note,created_at,updated_at)
                       VALUES (%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE setting_key=VALUES(setting_key)""",
                    (REGISTRY, json.dumps(seed, ensure_ascii=False), "加工服务泡袋模板", now, now))
        if not lock:
            return seed
    if lock:
        cur.execute(sql+" FOR UPDATE", (REGISTRY,))
        row = cur.fetchone()
    # Fail closed on malformed settings. Never reset the sequence on decode errors.
    return json.loads(row["setting_value"])


def ordered(data):
    return sorted(data["templates"].values(), key=lambda t: (t["sort_order"], t["spu_id"]))


def inspect(asset):
    if asset.get("schemaVersion") not in (3, 4) or asset.get("packageType") != "pouch":
        raise ValueError("请选择含五面设计区的 V3 标准版泡袋 GLB")
    slots = film_slots(asset["paperFinish"], asset["materials"], asset["mesh_slots"])
    front, left_back, right_back, left, right = asset["designRegions"]
    width, depth, height = front["widthMm"], left["widthMm"], front["heightMm"]
    fin = asset.get("fin", {})
    if (asset.get("flat_mm", [width, height]) != [width, height] or asset.get("gusset_mm", depth) != depth
            or right["widthMm"] != depth or any(a["heightMm"] != height for a in asset["designRegions"])
            or ("back_layout_mm" in fin and fin["back_layout_mm"] !=
                [left_back["widthMm"], fin["width_mm"], right_back["widthMm"]])):
        raise ValueError("泡袋五面尺寸与展开宽高、风琴侧宽或背封布局不一致")
    return dict(dimensions_mm=[width, depth, height], seal_style=asset["sealStyle"],
                default_color=asset["paperFinish"]["base"], designRegions=asset["designRegions"],
                material_indices=slots, linkedMaterialIndices=slots, schemaVersion=asset["schemaVersion"], sha256=asset["sha256"])


def load(cur, *, lock=False, data=None):
    from .model_proof import decode

    data = data or registry(cur, lock=lock)
    keys = tuple(PREFIX + s for s in data["templates"])
    cur.execute("SELECT setting_key,setting_value FROM system_setting WHERE setting_key IN ("
                + ",".join(["%s"] * len(keys)) + ")" + (" FOR UPDATE" if lock else ""), keys)
    bindings = {r["setting_key"][len(PREFIX):]: decode(r["setting_value"], {}) for r in cur.fetchall()}
    if not bindings:
        return {}
    ids = tuple(b["asset_id"] for b in bindings.values())
    cur.execute("SELECT * FROM product_model_asset WHERE deleted_at IS NULL AND id IN ("
                + ",".join(["%s"] * len(ids)) + ")" + (" FOR UPDATE" if lock else ""), ids)
    assets = {a["id"]: a for a in cur.fetchall()}
    result = {}
    for template in ordered(data):
        style = template["bag_style"]
        binding = bindings.get(style)
        if not binding or not (row := assets.get(binding["asset_id"])):
            continue
        stored = decode(row["materials_json"], {})
        if stored.get("making_style") != style:
            raise ValueError("泡袋模型归属异常")
        materials, meta = pouch.unpack(stored)
        # Older validated envelopes predate mesh_slots. Exclude their named guide materials.
        mesh_slots = stored.get("mesh_slots")
        if mesh_slots is None:
            mesh_slots = [m["index"] for m in materials if "定位辅助" not in m.get("name", "")
                          and "guide" not in m.get("name", "").lower()]
        slots = film_slots(meta["paperFinish"], materials, mesh_slots)
        meta.update(auto_material_indices=slots, linkedMaterialIndices=slots, material_indices=slots)
        config = packaging_v3.defaults(dict(meta, id=row["id"]))
        key = str(template["spu_id"])
        color = template.get("default_color", meta["paperFinish"]["base"])
        config.update(sku_colors={key: color}, default_sku_key=key, pouch_shared_side=False)
        result[style] = dict(row, **meta, materials=materials, title=template["label"], spu_id=template["spu_id"],
                             template=template, model_config=config, previous_ids=binding.get("previous_ids", []),
                             asset_created=row["created_at"])
    return result


def model(style, row):
    template = row["template"]
    w, d, h = template["dimensions_mm"]
    config = row["model_config"]
    slots = config["material_indices"]
    return dict(template, thumbnail=template.get("thumbnail"), style_code=style, asset_id=row["id"],
                id=row["id"], modelFamily="pouch",
                sealStyle=template["seal_style"], auto_config=config, materials=row["materials"],
                animation_count=row["animation_count"], auto_material_indices=slots, linkedMaterialIndices=slots,
                model_asset_id=row["id"], url=row["url"], sku_ids=[row["spu_id"]], sku_colors=config["sku_colors"],
                material_indices=slots, default_color=config["sku_colors"][str(row["spu_id"])], file_name=row["file_name"],
                byte_size=row["byte_size"], sha256=row["sha256"], designRegions=row["designRegions"],
                flat_mm=row.get("flat_mm", [w, h]), gusset_mm=row.get("gusset_mm", d), fin=row.get("fin", {}), schemaVersion=row.get("schemaVersion", 3))


def listing(cur):
    data = registry(cur)
    rows = load(cur, data=data)
    items = []
    for template in ordered(data):
        key = template["bag_style"]
        items.append(model(key, rows[key]) if key in rows else dict(template, model_asset_id=None))
    return items


def bind(cur, style, asset, actor, *, apply, expected=None, template=None):
    """Seed once, or replace a specific revision. Preserve all published assets."""
    from .model_proof import decode

    if template is None or style in SPECS:
        validate(style, asset)
    inspect(asset)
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
    stored = dict(pouch.pack(asset["materials"], asset), making_style=style, mesh_slots=asset["mesh_slots"])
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
            VALUES (%s,%s,%s,%s,%s,%s)""", (key, encoded, template["label"] if template else SPECS[style].label, actor, now, now))
    cur.execute("""INSERT INTO system_setting_log
        (setting_key,old_value,new_value,changed_by_user_id,created_at) VALUES (%s,%s,%s,%s,%s)""",
        (key, raw, encoded, actor, now))
    return asset_id


class TemplateFields(pouch_config.Record):
    label: str = Field(min_length=1, max_length=32)
    seal_style: str = Field(pattern=packaging_v3.SEAL_CODE)
    dimensions_mm: list[float] = Field(min_length=3, max_length=3)
    enabled: bool = True
    default_color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")


def check_geometry(values, source):
    if any(values[k] != source[k] for k in ("dimensions_mm", "seal_style")):
        raise ValueError("尺寸或封口类型与 GLB 解析结果不一致，请核对模型")


def upload_fields(style, body, asset, parsed):
    """Reject an invalid form before sending bytes to object storage."""
    if not isinstance(body, dict):
        raise ValueError("请填写泡袋模板配置")
    if style in SPECS:
        validate(style, asset)
    values = {k: parsed[k] for k in ("dimensions_mm", "seal_style", "default_color")}
    values.update(body)
    expected = values.pop("expected_asset_id", None)
    fields = TemplateFields.model_validate(values).model_dump()
    check_geometry(fields, parsed)
    return dict(fields, expected_asset_id=expected)


def save(cur, actor, style, body, asset=None, *, replace=False):
    """Serialize allocations and edits, retaining every allocated key even when disabled."""
    if not isinstance(body, dict):
        raise ValueError("请填写泡袋模板配置")
    body = body.copy()
    data = registry(cur, lock=True)
    old = json.dumps(data, ensure_ascii=False)
    templates = data["templates"]
    if style == "sort":
        keys = body.get("styles")
        if (not isinstance(keys, list) or not all(isinstance(k, str) for k in keys)
                or len(keys) != len(templates) or set(keys) != templates.keys()):
            raise ValueError("模板列表已变更，请刷新后排序")
        for index, key in enumerate(keys):
            templates[key]["sort_order"] = index
    else:
        check_version = asset is not None or "expected_asset_id" in body
        expected = body.pop("expected_asset_id", None)
        if expected is not None and (type(expected) is not int or expected < 1):
            raise ValueError("请检查泡袋模型版本")
        if style is None:
            if not asset:
                raise ValueError("请上传标准版泡袋 GLB")
            spu = data["next_spu_id"]
            style = f"pouch_{spu}"
            if style in templates or spu <= max(t["spu_id"] for t in templates.values()):
                raise ValueError("泡袋编号异常，请核查模板配置")
            data["next_spu_id"] += 1
            template = templates[style] = dict(bag_style=style, spu_id=spu, sort_order=len(templates))
            current = None
        else:
            if style not in templates:
                raise ValueError("未知泡袋模板")
            template = templates[style]
            current = load(cur, data=data, lock=True).get(style)
            if check_version and expected != (current["id"] if current else None):
                raise ValueError("泡袋模型已更新，请刷新后重试")
        existing = model(style, current) if current else template
        fields = {k: v for k, v in existing.items() if k in TemplateFields.model_fields}
        if asset:
            parsed = inspect(asset)
            fields.setdefault("default_color", parsed["default_color"])
            if replace:
                fields["default_color"] = parsed["default_color"]
        elif not current:
            raise ValueError("请先绑定标准版泡袋 GLB")
        updated = TemplateFields.model_validate({**fields, **body}).model_dump()
        check_geometry(updated, parsed if asset else template)
        if asset or existing["default_color"].lower() != updated["default_color"].lower():
            template.pop("thumbnail", None)
        template.update(updated)
        if asset:
            asset.setdefault("flat_mm", [updated["dimensions_mm"][0], updated["dimensions_mm"][2]])
            asset.setdefault("gusset_mm", updated["dimensions_mm"][1])
            if not bind(cur, style, asset, actor, apply=True, expected=expected, template=template):
                raise ValueError("该模型与当前版本相同")
    write_registry(cur, data, actor, old)
    if style == "sort":
        return dict(styles=keys)
    return model(style, load(cur, data=data, lock=True)[style])


def write_registry(cur, data, actor, old):
    now = datetime.now()
    value = json.dumps(data, ensure_ascii=False)
    cur.execute("""UPDATE system_setting SET setting_value=%s,updated_by_user_id=%s,updated_at=%s
                   WHERE setting_key=%s""", (value, actor, now, REGISTRY))
    cur.execute("""INSERT INTO system_setting_log
        (setting_key,old_value,new_value,changed_by_user_id,created_at) VALUES (%s,%s,%s,%s,%s)""",
        (REGISTRY, old, value, actor, now))


def encode_thumbnail(stream):
    from PIL import Image

    raw = stream.read(512 * 1024 + 1)
    if len(raw) > 512 * 1024:
        raise ValueError("缩略图文件过大")
    try:
        with Image.open(BytesIO(raw), formats=("WEBP", "PNG", "JPEG")) as source:
            if source.size != (512, 512) or getattr(source, "is_animated", False):
                raise ValueError
            source.load()
            image = source.convert("RGB")
            image.info.clear()
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise ValueError("请选择 512 × 512 的静态 WebP、PNG 或 JPEG 缩略图") from None
    for quality in (88, 72, 55):
        out = BytesIO()
        image.save(out, format="WEBP", quality=quality)
        if out.tell() <= 150 * 1024:
            return out.getvalue()
    raise ValueError("缩略图编码后过大")


def update_thumbnail(db, actor, style, stream, expected_id, sha256, color):
    from .product_models import OSSUploader, get_config

    def check(rows):
        row = rows.get(style)
        if (type(expected_id) is not int or not row or row["id"] != expected_id or row["sha256"] != sha256
                or model(style, row)["default_color"].lower() != color.lower()):
            raise ValueError("模型版本或膜色已变更，请刷新后重新生成")

    with db.transaction() as cur:
        check(load(cur))
    encoded = encode_thumbnail(stream)
    key = f"pouch_thumbnails/{datetime.now():%Y%m%d}/{uuid4().hex}.webp"
    result = OSSUploader(get_config().oss_config).upload_bytes(encoded, remote_path=key, content_type="image/webp")
    if not isinstance(result, dict) or result.get("error") or result.get("path") != key:
        raise RuntimeError("缩略图上传失败")
    # Never hold the registry lock across image processing or the network PUT.
    with db.transaction() as cur:
        data = registry(cur, lock=True)
        rows = load(cur, data=data, lock=True)
        check(rows)
        old = json.dumps(data, ensure_ascii=False)
        data["templates"][style]["thumbnail"] = "https://img.513sjbz.com/" + key
        write_registry(cur, data, actor, old)
        return model(style, rows[style])
