"""Refresh exact legacy proof defaults. Flat faces store dimensions only, not margins."""
import argparse
from collections import Counter
from copy import deepcopy
import json
from pathlib import Path
import sys

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from src.services.business import flat_design, model_proof, pouch, studio_design


MAIN = (0, 1.5, 15, flat_design.INSET)
INNER = (0, 15, flat_design.INNER_INSET)
BAG = (0, 1.5, 3, flat_design.BAG_INSET)
DEFAULTS = {flat_design.INSET: MAIN, flat_design.INNER_INSET: INNER, flat_design.BAG_INSET: BAG}


def uniform(edges, allowed):
    return (isinstance(edges, list) and len(edges) == 4
            and all(type(n) in (float, int) and n == edges[0] for n in edges)
            and edges[0] in allowed)


def matches_edges(edges, w, h, allowed):
    return (uniform(edges, allowed) or
            (all(type(n) in (int, float) for n in edges)
             and any(edges == flat_design.default_margins(w, h, d) for d in allowed)))


def box_changes(item):
    boards = item["boards"]
    if not boards:
        return [] if not item.get("layout") and uniform(item["margins"], MAIN) else None
    layout = item.get("layout")
    legacy = "layout" not in item
    if legacy:
        if not matches_edges(item["margins"], *boards[0], MAIN):
            return None
        # Legacy fields only apply to the first face. Materialize all faces.
        layout = studio_design.layout_fields(item, None, [])
        layout.pop("clearedSurfaceIds")
        layout.pop("designAreaCleared")
        item.update(layout=layout, margins=[0]*4)
    elif not layout or not uniform(item["margins"], (0,)) or layout.get("boardBasis") == "trimmed":
        return None
    if len(layout["surfaces"]) != len(boards):
        return None
    changes = []
    candidates = {}
    for face, (w, h) in zip(layout["surfaces"], boards):
        cut = face["cut"]
        if (face["id"].startswith("panel") or face.get("holes") or cut.get("holes")
                or cut.get("points") or cut["kind"] not in ("auto", "rect")):
            return None
        old = cut["box"]
        x, y = old[:2]
        key = face["id"]
        target = flat_design.face_inset(key)
        allowed = DEFAULTS[target]
        if not all(type(n) in (int, float) for n in old):
            return None
        # Same-role faces must agree on a default even when their dimensions clamp differently.
        matches = {d for d in allowed if old == flat_design.inset_rectangle(w, h, d)}
        if not legacy:
            matches &= candidates.get(target, matches)
            candidates[target] = matches
        if not matches:
            return None
        corners = studio_design.rectangle(x, y, round(w-x, 3), round(h-y, 3))
        if sorted(face["outline"]) != sorted(corners):
            return None
        new = flat_design.inset_rectangle(w, h, target)
        if new != old:
            cut.update(kind="rect", box=new)
            x, y = new[:2]
            face["outline"] = studio_design.rectangle(x, y, round(w-x, 3), round(h-y, 3))
            changes.append((face["id"], old, new))
    return changes


def plan(row):
    if row["product_type"] != "gift_box":
        return "非礼盒或泡袋", None, []
    raw = row["materials_json"]
    _, family = pouch.unpack(json.loads(raw) if isinstance(raw, str) else raw)
    if family["modelFamily"] != "gift_box":
        return "非礼盒或泡袋", None, []
    current = model_proof.state(row)
    if not current.get("boards") and not current.get("bag"):
        return "无需变更", None, []
    draft = deepcopy(current)
    changes = box_changes(draft)
    bag = draft.get("bag")
    if changes is None:
        return "手调或非旧默认", None, []
    if bag:
        dims = bag["dimensions"]
        if not matches_edges(bag["margins"], dims["width"], dims["height"], BAG):
            return "手调或非旧默认", None, []
        edges = flat_design.default_margins(dims["width"], dims["height"], flat_design.BAG_INSET)
        if edges != bag["margins"]:
            changes.append(("提袋", bag["margins"], edges))
            bag["margins"] = edges
    if not changes:
        return "无需变更", None, []
    model_proof.validate(current, draft)
    return "命中", draft, changes


def run(db, apply=False):
    sql = """SELECT a.id,a.sha256,a.materials_json,b.spu_id,sp.product_type,s.setting_value
             """ + model_proof.SOURCE + """
             JOIN system_setting s ON s.setting_key=CONCAT('proof_model_v1_',a.id)
             WHERE a.deleted_at IS NULL ORDER BY a.id"""
    counts = Counter()
    for row in db.query(sql, ()):
        counts["扫描"] += 1
        try:
            reason, draft, changes = plan(row)
        except (KeyError, TypeError, ValueError, IndexError, AttributeError) as exc:
            counts["异常"] += 1
            print(f"跳过模型 {row['id']}，配置异常 {exc}")
            continue
        counts[reason] += 1
        if not draft:
            continue
        if apply:
            # Recheck binding and revision under lock, with normal audit and Studio metadata.
            model_proof.settings(db, row["id"], draft)
        detail = "，".join(f"{name} {old} → {new}" for name, old, new in changes)
        print(f"SPU {row['spu_id']} 模型 {row['id']}  {detail}")
    print("apply" if apply else "dry-run", f"扫描 {counts['扫描']}，命中更新 {counts['命中']}，"
          f"跳过手调或非旧默认 {counts['手调或非旧默认']}，非礼盒或泡袋 {counts['非礼盒或泡袋']}，"
          f"无需变更 {counts['无需变更']}，异常 {counts['异常']}")
    return counts


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="仅预览变更（默认）")
    mode.add_argument("--apply", action="store_true", help="写入并记录审计日志")
    return parser.parse_args(argv)


if __name__ == "__main__":
    args = parse_args()
    from src.engine.native_db import NativeDBClient

    run(NativeDBClient(), args.apply)
