"""Independent full-film V5 contract. No rigid box or lid assumptions."""

SPECS = {
    "center_seal": (
        ("front", "正面设计区域", 55),
        ("backLeft", "背面左侧设计区域", 22.5),
        ("backRight", "背面右侧设计区域", 27.5),
        ("left", "左侧风琴面设计区域", 25),
        ("right", "右侧风琴面设计区域", 25),
    ),
    "side_seal": (
        ("front", "正面设计区域", 55),
        ("backLeft", "背面左侧设计区域", 39),
        ("backRight", "背面右侧设计区域", 11),
        ("left", "左侧风琴面设计区域", 25),
        ("right", "右侧风琴面设计区域", 25),
    ),
}
REGIONS = SPECS["center_seal"]
_BACK_PAIRS = {(22.5, 27.5): "center_seal", (39, 11): "side_seal"}
_FIXED_WIDTHS = {"front": 55, "left": 25, "right": 25}


def _num(value):
    return not isinstance(value, bool) and isinstance(value, (int, float))


def _infer_seal_style(raw_style=None, regions=None):
    if raw_style in SPECS:
        return raw_style
    if isinstance(regions, list):
        widths = {r.get("id"): r.get("widthMm") for r in regions if isinstance(r, dict)}
        pair = (widths.get("backLeft"), widths.get("backRight"))
        if all(_num(v) for v in pair) and pair in _BACK_PAIRS:
            return _BACK_PAIRS[pair]
    return "center_seal"


def _regions_for(seal_style, raw_regions=None):
    spec = SPECS[seal_style]
    if isinstance(raw_regions, list) and len(raw_regions) == len(spec):
        by_id = {r.get("id"): r for r in raw_regions if isinstance(r, dict)}
        if all(
            key in by_id
            and by_id[key].get("name") == name
            and _num(by_id[key].get("widthMm")) and by_id[key].get("widthMm") == width
            and _num(by_id[key].get("heightMm")) and by_id[key].get("heightMm") == 150
            and _num(by_id[key].get("insetMm", 0)) and by_id[key].get("insetMm", 0) == 0
            and _num(by_id[key].get("bleedMm", 0)) and by_id[key].get("bleedMm", 0) == 0
            for key, name, width in spec
        ):
            return [dict(id=key, name=name, widthMm=width, heightMm=150, insetMm=0, bleedMm=0)
                    for key, name, width in spec]
    return [dict(id=key, name=name, widthMm=w, heightMm=150, insetMm=0, bleedMm=0)
            for key, name, w in spec]


def metadata(seal_style="center_seal", regions=None):
    style = _infer_seal_style(seal_style, regions)
    return dict(modelFamily="pouch", sealStyle=style, linkedMaterialIndices=list(range(6)),
                designRegions=_regions_for(style, regions))


def pack(materials, meta):
    if isinstance(meta, dict) and meta.get("schemaVersion") == 4:
        from .packaging_v4 import FIELDS
        return dict(materials=materials, packaging={key: meta[key] for key in FIELDS if key in meta})
    if isinstance(meta, dict) and meta.get("schemaVersion") == 3:
        from .packaging_v3 import FIELDS
        return dict(materials=materials, packaging={key: meta[key] for key in FIELDS if key in meta})
    if not isinstance(meta, dict) or meta.get("modelFamily") != "pouch":
        return materials
    info = metadata(meta.get("sealStyle") or meta.get("seal_style"), meta.get("designRegions"))
    return dict(model_family="pouch", seal_style=info["sealStyle"],
                design_regions=info["designRegions"], materials=materials)


def identify(doc):
    extras = doc["asset"].get("extras")
    if isinstance(extras, dict) and extras.get("schemaVersion") is not None:
        version = extras["schemaVersion"]
        if type(version) is not int or version not in (1, 2, 3, 4):
            raise ValueError("不支持的 schemaVersion")
        if version == 4:
            from .packaging_v4 import parse
            return parse(doc)
    from .packaging_v3 import parse
    if contract := parse(doc):
        return contract
    nodes = doc.get("nodes", [])
    markers = {name for _, name, _ in REGIONS[1:]}
    if not any(n.get("name") in markers for n in nodes):
        return {}
    guides = {}
    film = set()
    for node in nodes:
        name = node.get("name") or ""
        extras = node.get("extras")
        extras = extras if isinstance(extras, dict) else {}
        slots = {p.get("material") for p in doc["meshes"][node["mesh"]]["primitives"]} if "mesh" in node else set()
        if "设计区域" in name or extras.get("guideOnly"):
            if name in guides or slots != {6} or extras.get("guideOnly") is not True:
                raise ValueError("泡袋设计定位辅助面重复或材质不正确")
            guides[name] = extras
        else:
            film.update(slots)
    if len(guides) != 5 or film != set(range(6)):
        raise ValueError("泡袋需要五个设计区域及外膜实体材质槽 0–5")
    widths = {}
    for key, name, _ in REGIONS:
        guide = guides.get(name, {})
        width = guide.get("width_mm")
        height = guide.get("height_mm")
        margin = guide.get("margin_mm", 0)
        bleed = guide.get("bleed_mm", 0)
        if (guide.get("regionKey") != key or not _num(width) or not _num(height) or height != 150
                or not _num(margin) or margin != 0 or not _num(bleed) or bleed != 0
                or (key in _FIXED_WIDTHS and width != _FIXED_WIDTHS[key])):
            raise ValueError(f"泡袋{name}的标识、尺寸或留边不符合满袋规范")
        widths[key] = width
    seal_style = _BACK_PAIRS.get((widths["backLeft"], widths["backRight"]))
    if not seal_style:
        bad = "背面左侧设计区域" if widths["backLeft"] not in (22.5, 39) else "背面右侧设计区域"
        raise ValueError(f"泡袋{bad}的标识、尺寸或留边不符合满袋规范")
    return metadata(seal_style)


def unpack(stored):
    if isinstance(stored, dict) and "packaging" in stored:
        if stored["packaging"].get("schemaVersion") == 4:
            from .packaging_v4 import expand
        else:
            from .packaging_v3 import expand
        return stored["materials"], expand(stored["packaging"])
    if isinstance(stored, dict) and stored.get("model_family") == "pouch":
        regions = stored.get("design_regions") or stored.get("designRegions")
        style = _infer_seal_style(stored.get("seal_style") or stored.get("sealStyle"), regions)
        return stored["materials"], metadata(style, regions)
    return stored if isinstance(stored, list) else [], {"modelFamily": "gift_box"}
