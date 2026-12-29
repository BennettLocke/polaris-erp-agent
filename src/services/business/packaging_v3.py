"""Validated GLB asset.extras. Only contract fields enter the materials envelope."""
import json
import re

FIELDS = ("schemaVersion", "packageType", "seriesKey", "sealStyle", "frontAxis",
          "size_mm", "paperFinish", "designAreas")
POUCH = dict(front="正面", backLeft="背面左侧", backRight="背面右侧", left="左侧风琴面", right="右侧风琴面")


def check(condition, field):
    if not condition:
        raise ValueError(f"V3 包装模型的 {field} 无效")


def number(value, low=0, high=1000):
    return type(value) in (int, float) and low <= value <= high


def vector(value, low, high):
    return isinstance(value, list) and len(value) == 3 and all(number(v, low, high) for v in value)


def alias(raw, key, alternate, default=None):
    value = raw.get(key, raw.get(alternate, default))
    check(raw.get(alternate, value) == value, key)
    return value


def parse(doc):
    raw = doc["asset"].get("extras")
    if not isinstance(raw, dict) or raw.get("schemaVersion") != 3:
        return None
    check(type(raw["schemaVersion"]) is int, "schemaVersion")
    kind = raw.get("packageType")
    check(kind in ("box", "pouch"), "packageType")
    pouch = kind == "pouch"
    style = raw.get("sealStyle")
    check(style in ("center_seal", "side_seal") or (not pouch and style is None), "sealStyle")
    series = raw.get("seriesKey")
    check(isinstance(series, str) and 0 < len(series.strip()) <= 128, "seriesKey")
    check(raw.get("frontAxis") == "-Z" and vector(raw.get("size_mm"), .01, 10000), "frontAxis / size_mm")
    count = len(doc.get("materials", []))

    def slot(index):
        return type(index) is int and 0 <= index < count

    paper = raw.get("paperFinish")
    check(isinstance(paper, dict), "paperFinish")
    finish = {}
    used = set()
    for key in ("skuMaterials", "liningMaterials", "fixedMaterials"):
        indices = paper.get(key, [])
        check(isinstance(indices, list) and all(map(slot, indices)) and len(indices) == len(set(indices))
              and not used.intersection(indices), key)
        used.update(indices)
        finish[key] = indices
    check(finish["skuMaterials"], "skuMaterials")
    overrides = paper.get("finishOverrides", [])
    check(isinstance(overrides, list) and len(json.dumps(overrides)) <= 16384, "finishOverrides")
    finish.update(finishOverrides=overrides, base=paper.get("base", "#ffffff"))
    check(isinstance(finish["base"], str) and re.fullmatch("#[a-fA-F0-9]{6}", finish["base"]), "base")
    if "albedoMean" in paper:
        check(vector(paper["albedoMean"], 0, 1), "albedoMean")
        finish["albedoMean"] = paper["albedoMean"]
    areas = raw.get("designAreas")
    check(isinstance(areas, list) and 1 <= len(areas) <= 24, "designAreas")
    regions = {}
    for a in areas:
        check(isinstance(a, dict), "designAreas")
        key = alias(a, "id", "regionKey")
        check(isinstance(key, str) and key not in regions and (key in POUCH if pouch else
              re.fullmatch(r"front|back|inner(?:[1-9]|1[0-2])|panel[1-9]\d{0,2}", key)), "regionKey")
        w, h = alias(a, "widthMm", "width_mm"), alias(a, "heightMm", "height_mm")
        check(number(w, 1) and number(h, 1) and (pouch or max(w, h) <= 20*min(w, h)), key + " 尺寸")
        mode = "uv-map" if pouch else "planar"
        check(a.get("surfaceMode", mode) == mode and slot(a.get("materialIndex"))
              and type(a.get("uvChannel", 0)) is int and a.get("uvChannel", 0) == 0, key + " 材质或 UV")
        margins = alias(a, "sealMarginsMm", "sealMargins_mm", {})
        check(isinstance(margins, dict) and set(margins) <= {"top", "bottom", "left", "right", "backSeam"}
              and all(map(number, margins.values())) and margins.get("top", 0)+margins.get("bottom", 0) < h
              and sum(margins.get(k, 0) for k in ("left", "right", "backSeam")) < w, "sealMarginsMm")
        region = dict(id=key, regionKey=key, surfaceMode=mode, widthMm=w, heightMm=h, width_mm=w, height_mm=h,
                      materialIndex=a["materialIndex"], uvChannel=0, sealMarginsMm=margins, sealMargins_mm=margins)
        for axis in ("normalLocal", "rightLocal"):
            if axis in a:
                check(vector(a[axis], -1, 1) and any(a[axis]), axis)
                region[axis] = a[axis]
        if "normalLocal" in region and "rightLocal" in region:
            x, y, z = region["normalLocal"]
            u, v, t = region["rightLocal"]
            check(any((y*t-z*v, z*u-x*t, x*v-y*u)), "normalLocal / rightLocal")
        if "guideNode" in a:
            check(isinstance(a["guideNode"], str) and 0 < len(a["guideNode"]) <= 128, "guideNode")
            region["guideNode"] = a["guideNode"]
        if "guideOnly" in a:
            check(type(a["guideOnly"]) is bool, "guideOnly")
            region["guideOnly"] = a["guideOnly"]
        regions[key] = region
    if pouch:
        slots = {r["materialIndex"] for r in regions.values()}
        check(regions.keys() == POUCH.keys() and len(slots) == 5, "泡袋五区须使用独立材质")
        mapped = set()
        for mesh in doc["meshes"]:
            for part in mesh["primitives"]:
                if part.get("material") in slots:
                    uv = part["attributes"].get("TEXCOORD_0")
                    check(uv is not None and doc["accessors"][uv]["type"] == "VEC2", "泡袋 UV0")
                    mapped.add(part["material"])
        check(mapped == slots, "泡袋实体材质")
    return expand(dict(schemaVersion=3, packageType=kind, seriesKey=series.strip(), sealStyle=style,
                       frontAxis="-Z", size_mm=raw["size_mm"], paperFinish=finish,
                       designAreas=[regions[k] for k in (POUCH if pouch else regions)]))


def expand(meta):
    pouch = meta["packageType"] == "pouch"
    paper = meta["paperFinish"]
    regions = [dict(a, name=POUCH[a["id"]] + "设计区域", insetMm=0, bleedMm=0)
               for a in meta["designAreas"]] if pouch else meta["designAreas"]
    result = dict(meta, modelFamily="pouch" if pouch else "gift_box",
                  auto_material_indices=paper["skuMaterials"], auto_lining_indices=paper["liningMaterials"],
                  auto_design_regions=regions)
    if pouch:
        result.update(designRegions=regions, linkedMaterialIndices=paper["skuMaterials"])
    return result


def defaults(asset):
    config = dict(version=2, asset_id=asset["id"], material_indices=asset["auto_material_indices"],
                  sku_colors={}, default_sku_key=None, camera_direction=None, default_pose="open")
    if asset["auto_lining_indices"]:
        config.update(lining=dict(indices=asset["auto_lining_indices"], color=asset["paperFinish"]["base"].upper()))
    return config


def proof(asset, spu_id):
    surfaces, sheets, placements = [], [], []
    for area in asset["auto_design_regions"]:
        key = area["id"]
        w, h = area["widthMm"], area["heightMm"]
        label = {"front": "正面", "back": "背面"}.get(key, key)
        target = dict(label=label, binding=dict(auto=key), pose="open" if key.startswith("inner") else "closed")
        surfaces.append(dict(id=key, target=target, outline=[[0, 0], [w, 0], [w, h], [0, h]], holes=[],
                             cut=dict(kind="rect", box=[0, 0, w, h], radius=0, points=[], holes=[])))
        sheets.append(dict(id=key, size=[w, h]))
        placements.append(dict(face=key, sheet=key, matrix=[1, 0, 0, 1, 0, 0]))
    return dict(assetId=asset["id"], sha256=asset["sha256"], spuId=spu_id, revision=0, enabled=False,
                visible=True, mode="mapped", margins=[0]*4, boards=[s["size"] for s in sheets],
                layout=dict(version=3, surfaces=surfaces, sheets=sheets, placements=placements))
