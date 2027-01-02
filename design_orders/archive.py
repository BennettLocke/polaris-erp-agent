"""Isolated, immutable proof archive. The employee site never opens the ERP database."""
import hashlib
import json
import os
import re
import secrets
import sqlite3
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path

from . import storage
from PIL import Image, UnidentifiedImageError


def product_rank(manifest):
    """Stable presentation order only. Never change the archived version or sales kind."""
    product = manifest.get("productPreview") or {}
    kind = str(manifest.get("product_kind") or manifest.get("packageType") or product.get("packageType") or "").lower()
    keys = [re.sub("[-_]", "", k.lower()) for k in manifest.get("faces") or {}]
    if kind in ("pouch", "泡袋") or (keys and all(k.startswith("pouch") for k in keys)):
        return 2
    if kind in ("bag", "carry_bag", "handbag", "提袋", "手提袋") or (
        keys and all(k.startswith(("bag", "carrybag", "handbag")) for k in keys)
    ):
        return 1
    if kind not in ("box", "gift_box", "礼盒"):
        label = str(manifest.get("templateId") or "") + str(product.get("title") or "")
        if (re.search("pouch|泡袋", label, re.I)
                or any(k.startswith(("backleft", "backright", "gusset")) for k in keys)
                or ("泡袋" in (manifest.get("title") or "") and not any("bag" in k or "box" in k for k in keys))):
            return 2
    return 0


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":"))


def instant():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


class Rejected(Exception):
    def __init__(self, msg, code="INVALID_INPUT", status=400):
        super().__init__(msg)
        self.code, self.status = code, status


def require(ok, msg="发布数据不完整", code="INVALID_INPUT", status=400):
    if not ok:
        raise Rejected(msg, code, status)


def text(value, limit=80):
    require(isinstance(value, str) and 0 < len(value.strip()) <= limit and value.isprintable(), "请检查名称和编号")
    return value.strip()


def conflict(ok):
    require(ok, "设计单或模板已更新，请刷新后重新确认", "VERSION_CONFLICT", 409)


def resource(ok):
    require(ok, "资源缺失、校验失败或尺寸不一致", "ASSET_INCOMPLETE", 422)


def opaque():
    return secrets.token_hex(16)


def png(data, spec, *, allow_gray=False):
    resource(len(data) == spec["bytes"])
    try:
        with Image.open(BytesIO(data), formats=["PNG"]) as im:
            mode = im.mode
            resource(im.size == (spec["width"], spec["height"]) and
                     (mode in ("RGB", "RGBA") or (allow_gray and mode in ("1", "L", "LA", "I;16")))
                     and not im.is_animated)
            im.verify()
        with Image.open(BytesIO(data)) as im:
            im.load()
        return mode
    except (Image.DecompressionBombError, UnidentifiedImageError, OSError, SyntaxError, ValueError):
        resource(False)


def validate(body, catalog):
    ref = body["binding"]
    item = next((i for i in catalog["items"] if i["assetId"] == ref["assetId"]), None)
    template = catalog.get("templates", {}).get(str(ref["assetId"])) if "templates" in catalog else catalog
    v4 = item and item.get("schemaVersion") == 4
    conflict(item and template and item["enabled"] and (item["mode"] in ("shared","individual")
             or v4 and item["mode"] == "mapped")
             and all(ref[k] == item[k] for k in ("spuId","assetId","revision","sha256","mode","boards"))
             and ref["renderRevision"] == catalog["renderRevision"]
             and ref["catalogVersion"] == catalog["catalogVersion"])
    cfg = item["config"]
    key = text(body["skuKey"], 16)
    selected = next((s for s in item["skus"] if str(s["id"]) == key), None)
    indices = [cfg["material_index"]] if cfg["version"] == 1 else cfg["material_indices"]
    require(selected and cfg["asset_id"] == item["assetId"] and key in cfg["sku_colors"]
            and indices and set(indices) <= {m["index"] for m in item["materials"]}, "请重新选择网站配色")
    overrides = cfg.get("material_colors", {}).get(key, {})
    color = dict(skuKey=key, label=selected["color"], hex=cfg["sku_colors"][key].upper(),
                 indices=list(dict.fromkeys(indices)),
                 overrides={str(i):overrides[str(i)].upper() for i in indices if str(i) in overrides})
    conflict(body["color"] == color)
    recipe = body["finish"]
    for k, maximum in (("manualGrainPct",100), ("uvGlossPct",100), ("uvHeightMm",.52)):
        require(type(recipe[k]) in (float,int) and 0 <= recipe[k] <= maximum, "工艺参数无效")
    auto = recipe["autoOpacityPct"]
    require(isinstance(auto, list) and len(auto) <= 128 and
            all(type(n) in (int,float) and 0 <= n <= 100 for n in auto) and sorted(set(auto)) == auto)
    finish = dict(uvHeightMm=recipe["uvHeightMm"], uvGlossPct=recipe["uvGlossPct"],
                  manualGrainPct=recipe["manualGrainPct"], autoOpacityPct=auto,
                  grainContrast=.78 if auto else 0, manualStrengthBaked=True, multiplyOpacityBaked=True)
    require(recipe == finish and re.fullmatch(r"[0-9]{13}", body["rev"]))
    specs = body["resources"]
    boards, bag_boards = {}, {}
    submitted = dict(body["boards"])
    if v4:
        layout = item.get("modelLayout") or item["layout"]
        # An enabled optional surface may have no artwork. Freeze only printed
        # sheets, so the native viewer never needs to invent a white plate.
        for sheet in layout["sheets"]:
            board = submitted.get(sheet["id"])
            if board and board.get("blank") is True:
                require(board == dict(sizeMm=sheet["size"], blank=True))
                del submitted[sheet["id"]]
        active = {s["id"] for s in layout["surfaces"] if s.get("enabled", s["defaultEnabled"]) or s["required"]}
        mapping = {p["face"]: p["sheet"] for p in layout["placements"]
                   if p["face"] in active and p["sheet"] in submitted}
        active = set(mapping)
        require(all(not s["required"] or s["id"] in active for s in layout["surfaces"]), "缺少必印面画板")
        require(1 <= len(active) <= 64, "请检查启用面和必印面")
        layout = dict(layout, sheets=[s for s in layout["sheets"] if s["id"] in mapping.values()],
                      surfaces=[s for s in layout["surfaces"] if s["id"] in active],
                      placements=[p for p in layout["placements"] if p["face"] in active])
    else:
        layout, mapping = template["layout"], template["faceToBoard"]
    box_mode = body.get("boxMode",item["mode"])
    if box_mode != item["mode"]:
        require(box_mode=="individual" and item["mode"]=="shared" and len(item["boards"])>2)
        mapping = {f["id"]:f["id"] for f in layout["surfaces"]}
        layout = dict(layout, sheets=[dict(id=f["id"],size=f["board"]) for f in layout["surfaces"]],
                      placements=[dict(p,sheet=p["face"]) for p in layout["placements"]])
    sheets = {s["id"]:s["size"] for s in layout.get("sheets", [])}
    if not v4 and not sheets and len(item["boards"]) == 2:
        sheets = dict(zip(("front","back"),item["boards"]))
    if v4:
        require(set(mapping.values()) == set(sheets) and set(sheets) <= submitted.keys(), "缺少启用面画板")
    else:
        require("front" in sheets and "back" in sheets)
    mode = body.get("bagMode","none")
    require(mode in ("none","shared","individual"))
    carry = dict(version=1,enabled=False)
    if mode != "none":
        spec = template.get("bag")
        conflict(spec)
        material = spec["source"]["material"]
        paper = spec.get("body") if spec["finish"]["mode"]=="custom" else (
            overrides.get(str(material),color["hex"]) if material in indices else spec["source"]["hex"])
        conflict(body.get("bagHex")==paper.upper())
        faces = ["bagFront","bagBack"]
        links = {k:k if mode=="individual" else "bagFront" for k in faces}
        extra = dict.fromkeys(links.values(),spec["board"])
        sheets.update(extra)
        carry = dict(spec,enabled=True,body=paper.upper(),mode=mode,faceToBoard=links,
                     sheets=[dict(id=k,size=v) for k,v in extra.items()],
                     placements=[dict(face=k,sheet=v,matrix=[1,0,0,1,0,0]) for k,v in links.items()],
                     boards=bag_boards)
    ids = set()
    for face,size in sheets.items():
        board = submitted[face]
        is_bag = face in ("bagFront","bagBack") and (not v4 or face not in mapping.values())
        if is_bag and board.get("blank") is True:
            require(board == dict(sizeMm=size,blank=True))
            bag_boards[face] = board
            continue
        expected = dict(sizeMm=size, blank=False, art=face+"Art", flat=face+"Flat", mask=face+"Mask",
                        multiply=face+"Multiply" if board["multiply"] is not None else None)
        require(board == expected and (auto or not board["multiply"]), "画板映射或尺寸不一致")
        (bag_boards if is_bag else boards)[face] = expected
        dims = set()
        for slot in ("art","flat","mask","multiply"):
            name = board[slot]
            if not name:
                continue
            ids.add(name)
            info = specs[name]
            resource(set(info) == {"mime","width","height","bytes","sha256"} and info["mime"] == "image/png"
                     and type(info["bytes"]) is int and 0 < info["bytes"] <= 20*1024*1024
                     and re.fullmatch("[0-9a-f]{64}", info["sha256"]))
            w,h = info["width"],info["height"]
            resource(all(type(x) is int and 1 <= x <= 4096 for x in (w,h)) and w*h <= 9000000
                     and abs(w*size[1]-h*size[0]) <= 1.1*max(size))
            dims.add((w,h))
        resource(len(dims) == 1)
    resource(ids == set(specs) and set(sheets) == set(submitted))
    if bag_boards:
        carry["printed"] = any(not b["blank"] for b in bag_boards.values())
    product = selected.get("sku_no") or item["codes"][item["skus"].index(selected)]
    return dict(schemaVersion=1, title=text(body["title"]), boxLabel=item["title"],productCode=product,
                **(dict(carryBag=carry) if "bagMode" in body else {}),
                cover=(next(iter(boards))+"Flat" if v4 else "frontFlat"),
                model=dict(assetId=item["assetId"], templateRevision=item["revision"],
                **(dict(schemaVersion=4, modelSha256=item["sha256"]) if v4 else {}),
                glb="model", closedAt="end", durationSec=template["durationSec"],
                defaultPose="closed", autoOpen=False, autoRotate=False),
                color=color, mode=box_mode, layout=layout, faceToBoard=mapping,
                render=dict(engine="three@0.186.1", renderRevision=catalog["renderRevision"],
                            profile="profile", environment="environment", environmentMeta=catalog["environmentMeta"]),
                boards=boards, finish=finish, resources={**specs, **template["files"]},
                export=dict(format="SJBZ4", rev=body["rev"]))


class Archive:
    def __init__(self, root):
        self.root = Path(root)
        self.files = self.root / "objects"
        self.files.mkdir(parents=True, exist_ok=True)
        self.db = self.root / "archive.sqlite3"
        with self.connection() as c:
            c.executescript(Path(__file__).with_name("schema.sql").read_text(encoding="utf8"))
        # CREATE TABLE IF NOT EXISTS doesn't add columns to the phase-two archive.
        with self.connection(True) as c:
            if not any(row["name"] == "status" for row in c.execute("PRAGMA table_info(design_order)")):
                c.execute("""ALTER TABLE design_order ADD COLUMN status TEXT NOT NULL
                             DEFAULT 'published' CHECK(status IN ('published','disabled'))""")
            if not any(row["name"] == "customer_id" for row in c.execute("PRAGMA table_info(design_order)")):
                c.execute("ALTER TABLE design_order ADD COLUMN customer_id INTEGER CHECK(customer_id > 0)")
            if not any(row["name"] == "publish_group_id" for row in c.execute("PRAGMA table_info(design_order)")):
                c.execute("ALTER TABLE design_order ADD COLUMN publish_group_id TEXT")
            c.execute("""CREATE INDEX IF NOT EXISTS design_publish_group
                         ON design_order(customer_id,publish_group_id,id)""")
            columns = {row["name"] for row in c.execute("PRAGMA table_info(design_share_confirmation)")}
            if "terms_version" not in columns:
                c.execute("ALTER TABLE design_share_confirmation ADD COLUMN terms_version TEXT")
            if "terms_accepted" not in columns:
                c.execute("""ALTER TABLE design_share_confirmation ADD COLUMN terms_accepted
                             INTEGER NOT NULL DEFAULT 0 CHECK(terms_accepted IN (0,1))""")
            share_columns = {row["name"] for row in c.execute("PRAGMA table_info(design_share)")}
            if "token_ciphertext" not in share_columns:
                c.execute("ALTER TABLE design_share ADD COLUMN token_ciphertext BLOB")
            if "token_nonce" not in share_columns:
                c.execute("ALTER TABLE design_share ADD COLUMN token_nonce BLOB")
            if "token_key_version" not in share_columns:
                c.execute("ALTER TABLE design_share ADD COLUMN token_key_version TEXT")
            if "is_permanent" not in share_columns:
                c.execute(
                    "ALTER TABLE design_share ADD COLUMN is_permanent INTEGER NOT NULL DEFAULT 0 CHECK(is_permanent IN (0,1))"
                )
            c.execute("CREATE INDEX IF NOT EXISTS design_customer ON design_order(customer_id,id)")
            c.execute("CREATE INDEX IF NOT EXISTS design_product ON design_version(product_code,order_id,seq)")
            if c.execute("PRAGMA user_version").fetchone()[0] < 6:
                c.execute("PRAGMA user_version=6")

    @contextmanager
    def connection(self, write=False):
        c = sqlite3.connect(self.db, timeout=10, isolation_level=None)
        c.row_factory = sqlite3.Row
        c.create_function("product_rank", 1, lambda raw: product_rank(json.loads(raw)), deterministic=True)
        try:
            c.execute("PRAGMA foreign_keys=ON")
            with c:
                if write:
                    c.execute("BEGIN IMMEDIATE")
                yield c
        finally:
            c.close()

    def catalog(self):
        return json.loads((self.root/"catalog.json").read_text(encoding="utf8"))

    def put(self, data, mime):
        digest = sha(data)
        path = self.files/digest
        if not self.valid(dict(sha256=digest, bytes=len(data), mime=mime)):
            with tempfile.NamedTemporaryFile(dir=self.files, delete=False) as tmp:
                tmp.write(data)
                tmp.flush()
                os.fsync(tmp.fileno())
            os.replace(tmp.name, path)
        return dict(bytes=len(data), sha256=digest, mime=mime)

    def object_url(self, spec):
        if spec.get("mime") == storage.PNG:
            with self.connection() as c:
                return storage.location(c, spec)

    def download_target(self, spec):
        # In-flight signed URLs and the isolated viewer reject redirects.
        if url := self.object_url(spec):
            try:
                return BytesIO(storage.verified_bytes(url, spec))
            except (OSError, ValueError) as exc:
                raise Rejected("设计图读取失败", "UNAVAILABLE", 503) from exc
        resource(self.local_valid(spec))
        return self.files/spec["sha256"]

    def valid(self, spec):
        return bool(self.object_url(spec)) or self.local_valid(spec)

    def local_valid(self, spec):
        path = self.files/spec["sha256"]
        return path.is_file() and path.stat().st_size == spec["bytes"] and sha(path.read_bytes()) == spec["sha256"]

    def batch(self, c, actor, batch):
        row = c.execute("SELECT * FROM design_batch WHERE id=? AND actor=?", (text(batch),actor)).fetchone()
        require(row, "未找到发布批次", "FORBIDDEN", 403)
        require(row["receipt"] or row["expires"] > time.time(), "批次过期，请重新发布", "RESOURCE_EXPIRED", 410)
        return row

    def start(self, actor, body):
        key = text(body["requestId"])
        raw = encode(body)
        digest = sha(raw.encode())
        with self.connection(True) as c:
            row = c.execute("SELECT * FROM design_batch WHERE actor=? AND request_id=?", (actor,key)).fetchone()
            if row:
                conflict(row["digest"] == digest)
                if row["receipt"]:
                    return dict(receipt=json.loads(row["receipt"]))
                self.batch(c, actor, row["id"])
            else:
                require(body["action"] in ("new","update","clone"))
                text(body["internalName"])
                text(body["customer"])
                self.target(c, body)
                validate(body, self.catalog())
                batch = opaque()
                c.execute("INSERT INTO design_batch VALUES (?,?,?,?,?,?,NULL)",
                          (batch,actor,key,digest,raw,int(time.time())+3600))
        return dict(batchId=row["id"] if row else batch,
                    missing=[k for k,v in body["resources"].items() if not self.valid(v)])

    def upload(self, actor, batch, name, data):
        with self.connection() as c:
            row = self.batch(c, actor, batch)
        conflict(not row["receipt"])
        spec = json.loads(row["payload"])["resources"].get(name)
        resource(spec)
        resource(sha(data) == spec["sha256"])
        png(data, spec)
        self.put(data, "image/png")
        return {"uploaded":name}

    def target(self, c, body):
        if body["action"] in ("new","clone"):
            require(not body.get("orderId") and not body.get("baseVersionId"))
            return None
        row = self.order(c, body["orderId"])
        require(row["customer"] == text(body["customer"]), "换客户请另存为新单")
        conflict(row["current_version"] == body["baseVersionId"])
        return row

    def publish(self, actor, designer, body, restore=False):
        with self.connection(True) as c:
            if restore:
                key = text(body["requestId"])
                digest = sha(encode(body).encode())
                row = c.execute("SELECT * FROM design_batch WHERE actor=? AND request_id=?", (actor,key)).fetchone()
                if row:
                    conflict(row["digest"] == digest and row["receipt"])
                    return json.loads(row["receipt"])
                batch = opaque()
                c.execute("INSERT INTO design_batch VALUES(?,?,?,?,?,?,NULL)", (batch,actor,key,digest,"{}",0))
                current = self.order(c, body["orderId"])
                conflict(current["current_version"] == body["baseVersionId"])
                prior = self.version(c, current["id"], body["versionId"])
                manifest = json.loads(prior["manifest"])
                internal,product,source = prior["internal_name"],prior["product_code"],prior["id"]
            else:
                batch = body["batchId"]
                row = self.batch(c, actor, batch)
                if row["receipt"]:
                    return json.loads(row["receipt"])
                body = json.loads(row["payload"])
                current = self.target(c, body)
                catalog = self.catalog()
                manifest = validate(body, catalog)
                internal,product,source = text(body["internalName"]),manifest["productCode"],None
            for rid,spec in manifest["resources"].items():
                resource(self.valid(spec))
                if spec["mime"] == "image/png":
                    url = self.object_url(spec)
                    image = storage.verified_bytes(url, spec) if url else (self.files/spec["sha256"]).read_bytes()
                    resource(sha(image) == spec["sha256"])
                    png(image, spec)
                    if rid.endswith(("Mask","Art")):
                        resource(image[25] == 6 and image[24] == 8)
            return self.append_version(c, actor, designer, current, body, manifest, internal, product, source, batch)

    def append_version(self, c, actor, designer, current, body, manifest, internal, product, source, batch,
                       customer_id=None):
        now,vid = instant(),opaque()
        group = manifest.get("publish_group_id")
        if current:
            oid,number,seq = current["id"],current["number"],current["seq"]+1
            c.execute("UPDATE design_order SET current_version=?,updated_at=?,publish_group_id=? WHERE id=?",
                      (vid,now,group,oid))
        else:
            oid,seq = opaque(),1
            number = "DS"+now[:10].replace("-","")+oid[:10].upper()
            c.execute("INSERT INTO design_order(id,number,customer,owner,current_version,updated_at,customer_id,publish_group_id) VALUES(?,?,?,?,?,?,?,?)",
                      (oid,number,text(body["customer"],255),actor,vid,now,customer_id,group))
        result = dict(orderId=oid,orderNo=number,versionId=vid,versionNo=seq,publishedAt=now)
        manifest.update(versionId=vid, versionNo=seq, publishedAt=now)
        c.execute("INSERT INTO design_version VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                  (vid,oid,seq,internal,manifest["title"],product,manifest["boxLabel"],manifest["color"]["label"],
                   actor,designer,now,source,encode(manifest)))
        c.execute("UPDATE design_batch SET receipt=?,payload='{}' WHERE id=?", (encode(result),batch))
        return result

    def order(self, c, oid):
        row = c.execute(self.summary+" WHERE o.id=?", (text(oid),)).fetchone()
        require(row, "设计单不存在", "VERSION_UNAVAILABLE", 404)
        return row

    def version(self, c, oid, vid):
        row = c.execute("SELECT * FROM design_version WHERE order_id=? AND id=?", (oid,text(vid))).fetchone()
        require(row, "该版本不存在", "VERSION_UNAVAILABLE", 404)
        return row

    summary = """SELECT o.*,v.seq,v.product_code,v.color_label,v.title,v.internal_name,v.designer,v.box_label,
                 json_extract(v.manifest, '$.cover') AS archived_cover,
                 CASE WHEN json_extract(v.manifest, '$.templateId')='custom:gift-box'
                      THEN json_extract(v.manifest, '$.productPreview.dimensions') END AS custom_dimensions
                 FROM design_order o JOIN design_version v ON o.current_version=v.id"""

    @staticmethod
    def info(row):
        return dict(orderId=row["id"],orderNo=row["number"],customer=row["customer"],designer=row["designer"],
                    internalName=row["internal_name"],title=row["title"],boxLabel=row["box_label"],
                    productCode=row["product_code"],color=row["color_label"],updatedAt=row["updated_at"],
                    versionId=row["current_version"],versionNo=row["seq"],thumbnail=row["archived_cover"] or "frontFlat",
                    status=row["status"],shareStatus="disabled",actions=["preview","history"])

    def listing(self, body, *, grouped=False):
        page,size = body.get("page",1),body.get("pageSize",20)
        require(all(type(n) is int for n in (page,size)) and 1<=page<=100000 and 1<=size<=100)
        require(body.get("status") in (None,"","all","published","disabled"))
        keyword = str(body.get("keyword","")).strip()[:100]
        filters,params = [],[]
        if body.get("status") in ("published", "disabled"):
            filters.append("o.status=?")
            params.append(body["status"])
        if keyword:
            cols = ["number", "customer", "designer", "title", "internal_name", "product_code",
                    "box_label", "color_label", "json_extract(v.manifest, '$.style_group_name')"]
            matches = [f"instr(lower({col}),lower(?))" for col in cols]
            params.extend([keyword] * len(cols))
            if re.fullmatch(r"[0-9]{1,18}", keyword):
                matches.append("o.customer_id = ?")
                params.append(int(keyword))
            filters.append("(" + " OR ".join(matches) + ")")
        if body.get("customerId") is not None:
            require(type(body["customerId"]) is int and 0 < body["customerId"] < 2**63)
            filters.append("o.customer_id=?")
            params.append(body["customerId"])
        for k in ("designer","product_code","customer"):
            if body.get(k):
                filters.append(k+"=?")
                params.append(text(body[k], 255 if k == "customer" else 80))
        search = self.summary + (" WHERE "+" AND ".join(filters) if filters else "")
        with self.connection() as c:
            c.execute("BEGIN")
            designers = [r[0] for r in c.execute("""SELECT DISTINCT designer FROM design_order o
                         JOIN design_version v ON v.id=o.current_version ORDER BY designer""")]
            if grouped:
                return dict(self.grouped_listing(c, search, params, page, size), designers=designers)
            total = c.execute("SELECT COUNT(*) FROM ("+search+")",params).fetchone()[0]
            rows = c.execute(search+" ORDER BY updated_at DESC,o.id LIMIT ? OFFSET ?",params+[size,(page-1)*size])
            return dict(items=[self.info(row) for row in rows],total=total,page=page,pageSize=size,designers=designers)

    def grouped_listing(self, c, search, params, page, size):
        # Match any member, then expand the complete batch before ranking cards.
        # Keep legacy orders in a separate key space, even if IDs collide.
        groups = f"""WITH hits AS ({search}),
            matched AS (
                SELECT DISTINCT customer_id, publish_group_id,
                    CASE WHEN publish_group_id IS NULL THEN id END AS single_id FROM hits
            )"""
        total = c.execute(groups + " SELECT COUNT(*) FROM matched", params).fetchone()[0]
        query = groups + """, members AS (
            SELECT o.id, o.updated_at, m.* FROM matched m JOIN design_order o
              ON o.id=m.single_id OR (o.customer_id=m.customer_id AND o.publish_group_id=m.publish_group_id)
        ), cards AS (
            SELECT max(updated_at) AS latest, min(id) AS anchor, customer_id, publish_group_id, single_id
            FROM members GROUP BY customer_id,publish_group_id,single_id
            ORDER BY latest DESC,anchor LIMIT ? OFFSET ?
        ) """ + self.summary + """
            JOIN cards g ON g.single_id=o.id
              OR (g.customer_id=o.customer_id AND g.publish_group_id=o.publish_group_id)
            ORDER BY g.latest DESC,g.anchor,product_rank(v.manifest),o.updated_at DESC,o.id"""
        cards = {}
        for row in c.execute(query, [*params, size, (page-1)*size]):
            group = row["publish_group_id"]
            key = (row["customer_id"], group) if group else row["id"]
            item = self.info(row)
            if not group:
                cards[key] = item
                continue
            if key not in cards:
                cards[key] = dict(item, publishGroupId=group, members=[], versionIds=[])
            cards[key]["members"].append(item)
            cards[key]["versionIds"].append(item["versionId"])
        return dict(items=list(cards.values()), total=total, page=page, pageSize=size)

    def detail(self, body):
        with self.connection() as c:
            row = self.order(c, body["orderId"])
            version = self.version(c, row["id"], body.get("versionId") or row["current_version"])
            history = c.execute("""SELECT id AS versionId,seq AS versionNo,designer,published_at AS publishedAt,
                                 restored_from AS restoredFrom,internal_name AS internalName,title FROM design_version
                                 WHERE order_id=? ORDER BY seq DESC""",(row["id"],))
            return dict(order=self.info(row),manifest=json.loads(version["manifest"]),history=[dict(v) for v in history])

    def assets(self, vid):
        with self.connection() as c:
            row = c.execute("SELECT manifest FROM design_version WHERE id=?", (text(vid),)).fetchone()
        require(row, "版本不存在", "VERSION_UNAVAILABLE", 404)
        return json.loads(row["manifest"])["resources"]
