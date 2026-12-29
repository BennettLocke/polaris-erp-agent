"""SPU-owned full-size boards, independent of the GLB lifecycle."""
from datetime import datetime
import json
import re

PREFIX = "flat_design_v1_"
INSET = 2
INNER_INSET = 1.5
BAG_INSET = 50


def face_inset(key):
    if key in ("bag", "bagFront", "bagBack"):
        return BAG_INSET
    return INNER_INSET if key.startswith("inner") else INSET


def default_margins(width, height, inset=INSET):
    x, y = (round(min(inset, max(0, (dim - 1) / 2)), 3) for dim in (width, height))
    return [y, x, y, x]


def inset_rectangle(width, height, inset=INSET):
    y, x, _, _ = default_margins(width, height, inset)
    return [x, y, max(1, round(width - 2*x, 3)), max(1, round(height - 2*y, 3))]


# Product specifications are stored in SKU color. The layout belongs to the SPU.
SMALL_BOX_SPEC_SQL = """EXISTS (SELECT 1 FROM product_sku variant
    WHERE variant.spu_id=sp.id AND variant.deleted_at IS NULL
    AND INSTR(variant.color, '小盒')>0) AS small_box_spec"""


def resolve(row, saved=None, has_model=False):
    """Return a transient layout. A cleared override resumes dimension tracking."""
    if row.get("product_type") in ("bag", "bubble_bag"):
        return None
    saved = saved or {}
    if saved.get("faces") or has_model or row.get("product_type") != "gift_box":
        return saved or None
    w, h = (float(row.get(k) or 0) for k in ("length_mm", "width_mm"))
    if min(w, h) < 1:
        return saved or None
    faces = [dict(id="front", name="主盒正面", width=w, height=h),
             dict(id="back", name="主盒背面", width=w, height=h)]
    if row.get("small_box_spec") or any(
            "小盒" in (row.get(field) or "") for field in ("title", "name", "size_label", "spec")):
        faces.append(dict(id="inner1", name="小盒正面", width=64, height=150))
    bw, bh = round(w + 15, 2), round(h + 30, 2)
    faces.extend([dict(id="bagFront", name="提袋正面", width=bw, height=bh),
                  dict(id="bagBack", name="提袋背面", width=bw, height=bh)])
    ids = {f["id"] for f in faces}
    return dict(saved, revision=saved.get("revision", 0), faces=faces, automatic=True,
                removed=[key for key in saved.get("removed", []) if key not in ids])


def normalize(faces):
    if not isinstance(faces, list) or len(faces) > 64:
        raise ValueError("最多配置 64 个面")
    result = {}
    for face in faces:
        key = face.get("id") if isinstance(face, dict) else None
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,47}", key) or key in result:
            raise ValueError("面位编号无效或重复")
        name = face.get("name")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 32:
            raise ValueError("请填写面位名称")
        w, h = face.get("width"), face.get("height")
        if not all(type(n) in (int, float) and 1 <= n <= 100000 and round(n, 2) == n for n in (w, h)):
            raise ValueError("面位尺寸应为 1 至 100000 mm，最多两位小数")
        result[key] = dict(id=key, name=name.strip(), width=w, height=h)
    return list(result.values())


def palette(saved, config, keys):
    """Expose photo targets independently of the model's compensated material colors."""
    saved, config = saved or {}, config or {}
    result = {}
    for key in map(str, keys):
        sample = (config.get("samples") or {}).get(key) or {}
        for value in ((saved.get("sku_colors") or {}).get(key),
                      (sample.get("closed") or {}).get("target"),
                      (config.get("sku_colors") or {}).get(key)):
            if isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value):
                result[key] = value.upper()
                break
    return result


def save(cursor, spu, draft, actor, sku_keys=None):
    if not isinstance(draft, dict) or type(draft.get("revision")) is not int:
        raise ValueError("请重新打开商品后配置设计区域")
    faces = normalize(draft.get("faces"))
    key = PREFIX + str(spu)
    cursor.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s FOR UPDATE", (key,))
    old = (cursor.fetchone() or {}).get("setting_value")
    previous = json.loads(old) if old else {}
    if draft["revision"] != previous.get("revision", 0):
        raise ValueError("2D 设计区域已更新，请重新打开商品")
    colors = previous.get("sku_colors", {})
    if "sku_colors" in draft:
        if not isinstance(draft["sku_colors"], dict):
            raise ValueError("商品底色格式无效")
        colors = {}
        for k, v in draft["sku_colors"].items():
            sku_id = sku_keys.get(k) if sku_keys is not None else k
            if not (isinstance(sku_id, str) and re.fullmatch(r"[1-9][0-9]*", sku_id)
                    and isinstance(v, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", v)):
                raise ValueError("商品规格或底色无效")
            colors[sku_id] = v.upper()
    if previous.get("faces", []) == faces and previous.get("sku_colors", {}) == colors:
        return
    removed = set(previous.get("removed", [])) | {f["id"] for f in previous.get("faces", [])}
    now = datetime.now()
    value = json.dumps(dict(revision=draft["revision"]+1, faces=faces, sku_colors=colors,
                            removed=sorted(removed - {f["id"] for f in faces}),
                            updated=now.isoformat()), ensure_ascii=False)
    cursor.execute("""INSERT INTO system_setting
        (setting_key,setting_value,note,updated_by_user_id,created_at,updated_at)
        VALUES (%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE
        setting_value=VALUES(setting_value),updated_by_user_id=VALUES(updated_by_user_id),
        updated_at=VALUES(updated_at)""", (key, value, "商品平面设计区域", actor, now, now))
    cursor.execute("""INSERT INTO system_setting_log
        (setting_key,old_value,new_value,changed_by_user_id,created_at) VALUES (%s,%s,%s,%s,%s)""",
        (key, old, value, actor, now))


def project(item, draft, rectangle, *, inset=None):
    faces = draft["faces"] if draft.get("automatic") else normalize(draft["faces"])
    boards, surfaces, sheets, placements = [], [], [], []
    for face in faces:
        key, w, h = face["id"], face["width"], face["height"]
        boards.append([w, h])
        sheets.append(dict(id=key, size=[w, h]))
        d = face_inset(key) if inset is None else inset
        x, y, width, height = inset_rectangle(w, h, d)
        cut = dict(kind="rect", box=[x, y, width, height], radius=0, points=[], holes=[])
        surfaces.append(dict(id=key, outline=rectangle(x, y, round(x+width, 3), round(y+height, 3)), holes=[], cut=cut))
        placements.append(dict(face=key, sheet=key, matrix=[1, 0, 0, 1, 0, 0]))
    first = surfaces[0]["cut"]["box"][:2] if surfaces else [0, 0]
    item.update(boards=boards, margins=first[::-1]*2, mode="individual", designFaces=faces,
                layout=dict(version=2, boardBasis="full", surfaces=surfaces, sheets=sheets,
                            placements=placements, clearedSurfaceIds=draft.get("removed", []),
                            designAreaCleared=False))
