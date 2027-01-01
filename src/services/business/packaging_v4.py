"""Version four packaging contract. Names are exact original glTF identifiers."""
import math
import re

from shapely.geometry import Polygon, box

from . import packaging_v3 as v3
from .packaging_v3 import number, vector

FIELDS = (*v3.FIELDS, "contractRevision", "animations", "compositeCanvases")
GROUPS = ("exterior", "interior", "insert", "pouch")
PLATE = re.compile(r"[-_](art|artwork|white|grain|uv|gold|mask|multiply|foil|roughness|normal)$", re.I)
EDITABLE = ("label", "group", "order", "defaultEnabled", "required", "pose", "sharedDesignGroup",
            "safeInsetMm", "bleedMm", "enabled")


def check(ok, field):
    if not ok:
        raise ValueError(f"V4 包装模型的 {field} 无效")


def text(value):
    return isinstance(value, str) and 1 <= len(value) <= 128


def valid_key(value, legacy=False):
    return (isinstance(value, str) and re.fullmatch(("[a-zA-Z]" if legacy else "[a-z]") +
            r"[a-zA-Z0-9_-]{0,47}", value) and not PLATE.search(value))


def alias(raw, key, other, default=None):
    value = raw.get(key, raw.get(other, default))
    alt = raw.get(other, value)
    check(alt == value and (type(alt) is type(value) or number(alt) and number(value)), key)
    if isinstance(alt, dict):
        check(all(map(number, alt.values())), other)
    return value


def geometry(a):
    w, h = a["widthMm"], a["heightMm"]
    holes = a["holes"]
    check(isinstance(holes, list) and len(holes) <= 12, "holes")
    for i, ring in enumerate([a["outline"], *holes]):
        check(isinstance(ring, list) and 3 <= len(ring) <= 4096 and all(
            isinstance(p, list) and len(p) == 2 and number(p[0], 0, w) and number(p[1], 0, h)
            for p in ring) and len(set(map(tuple, ring))) == len(ring), "outline / holes")
        poly = Polygon(ring)
        check(poly.is_valid and poly.area > .001 and poly.exterior.is_ccw == (i == 0), "outline / holes 绕向")
    shape = Polygon(a["outline"], holes)
    check(shape.is_valid and shape.area > 0 and all(not shape.exterior.intersects(hole)
          and all(not hole.intersects(prev) for prev in list(shape.interiors)[:i])
          for i, hole in enumerate(shape.interiors)), "holes 相交")
    m = a["sealMarginsMm"]
    seam = m.get("backSeam", 0)
    left = m.get("left", 0) + (seam if a["id"] == "backRight" else 0)
    right = m.get("right", 0) + (seam if a["id"] == "backLeft" else 0)
    safe = box(left, m.get("top", 0), w-right, h-m.get("bottom", 0))
    check(shape.buffer(-a["safeInsetMm"]).intersection(safe).area > 0, "safeInsetMm")
    return shape


def validate_business(a, animations, animated):
    label = a.get("label")
    check(text(label) and len(label) <= 24 and label == label.strip()
          and not re.search(r"[\x00-\x1f|/\\]", label), "label")
    check(a["group"] in GROUPS, "group")
    check(type(a["order"]) is int and 0 <= a["order"] < 2**53, "order")
    check(all(type(a[k]) is bool for k in ("defaultEnabled", "required", "enabled"))
          and (not a["required"] or a["defaultEnabled"] and a["enabled"]), "required / defaultEnabled / enabled")
    pose = a["pose"]
    angle = animations.get("openClose", {}).get("openAngleDeg")
    check(pose == "closed" or animated and (pose == "open" or angle and number(pose, 0, angle)), "pose")
    if "sharedDesignGroup" in a:
        check(valid_key(a["sharedDesignGroup"]), "sharedDesignGroup")
    check(number(a["safeInsetMm"]) and number(a["bleedMm"]), "safeInsetMm / bleedMm")
    return geometry(a)


def compatible(a, b):
    return all(a[k] == b[k] for k in ("widthMm", "heightMm", "holes", "safeInsetMm", "bleedMm")) and (
        Polygon(a["outline"]).exterior.hausdorff_distance(Polygon(b["outline"]).exterior) <= .01)


def unique(items, name, field):
    matches = [i for i, item in enumerate(items) if item.get("name") == name]
    check(text(name) and len(matches) == 1, field)
    return matches[0]


def animation_spec(doc, raw, guides):
    clips = doc.get("animations", [])
    check(not clips or raw.get("playOnce") is True, "playOnce")
    check(all(c["target"]["node"] not in guides for clip in clips for c in clip["channels"]), "定位面独立动画")
    if "animations" not in raw:
        return {}
    spec = raw["animations"]
    check(isinstance(spec, dict) and set(spec) == {"openClose"}, "animations.openClose")
    oc = spec["openClose"]
    check(isinstance(oc, dict) and set(oc) <= {"clips", "openAngleDeg"}, "animations.openClose")
    names = oc.get("clips")
    check(isinstance(names, list) and names and all(map(text, names)) and len(names) == len(set(names)),
          "animations.openClose.clips")
    used = set()
    for name in names:
        clip = clips[unique(clips, name, "animations.openClose.clips." + name)]
        for channel in clip["channels"]:
            target = channel["target"]
            pair = target["node"], target["path"]
            check(pair not in used, "animations.openClose.clips.target")
            used.add(pair)
    if "openAngleDeg" in oc:
        check(number(oc["openAngleDeg"], 0, math.inf) and 0 < oc["openAngleDeg"] < math.inf, "openAngleDeg")
    return spec


def guide_only(node):
    extras = node.get("extras")
    return isinstance(extras, dict) and extras.get("guideOnly")


def scene(doc):
    nodes = doc["nodes"]
    parents = {c: i for i, node in enumerate(nodes) for c in node.get("children", [])}
    guides = {i for i, n in enumerate(nodes) if guide_only(n)}
    pending = (list(doc["scenes"][doc.get("scene", 0)].get("nodes", [])) if doc.get("scenes")
               else list(set(range(len(nodes))) - parents.keys()))
    visible, slots = set(), {}
    while pending:
        i = pending.pop()
        check(i not in visible, "nodes 重复实例")
        visible.add(i)
        n = nodes[i]
        check(vector(n.get("scale", [1]*3), .9999, 1.0001), "nodes.scale")
        check("skin" not in n and "weights" not in n, "nodes.skin / weights")
        if i in guides:
            continue
        pending.extend(n.get("children", []))
        if "mesh" in n:
            for p in doc["meshes"][n["mesh"]]["primitives"]:
                slots.setdefault(p.get("material"), []).append((i, p))
    return parents, guides, visible, slots


def area(raw, index, pouch, doc, graph, animations):
    parents, guides, visible, slots = graph
    key = alias(raw, "regionKey", "id")
    check(valid_key(key), "regionKey")
    w, h = alias(raw, "widthMm", "width_mm"), alias(raw, "heightMm", "height_mm")
    check(number(w, 1) and number(h, 1) and (pouch or max(w, h) <= 20*min(w, h)), "widthMm / heightMm")
    mode = raw.get("surfaceMode")
    check(mode == "uv-map" or mode == "planar" and not pouch, "surfaceMode")
    uv = raw.get("uvChannel", 0 if mode == "planar" else None)
    check(type(uv) is int and uv == 0, "uvChannel")
    m = alias(raw, "sealMarginsMm", "sealMargins_mm", {})
    check(isinstance(m, dict) and set(m) <= {"top", "bottom", "left", "right", "backSeam"}
          and all(map(number, m.values())) and m.get("top", 0)+m.get("bottom", 0) < h
          and sum(m.get(k, 0) for k in ("left", "right", "backSeam")) < w
          and (not m.get("backSeam") or key in ("backLeft", "backRight")), "sealMarginsMm")
    group = raw.get("group", "pouch" if pouch else "exterior")
    inset = 0 if pouch else 1.5 if group == "insert" else 2
    a = dict(id=key, regionKey=key, label=raw.get("label"), name=raw.get("name", raw.get("label")),
             surfaceMode=mode, widthMm=w, heightMm=h, width_mm=w, height_mm=h, uvChannel=0,
             sealMarginsMm=m, sealMargins_mm=m, group=group, order=raw.get("order", 10*index),
             defaultEnabled=raw.get("defaultEnabled", True), required=raw.get("required", False),
             pose=raw.get("pose", "closed"), aliases=raw.get("aliases", []),
             safeInsetMm=raw.get("safeInsetMm", min(inset, (min(w, h)-1)/2)), bleedMm=raw.get("bleedMm", 0),
             outline=raw.get("outline", [[0, 0], [w, 0], [w, h], [0, h]]), holes=raw.get("holes", []))
    for field in ("name", "part", "sharedDesignGroup", "materialName"):
        if field in raw:
            check(text(raw[field]), field)
            a[field] = raw[field]
    check(isinstance(a["aliases"], list) and all(valid_key(k, True) for k in a["aliases"]), "aliases")
    validate_business(dict(a, enabled=a["defaultEnabled"]), animations, bool(doc.get("animations")))
    if mode == "uv-map":
        for field in ("normalLocal", "rightLocal"):
            if field in raw:
                check(vector(raw[field], -1, 1) and abs(math.hypot(*raw[field])-1) <= 1e-4, field)
                a[field] = raw[field]
        slot = unique(doc["materials"], raw.get("materialName"), "materialName")
        check(slot in slots and not set(raw).intersection(
            {"guideNodeName", "guideNode", "node", "clipToGuide", "guideOnly"}), "materialName / guideNode")
        primitives = [p for _, p in slots[slot]]
    else:
        name = alias(raw, "guideNodeName", "guideNode")
        node = unique(doc["nodes"], name, "guideNodeName")
        check(node in guides and node in visible and node in parents and parents[node] not in guides,
              "guideOnly / parent")
        guide, parent = doc["nodes"][node], doc["nodes"][parents[node]]
        check("mesh" in guide and "mesh" in parent and "skin" not in guide and "skin" not in parent
              and guide["extras"]["guideOnly"] is True and raw.get("guideOnly", True) is True, "guideOnly / mesh")
        check(raw.get("clipToGuide", True) is True, "clipToGuide")
        if "node" in raw:
            check(type(raw["node"]) is int and raw["node"] == node, "node")
            a["node"] = node
        a.update(guideNode=name, guideNodeName=name, guideOnly=True, clipToGuide=True)
        choices = {p.get("material") for p in doc["meshes"][parent["mesh"]]["primitives"]} - {None}
        slot = raw.get("materialIndex", next(iter(choices)) if len(choices) == 1 else None)
        check(slot in choices, "materialIndex / parent")
        if "materialName" in a:
            check(unique(doc["materials"], a["materialName"], "materialName") == slot, "materialIndex")
        for field in ("normalLocal", "rightLocal"):
            axis = raw.get(field)
            check(vector(axis, -1, 1) and abs(math.hypot(*axis)-1) <= 1e-4, field)
            a[field] = axis
        check(abs(sum(x*y for x, y in zip(a["normalLocal"], a["rightLocal"]))) <= 1e-4, "normalLocal / rightLocal")
        for field in ("regionKey", "part", "width_mm", "height_mm", "normalLocal", "rightLocal"):
            if field in guide["extras"]:
                check(a.get(field) == guide["extras"][field], "extras." + field)
        primitives = doc["meshes"][guide["mesh"]]["primitives"]
    check(type(raw.get("materialIndex", slot)) is int and raw.get("materialIndex", slot) == slot, "materialIndex")
    a["materialIndex"] = slot
    for p in primitives:
        uv = p["attributes"].get("TEXCOORD_0")
        check(type(uv) is int and doc["accessors"][uv]["type"] == "VEC2", "TEXCOORD_0")
    return a


def parse(doc):
    raw = doc["asset"].get("extras")
    if not isinstance(raw, dict) or raw.get("schemaVersion") != 4:
        return None
    check(type(raw["schemaVersion"]) is int, "schemaVersion")
    try:
        kind, pouch, style, series, paper, areas, optional, _ = v3.header(doc, raw, version=4, max_areas=64)
        lining = v3.lining_base(doc, paper["liningMaterials"])
    except ValueError as exc:
        raise ValueError(str(exc).replace("V3", "V4")) from None
    revision = raw.get("contractRevision", 1)
    check(type(revision) is int and revision > 0, "contractRevision")
    check("fin" not in raw or "fin" in optional, "fin.width_mm")
    graph = scene(doc)
    check(set(paper["skuMaterials"]) <= graph[3].keys(), "paperFinish.skuMaterials")
    animations = animation_spec(doc, raw, graph[1])
    if animations:
        optional["animations"] = animations
    regions, groups = {}, {}
    anchors, labels, keys, inserts = set(), set(), set(), set()
    for i, source in enumerate(areas):
        check(isinstance(source, dict), f"designAreas[{i}]")
        try:
            a = area(source, i+1, pouch, doc, graph, animations)
            key = a["id"]
            for name in [key, *a["aliases"]]:
                check(name not in keys, "regionKey / aliases")
                keys.add(name)
            if match := re.fullmatch(r"inner([1-9]|1[0-2])(?:_[a-zA-Z0-9_-]+)?", key):
                inserts.add(int(match[1]))
            anchor = a["surfaceMode"], a.get("guideNodeName", a.get("materialName"))
            check(anchor not in anchors, "guideNodeName / materialName")
            check(a["label"] not in labels, "label")
            if group := a.get("sharedDesignGroup"):
                check(compatible(groups.setdefault(group, a), a), "sharedDesignGroup")
            labels.add(a["label"])
            anchors.add(anchor)
            regions[key] = a
        except ValueError as exc:
            raise ValueError(f"designAreas[{i}] {source.get('regionKey', '')} {exc}") from None
    check(inserts == set(range(1, raw.get("insertCount", len(inserts))+1)), "insertCount")
    if pouch:
        check(regions.keys() == v3.POUCH.keys(), "泡袋五区")
        front, bl, br, left, right = (regions[k] for k in v3.POUCH)
        check(left["widthMm"] == right["widthMm"] and len({a["heightMm"] for a in regions.values()}) == 1
              and optional.setdefault("flat_mm", [front["widthMm"], front["heightMm"]]) ==
              [front["widthMm"], front["heightMm"]] and optional.setdefault("gusset_mm", left["widthMm"]) ==
              left["widthMm"], "flat_mm / gusset_mm")
        fin = optional.get("fin", {})
        if "back_layout_mm" in fin:
            check(fin["back_layout_mm"] == [bl["widthMm"], fin["width_mm"], br["widthMm"]], "fin.back_layout_mm")
    if "compositeCanvases" in raw:
        from .composite_canvas import canvases
        check(not pouch and isinstance(raw["compositeCanvases"], list), "compositeCanvases")
        optional["compositeCanvases"] = canvases(regions.values(), raw["size_mm"], raw["compositeCanvases"])
    return expand(dict(schemaVersion=4, packageType=kind, seriesKey=series.strip(), sealStyle=style,
                       frontAxis="-Z", size_mm=raw["size_mm"], paperFinish=paper, **optional,
                       liningBase=lining, contractRevision=revision,
                       designAreas=[regions[k] for k in (v3.POUCH if pouch else regions)]))


def expand(meta):
    paper = meta["paperFinish"]
    pouch = meta["packageType"] == "pouch"
    result = dict(meta, modelFamily="pouch" if pouch else "gift_box",
                  auto_material_indices=paper["skuMaterials"], auto_lining_indices=paper["liningMaterials"],
                  auto_design_regions=meta["designAreas"])
    if pouch:
        result.update(designRegions=[dict(a, insetMm=0) for a in meta["designAreas"]],
                      linkedMaterialIndices=paper["skuMaterials"])
    return result
