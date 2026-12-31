"""Opt-in proof templates. Never store a second copy of the GLB or SKU data."""
from contextlib import nullcontext
from collections import defaultdict
from datetime import datetime
import json
import math
import re

from src.engine.product_model_config import render_config
from . import flat_design, model_render, studio_design, pouch, pouch_config

PREFIX = "proof_model_v1_"
SELECT = """SELECT a.id,a.sha256,a.byte_size,a.url,a.materials_json,
                  b.spu_id,b.model_config,sp.title,sp.status"""
SOURCE = """ FROM product_model_asset a
           JOIN product_model_binding b ON b.model_asset_id=a.id
           JOIN product_spu sp ON sp.id=b.spu_id AND sp.deleted_at IS NULL"""
BOUND = SELECT + SOURCE
ACTIVE = " WHERE a.deleted_at IS NULL "


def decode(raw, fallback):
    if not isinstance(raw, str):
        return raw or fallback
    try:
        return json.loads(raw)
    except ValueError:
        return fallback


def _bound_settings(row):
    saved = decode(row.get("setting_value"), {})
    if (saved and saved.get("sha256") == row["sha256"] and saved.get("spuId") == row["spu_id"]
            and saved.get("assetId") == row["id"]):
        return saved
    return {"revision": saved.get("revision", 0)}


def _without_bleed(value):
    if isinstance(value, dict):
        return {k: _without_bleed(v) for k, v in value.items() if not k.lower().startswith("bleed")}
    if isinstance(value, list):
        return [_without_bleed(v) for v in value]
    return value


def state(row):
    saved = _bound_settings(row)
    stored = decode(row.get("materials_json"), [])
    if isinstance(stored, dict) and stored.get("packaging", {}).get("schemaVersion") == 4:
        if "assetId" in saved:
            return {k: v for k, v in saved.items() if k != "_studio"}
        from .packaging_layout import proof
        initial = proof(dict(row, **stored["packaging"]), row["spu_id"],
                        split=decode(row.get("model_config"), {}).get("pouch_shared_side") is False)
        initial["revision"] = saved["revision"]
        return initial
    if "assetId" in saved:
        return _without_bleed({k: v for k, v in saved.items() if k != "_studio"})
    return dict(enabled=False, revision=saved.get("revision", 0), assetId=row["id"],
                sha256=row["sha256"], spuId=row["spu_id"], margins=[0]*4, boards=[], mode="shared")


def validate_layout(layout, boards, mode, *, asset=None):
    if asset and asset.get("schemaVersion") == 4:
        from . import packaging_layout
        if mode != "mapped":
            raise ValueError("V4 需要映射布局")
        return packaging_layout.validate_layout(layout, boards, asset)
    from shapely.geometry import Polygon, box

    def check(ok):
        if not ok:
            raise ValueError("设计面、排除区或画板映射无效")

    def number(n):
        return type(n) in (float, int) and 0 <= n <= 1000 and math.isfinite(n)

    def rect(v):
        check(isinstance(v, list) and len(v) == 4 and all(map(number, v)))
        x, y, w, h = v
        check(min(w, h) >= 1 and x+w <= width+.0001 and y+h <= height+.0001)
        return box(x, y, round(x+w, 3), round(y+h, 3))

    def ring(v):
        check(isinstance(v, list) and 3 <= len(v) <= 4096)
        for p in v:
            check(isinstance(p, list) and len(p) == 2 and all(map(number, p))
                  and p[0] <= width+.0001 and p[1] <= height+.0001)
        poly = Polygon(v)
        check(poly.is_valid and poly.area > .001)
        return poly

    mapped = mode == "mapped"
    check(isinstance(layout, dict) and layout.get("version") == (3 if mapped else 2))
    check(layout.get("boardBasis", "full") in ("full", "trimmed"))
    if mapped:
        check(set(layout) - {"boardBasis"} == {"version", "surfaces", "sheets", "placements"})
        refs = layout["placements"]
        check(isinstance(refs, list) and len(refs) == len(boards))
        labels, targets, owners = set(), set(), {}
    check(len(json.dumps(layout, separators=(",", ":"))) <= 56000)
    surfaces = layout.get("surfaces")
    check(isinstance(surfaces, list) and len(surfaces) == len(boards))
    sheets, placements = [], []
    for i, (face, size) in enumerate(zip(surfaces, boards)):
        width, height = size
        name = ["front", "back"][i] if i < 2 else "inner" + str(i-1)
        sheet = "inner1" if mode == "shared" and i >= 2 else name
        if mapped:
            check(isinstance(face, dict) and set(face) == {"id", "outline", "holes", "cut", "target"})
            name, target = face["id"], face["target"]
            check(isinstance(name, str) and re.fullmatch(r"front|back|(?:inner|panel)[1-9]\d{0,2}", name))
            check(isinstance(target, dict) and set(target) == {"label", "binding", "pose"})
            label, binding = target["label"], target["binding"]
            check(isinstance(label, str) and label.strip() == label and 1 <= len(label) <= 24
                  and not re.search(r"[\x00-\x1f|/\\]", label) and label not in labels)
            labels.add(label)
            check(target["pose"] in ("open", "closed") and isinstance(binding, dict))
            if "auto" in binding:
                token = binding["auto"]
                check(len(binding) == 1 and isinstance(token, str)
                      and re.fullmatch(r"front|back|inner(?:[1-9]|1[0-2])|panel[1-9]\d{0,2}", token))
            else:
                check(set(binding) == {"mesh", "triangle", "turn"})
                check(all(type(v) is int and 0 <= v < 2**31 for v in binding.values())
                      and binding["turn"] <= 3)
                token = binding["mesh"], binding["triangle"]
            check(token not in targets and name not in {p["face"] for p in placements})
            targets.add(token)
            check(isinstance(refs[i], dict) and isinstance(refs[i].get("sheet"), str))
            sheet = refs[i]["sheet"]
            if name != sheet:
                check(sheet in owners and boards[owners[sheet]] == size)
            else:
                owners[name] = i
        if name == sheet:
            sheets.append(dict(id=name, size=size))
        placements.append(dict(face=name, sheet=sheet, matrix=[1, 0, 0, 1, 0, 0]))
        check(isinstance(face, dict) and face.get("id") == name)
        cut = face.get("cut")
        check(isinstance(cut, dict) and cut.get("kind") in ("auto", "rect", "round", "polygon"))
        check(number(cut.get("radius")) and isinstance(cut.get("points"), list))
        frame = rect(cut.get("box"))
        if cut["kind"] == "polygon":
            check(len(cut["points"]) <= 256)
            frame = ring(cut["points"])
        else:
            check(not cut["points"])
        holes = face.get("holes")
        check(isinstance(holes, list) and isinstance(cut.get("holes"), list)
              and len(holes) == len(cut["holes"]) <= 12)
        outer = ring(face.get("outline"))
        check(frame.buffer(.002).covers(outer))
        exclusions = [rect(r) for r in cut["holes"]]
        for hole in holes:
            poly = ring(hole)
            check(any(poly.equals(r) for r in exclusions))
        check(Polygon(face["outline"], holes).is_valid)
        if sheet != name:
            owner = surfaces[owners[sheet] if mapped else 2]
            check((mapped or cut == owner["cut"]) and holes == owner["holes"]
                  and outer.hausdorff_distance(Polygon(owner["outline"])) <= .01)
    check(layout.get("sheets") == sheets and layout.get("placements") == placements)
    result = dict(version=layout["version"], surfaces=surfaces, sheets=sheets, placements=placements)
    if "boardBasis" in layout:
        result["boardBasis"] = layout["boardBasis"]
    return result


def validate_bag(bag):
    def check(ok):
        if not ok:
            raise ValueError("请检查提袋尺寸、留白、材质或提手参数")

    def number(x, low, high):
        return type(x) in (int, float) and low <= x <= high and abs(x - round(x, 2)) < 1e-8

    def color(s):
        return isinstance(s, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", s)

    check(isinstance(bag, dict) and set(bag) - {"body"} ==
          {"version", "dimensions", "extra", "strap", "finish", "margins"})
    check(type(bag["version"]) is int and bag["version"] == 1)
    dims, extra = bag["dimensions"], bag["extra"]
    check(isinstance(dims, dict) and isinstance(extra, dict) and
          set(dims) == set(extra) == {"width", "height", "depth"})
    for axis in dims:
        check(number(extra[axis], 2, 100 if axis == "height" else 60) and
              number(dims[axis], extra[axis] + 1, 1000))
    edges = bag["margins"]
    check(isinstance(edges, list) and len(edges) == 4 and all(
        type(n) in (float, int) and 0 <= n <= 1000 and abs(n - round(n, 3)) < 1e-8 for n in edges))
    top, right, bottom, left = edges
    check(round(dims["width"] - left - right, 8) >= 1 and round(dims["height"] - top - bottom, 8) >= 1)
    strap, finish = bag["strap"], bag["finish"]
    check(isinstance(strap, dict) and set(strap) == {"type", "width", "length", "color", "metal"})
    check(strap["type"] in ("inside", "cord") and number(strap["width"], 12, 45) and
          number(strap["length"], 240, 720) and color(strap["color"]) and color(strap["metal"]))
    check(isinstance(finish, dict) and set(finish) == {"mode", "roughness", "metalness"})
    check(finish["mode"] in ("cover", "color", "custom") and number(finish["roughness"], 0, 1)
          and number(finish["metalness"], 0, 1))
    if "body" in bag or finish["mode"] == "custom":
        check(color(bag.get("body")))
    return bag


def validate(current, body, *, asset=None):
    if not isinstance(body, dict) or type(body.get("enabled")) is not bool:
        raise ValueError("打样设置无效")
    if type(body.get("revision")) is not int or any(
            body.get(k) != current[k] for k in ("revision", "assetId", "sha256", "spuId")):
        raise model_render.Conflict("商品模型或打样设置已更新，请重新打开")
    if "bag" in body:
        current = dict(current, bag=validate_bag(body["bag"]))
    if "visible" in body:
        if type(body["visible"]) is not bool:
            raise ValueError("展示状态无效")
        current = dict(current, visible=body["visible"])
    if current.get("layout") and all(body.get(k) == current.get(k) for k in ("layout","boards","mode","margins")):
        return dict(current, enabled=body["enabled"])
    if not body["enabled"] and "layout" not in body:
        return dict(current, enabled=False)
    if "layout" in current and "layout" not in body:
        raise ValueError("请在新版工作台编辑设计区域")
    boards, margins, mode = (body.get(k) for k in ("boards", "margins", "mode"))

    if asset and asset.get("schemaVersion") == 4:
        if margins != [0]*4:
            raise ValueError("新版边界不能重复套用旧留白")
        layout = validate_layout(body.get("layout"), boards, mode, asset=asset)
        return dict(current, enabled=body["enabled"], boards=boards, margins=margins, mode=mode, layout=layout)

    def mm(x, low):
        return type(x) in (int, float) and low <= x <= 1000 and math.isfinite(x)

    if mode == "mapped" and "layout" not in body:
        raise ValueError("请先配置设计面与画板")
    minimum, maximum = (1, 24) if mode == "mapped" else (2, 14)
    if not isinstance(boards, list) or not minimum <= len(boards) <= maximum or not all(
            isinstance(b, list) and len(b) == 2 and all(mm(n, 1) for n in b)
            and max(b) <= 20*min(b) for b in boards):
        raise ValueError("请检查设计面数量和尺寸")
    if mode not in ("shared", "individual", "mapped") or (mode == "shared" and any(b != boards[2] for b in boards[3:])):
        raise ValueError("不同规格的小盒请使用独立设计")
    if not isinstance(margins, list) or len(margins) != 4 or not all(
            mm(n, 0) and abs(n-round(n, 2)) < 1e-8 for n in margins):
        raise ValueError("留白应为非负毫米数，最多两位小数")
    t, r, b, l = margins
    if boards[0][0]-l-r < 1 or boards[0][1]-t-b < 1:
        raise ValueError("请至少保留 1 毫米设计区域")
    if "layout" in body:
        if any(margins):
            raise ValueError("新版边界不能重复套用旧留白")
        current = dict(current, layout=validate_layout(body["layout"], boards, mode))
    return dict(current, enabled=body["enabled"], boards=boards, margins=margins, mode=mode)


def _read_settings(cur, asset_id, writing):
    lock = " FOR UPDATE" if writing else ""
    cur.execute(BOUND + ACTIVE + "AND a.id=%s" + lock, (asset_id,))
    row = cur.fetchone()
    if not row:
        raise ValueError("请先保存商品的模型绑定")
    cur.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s" + lock,
                (PREFIX + str(asset_id),))
    row.update(cur.fetchone() or {})
    current = state(row)
    _, family = pouch.unpack(decode(row.get("materials_json"), []))
    if family["modelFamily"] == "pouch" and family.get("schemaVersion") != 4:
        if writing:
            raise ValueError("泡袋使用固定满袋设计区域，请在商品页配置外膜颜色")
        current.update(family)
    return row, current


def settings(db, asset_id, body=None, actor=None, *, cursor=None, spu_id=None):
    key = PREFIX + str(asset_id)
    writing = body is not None
    with (nullcontext(cursor) if cursor is not None else db.transaction() if writing else db.cursor()) as cur:
        row, current = _read_settings(cur, asset_id, writing)
        if not writing:
            return current
        staged = cursor is not None and body.get("spuId") == 0 and current["revision"] == 0
        if cursor is not None:
            if row["spu_id"] != spu_id:
                raise ValueError("模型不属于当前商品")
            if staged:
                body = dict(body, spuId=spu_id)
        _, family = pouch.unpack(decode(row.get("materials_json"), []))
        if family.get("schemaVersion") == 4:
            if family.get("animations"):
                family["animation_count"] = 1
            else:
                cur.execute("SELECT animation_count FROM product_model_asset WHERE id=%s", (asset_id,))
                family.update(cur.fetchone())
            if staged and current.get("migration"):
                from .packaging_layout import staged_proof
                defaults = dict(family, id=asset_id, sha256=row["sha256"])
                body = staged_proof(current, body, defaults)
        new = validate(current, body, asset=family)
        if new == current:
            return current
        new["revision"] += 1
        now = datetime.now()
        previous = _bound_settings(row).get("_studio", {})
        meta = studio_design.metadata(current, new, previous, now)
        if family.get("schemaVersion") == 4:
            from .packaging_layout import overrides
            meta.update(baseline=row["sha256"], aliases=previous.get("aliases", {}),
                        overrides=overrides(previous, current, new))
        encoded = json.dumps(dict(new, _studio=meta), ensure_ascii=family.get("schemaVersion") != 4,
                             separators=(",", ":"))
        cur.execute("""INSERT INTO system_setting
            (setting_key,setting_value,note,updated_by_user_id,created_at,updated_at)
            VALUES (%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE
            setting_value=VALUES(setting_value),updated_by_user_id=VALUES(updated_by_user_id),
            updated_at=VALUES(updated_at)""", (key, encoded, "设计打样", actor, now, now))
        if family.get("schemaVersion") == 4:
            cur.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s FOR UPDATE", (key,))
            if decode(cur.fetchone()["setting_value"], {}) != dict(new, _studio=meta):
                raise ValueError("V4 布局写入不完整，已取消保存")
        cur.execute("""INSERT INTO system_setting_log
            (setting_key,old_value,new_value,changed_by_user_id,created_at) VALUES (%s,%s,%s,%s,%s)""",
                    (key, row.get("setting_value"), encoded, actor, now))
        return new


def workbench(db, asset_id, body=None, actor=None):
    """Patch only existing 3D bindings. A combined save uses one transaction."""
    from src.engine.product_model_config import project_config

    writing = body is not None
    identity = {"revision", "assetId", "sha256", "spuId"}
    layout_fields = {"mode", "boards", "layout", "margins"}
    palette_fields = {"config", "previousConfig", "skuKeys"}
    if writing:
        if not isinstance(body, dict) or not identity <= body.keys():
            raise ValueError("缺少模型版本信息")
        changes = body.keys() - identity
        if (not changes or changes - layout_fields - palette_fields - {"bag", "visible", "enabled"}
                or (changes & layout_fields and not layout_fields <= changes)
                or (changes & palette_fields and not palette_fields <= changes)
                or ("config" in changes and not isinstance(body["config"], dict))):
            raise ValueError("工作台保存内容不完整或包含其他商品字段")

    from . import series_calibration
    if writing and any(series_calibration.observations(body.get("config"))):
        db._ensure_system_settings_tables()
    with db.transaction() as cur:
        # Match the SPU-first lock order of product saves and model replacements.
        if writing:
            if type(body["spuId"]) is not int or body["spuId"] <= 0:
                raise model_render.Conflict("请先绑定当前商品的模型")
            cur.execute("SELECT id FROM product_spu WHERE id=%s AND deleted_at IS NULL FOR UPDATE",
                        (body["spuId"],))
            if not cur.fetchone():
                raise model_render.Conflict("商品已变更，请重新打开商品")
        row, current = _read_settings(cur, asset_id, writing)
        if writing and any(body[k] != current[k] or type(body[k]) is not type(current[k]) for k in identity):
            raise model_render.Conflict("模型或设计设置已更新，请重新打开商品后再保存")
        spu = row["spu_id"]
        cur.execute("SELECT id FROM product_sku WHERE spu_id=%s AND deleted_at IS NULL "
                    "ORDER BY color ASC, id ASC" + (" FOR UPDATE" if writing and "config" in body else ""), (spu,))
        keys = [str(s["id"]) for s in cur.fetchall()]

        def palette(binding):
            return project_config(decode(binding.get("model_config"), None), keys, include_samples=True)

        if writing:
            if "config" in changes:
                if body["previousConfig"] != palette(row) or body["skuKeys"] != keys:
                    raise model_render.Conflict("商品规格或配色已更新，请重新打开商品后再保存")
                expected = db._save_product_model_config(
                    cur, spu, {"model_config": body["config"]}, {k: k for k in keys},
                    dict(row, model_asset_id=asset_id))
                series_calibration.sync(cur, spu, expected, palette(row), actor)
            patch = {k: body[k] for k in changes - palette_fields}
            if patch:
                settings(db, asset_id, dict(current, **patch), actor, cursor=cur, spu_id=spu)
            row, current = _read_settings(cur, asset_id, True)
            if (any(current.get(k) != v for k, v in patch.items())
                    or ("config" in changes and palette(row) != expected)):
                raise ValueError("工作台设置写入校验失败，已取消本次保存")
        cur.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s",
                    (flat_design.PREFIX + str(spu),))
        saved = decode((cur.fetchone() or {}).get("setting_value"), {})
        if current.get("modelFamily") == "pouch":
            saved = {}
        return dict(proof=current, config=palette(row), skuKeys=keys,
                    skuColors=flat_design.palette(saved, decode(row.get("model_config"), {}), keys))


def _service_template(style, row, projects):
    from . import making_projects as mp

    # Studio requires a nonempty variant array. This local color key never participates in inventory.
    key = row["spu_id"]
    code = f"POUCH-{style}"
    variant = dict(spu_id=key, id=key, sku_no=code, color="标准色")
    config = row["model_config"]
    materials, family = pouch.unpack(decode(row["materials_json"], {}))
    family.update(auto_material_indices=config["material_indices"], linkedMaterialIndices=config["material_indices"])
    small = next(p for p in projects if p["code"] == mp.SMALL)
    factory = next(p for p in projects if p["code"] == mp.FACTORY)
    pricing = dict(sealStyle=row["sealStyle"], smallMachine=small["config"],
                   factoryPrint=dict(factory["config"], tiers=[
                       dict(min_qty=t["min_qty"], max_qty=t["max_qty"], unit_price=t["unit_price"], plate_fee=0)
                       for t in factory["tiers"]]))
    item = dict(state(row), **family, title=row["title"], url=row["url"], bytes=row["byte_size"],
                codes=[code], skus=[variant], materials=materials, config=config, skuColors=config["sku_colors"],
                styleCode=style, category="加工服务 · 泡袋", pouchConfig=pricing,
                thumbnail=row["template"].get("thumbnail"), image=row["template"].get("thumbnail"))
    studio_design.enrich(item, row, {}, row["previous_ids"])
    item["templateId"] = "pouch:" + style
    return item


def catalog(db, *, workspace=False):
    # The staff editor works from current product bindings, including models
    # awaiting calibration. The published proof library remains opt-in.
    join = " LEFT JOIN" if workspace else " JOIN"
    fields = "" if not workspace else """,
        (SELECT pc.setting_value FROM system_setting pc
         WHERE pc.setting_key=CONCAT('pouch_config_v1_',sp.id)) AS pouch_value,
        ss.updated_at AS proof_updated, a.created_at AS asset_created,
        sp.product_type,sp.size_label,sp.length_mm,sp.width_mm,sp.height_mm,sp.updated_at AS product_updated,
        (SELECT JSON_ARRAYAGG(old.id) FROM product_model_asset old
         WHERE old.origin_spu_id=b.spu_id AND old.id<>a.id) AS previous_ids"""
    rows = db.query(SELECT + ",ss.setting_value" + fields + SOURCE + join +
                    " system_setting ss ON ss.setting_key=CONCAT(%s,a.id)" +
                    ACTIVE + "AND sp.status='active' ORDER BY sp.title,a.id", (PREFIX,))
    if workspace:
        by_spu = {}
        pouches = {}
        for row in rows:
            _, family = pouch.unpack(decode(row["materials_json"], []))
            if family["modelFamily"] == "pouch":
                pouches[row["spu_id"]] = row
            elif row.get("product_type") in ("bag", "bubble_bag"):
                continue
            by_spu[row["spu_id"]] = row
        for flat in db.query(f"""SELECT sp.id AS spu_id,sp.title,sp.size_label,sp.product_type,sp.length_mm,
                {flat_design.SMALL_BOX_SPEC_SQL},
                sp.width_mm,sp.height_mm,sp.updated_at AS product_updated,fd.setting_value AS draft
                FROM product_spu sp LEFT JOIN system_setting fd ON fd.setting_key=CONCAT(%s,sp.id)
                WHERE sp.deleted_at IS NULL AND sp.status='active'
                AND sp.product_type NOT IN ('bag','bubble_bag')
                AND (fd.setting_value IS NOT NULL OR
                     (sp.product_type='gift_box' AND sp.length_mm>0 AND sp.width_mm>0))""",
                (flat_design.PREFIX,)):
            if flat["spu_id"] in pouches:
                continue
            draft = flat_design.resolve(flat, decode(flat.pop("draft"), {}), flat["spu_id"] in by_spu)
            if flat["spu_id"] in by_spu:
                by_spu[flat["spu_id"]]["palette"] = draft
            if not draft or not draft.get("faces"):
                continue
            row = by_spu.setdefault(flat["spu_id"], dict(flat, id=None, sha256="", url="", byte_size=0,
                                                         materials_json=[], model_config=None))
            row["flat"] = draft
        rows = by_spu.values()
    templates = ((row, state(row)) for row in rows)
    enabled = [(row, template) for row, template in templates if workspace or template["enabled"]]
    groups = defaultdict(list)
    if enabled:
        ids = tuple(row["spu_id"] for row, _ in enabled)
        for sku in db.query("""SELECT spu_id,id,sku_no,color FROM product_sku
                WHERE deleted_at IS NULL AND status='active' AND is_listed=1
                AND spu_id IN (""" + ",".join(["%s"]*len(ids)) + ") ORDER BY sku_no,id", ids):
            groups[sku["spu_id"]].append(sku)
    items = []
    for row, template in enabled:
        skus = groups[row["spu_id"]]
        if not skus:
            continue
        materials, family = pouch.unpack(decode(row["materials_json"], []))
        items.append(dict(**template, title=row["title"], url=row["url"], bytes=row["byte_size"],
                          codes=[s["sku_no"] for s in skus], skus=skus,
                          materials=materials, **family,
                          config=render_config(decode(row["model_config"], {}) or {})))
        if workspace:
            # Legacy bound proofs can contain a frozen v2 profile. V3 always uses the
            # global profile, matching design_orders.sharing.build_styles.
            item = items[-1]
            if item.get("schemaVersion") != 3 and template.get("lighting"):
                try:
                    item["renderSettings"] = model_render.normalize(template["lighting"])["settings"]
                except ValueError:
                    pass  # Invalid historical profiles fall back to the global setting.
            item["skuColors"] = flat_design.palette(
                row.get("palette") or row.get("flat"), decode(row["model_config"], {}), (s["id"] for s in skus))
            if family["modelFamily"] == "pouch":
                cfg = pouch_config.resolve(row, skus, item["skuColors"])
                item["pouchConfig"] = dict(sealStyle=cfg.seal_style,
                                           smallMachine=cfg.small_machine.model_dump(),
                                           factoryPrint=cfg.factory_print.model_dump())
            meta = _bound_settings(row).get("_studio", {})
            studio_design.enrich(item, row, meta, decode(row.get("previous_ids"), []))
    render = model_render.read(db)
    result = dict(items=items, profile=render["current"], renderRevision=render["revision"])
    if workspace:
        from . import making_projects, making_pouches
        with db.transaction() as cur:
            service_rows = making_pouches.load(cur)
            projects = making_projects.projects(cur, pouch_rows=pouches.values(), service_rows=service_rows)
        result["makingProjects"] = projects
        for style, row in service_rows.items():
            if row["template"]["enabled"]:
                items.append(_service_template(style, row, projects))

    return result
