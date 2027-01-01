"""Read-only Studio projections. Keep proof-library and workbench wire formats intact."""
from datetime import datetime, timedelta
from functools import lru_cache
import hashlib
import json
import math

from .gift_dimensions import measurements
from . import flat_design


def rectangle(left, top, right, bottom):
    return [[left, top], [right, top], [right, bottom], [left, bottom]]


def _spline_length(points):
    """Three.js centripetal CatmullRomCurve3, 10 spans x 20 subdivisions."""
    def extend(a, b):
        return tuple(2*x-y for x, y in zip(a, b))

    previous = points[0]
    points = [extend(*points[:2]), *points, extend(points[-1], points[-2])]
    total = 0.
    for a, b, c, d in zip(points, points[1:], points[2:], points[3:]):
        u, v, w = (math.sqrt(math.dist(p, q)) for p, q in ((a, b), (b, c), (c, d)))
        coefficients = []
        for x, y, z, t in zip(a, b, c, d):
            first = v*((y-x)/u - (z-x)/(u+v) + (z-y)/v)
            last = v*((z-y)/v - (t-y)/(v+w) + (t-z)/w)
            coefficients.append((y, first, 3*(z-y)-2*first-last, 2*(y-z)+first+last))
        for step in range(1, 21):
            f = step/20
            point = tuple(p+f*(q+f*(r+f*s)) for p, q, r, s in coefficients)
            total += math.dist(previous, point)
            previous = point
    return total


@lru_cache(maxsize=1024)
def default_length(width, height, depth):
    # Match carry-bag/bag-handles.js including the two concealed ends.
    unit = min(1, width/190, height/155, depth/32)
    half = min(90, width*.247)
    rise = min(200, max(80, (width+height)/4))
    anchor = depth/2 - 2.4*unit
    crown = min(anchor, max(depth*.23, min(20, width*.22, depth*.83)/2 + 1.5*unit))
    side = [(-half, -36*unit, anchor)]
    for x, t in ((-1, 0), (-.94, .34), (-.75, .78), (-.44, .96)):
        side.append((x*half, t*rise, anchor+(crown-anchor)*t*t))
    points = side + [(0, rise, crown)] + [(-x, y, z) for x, y, z in reversed(side)]
    return min(720, max(240, math.floor(_spline_length(points)+.5)))


def default_bag(size):
    length, width, height = size
    w, h, d = round(length+15, 2), round(width+30, 2), round(height+10, 2)
    if min(w, h) < 4 or height < 1 or max(w, h, d) > 1000:
        return None
    return dict(version=1, dimensions=dict(width=w, height=h, depth=d),
                extra=dict(width=15, height=30, depth=10), margins=flat_design.default_margins(w, h, flat_design.BAG_INSET),
                finish=dict(mode="cover", roughness=.79, metalness=0),
                strap=dict(type="inside", width=20, length=default_length(w, h, d),
                           color="#442808", metal="#000000"))


def bag_fields(bag):
    w, h = (bag["dimensions"][k] for k in ("width", "height"))
    t, r, b, l = bag["margins"]
    strap = bag["strap"]
    half = min(73, w*.21) if strap["type"] == "cord" else min(90, w*.247)
    return dict(bag, unit="mm", strapRuleVersion=1,
                outline=rectangle(l, t, round(w-r, 3), round(h-b, 3)),
                strap=dict(strap, spacing=strap.get("spacing", round(2*half, 6))))


def face_ids(template):
    if "layout" in template:
        return [s["id"] for s in template["layout"]["surfaces"]]
    return [("front", "back")[i] if i < 2 else f"inner{i-1}" for i in range(len(template["boards"]))]


def metadata(current, new, previous, now):
    """Track deleted IDs without putting empty polygons into the published library."""
    cleared = set(previous.get("cleared", [])) | set(face_ids(current))
    cleared.difference_update(face_ids(new))
    stamp = previous.get("updated")
    if not stamp or any(current.get(k) != new.get(k) for k in ("boards", "layout", "margins", "mode", "bag")):
        if stamp:
            now = max(now, datetime.fromisoformat(stamp)+timedelta(microseconds=1))
        stamp = now.isoformat(timespec="microseconds")
    return dict(cleared=sorted(cleared), updated=stamp)


def layout_fields(item, size, cleared):
    layout = item.get("layout")
    if layout:
        return dict(layout, boardBasis=layout.get("boardBasis", "full"),
                    clearedSurfaceIds=cleared, designAreaCleared=not layout["surfaces"])
    boards = item["boards"]
    ids = face_ids(item)
    basis = "full"
    if not boards and size and min(size[:2]) >= 1:
        boards, ids = [size[:2]]*2, ["front", "back"]
    elif boards and size and not any(item["margins"]) and all(
            abs(x-y-6) < .001 for x, y in zip(size, boards[0])):
        basis = "trimmed"
    faces, sheets, placements = [], [], []
    for i, (name, (w, h)) in enumerate(zip(ids, boards)):
        sheet = "inner1" if i >= 2 and item["mode"] == "shared" else name
        if not item["boards"]:
            t, r, b, l = flat_design.default_margins(w, h, flat_design.face_inset(name))
        else:
            t, r, b, l = item["margins"] if not i else [0]*4
        outline = rectangle(l, t, round(w-r, 3), round(h-b, 3))
        cut = dict(kind="rect", box=[l, t, round(w-l-r, 3), round(h-t-b, 3)], radius=4, points=[], holes=[])
        faces.append(dict(id=name, outline=outline, holes=[], cut=cut))
        if name == sheet:
            sheets.append(dict(id=name, size=[w, h]))
        placements.append(dict(face=name, sheet=sheet, matrix=[1, 0, 0, 1, 0, 0]))
    return dict(version=2, surfaces=faces, sheets=sheets, placements=placements,
                boardBasis=basis, clearedSurfaceIds=cleared, designAreaCleared=False)


def enrich(item, row, meta, history):
    is_pouch = item.get("modelFamily") == "pouch"
    size = measurements(row) if not is_pouch and row.get("product_type") == "gift_box" else None
    saved_layout = "layout" in item
    saved_bag = "bag" in item
    if saved_layout or item["boards"] or (size and min(size[:2]) >= 1):
        item["layout"] = layout_fields(item, size, meta.get("cleared", []))
    item["defaultInsetMm"] = flat_design.INSET
    item["model_url"] = item["url"] or ""
    draft = None if is_pouch else row.get("flat")
    v4 = item.get("schemaVersion") == 4
    if v4:
        item["modelSha256"] = item["sha256"]
        item.setdefault("animations", {})
        item["modelLayout"] = item["layout"]
        if meta.get("aliases"):
            item["designAreas"] = [dict(area, aliases=list(dict.fromkeys([
                *area["aliases"], *(k for k, v in meta["aliases"].items() if v == area["id"] and k != v)
            ]))) for area in item["designAreas"]]
        if is_pouch:
            item["defaultInsetMm"] = 0
            item["pouchSharedSide"] = item["config"].get("pouch_shared_side", True)
            if not item["pouchSharedSide"]:
                from .packaging_layout import arrange
                faces = item["layout"]["surfaces"]
                split = arrange({}, list(faces), {a["id"]: a["id"] for a in faces})
                item["layout"].update(split["layout"])
    if is_pouch and not v4:
        item["defaultInsetMm"] = 0
        if item.get("schemaVersion") == 3:
            item["pouchSharedSide"] = item["config"].get("pouch_shared_side", True)
        faces = [dict(id=r["id"], name=r["name"], width=r["widthMm"], height=r["heightMm"],
                      insetMm=0, bleedMm=0) for r in item["designRegions"]]
        flat_design.project(item, {"automatic": True, "faces": faces}, rectangle, inset=0)
    if draft:
        if saved_layout:
            item["modelLayout"] = item["layout"]
        flat_design.project(item, draft, rectangle)
    if v4 and not is_pouch:
        from .composite_canvas import canvases
        layout = item["modelLayout"]
        groups = item.pop("compositeCanvases", None)
        if groups is None:
            groups = canvases(layout["surfaces"], item.get("size_mm"))
        available = {s["regionKey"] for s in layout["surfaces"]}
        groups = [g for g in groups if all(m["regionKey"] in available for m in g["members"])]
        if groups:
            item["modelLayout"] = dict(layout, compositeCanvases=groups)
    bag = item.get("bag") or (size and default_bag(size))
    if bag:
        item["bag"] = bag_fields(bag)
    previous = sorted(set(history) - {item["assetId"]})
    item.update(templateId=f"spu:{item['spuId']}", previousAssetIds=previous,
                legacyKeys=[str(i) for i in [item["assetId"], *previous] if i])
    content = {key: item.get(key) for key in (
        "assetId", "sha256", "mode", "boards", "margins", "layout", "bag", "defaultInsetMm", "designFaces", "modelLayout")}
    if v4:
        content.update({k: item.get(k) for k in ("schemaVersion", "contractRevision", "modelSha256",
                                                "designAreas", "animations")})
    if v4 or item.get("schemaVersion") == 3:
        content.update(designRegions=item.get("designRegions"), pouchSharedSide=item.get("pouchSharedSide"))
    if item.get("skuColors"):
        content["skuColors"] = item["skuColors"]
    raw = json.dumps(content, sort_keys=True, separators=(",", ":"))
    item["designRevision"] = hashlib.sha256(raw.encode()).hexdigest()
    stamp = meta.get("updated") or row.get("proof_updated") or row.get("asset_created")
    settings = draft or row.get("palette")
    if settings and settings.get("updated"):
        stamp = max(str(stamp or "").replace(" ", "T"), settings["updated"])
    if (size or (draft and draft.get("automatic"))) and (not saved_layout or not saved_bag) and row.get("product_updated"):
        stamp = max(str(stamp or "").replace(" ", "T"), str(row["product_updated"]).replace(" ", "T"))
    item["designUpdatedAt"] = datetime.fromisoformat(str(stamp)).isoformat() if stamp else None
