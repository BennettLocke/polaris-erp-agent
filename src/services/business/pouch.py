"""Independent full-film V5 contract. No rigid box or lid assumptions."""

REGIONS = (
    ("front", "正面设计区域", 55),
    ("backLeft", "背面左侧设计区域", 22.5),
    ("backRight", "背面右侧设计区域", 27.5),
    ("left", "左侧风琴面设计区域", 25),
    ("right", "右侧风琴面设计区域", 25),
)


def metadata():
    return dict(modelFamily="pouch", linkedMaterialIndices=list(range(6)),
                designRegions=[dict(id=key, name=name, widthMm=w, heightMm=150,
                                    insetMm=0, bleedMm=0) for key, name, w in REGIONS])


def identify(doc):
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
    for key, name, width in REGIONS:
        guide = guides.get(name, {})
        if (guide.get("regionKey") != key or guide.get("width_mm") != width
                or guide.get("height_mm") != 150 or guide.get("margin_mm", 0) != 0
                or guide.get("bleed_mm", 0) != 0):
            raise ValueError(f"泡袋{name}的标识、尺寸或留边不符合满袋规范")
    return metadata()


def unpack(stored):
    # Legacy assets retain the original array. Only validated pouches use an envelope.
    if isinstance(stored, dict) and stored.get("model_family") == "pouch":
        return stored["materials"], metadata()
    return stored if isinstance(stored, list) else [], {"modelFamily": "gift_box"}
