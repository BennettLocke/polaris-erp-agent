"""Business projection and conservative replacement of V4 model layouts."""
from copy import deepcopy

from shapely.geometry import Polygon, box

from .packaging_v4 import GROUPS, EDITABLE, check, compatible, number, validate_business

IDENTITY = [1, 0, 0, 1, 0, 0]


def frame(ring):
    poly = Polygon(ring)
    x, y, r, b = poly.bounds
    if poly.equals(box(x, y, r, b)):
        return [x, y, r-x, b-y]


def surface(area):
    a = deepcopy(area)
    holes = list(map(frame, a["holes"]))
    rect = frame(a["outline"])
    cut = dict(kind="rect" if rect else "auto", box=rect or [0, 0, a["widthMm"], a["heightMm"]],
               points=[], radius=0, holes=holes)
    if not all(holes):
        cut.update(holes=[], holeRings=a["holes"])
    return dict(a, enabled=a["defaultEnabled"], cut=cut,
                target=dict(label=a["label"], pose=a["pose"], binding={"auto": a["id"]}))


def arrange(proof, surfaces, links=None):
    links = links or {}
    boards, sheets, placements, owners = [], [], [], {}
    surfaces.sort(key=lambda s: (GROUPS.index(s["group"]), s["order"], s["id"]))
    for s in surfaces:
        key = s["id"]
        group = links.get(key, ("group", s["sharedDesignGroup"]) if s.get("sharedDesignGroup") else key)
        owner = owners.setdefault(group, key)
        size = [s["widthMm"], s["heightMm"]]
        boards.append(size)
        if owner == key:
            sheets.append(dict(id=key, size=size))
        placements.append(dict(face=key, sheet=owner, matrix=IDENTITY.copy()))
    proof.update(boards=boards, layout=dict(version=3, boardBasis="full", surfaces=surfaces,
                                            sheets=sheets, placements=placements))
    return proof


def proof(asset, spu_id, *, split=False):
    result = dict(assetId=asset["id"], sha256=asset["sha256"], spuId=spu_id, revision=0,
                  enabled=False, visible=True, mode="mapped", margins=[0]*4)
    faces = [surface(a) for a in asset["designAreas"]]
    return arrange(result, faces, {a["id"]: a["id"] for a in faces} if split else None)


def validate_cut(s):
    cut = s["cut"]
    check(isinstance(cut, dict) and set(cut) - {"holeRings"} == {"kind", "box", "points", "holes", "radius"}
          and cut["kind"] in ("auto", "rect", "round", "polygon") and number(cut["radius"]), "cut")

    def rectangle(v):
        check(isinstance(v, list) and len(v) == 4 and all(map(number, v)), "cut.box")
        x, y, w, h = v
        check(min(w, h) >= 1 and x+w <= s["widthMm"]+.0001 and y+h <= s["heightMm"]+.0001, "cut.box")
        return box(x, y, x+w, y+h)

    outer = rectangle(cut["box"])
    if cut["kind"] == "polygon":
        pts = cut["points"]
        check(isinstance(pts, list) and 3 <= len(pts) <= 256 and all(
            isinstance(p, list) and len(p) == 2 and all(map(number, p)) for p in pts), "cut.points")
        outer = Polygon(pts)
    else:
        check(cut["points"] == [], "cut.points")
    check(outer.is_valid and outer.buffer(.002).covers(Polygon(s["outline"])), "cut.box 范围")
    if "holeRings" in cut:
        check(cut["holes"] == [] and cut["holeRings"] == s["holes"], "cut.holeRings")
    else:
        check(isinstance(cut["holes"], list) and len(cut["holes"]) == len(s["holes"]) and all(
            rectangle(r).equals(Polygon(h)) for r, h in zip(cut["holes"], s["holes"])), "cut.holes")


def validate_layout(layout, boards, asset):
    try:
        return _validate(layout, boards, asset)
    except (KeyError, TypeError, IndexError, AttributeError, OverflowError):
        raise ValueError("V4 设计区布局字段无效") from None


def _validate(layout, boards, asset):
    check(set(layout) - {"boardBasis"} == {"version", "surfaces", "placements", "sheets"}
          and layout["version"] == 3 and layout.get("boardBasis", "full") in ("full", "trimmed"), "layout")
    areas = {a["id"]: a for a in asset["designAreas"]}
    faces = layout["surfaces"]
    check(isinstance(faces, list) and len(faces) <= 64 and isinstance(boards, list)
          and len(faces) == len(boards) == len(layout["placements"]), "boards")
    labels, seen, owners, groups = set(), set(), {}, {}
    def same_field(field, left, right):
        # JSON.stringify emits integral mm measurements without a decimal point.
        return left == right and (type(left) is type(right) or
            field in ("widthMm", "heightMm", "width_mm", "height_mm") and number(left))

    for s, board, p in zip(faces, boards, layout["placements"]):
        key = s["id"]
        check(key in areas and key not in seen and s["label"] not in labels, "regionKey / label")
        seen.add(key)
        labels.add(s["label"])
        a = areas[key]
        check(board == [a["widthMm"], a["heightMm"]] and all(map(number, board)), key+" board")
        immutable = set(a) - set(EDITABLE) - {"outline", "holes"}
        check(set(s) <= set(a) | set(EDITABLE) | {"cut", "target"} and all(
            same_field(k, s[k], a[k]) for k in immutable), key+" 结构字段")
        check(s["target"] == dict(label=s["label"], pose=s["pose"], binding=dict(auto=key)), key+" target")
        shape = validate_business(s, asset.get("animations", {}), asset.get("animation_count", 0))
        check(Polygon(a["outline"], a["holes"]).buffer(.0001).covers(shape), key+" 超出可印区域")
        validate_cut(s)
        if group := s.get("sharedDesignGroup"):
            check(compatible(groups.setdefault(group, s), s), key+" sharedDesignGroup")
        owner = p["sheet"]
        check(p == dict(face=key, sheet=owner, matrix=IDENTITY), key+" placement")
        if key == owner:
            owners[key] = s
        else:
            check(owner in owners and compatible(owners[owner], s), key+" 共板")
    check(all(a["id"] in seen for a in areas.values() if a["required"]), "缺少必印面")
    check(layout["sheets"] == [dict(id=k, size=[s["widthMm"], s["heightMm"]])
                               for k, s in owners.items()], "sheets")
    return layout


class MigrationConflict(ValueError):
    def __init__(self, conflicts):
        self.conflicts = conflicts
        super().__init__("换模需核对：" + "、".join(f"{c['key']} {c['reason']}" for c in conflicts))


def palette(old, config, new):
    result = deepcopy(new["auto_config"])
    for field in ("sku_colors", "default_sku_key", "pouch_shared_side"):
        if field in config and (field != "pouch_shared_side" or new["packageType"] == "pouch"):
            result[field] = config[field]

    def slots(asset, allowed):
        names = [m.get("name") for m in asset["materials"]]
        return {m["name"]: m["index"] for m in asset["materials"] if m.get("name")
                and names.count(m["name"]) == 1 and m["index"] in allowed}

    before = slots(old, config.get("material_indices", []))
    after = slots(new, result["material_indices"])
    mapping = {str(i): str(after[n]) for n, i in before.items() if n in after}
    for sku, overrides in config.get("material_colors", {}).items():
        if any(k not in mapping for k in overrides):
            raise MigrationConflict([dict(key=sku, reason="分槽色材质已变更")])
        result.setdefault("material_colors", {})[sku] = {mapping[k]: v for k, v in overrides.items()}
    if config.get("lining") and (old.get("schemaVersion") == 3 or
                                 config["lining"].get("color") != old.get("liningBase")):
        before = slots(old, config["lining"]["indices"])
        after = slots(new, new["auto_lining_indices"])
        # A V3 box with one declared lining maps by role even when the exporter
        # renamed it. Never infer an index from the old material order.
        unique_role = (old.get("schemaVersion") == 3 and old.get("packageType") == new["packageType"] == "box"
                       and config["lining"]["indices"] == old.get("auto_lining_indices")
                       and len(config["lining"]["indices"]) == len(new["auto_lining_indices"]) == 1)
        if not unique_role and (not before or before.keys() != after.keys()
                                or len(before) != len(config["lining"]["indices"])
                                or len(after) != len(new["auto_lining_indices"])):
            raise MigrationConflict([dict(key="lining", reason="内衬槽已变更")])
        result["lining"] = dict(indices=new["auto_lining_indices"], color=config["lining"]["color"])
    return result


def staged_palette(migrated, incoming, defaults=None):
    """The staged editor has only seen the new model. Keep SKUs it hasn't painted."""
    result = dict(incoming)
    for key in ("sku_colors", "material_colors"):
        if migrated.get(key):
            result[key] = {**migrated[key], **incoming.get(key, {})}
    if not result.get("default_sku_key"):
        result["default_sku_key"] = migrated.get("default_sku_key")
    for field in ("lining", "pouch_shared_side"):
        if field in migrated and (field not in incoming or incoming[field] == (defaults or {}).get(field)):
            result[field] = migrated[field]
    return result


def staged_proof(current, incoming, asset):
    """Reconcile edits made before the workbench saw the binding migration."""
    defaults = proof(asset, current["spuId"])
    body = dict(incoming)
    for key in ("enabled", "visible"):
        if body.get(key) == defaults[key]:
            body[key] = current[key]
    if body.get("layout") == defaults["layout"]:
        body.update(layout=current["layout"], boards=current["boards"])
    elif current["layout"] != defaults["layout"] and body.get("layout") != current["layout"]:
        raise MigrationConflict([dict(key="layout", reason="请先保存换模，再编辑设计区")])
    return body


def overrides(previous, current, updated):
    """Track deliberate edits even when a later file adopts the edited value."""
    changed = deepcopy(previous.get("overrides", {}))
    before = {s["id"]: s for s in current["layout"]["surfaces"]}
    for s in updated["layout"]["surfaces"]:
        key = s["id"]
        fields = {f for f in EDITABLE if s.get(f) != before.get(key, {}).get(f)}
        if fields:
            changed[key] = sorted(set(changed.get(key, [])) | fields)
    return changed


def merge(old, saved, new, spu_id):
    """Keep immutable assets as baselines. Persist only business edits on the new proof."""
    result = proof(new, spu_id)
    if not saved:
        result["migration"] = dict(previousSha256=old["sha256"], renamed={}, reviews=[])
        return result
    if saved.get("boards") and not saved.get("layout"):
        raise MigrationConflict([dict(key="layout", reason="旧画板缺少面绑定，请先核对")])
    v4 = old.get("schemaVersion") == 4
    # V3 generated its own labels, poses and inset cuts. Only carry deviations
    # from that baseline onto the new physical faces (e.g. a split lid).
    original = proof(old, spu_id) if v4 else old.get("auto_proof", {})
    prior_layout = original.get("layout", {})
    baseline = {s["id"]: s for s in prior_layout.get("surfaces", [])}
    layout = saved.get("layout", {})
    live = {s["id"]: s for s in layout.get("surfaces", [])}
    cleared = set(saved.get("_studio", {}).get("cleared", [])) | (baseline.keys()-live.keys() if layout else set())
    lookup = {k: a["id"] for a in new["designAreas"] for k in [a["id"], *a["aliases"]]}
    prior = saved.get("_studio", {})
    conflicts, matched, migrations, reviews = [], {}, {}, []
    history = dict(prior.get("aliases", {}))
    for a in old.get("designAreas", []):
        history.update({k: a["id"] for k in a.get("aliases", [])})
    for alias, previous in history.items():
        if alias in lookup and previous in lookup and lookup[alias] != lookup[previous]:
            conflicts.append(dict(key=alias, reason="历史别名已被其他面占用", previous=previous))
        if previous not in lookup and alias in lookup:
            lookup[previous] = lookup[alias]
    for k in sorted(live.keys() | cleared):
        dest = lookup.get(k)
        if not dest or dest in matched:
            conflicts.append(dict(key=k, reason="别名冲突" if dest else "设计面已删除", previous=live.get(k)))
        else:
            matched[dest] = k
            if dest != k:
                migrations[k] = dest
    if conflicts:
        raise MigrationConflict(conflicts)
    links = {p["face"]: p["sheet"] for p in layout.get("placements", [])}
    defaults = {p["face"]: p["sheet"] for p in prior_layout.get("placements", [])}
    changed_links = {k for k in links if links[k] != defaults.get(k)}
    changed_links |= {links[k] for k in changed_links} | {defaults.get(k) for k in changed_links}
    kept, explicit, removed, edited = [], {}, [], {}
    for s in result["layout"]["surfaces"]:
        key = s["id"]
        k = matched.get(key)
        if k in cleared:
            if s["required"]:
                conflicts.append(dict(key=key, reason="已清空的面变为必印"))
            removed.append(key)
            continue
        kept.append(s)
        if k not in live:
            continue
        current, base = live[k], baseline.get(k, {})
        target = current.get("target", {})
        if "mesh" in target.get("binding", {}) and old["sha256"] != new["sha256"]:
            reviews.append(dict(previous=k, regionKey=key, reason="旧手点已改为自动定位，请核对方向"))
        if v4 and base and any(base.get(f) != s.get(f) for f in
                        ("widthMm", "heightMm", "surfaceMode", "normalLocal", "rightLocal", "outline", "holes")):
            conflicts.append(dict(key=k, reason="尺寸、方向或轮廓变化", previous=base, incoming=s))
        edited[key] = prior.get("overrides", {}).get(k, [])
        for field in EDITABLE:
            value = current.get(field, target.get(field))
            previous = base.get(field, base.get("target", {}).get(field))
            if field not in edited[key] and value == previous:
                continue
            if v4 and base and field not in edited[key] and s.get(field) not in (previous, value):
                conflicts.append(dict(key=k, reason=field+" 同时修改", previous=base.get(field),
                                      local=value, incoming=s.get(field)))
            if value is None:
                s.pop(field, None)
            else:
                s[field] = value
        s["target"].update(label=s["label"], pose=s["pose"])
        if current.get("cut") and any(current.get(f) != base.get(f) for f in ("cut", "outline", "holes")):
            s.update({f: current[f] for f in ("cut", "outline", "holes")})
        if k in changed_links:
            explicit[key] = lookup[links[k]]
    if conflicts:
        raise MigrationConflict(conflicts)
    result.update({k: saved[k] for k in ("visible", "enabled", "bag") if k in saved})
    result.update(migration=dict(previousSha256=old["sha256"], renamed=migrations, reviews=reviews),
                  _studio=dict(cleared=removed, overrides=edited, baseline=new["sha256"],
                               aliases={**{a: lookup[k] for a, k in history.items() if k in lookup}, **migrations}))
    arrange(result, kept, explicit)
    try:
        validate_layout(result["layout"], result["boards"], new)
    except ValueError as exc:
        raise MigrationConflict([dict(key="layout", reason=str(exc))]) from exc
    return result
