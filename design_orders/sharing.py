"""Version-pinned link grants for the private archive."""
import hashlib
import json
import re
import secrets
import time

from . import storage
from .archive import opaque, require, resource
from .studio_archive import CUSTOM_BOX, PLATE, viewer_manifest
from .studio_layers import layer_ids


def digest(token):
    return hashlib.sha256(token.encode("ascii")).digest()


def cover_url(c, snapshots):
    """Use only public, complete faces from the pinned versions, never a plate or signed URL."""
    for m in snapshots:
        if m.get("schema") == "studio-v1":
            faces = m.get("faces", {})
            ids = [faces[k] for k in sorted(faces, key=_face_order)
                   if not PLATE.search(k) and faces[k] == "face_" + k]
        else:
            mapping = m.get("faceToBoard", {})
            ids = [m.get("boards", {}).get(mapping.get(side), {}).get("flat") for side in ("front", "back")]
        for rid in ids:
            spec = m.get("resources", {}).get(rid)
            if not spec or not spec.get("bytes") or spec.get("sha256") == (m.get("source") or {}).get("sha256"):
                continue
            if url := storage.location(c, spec):
                return url + "?x-oss-process=image/resize,m_pad,w_500,h_400,color_F5F5F5/quality,q_92/format,jpg"
    return ""


def share_cover(c, sid):
    rows = c.execute("""SELECT v.manifest FROM design_version v JOIN (
        SELECT issued_version AS vid, 0 AS position FROM design_share WHERE id=?
        UNION ALL SELECT version_id, position FROM design_share_member WHERE share_id=?
    ) versions ON versions.vid=v.id ORDER BY position""", (sid, sid))
    return cover_url(c, (json.loads(row[0]) for row in rows))


def create(store, actor, oid, body):
    ttl = body.get("ttlSeconds", 7 * 86400)
    require(type(ttl) is int and 1 <= ttl <= 30 * 86400, "分享时长须为 1 至 2592000 秒")
    token, sid = secrets.token_urlsafe(32), opaque()
    with store.connection(True) as c:
        order = store.order(c, oid)
        require(order["status"] == "published", "设计单已停用", "ORDER_DISABLED", 409)
        vid = store.version(c, oid, body.get("versionId", order["current_version"]))["id"]
        now = int(time.time())
        c.execute("""INSERT INTO design_share(id,order_id,issued_version,token_digest,scope,
                     created_by,request_id,created_at,expires_at) VALUES(?,?,?,?,'link',?,?,?,?)""",
                  (sid, oid, vid, digest(token), actor, opaque(), now, now+ttl))
        members = body.get("versionIds", [])
        require(isinstance(members, list))
        if body.get("wholeBatch") is True:
            require(order["publish_group_id"] and order["customer_id"])
            current = [r[0] for r in c.execute("""SELECT current_version FROM design_order
                WHERE customer_id=? AND publish_group_id=? ORDER BY updated_at DESC,id""",
                (order["customer_id"], order["publish_group_id"]))]
            require([vid, *members] == current, "批次已更新，请刷新后重试", "VERSION_CONFLICT", 409)
        else:
            require(len(members) <= 19)
        if members:
            require(order["customer_id"] and all(isinstance(v, str) for v in members))
            require(len(set([vid, *members])) == len(members)+1)
            for position, version in enumerate([vid, *members]):
                member = c.execute("""SELECT v.manifest FROM design_version v JOIN design_order o
                    ON v.order_id=o.id WHERE v.id=? AND o.customer_id=? AND o.status='published'""",
                                   (version, order["customer_id"])).fetchone()
                require(member, "请选择同一客户已发布的设计稿")
                projected = preview(json.loads(member["manifest"]))
                require(projected.get("schema") == "studio-v1" and projected["faces"], "套装需要完整的设计面")
                if position:
                    c.execute("INSERT INTO design_share_member VALUES(?,?,?)", (sid, position, version))
        cover = share_cover(c, sid)
        event(c, sid, vid, "create", now)
    return dict(shareId=sid, versionId=vid, token=token, coverUrl=cover, createdAt=now, expiresAt=now+ttl, status="active")


def event(c, sid, vid, action, now):
    c.execute("INSERT INTO design_share_event(share_id,version_id,action,occurred_at) VALUES(?,?,?,?)",
              (sid, vid, action, now))


def listing(store, oid, page, size):
    with store.connection() as c:
        c.execute("BEGIN")
        order = store.order(c, oid)
        query = " FROM design_share WHERE order_id=? AND scope='link'"
        total = c.execute("SELECT count(*)"+query, (oid,)).fetchone()[0]
        rows = c.execute("""SELECT id AS shareId,issued_version AS versionId,created_at AS createdAt,
                            EXISTS(SELECT 1 FROM design_share_member m JOIN design_version v ON v.id=m.version_id
                                   JOIN design_order o ON o.id=v.order_id WHERE m.share_id=design_share.id
                                   AND o.status!='published') AS member_disabled,
                            expires_at AS expiresAt,revoked_at AS revokedAt,
                            (SELECT confirmed_at FROM design_share_confirmation
                             WHERE share_id=design_share.id) AS confirmedAt"""+query+
                         " ORDER BY created_at DESC,id LIMIT ? OFFSET ?", (oid, size, (page-1)*size))
        now = time.time()
        items = []
        for row in rows:
            status = ("revoked" if row["revokedAt"] is not None else
                      "expired" if row["expiresAt"] <= now else
                      "disabled" if order["status"] != "published" or row["member_disabled"] else "active")
            items.append(dict(row, status=status, coverUrl=share_cover(c, row["shareId"])))
            items[-1].pop("member_disabled")
    return dict(items=items, total=total, page=page, pageSize=size)


def revoke(store, actor, oid, sid):
    with store.connection(True) as c:
        row = c.execute("""SELECT issued_version,revoked_at FROM design_share
                           WHERE id=? AND order_id=? AND scope='link'""", (sid, oid)).fetchone()
        require(row, "分享不存在", "SHARE_NOT_FOUND", 404)
        when = row["revoked_at"]
        if when is None:
            when = int(time.time())
            c.execute("UPDATE design_share SET revoked_at=?,revoked_by=? WHERE id=?", (when, actor, sid))
            event(c, sid, row["issued_version"], "revoke", when)
    return dict(shareId=sid, status="revoked", revokedAt=when)


def confirm(store, token, version, terms_version=None):
    require(terms_version in (None, "v1"), "请重新打开并核对定稿条款")
    snapshots = []
    sid, _, manifest = resolve(store, token=token, bundle=snapshots)
    if any(m.get("templateId") == CUSTOM_BOX for m in snapshots):
        require(terms_version == "v1", "请先核对自定义礼盒条款")
    require(manifest.get("schema") != "studio-v1" or manifest["faces"], "缺少完整平面预览图，无法确认定稿")
    require(version == manifest["versionId"], "请重新打开对应版本", "VERSION_CONFLICT", 409)
    with store.connection(True) as c:
        now = int(time.time())
        row = c.execute("""SELECT 1 FROM design_share s JOIN design_order o ON o.id=s.order_id
                           WHERE s.id=? AND s.issued_version=? AND s.revoked_at IS NULL
                           AND s.expires_at>? AND o.status='published'""", (sid, version, now)).fetchone()
        require(row, "分享已失效", "SHARE_DISABLED", 410)
        members(c, sid)
        c.execute("""INSERT INTO design_share_confirmation
                     (share_id, confirmed_at, terms_version, terms_accepted) VALUES(?,?,?,?)
                     ON CONFLICT(share_id) DO NOTHING""", (sid, now, terms_version, int(terms_version is not None)))
        receipt = c.execute("""SELECT confirmed_at, terms_version FROM design_share_confirmation
                               WHERE share_id=?""", (sid,)).fetchone()
    return dict(versionId=version, confirmedAt=receipt["confirmed_at"], termsVersion=receipt["terms_version"])


def members(c, sid):
    rows = c.execute("""SELECT v.manifest,o.status FROM design_share_member m
        JOIN design_version v ON v.id=m.version_id JOIN design_order o ON o.id=v.order_id
        WHERE m.share_id=? ORDER BY m.position""", (sid,)).fetchall()
    require(all(r["status"] == "published" for r in rows), "设计稿已停用", "SHARE_DISABLED", 410)
    return [json.loads(r["manifest"]) for r in rows]


def resolve(store, *, token=None, sid=None, bundle=None, version=None):
    if sid is None:
        require(isinstance(token, str) and re.fullmatch(r"[A-Za-z0-9_-]{43}", token),
                "分享不存在，请检查链接", "SHARE_NOT_FOUND", 404)
        clause, value = "s.token_digest=?", digest(token)
    else:
        # Only after verifying a signed resource URL.
        clause, value = "s.id=?", sid
    with store.connection() as c:
        c.execute("BEGIN")
        row = c.execute("""SELECT s.id,s.revoked_at,s.expires_at,o.status,v.manifest,
                           r.confirmed_at AS confirmed, r.terms_version
                           FROM design_share s JOIN design_order o ON o.id=s.order_id
                           LEFT JOIN design_share_confirmation r ON r.share_id=s.id
                           JOIN design_version v ON v.order_id=o.id AND v.id=s.issued_version
                           WHERE s.scope='link' AND """+clause, (value,)).fetchone()
        extra = members(c, row["id"]) if row and not row["revoked_at"] and row["expires_at"] > time.time() else []
    require(row, "分享不存在，请检查链接", "SHARE_NOT_FOUND", 404)
    require(row["revoked_at"] is None, "分享已撤销，请联系分享人", "SHARE_REVOKED", 410)
    require(row["expires_at"] > time.time(), "分享已过期，请联系分享人", "SHARE_EXPIRED", 410)
    require(row["status"] == "published", "设计稿已停用，请联系分享人", "SHARE_DISABLED", 410)
    # Confirmation belongs only to this link and its immutable version.
    snapshots = [json.loads(row["manifest"]), *extra]
    if bundle is not None:
        bundle.extend(snapshots)
    selected = next((m for m in snapshots if m["versionId"] == version), None) if version else snapshots[0]
    resource(selected)
    manifest = preview(selected)
    if row["confirmed"]:
        manifest.update(confirmedAt=row["confirmed"], termsVersion=row["terms_version"])
    return row["id"], row["expires_at"], manifest


def pick(data, fields):
    return {k: data[k] for k in fields.split() if k in data}


def placement(data):
    return dict(sheets=[pick(s, "id size") for s in data.get("sheets", [])],
                placements=[pick(p, "face sheet matrix") for p in data.get("placements", [])])


def bag_preview(bag, allowed):
    carry = pick(bag, "version enabled printed mode body board size outline units generator margins faceToBoard")
    if not bag["enabled"]:
        return carry
    carry.update(placement(bag))
    carry["boards"] = boards(bag["boards"], allowed)
    for key, fields in (("dimensions", "width height depth"), ("extra", "width height depth"),
                        ("closedBox", "length width height"), ("strap", "type width length color metal"),
                        ("finish", "mode roughness metalness"), ("handle", "bandWidth length diameter")):
        if key in bag:
            carry[key] = pick(bag[key], fields)
    if "avoid" in bag:
        carry["avoid"] = dict(bottomCreaseY=bag["avoid"]["bottomCreaseY"],
                              hardware=[pick(h, "x y radius") for h in bag["avoid"]["hardware"]])
    # Legacy bag source describes UV coordinates, never a file descriptor.
    source = carry["source"] = pick(bag["source"], "node mesh primitive material hex")
    source["basis"] = {k: pick(v, "center right up") for k, v in bag["source"].get("basis", {}).items()
                       if re.fullmatch(r"uv[0-9]*", k)}
    return carry


def _face_order(key):
    name = key.lower().replace("_", "").replace("-", "")
    if name.startswith(("bag", "carrybag", "handbag")):
        side = re.sub(r"^(carrybag|handbag|bag)", "", name)
        return {"front": 3, "back": 4}.get(side, 5)
    return {"front": 0, "back": 1}.get(name, 2)


def preview(m):
    """Project both metadata and allowed downloads from the same immutable snapshot."""
    out = pick(m, "title versionId versionNo publishedAt planned_quantity planned_unit product_kind dimensions")
    if "dimensions" in (m.get("productPreview") or {}):
        out["dimensions"] = m["productPreview"]["dimensions"]
    allowed = {}
    if m.get("schema") == "studio-v1":
        resource(m.get("faces"))
        m = viewer_manifest(m)
        out.update(pick(m, "schema templateId designRevision render3d faces"))
        resource(m.get("render3d") in (None, "render3d") and all(
            re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,47}", k) and v == "face_"+k
            for k, v in m["faces"].items()))
        out["faces"] = {key: m["faces"][key] for key in sorted(m["faces"], key=_face_order)}
        allowed = dict.fromkeys(out["faces"].values(), "image/png")
        if m.get("render3d"):
            allowed["render3d"] = "image/png"
        if "proof3d" in m:
            out["proof3d"] = m["proof3d"]
            allowed.update(dict.fromkeys(layer_ids(m["proof3d"]), "image/png"))
        if m.get("productPreview"):
            out["productPreview"] = pick(m["productPreview"], "title dimensions image names hasModel")
            if m.get("templateId") == CUSTOM_BOX:
                out["productPreview"].update(isCustom2d=True, hasModel=False, faces=out["faces"])
    else:
        resource(m.get("schemaVersion") == 1)
        out.update(pick(m, "schemaVersion boxLabel cover mode faceToBoard"))
        out["color"] = pick(m["color"], "label skuKey hex indices overrides")
        out["model"] = pick(m["model"], "assetId templateRevision glb closedAt durationSec defaultPose autoOpen autoRotate")
        out["finish"] = pick(m["finish"], "uvHeightMm uvGlossPct manualGrainPct autoOpacityPct "
                                          "grainContrast manualStrengthBaked multiplyOpacityBaked")
        render = out["render"] = pick(m["render"], "engine renderRevision profile environment")
        render["environmentMeta"] = pick(m["render"]["environmentMeta"],
            "version three environment sigma size width height rawBytes compressedBytes sha256")
        layout = out["layout"] = pick(m["layout"], "version")
        layout.update(placement(m["layout"]))
        layout["surfaces"] = []
        for face in m["layout"].get("surfaces", []):
            surface = pick(face, "id board outline holes")
            surface["binding"] = pick(face["binding"], "node mesh primitive nodeName space units center right up normal")
            layout["surfaces"].append(surface)
        allowed = {"model": "model/gltf-binary", "profile": "application/json",
                   "environment": "application/octet-stream"}
        out["boards"] = boards(m["boards"], allowed)
        if "carryBag" in m:
            out["carryBag"] = bag_preview(m["carryBag"], allowed)
    resources = out["resources"] = {}
    for rid, mime in allowed.items():
        spec = m["resources"].get(rid)
        if spec is None and rid in ("profile", "environment"):
            continue
        resource(spec and spec["mime"] == mime and re.fullmatch("[0-9a-f]{64}", spec["sha256"])
                 and spec["sha256"] != (m.get("source") or {}).get("sha256"))
        resources[rid] = pick(spec, "mime sha256 bytes width height")
    if "faces" in out:
        out["face_shas"] = {key: resources[rid]["sha256"] for key, rid in out["faces"].items()}
    return out


def boards(mapping, allowed):
    result = {}
    for name, board in mapping.items():
        result[name] = pick(board, "sizeMm blank art flat mask multiply")
        for slot in ("art", "flat", "mask", "multiply"):
            rid = board.get(slot)
            if rid:
                resource(rid == name+slot.capitalize())
                allowed[rid] = "image/png"
    return result


def public_bag(bag):
    """Only expose physical rendering fields, never the proof layout or studio metadata."""
    if not isinstance(bag, dict):
        return None
    result = {}
    for key, fields in (("dimensions", "width height depth"), ("extra", "width height depth"),
                        ("strap", "type width length color metal"), ("finish", "mode roughness metalness")):
        if not isinstance(bag.get(key), dict):
            return None
        result[key] = pick(bag[key], fields)
    if "body" in bag:
        result["body"] = bag["body"]
    # Revalidate even pinned data. Partial or malformed legacy settings use the size fallback.
    from src.services.business.model_proof import validate_bag
    try:
        validate_bag(dict(result, margins=[0]*4, version=1))
    except ValueError:
        return None
    return result


def suite_bag(product):
    saved = public_bag(product.get("bag"))
    if saved:
        return saved
    size = product.get("dimensions")
    if isinstance(size, list) and len(size) == 3 and all(type(n) in (int, float) and 0 < n <= 1000 for n in size):
        # Stand the closed tea box upright. Allow 15 mm across its length,
        # 30 mm above its width and 10 mm around its thickness, as in Studio.
        from src.services.business.studio_design import default_bag
        return public_bag(default_bag(size))
    # Older snapshots may only have a GLB. The viewer measures its closed pose.
    return None


def suite_colors(config, key=None):
    """Only the selected SKU's public inputs. Missing indices enable legacy name matching."""
    indices = config.get("material_indices")
    if indices is None and type(config.get("material_index")) is int:
        indices = [config["material_index"]]
    selected = [n for n in indices if type(n) is int and n >= 0] if isinstance(indices, list) else None
    overrides = config.get("material_colors") or {}
    if key is not None and isinstance(overrides, dict):
        overrides = overrides.get(key, {})
    result = dict(material_indices=selected, material_colors={})
    if isinstance(overrides, dict):
        for i in selected or []:
            color = overrides.get(str(i))
            if isinstance(color, str) and re.fullmatch("#[a-fA-F0-9]{6}", color):
                result["material_colors"][str(i)] = color.upper()
    lining = config.get("lining")
    if isinstance(lining, dict) and isinstance(lining.get("indices"), list):
        color = lining.get("color")
        fixed = [i for i in lining["indices"] if type(i) is int and i >= 0 and i not in (selected or [])]
        if fixed and isinstance(color, str) and re.fullmatch("#[a-fA-F0-9]{6}", color):
            result["lining"] = dict(indices=fixed, color=color.upper())
    colors = config.get("sku_colors")
    base = colors.get(key) if key is not None and isinstance(colors, dict) else config.get("base_color_hex")
    if isinstance(base, str) and re.fullmatch("#[a-fA-F0-9]{6}", base):
        result["base_color_hex"] = base.upper()
    return result


PACKAGING_FIELDS = "schemaVersion packageType sealStyle designRegions size_mm frontAxis flat_mm gusset_mm fin"


def packaging(row):
    from src.services.business import model_proof, pouch
    _, family = pouch.unpack(model_proof.decode(row.get("materials_json"), []))
    if family.get("schemaVersion") != 3:
        return {}
    return pick(family, PACKAGING_FIELDS)


def suite_model(db, raw, product, *, confirmed=False):
    """Keep each live or archived asset together with its own selected SKU."""
    from src.services.business.model_proof import decode
    if raw.get("templateId") == CUSTOM_BOX:
        return dict(glb_url="")
    archived = suite_colors(product)
    if archived["material_indices"] is None:
        archived = suite_colors(raw)
    if product.get("schemaVersion") == 3:
        archived.update(pick(product, PACKAGING_FIELDS))
    archived["glb_url"] = product.get("glb_url", "") if product.get("hasModel") else ""
    archived["base_color_hex"] = (product.get("base_color_hex") or raw.get("base_color_hex")
                                  or product.get("colorHex") or "#ffffff")
    if (not confirmed and archived.get("schemaVersion") == 3 and archived.get("packageType") == "pouch"
            and archived["material_indices"] == list(range(6))):
        from src.services.business.making_pouches import STANDARD_ASSETS
        # These exact immutable objects have a separate right gusset UV on film slot 7.
        if any(archived["glb_url"] == f"https://img.513sjbz.com/product_models/20261229/{stem}.glb"
               for stem, _ in STANDARD_ASSETS.values()):
            archived["material_indices"] = [*archived["material_indices"], 7]
    match = re.fullmatch(r"spu:([1-9][0-9]{0,17})", raw.get("templateId", ""))
    if not match or db is None:
        return archived
    sku = raw.get("sku") or {}
    key = str(sku.get("id") or sku.get("skuId") or "")
    by_id = re.fullmatch(r"[1-9][0-9]{0,17}", key)
    rows = db.query(f"""SELECT a.url, b.model_config, s.id AS sku_id, a.materials_json
        FROM product_model_binding b JOIN product_model_asset a ON a.id=b.model_asset_id
        JOIN product_spu sp ON sp.id=b.spu_id JOIN product_sku s ON s.spu_id=sp.id
        WHERE b.spu_id=%s AND a.deleted_at IS NULL AND sp.deleted_at IS NULL AND sp.status='active'
        AND s.deleted_at IS NULL AND s.status='active' AND s.is_listed=1
        AND {"s.id" if by_id else "s.sku_no"}=%s LIMIT 1""",
        (int(match[1]), int(key) if by_id else raw.get("productCode", "")))
    if not rows or not (rows[0]["url"] or "").startswith("https://"):
        return archived
    row = rows[0]
    config = decode(row["model_config"], {})
    colors = suite_colors(config, str(row["sku_id"])) if isinstance(config, dict) else {}
    meta = packaging(row)
    if "base_color_hex" not in colors:
        if not meta:
            return archived
        colors["base_color_hex"] = archived["base_color_hex"]
    return dict(colors, glb_url=row["url"], **meta)


def frozen_lighting(proof):
    from src.services.business import model_render
    if isinstance(proof, dict) and proof.get("lighting"):
        try:
            return model_render.normalize(proof["lighting"])
        except ValueError:
            return None


def build_styles(snapshots, sign_item, db=None, *, confirmed=False):
    """Build V3 suite styles from studio-v1 snapshots; skip legacy or plate-only versions."""
    from src.services.business import model_render
    current = None
    styles = {}
    for i, raw in enumerate(snapshots):
        if raw.get("schema") != "studio-v1" or not raw.get("faces"):
            continue
        item = preview(raw)
        if not item["faces"]:
            continue
        sign_item(item)
        product = raw.get("productPreview") or {}
        model = suite_model(db, raw, product, confirmed=confirmed)
        lighting = frozen_lighting(raw.get("proof")) or frozen_lighting(product.get("proof"))
        if model.get("schemaVersion") == 3:
            lighting = None
        if not lighting and current is None:
            current = model_render.read(db)["current"] if db is not None else model_render.normalize(model_render.DEFAULT)
        group = raw.get("style_group_name") or ""
        item.update(
            style_group_name=group,
            product_kind=raw.get("product_kind") or "",
            bag_diff_sides=bool(raw.get("bag_diff_sides", False)),
            pouch_shared_side=raw.get("pouch_shared_side") is not False,
            has_3d_model=bool(model["glb_url"]),
            **model,
            lighting=lighting or current,
            face_urls={k: item["resources"][v]["url"] for k, v in item["faces"].items()},
        )
        if item["face_urls"].get("bagFront") or item["face_urls"].get("bagBack"):
            if bag := suite_bag(product):
                item["bag"] = bag
        style = styles.setdefault(group or i, dict(name=group or item["title"], items=[]))
        style["items"].append(item)
    return list(styles.values())
