"""Private Studio orders. Only preview images belong in the viewer resource map."""
import hashlib
import json
import re
import time

from . import storage
from .archive import Rejected, Archive, conflict, encode, opaque, png, require, resource, sha, text


PLATE = re.compile(r"[-_](?:art|artwork|grain|uv|gold|mask|multiply|foil|roughness|normal)$", re.I)


def viewer_manifest(manifest):
    """Return only logical Studio faces and their downloads, without changing the archive."""
    if manifest.get("schema") != "studio-v1":
        return manifest
    faces = {k: v for k, v in manifest["faces"].items() if not PLATE.search(k)}
    resource(all(v == "face_"+k for k, v in faces.items()))
    allowed = set(faces.values())
    if manifest.get("render3d") == "render3d":
        allowed.add("render3d")
    result = dict(manifest, faces=faces, resources={
        k: v for k, v in manifest["resources"].items() if k in allowed})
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
        return dict(data, customerId=row["customer_id"])

    def discard_source(self, actor, stream):
        digest, size = hashlib.sha256(), 0
        while chunk := stream.read(256 * 1024):
            digest.update(chunk)
            size += len(chunk)
        require(size > 0)
        return self.receipt(actor, dict(bytes=size, sha256=digest.hexdigest(),
                                        mime="application/octet-stream", discarded=True))

    def stage(self, actor, data, mime):
        spec = dict(bytes=len(data), sha256=sha(data), mime=mime)
        if mime == "image/png":
            width = int.from_bytes(data[16:20], "big")
            height = int.from_bytes(data[20:24], "big")
            resource(0 < width <= 16384 and 0 < height <= 16384 and width * height <= 24_000_000)
            spec.update(width=width, height=height)
            png(data, spec)
            try:
                url = self.object_url(spec) or storage.upload(data)
            except (OSError, ValueError, ImportError, KeyError) as exc:
                raise Rejected("设计图上传失败", "UNAVAILABLE", 503) from exc
        else:
            resource(mime == "application/octet-stream")
            spec["discarded"] = True
        return self.receipt(actor, spec, url if mime == storage.PNG else None)

    def receipt(self, actor, spec, url=None):
        uid, now = opaque(), int(time.time())
        with self.connection(True) as c:
            if url:
                if not storage.location(c, spec):
                    storage.register(c, spec, url)
                url = storage.location(c, spec)
            c.execute("DELETE FROM studio_upload WHERE expires<=?", (now,))
            c.execute("INSERT INTO studio_upload VALUES(?,?,?,?)", (uid, actor, now+3600, encode(spec)))
        receipt = dict(uploadId=uid, expiresAt=now+3600, **spec)
        if url:
            receipt["url"] = url
        return receipt

    def resolve(self, c, actor, uid, mime):
        row = c.execute("SELECT spec,expires FROM studio_upload WHERE id=? AND actor=?",
                        (text(uid), actor)).fetchone()
        require(row, "上传凭据无效", "FORBIDDEN", 403)
        require(row["expires"] > time.time(), "上传已过期", "RESOURCE_EXPIRED", 410)
        spec = json.loads(row["spec"])
        resource(spec["mime"] == mime)
        return spec

    def publish_studio(self, actor, designer, body, customer, *, product_preview=None):
        key = text(body.get("requestId"))
        digest = sha(encode(body).encode())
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
                                      ("pouch_shared_side", "pouchSharedSide", (product_preview or {}).get("pouch_shared_side", True))):
            manifest[field] = body.get(field, body.get(alias, default))
            require(type(manifest[field]) is bool)
        for field, alias in (("style_group_name", "styleGroupName"), ("product_kind", "productKind"),
                             ("base_color_hex", "baseColorHex")):
            value = body.get(field) or body.get(alias)
            if value:
                manifest[field] = text(value)
        require(re.fullmatch("#[a-fA-F0-9]{6}", manifest.get("base_color_hex", "#ffffff")))
        with self.connection(True) as c:
            prior = c.execute("SELECT * FROM design_batch WHERE actor=? AND request_id=?", (actor,key)).fetchone()
            if prior:
                conflict(prior["digest"] == digest and prior["receipt"])
                return json.loads(prior["receipt"])
            require(not any(PLATE.search(k) for k in faces),
                    "不能将工艺分版作为设计面，请更新肆界并发布完整平面预览图")
            current = None
            if "orderId" in body:
                current = self.order(c, body["orderId"])
                conflict(current["customer_id"] == customer["customerId"] and current["status"] == "published"
                         and current["current_version"] == body.get("baseVersionId"))
            else:
                require("baseVersionId" not in body)
            if body.get("source") is not None:
                self.resolve(c, actor, body["source"], "application/octet-stream")
            resources = manifest["resources"]
            if product_preview:
                manifest["productPreview"] = product_preview
                if product_preview.get("bag_style"):
                    manifest.update(spuId=product_preview["spuId"], bag_style=product_preview["bag_style"])
            if body.get("render3d"):
                manifest["render3d"] = "render3d"
                resources["render3d"] = self.resolve(c, actor, body["render3d"], "image/png")
            for face, uid in faces.items():
                resources["face_"+face] = self.resolve(c, actor, uid, "image/png")
            unique = {spec["sha256"]: spec for spec in resources.values()}
            require(sum(spec["bytes"] for spec in unique.values()) <= 256*1024*1024,
                    "版本资源超过 256 MiB", "TOO_LARGE", 413)
            resource(all(self.valid(spec) for spec in unique.values()))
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
