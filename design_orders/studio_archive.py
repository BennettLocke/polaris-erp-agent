"""Private Studio orders. Only preview images belong in the viewer resource map."""
import hashlib
import json
import re
import time
from contextlib import contextmanager, nullcontext
from threading import Lock

from . import storage, studio_prepare
from .studio_layers import layer_ids, proof_layers
from .archive import Rejected, Archive, conflict, encode, opaque, png, product_rank, require, resource, sha, text


# Serialize simultaneous uploads of the same content without holding SQLite during OSS I/O.
_upload_locks = [Lock() for _ in range(256)]

PLATE = re.compile(r"[-_](?:art|artwork|grain|uv|gold|mask|multiply|foil|roughness|normal)$", re.I)


def v4_faces(product, manifest, faces, proof):
    """Freeze actual print choices. A default-off panel can be selected for this order."""
    layout = product["modelLayout"]
    areas = {a["id"]: a for a in layout["surfaces"]}
    # A composite has one customer PNG but independent, non-baked guide textures.
    sheets = proof.get("faces") if isinstance(proof, dict) else None
    previews = []
    for canvas in layout.get("compositeCanvases", []):
        flat = canvas["flatPreviewKey"]
        keys = [m["regionKey"] for m in canvas["members"]]
        if flat not in faces or not isinstance(sheets, dict) or not any(k in sheets and k not in faces for k in keys):
            continue
        require(all(isinstance(sheets.get(k), dict) and sheets[k].get("mode") in ("rgba", "dual")
                    for k in keys), "整板须提供独立子面贴图")
        supplied = proof.get("faceSheets", {})
        require(isinstance(supplied, dict) and all(supplied.get(k, k) == k for k in keys),
                "整板子面须按原编号独立贴图")
        require(not (set(keys) - {flat}).intersection(faces), "整板只需一张平面图")
        product["names"] = {**product.get("names", {}), flat: canvas["label"]}
        faces = dict(faces)
        del faces[flat]
        faces.update({k: sheets[k].get("artUploadId") for k in keys})
        previews.append(flat)
    if previews:
        product["compositePreviews"] = previews
    allowed = set(areas)
    if product.get("bag"):
        allowed.update(("bagFront", "bagBack"))
    require(faces.keys() <= allowed, "存在未声明或已清空的设计面")
    require(all(not s["required"] or k in faces for k, s in areas.items()), "缺少必印面")
    mapping = {p["face"]: p["sheet"] for p in layout["placements"] if p["face"] in faces}
    if product["packageType"] == "pouch" and "right" in faces:
        mapping["right"] = "left" if manifest["pouch_shared_side"] else "right"
    supplied = proof.get("faceSheets", {}) if isinstance(proof, dict) else {}
    require(isinstance(supplied, dict), "共板映射无效")
    owners, uploads, resolved = {}, {}, {}
    for k in faces:
        sheet = supplied.get(k, k) if proof is not None else mapping.get(k, k)
        require(isinstance(sheet, str), "画板编号无效")
        owner = mapping.get(k, k)
        # A request may split an existing group but cannot join unrelated plates.
        require(owners.setdefault(sheet, owner) == owner, "不同画板不能共用同一板号")
        resolved[k] = sheet
        require(uploads.setdefault(sheet, faces[k]) == faces[k], "共板面须复用同一上传图片")
        if proof is not None:
            require(isinstance(proof, dict) and isinstance(proof.get("faces"), dict)
                    and sheet in proof["faces"], "请列出所有印刷画板")
    if product["packageType"] == "pouch" and manifest["pouch_shared_side"] and {"left", "right"} <= faces.keys():
        require(resolved["left"] == resolved["right"], "泡袋同图两侧须引用同一画板")
    product.update(printedFaces=list(faces), faceSheets=resolved)
    if proof is None and len(uploads) < len(faces):
        manifest["proof3d"] = dict(version=1, faces={k: dict(mode="baked") for k in uploads},
                                   faceSheets=product["faceSheets"])


CUSTOM_BOX = "custom:gift-box"
CUSTOM_FIELDS = set("""customerId requestId productCode templateId designRevision title dimensions faces pouchFlat
    product_kind productKind custom2d orderId baseVersionId source note planned_quantity planned_unit
    publish_group_id publishGroupId style_group_name styleGroupName bag_diff_sides bagDiffSides process""".split())


def custom_preview(body):
    extra = body.keys() - CUSTOM_FIELDS
    require(not extra, "自定义礼盒禁止携带库存、报价、模型或其他字段：" + "、".join(sorted(extra)))
    require(body.get("process", {}) == {}, "自定义礼盒禁止携带加工报价")
    require(body.get("custom2d", True) is True, "custom2d 仅支持 true")
    require(body.get("product_kind", body.get("productKind")) == "gift_box"
            and body.get("productKind", "gift_box") == "gift_box", "自定义礼盒类型必须为 gift_box")
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}", text(body.get("productCode"))),
            "请填写稳定的非库存礼盒编号")
    dimensions = body.get("dimensions")
    require(isinstance(dimensions, list) and len(dimensions) == 2 and
            all(type(n) in (int, float) and 10 <= n <= 3000 for n in dimensions),
            "礼盒长、宽必须为 10 至 3000 毫米的数值")
    names = dict(front="礼盒正面", back="礼盒背面", bagFront="提袋正面", bagBack="提袋背面")
    faces = body.get("faces")
    require(isinstance(faces, dict) and "front" in faces and faces.keys() <= names.keys(),
            "请提供礼盒正面，可选背面、提袋正面和提袋背面")
    return dict(title=text(body.get("title")), hasModel=False, isCustom2d=True, dimensions=dimensions,
                names={k: names[k] for k in faces}, faces={k: "face_"+k for k in faces})


def proof_faces(product, faces):
    if product and product.get("compositePreviews"):
        return dict.fromkeys(product["printedFaces"])
    return faces


def viewer_manifest(manifest):
    """Return only logical Studio faces and their downloads, without changing the archive."""
    if manifest.get("schema") != "studio-v1":
        return manifest
    faces = {k: v for k, v in manifest["faces"].items() if not PLATE.search(k)}
    resource(all(v == "face_"+k for k, v in faces.items()))
    allowed = set(faces.values())
    flat = manifest["resources"].get("pouch_flat")
    if manifest.get("pouchFlat") == "pouch_flat" and flat and flat.get("mime") == storage.PNG:
        allowed.add("pouch_flat")
    if manifest.get("render3d") == "render3d":
        allowed.add("render3d")
    if "proof3d" in manifest:
        proof = proof_layers(manifest["proof3d"], proof_faces(manifest.get("productPreview"), faces),
                             manifest["resources"])
        allowed.update(layer_ids(proof))
        manifest = dict(manifest, proof3d=proof)
    result = dict(manifest, faces=faces, resources={
        k: v for k, v in manifest["resources"].items() if k in allowed})
    if "pouch_flat" not in allowed:
        result.pop("pouchFlat", None)
    product = manifest.get("productPreview")
    if product and "names" in product:
        result["productPreview"] = dict(product, names={
            k: v for k, v in product["names"].items() if k in faces})
    return result


class StudioArchive(Archive):
    @staticmethod
    def info(row):
        data = Archive.info(row)
        # Test-site placeholders do not describe production link grants.
        for key in ("shareStatus", "actions", "thumbnail"):
            data.pop(key)
        if row["custom_dimensions"]:
            data.update(dimensions=json.loads(row["custom_dimensions"]), isCustom2d=True)
        return dict(data, customerId=row["customer_id"])

    @contextmanager
    def write(self, measure):
        with self.connection() as c:
            with measure("lock_wait"):
                c.execute("BEGIN IMMEDIATE")
            with measure("lock_hold"), c:
                yield c

    def prepare(self, actor, body, session_id, measure=nullcontext):
        with measure("validate"):
            groups, output = studio_prepare.parse_items(body, session_id)
        with self.write(measure) as c:
            return studio_prepare.prepare(c, actor, groups, output)

    def discard_source(self, actor, stream, measure=nullcontext):
        digest, size = hashlib.sha256(), 0
        with measure("read_body"):
            while chunk := stream.read(256 * 1024):
                digest.update(chunk)
                size += len(chunk)
        require(size > 0)
        return self.receipt(actor, dict(bytes=size, sha256=digest.hexdigest(),
                                        mime="application/octet-stream", discarded=True), measure=measure)

    def stage(self, actor, data, mime, *, proof_request=None, checksum=None, session_id=None, measure=nullcontext):
        with measure("validate"):
            spec = dict(bytes=len(data), sha256=sha(data), mime=mime)
            if proof_request is not None:
                spec.update(proof_request=text(proof_request), proof_session=session_id)
                resource(mime == storage.PNG and checksum == spec["sha256"])
            if mime != storage.PNG:
                resource(mime == "application/octet-stream")
                spec["discarded"] = True
            else:
                width = int.from_bytes(data[16:20], "big")
                height = int.from_bytes(data[20:24], "big")
                resource(0 < width <= 16384 and 0 < height <= 16384 and width * height <= 24_000_000)
                spec.update(width=width, height=height)
                mode = png(data, spec, allow_gray=proof_request is not None)
                if proof_request is not None:
                    spec["proof_mode"] = mode
        if mime != storage.PNG:
            return self.receipt(actor, spec, measure=measure)
        with _upload_locks[int(spec["sha256"][:2], 16)]:
            try:
                url = self.object_url(spec)
                if not url:
                    with measure("oss"):
                        url = storage.upload(data, spec["sha256"])
            except (OSError, ValueError, ImportError, KeyError) as exc:
                raise Rejected("设计图上传失败", "UNAVAILABLE", 503) from exc
            return self.receipt(actor, spec, url, verified_mode=mode, measure=measure)

    def receipt(self, actor, spec, url=None, *, verified_mode=None, measure=nullcontext):
        uid = opaque()
        with self.write(measure) as c:
            now = int(time.time())
            if url:
                existing = storage.location(c, spec)
                if not existing:
                    storage.register(c, spec, url)
                url = existing or url
                if verified_mode:
                    studio_prepare.record_verified(c, actor, spec, url, verified_mode)
            c.execute("DELETE FROM studio_upload WHERE expires<=?", (now,))
            c.execute("INSERT INTO studio_upload VALUES(?,?,?,?)", (uid, actor, now+3600, encode(spec)))
        return studio_prepare.receipt_data(uid, now+3600, spec, url)

    def resolve(self, c, actor, uid, mime, *, checks, foils, proof_request=None, session_id=None, foil=False):
        row = c.execute("SELECT spec,expires FROM studio_upload WHERE id=? AND actor=?",
                        (text(uid), actor)).fetchone()
        require(row, "上传凭据无效", "FORBIDDEN", 403)
        require(row["expires"] > time.time(), "上传已过期", "RESOURCE_EXPIRED", 410)
        checks[uid.strip()] = row["spec"]
        spec = json.loads(row["spec"])
        resource(spec["mime"] == mime)
        require(spec.pop("proof_request", None) == proof_request, "分层资源用途或发布批次不符")
        require(spec.pop("proof_session", None) == session_id, "分层资源不属于当前会话", "FORBIDDEN", 403)
        mode = spec.pop("proof_mode", None)
        if foil:
            resource(mode in ("1", "L", "LA", "I;16", "RGBA"))
            foils.add(spec["sha256"])
        return spec

    @staticmethod
    def prior_receipt(c, actor, key, digest):
        prior = c.execute("SELECT digest,receipt FROM design_batch WHERE actor=? AND request_id=?",
                          (actor, key)).fetchone()
        if prior:
            conflict(prior["digest"] == digest and prior["receipt"])
            return json.loads(prior["receipt"])

    def publish_studio(self, actor, designer, body, customer, *, product_preview=None, session_id=None,
                       measure=nullcontext):
        key = text(body.get("requestId"))
        digest = sha(encode(body).encode())
        with self.connection() as c:
            if prior := self.prior_receipt(c, actor, key, digest):
                return prior
        with measure("erp"):
            if callable(customer):
                customer = customer()
        custom = text(body.get("templateId")) == CUSTOM_BOX
        if custom:
            product_preview = custom_preview(body)
        product = text(body.get("productCode"))
        title = text(body.get("title", product))
        faces = body.get("faces")
        require(isinstance(faces, dict) and 1 <= len(faces) <= 64 and
                all(re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,47}", k) for k in faces))
        require(all(isinstance(body.get(k, {}), dict) for k in ("sku", "process")))
        quantity = body.get("planned_quantity")
        require(quantity is None or (type(quantity) is int and 1 <= quantity <= 10_000_000),
                "planned_quantity 必须为 1 到 10000000 的整数")
        unit = body.get("planned_unit")
        require(unit in (None, "", "个", "套"), "planned_unit 只能为个或套")
        note = body.get("note", "")
        require(isinstance(note, str) and len(note) <= 2000)
        manifest = dict(schema="studio-v1", customerId=customer["customerId"], productCode=product,
                        templateId=text(body.get("templateId")), designRevision=text(body.get("designRevision")),
                        title=title, boxLabel=product, color={"label": ""}, sku=body.get("sku", {}),
                        process=body.get("process", {}), note=note,
                        faces={k: "face_"+k for k in faces}, resources={})
        if isinstance(body.get("alias"), str) and body["alias"].strip():
            manifest["alias"] = body["alias"].strip()
        pouch_color = body.get("pouch_color")
        if isinstance(pouch_color, dict) and isinstance(pouch_color.get("name"), str):
            manifest["pouch_color"] = {"name": pouch_color["name"].strip()}
        group = body.get("publish_group_id", body.get("publishGroupId"))
        if group is not None:
            require(isinstance(group, str))
            if group.strip():
                manifest["publish_group_id"] = text(group, 128)
        if body.get("proof"):
            from .sharing import frozen_lighting
            if lighting := frozen_lighting(body["proof"]):
                manifest["proof"] = dict(lighting=lighting)
        if "planned_quantity" in body:
            manifest["planned_quantity"] = quantity
        if "planned_unit" in body:
            manifest["planned_unit"] = unit or None
        for field, alias, default in (("bag_diff_sides", "bagDiffSides", False),
                                      ("pouch_shared_side", "pouchSharedSide", True)):
            manifest[field] = body.get(field, body.get(alias, default))
            require(type(manifest[field]) is bool)
        for field, alias in (("style_group_name", "styleGroupName"), ("product_kind", "productKind"),
                             ("base_color_hex", "baseColorHex")):
            value = body.get(field) or body.get(alias)
            if value:
                manifest[field] = text(value)
        if custom:
            manifest["bag_diff_sides"] = "bagBack" in faces
        require(re.fullmatch("#[a-fA-F0-9]{6}", manifest.get("base_color_hex", "#ffffff")))
        require(not any(PLATE.search(k) or re.search(r"[-_]white$", k, re.I) for k in faces),
                "不能将工艺分版作为设计面，请更新肆界并发布完整平面预览图")
        if callable(product_preview):
            with measure("erp"):
                product_preview = product_preview()
        if product_preview and not {"pouch_shared_side", "pouchSharedSide"}.intersection(body):
            manifest["pouch_shared_side"] = product_preview.get("pouch_shared_side", True)
        if product_preview and product_preview.get("schemaVersion") == 4:
            conflict(product_preview.get("designRevision") == manifest["designRevision"])
            product_preview = dict(product_preview)
            v4_faces(product_preview, manifest, faces, body.get("proof3d"))
        checks, foils = {}, set()
        with measure("validate"), self.connection() as c:
            def resolve(uid, mime, **kwargs):
                return self.resolve(c, actor, uid, mime, checks=checks, foils=foils, **kwargs)

            if body.get("source") is not None:
                resolve(body["source"], "application/octet-stream")
            resources = manifest["resources"]
            if product_preview:
                manifest["productPreview"] = product_preview
                if product_preview.get("bag_style"):
                    manifest.update(spuId=product_preview["spuId"], bag_style=product_preview["bag_style"])
            flat = body.get("pouchFlat")
            if flat not in (None, ""):
                require(product_rank(manifest) == 2, "pouchFlat 仅适用于泡袋")
                require(isinstance(flat, str) and re.fullmatch("[0-9a-f]{32}", flat), "pouchFlat 上传 ID 无效")
                try:
                    resources["pouch_flat"] = resolve(flat, storage.PNG)
                except Rejected as exc:
                    raise Rejected(f"pouchFlat 需要有效的 PNG 上传凭据：{exc}", exc.code, exc.status) from exc
                manifest["pouchFlat"] = "pouch_flat"
            if body.get("render3d"):
                manifest["render3d"] = "render3d"
                resources["render3d"] = resolve(body["render3d"], "image/png")
            for face, uid in faces.items():
                resources["face_"+face] = resolve(uid, "image/png")
            if "proof3d" in body:
                manifest["proof3d"] = proof_layers(body["proof3d"], proof_faces(product_preview, faces), resources,
                    lambda uid, foil=False: resolve(uid, "image/png", proof_request=key,
                                                    session_id=session_id, foil=foil))
            unique = {spec["sha256"]: spec for spec in resources.values()}
            require(sum(spec["bytes"] for spec in unique.values()) <= 256*1024*1024,
                    "版本资源超过 256 MiB", "TOO_LARGE", 413)
            remote = storage.locations(c, unique)
        local = unique.keys() - remote.keys()
        with measure("local"):
            resource(all(self.local_valid(unique[digest_key]) for digest_key in local - foils))

        with self.write(measure) as c:
            if prior := self.prior_receipt(c, actor, key, digest):
                return prior
            current = None
            if "orderId" in body:
                current = self.order(c, body["orderId"])
                conflict(current["customer_id"] == customer["customerId"] and current["status"] == "published"
                         and current["current_version"] == body.get("baseVersionId"))
            else:
                require("baseVersionId" not in body)
            rows = c.execute("SELECT id,spec,expires FROM studio_upload WHERE actor=? AND id IN ("
                             + ",".join("?" for _ in checks) + ")", (actor, *checks)).fetchall()
            require(len(rows) == len(checks) and all(checks[r["id"]] == r["spec"] for r in rows),
                    "上传凭据无效", "FORBIDDEN", 403)
            require(all(r["expires"] > time.time() for r in rows), "上传已过期", "RESOURCE_EXPIRED", 410)
            available = storage.locations(c, unique).keys()
            resource(foils <= available and unique.keys() <= available | local)
            batch = opaque()
            c.execute("INSERT INTO design_batch VALUES(?,?,?,?,?,?,NULL)", (batch,actor,key,digest,"{}",0))
            return self.append_version(c, actor, designer, current, {"customer": customer["name"]},
                                       manifest, title, product, None, batch, customer["customerId"])

    query = """ FROM design_version v JOIN design_order o ON o.id=v.order_id """
    fields = """SELECT o.id AS orderId,o.number AS orderNo,o.customer_id AS customerId,
              o.customer AS customerName,v.id AS versionId,v.seq AS versionNo,v.product_code AS productCode,
              v.title,v.designer,v.published_at AS publishedAt,o.current_version AS currentVersionId,
              json_extract(v.manifest, '$.planned_quantity') AS planned_quantity,
              json_extract(v.manifest, '$.planned_unit') AS planned_unit"""

    def history(self, customer, product, page, size):
        filters, args = [], []
        if customer is not None:
            filters.append("o.customer_id=?")
            args.append(customer)
        if product is not None:
            filters.append("v.product_code=?")
            args.append(text(product))
        query = self.query + (" WHERE "+" AND ".join(filters) if filters else "")
        with self.connection() as c:
            c.execute("BEGIN")
            total = c.execute("SELECT COUNT(*)"+query, args).fetchone()[0]
            rows = c.execute(self.fields+query+" ORDER BY v.published_at DESC,v.id LIMIT ? OFFSET ?",
                             args+[size,(page-1)*size])
            return dict(items=[dict(r) for r in rows], total=total, page=page, pageSize=size)

    def snapshot(self, vid):
        with self.connection() as c:
            row = c.execute(self.fields+",v.manifest"+self.query+" WHERE v.id=?", (text(vid),)).fetchone()
        require(row, "版本不存在", "VERSION_UNAVAILABLE", 404)
        data = dict(row)
        data["manifest"] = json.loads(data["manifest"])
        for key in ("planned_quantity", "planned_unit"):
            data["manifest"].setdefault(key, None)
        return data
