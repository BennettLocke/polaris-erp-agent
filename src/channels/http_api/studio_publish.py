"""Authenticated Studio customer lookup, publishing and version-scoped downloads."""
import hmac
import os
import re
import sqlite3
import time
from functools import lru_cache
from pathlib import Path

from flask import current_app, make_response, request, send_file, url_for

from design_orders.archive import Rejected, require, resource
from design_orders.studio_archive import CUSTOM_BOX, StudioArchive


def number(value, maximum=2**63-1):
    require(isinstance(value, str) and re.fullmatch(r"[0-9]{1,19}", value)
            and 0 < int(value) <= maximum, "数字参数无效")
    return int(value)


def pagination():
    args = request.args
    return number(args.get("page", "1"), 100000), number(args.get("page_size", args.get("limit", "20")), 100)


def kh_code(cid):
    return f"KH{int(cid):06d}"


KH_KEYWORD = re.compile(r"(?i:kh)[-_\s]*0*([1-9][0-9]{0,18})")


def kh_id(keyword):
    match = KH_KEYWORD.fullmatch(keyword)
    cid = int(match.group(1)) if match else 0
    return cid if 0 < cid < 2**63 else None


def display(row):
    phone = re.sub(r"\D", "", row["phone"] or "")
    return dict(customerId=row["id"], khCode=kh_code(row["id"]), name=row["name"] or f"客户#{row['id']}",
                contactName=row["contact_name"] or "", phoneMasked="****"+phone[-4:] if len(phone)>4 else "")


CUSTOMERS = " FROM party WHERE kind='customer' AND deleted_at IS NULL"
FIELDS = "SELECT id,name,contact_name,phone"


def customer(db, cid):
    require(type(cid) is int and 0 < cid < 2**63, "客户编号无效")
    rows = db.query(FIELDS+CUSTOMERS+" AND id=%s", (cid,))
    require(rows, "客户不存在", "NOT_FOUND", 404)
    return display(rows[0])


def create_customer(db):
    from src.core.customer_name import normalize_customer_name

    body = request.get_json(silent=True)
    require(isinstance(body, dict), "请求格式错误")
    require(all(isinstance(body.get(k, ""), str) for k in ("name", "contactName", "phone")),
            "客户名称、联系人和电话须为字符串")
    name = normalize_customer_name(body.get("name"))
    require(name, "客户名称不能为空")
    result = db.customer_create(name, body.get("contactName", "").strip(), body.get("phone", "").strip())
    require(result["code"] == 0, result.get("msg") or "客户创建失败")
    data = result["data"]
    return dict(customer(db, data["id"]), existed=bool(data.get("existed")))


def customers(db):
    page, size = pagination()
    keyword = request.args.get("keyword", "").strip()
    require(len(keyword) <= 100)
    query, args = CUSTOMERS, []
    if keyword:
        like = "%"+keyword+"%"
        digits = re.sub(r"\D", "", keyword)
        args = [like, like, like, "%"+digits+"%" if digits else like]
        cid = kh_id(keyword)
        query += " AND (name LIKE %s OR contact_name LIKE %s OR phone LIKE %s OR phone_normalized LIKE %s"
        query += " OR id = %s)" if cid else ")"
        args += [cid] if cid else []
    total = db.query("SELECT COUNT(*) AS total"+query, args)[0]["total"]
    rows = db.query(FIELDS+query+" ORDER BY name,id LIMIT %s OFFSET %s", args+[size,(page-1)*size])
    return dict(items=list(map(display, rows)), total=total, page=page, pageSize=size)


@lru_cache(maxsize=1)
def archive(root):
    require(root and Path(root).is_absolute(), "未配置独立设计归档目录", "UNAVAILABLE", 503)
    return StudioArchive(root)


def upload(store, actor, session_id, measure):
    filename = request.args.get("filename", "")
    require(re.fullmatch(r"[^/\\\x00-\x1f]{1,240}", filename), "文件名无效")
    mime = {".png": "image/png", ".sj": "application/octet-stream", ".vectorcraft": "application/octet-stream"}.get(Path(filename).suffix.lower())
    require(mime and request.mimetype == mime, "文件类型不匹配", "INVALID_TYPE", 415)
    require(request.content_length, "需要非空文件及 Content-Length")
    purpose = request.args.get("purpose")
    require(purpose in (None, "proof3d") and (not purpose or mime == "image/png"), "上传用途无效")
    if mime == "image/png":
        require(request.content_length <= 20*1024*1024, "PNG 超过 20 MiB", "TOO_LARGE", 413)
        with measure("read_body"):
            data = request.get_data(cache=False)
        if purpose:
            return store.stage(actor, data, mime, measure=measure,
                               proof_request=request.args.get("requestId", ""), session_id=session_id,
                               checksum=request.args.get("sha256"))
        return store.stage(actor, data, mime, measure=measure)
    return store.discard_source(actor, request.stream, measure)


def signature(actor, vid, rid, until):
    key = current_app.secret_key
    return hmac.digest(key.encode() if isinstance(key, str) else key, f"studio:{actor}:{vid}:{rid}:{until}".encode(), "sha256").hex()


def detail(store, actor, vid):
    data = store.snapshot(vid)
    manifest = data["manifest"]
    until = int(time.time())+600

    def sign(rid, spec):
        spec.update(expiresAt=until, url=url_for("studio.desktop", version_id=vid, resource_id=rid,
                                                 until=until, sig=signature(actor, vid, rid, until)))

    for rid, spec in manifest["resources"].items():
        url = None if rid.startswith("proof3d_") else store.object_url(spec)
        if url:
            spec.update(url=url)
        else:
            sign(rid, spec)
    if manifest.get("schema") == "studio-v1" and manifest.get("source") and store.local_valid(manifest["source"]):
        sign("source", manifest["source"])
    else:
        manifest.pop("source", None)
    return data


def download(store, actor, vid, rid):
    manifest = store.snapshot(vid)["manifest"]
    source = rid == "source" and manifest.get("schema") == "studio-v1"
    if source:
        require(manifest.get("source") and store.local_valid(manifest["source"]), "工程文件不存在", "NOT_FOUND", 404)
    until = request.args.get("until", 0, type=int)
    require(time.time() < until <= time.time()+601 and
            hmac.compare_digest(request.args.get("sig", "").encode(), signature(actor, vid, rid, until).encode()),
            "请刷新资源链接", "RESOURCE_EXPIRED", 410)
    spec = manifest["source"] if source else manifest["resources"].get(rid)
    resource(spec)
    response = send_file(store.download_target(spec), mimetype=spec["mime"], as_attachment=source,
                         download_name=vid+".vectorcraft" if source else None, conditional=False, etag=False)
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


def freeze_v4(db, body, product):
    if product.get("schemaVersion") != 4:
        return product
    from src.services.business import model_proof
    from design_orders.sharing import PACKAGING_V4_FIELDS, pick
    item = next((i for i in model_proof.catalog(db, workspace=True)["items"]
                 if i["templateId"] == body["templateId"].strip()), None)
    require(item and item.get("schemaVersion") == 4 and item["modelSha256"] == product["modelSha256"]
            and item["assetId"] == product["assetId"] and item["designRevision"] == body.get("designRevision"),
            "设计模板已更新，请重新读取商品", "CONFLICT", 409)
    product.update(pick(item, PACKAGING_V4_FIELDS))
    product.setdefault("names", {}).update({s["id"]: s["label"] for s in item["modelLayout"]["surfaces"]})
    return product


def product_preview(db, body):
    """Snapshot public product data only. Never trust client-supplied image addresses."""
    template = str(body.get("templateId")).strip()
    if template == CUSTOM_BOX:
        # StudioArchive builds this snapshot without consulting inventory or model bindings.
        return None
    if template.startswith("pouch:"):
        from src.services.business import making_pouches, making_projects
        from design_orders.sharing import packaging
        style = template.removeprefix("pouch:")
        with db.transaction() as cur:
            rows = making_pouches.load(cur)
            row = rows.get(style)
            require(row, "泡袋模板已变更，请重新选择")
            require(str(body.get("spuId", row["spu_id"])) == str(row["spu_id"]), "泡袋模板编号不匹配")
            # Publishing artwork without a quote is valid. When supplied, use the order calculator.
            process = body.get("process", {})
            if isinstance(process, dict) and "making" in process:
                payload = process["making"]
                require(isinstance(payload, dict) and payload.get("bag_style") == style
                        and isinstance(payload.get("project_code"), str), "报价与泡袋模板不匹配")
                projects = making_projects.projects(cur, service_rows=rows)
                order = making_projects.studio_selection(payload, projects)
                require(order.project_code in making_projects.POUCH_FINISH, "请选择泡袋加工服务")
                quote = making_projects.calculate(projects, order)
                total = quote["total_price"]
                supplied = process.get("making_total", total)
                require(total is not None and type(supplied) in (int, float) and supplied == total
                        and body.get("planned_quantity", order.qty) == order.qty, "泡袋数量或价格已变化，请重新试算")
        base = body.get("base_color_hex") or body.get("baseColorHex") or row["model_config"]["sku_colors"][str(row["spu_id"])]
        require(isinstance(base, str) and re.fullmatch("#[a-fA-F0-9]{6}", base), "泡袋底色无效")
        return freeze_v4(db, body, dict(title=row["title"], dimensions=row["template"]["dimensions_mm"],
                    spuId=row["spu_id"], bag_style=style,
                    hasModel=True, glb_url=row["url"], material_indices=row["model_config"]["material_indices"],
                    colorHex=base, base_color_hex=base, pouch_shared_side=False,
                    names={a["id"]: a["name"] for a in row["designRegions"]}, **packaging(row)))
    match = re.fullmatch(r"spu:([1-9][0-9]{0,17})", template)
    if not match:
        return None
    sku = body.get("sku") if isinstance(body.get("sku"), dict) else {}
    sku_key = str(sku.get("id") or sku.get("skuId") or "")
    sku_id = int(sku_key) if re.fullmatch(r"[1-9][0-9]{0,17}", sku_key) else 0
    from src.services.business.flat_design import SMALL_BOX_SPEC_SQL, palette, resolve
    from src.services.business import model_proof
    rows = db.query(f"""SELECT sp.title,sp.size_label,sp.product_type,sp.length_mm,sp.width_mm,sp.height_mm,
            {SMALL_BOX_SPEC_SQL},
            COALESCE((SELECT pm.url FROM product_media pm WHERE pm.spu_id=sp.id
                AND pm.sku_id IS NULL AND pm.media_type='main_image' AND pm.is_active=1
                ORDER BY pm.sort_order,pm.id DESC LIMIT 1),s.main_image_url) AS image,
            a.id AS model_id, a.sha256, a.url AS glb_url, a.materials_json, proof.setting_value,
            b.model_config, s.id AS sku_id, s.color, fd.setting_value AS draft
            FROM product_spu sp JOIN product_sku s ON s.spu_id=sp.id
            LEFT JOIN product_model_binding b ON b.spu_id=sp.id
            LEFT JOIN product_model_asset a ON a.id=b.model_asset_id AND a.deleted_at IS NULL
            LEFT JOIN system_setting proof ON proof.setting_key=CONCAT('{model_proof.PREFIX}',a.id)
            LEFT JOIN system_setting fd ON fd.setting_key=CONCAT('flat_design_v1_',sp.id)
            WHERE sp.id=%s AND sp.deleted_at IS NULL AND sp.status='active'
            AND s.deleted_at IS NULL AND s.status='active' AND s.is_listed=1
            ORDER BY (s.id=%s) DESC,(s.sku_no=%s) DESC,s.id LIMIT 1""",
                    (int(match[1]), sku_id, str(body.get("productCode", ""))))
    if not rows:
        return None
    from src.services.business.gift_dimensions import measurements
    from src.services.business.model_proof import decode
    row = rows[0]
    product = dict(title=row["title"], dimensions=measurements(row), hasModel=bool(row["model_id"]))
    if row["model_id"] and (row.get("glb_url") or "").startswith("https://"):
        product["glb_url"] = row["glb_url"]
    if row["model_id"]:
        from design_orders.sharing import frozen_lighting, suite_colors, public_bag
        proof = model_proof.state(dict(row, id=row["model_id"], spu_id=int(match[1])))
        if lighting := frozen_lighting(proof):
            product["proof"] = dict(lighting=lighting)
        config = decode(row.get("model_config"), {})
        product.update(suite_colors(config, str(row.get("sku_id"))))
        from design_orders.sharing import packaging
        product.update(packaging(row))
        if product.get("packageType") == "pouch":
            product["pouch_shared_side"] = config.get("pouch_shared_side", True)
    key = str(row.get("sku_id"))
    colors = palette(decode(row["draft"], {}), decode(row.get("model_config"), {}) if row["model_id"] else {}, [key])
    product.update(color=row.get("color") or "", colorHex=colors.get(key, ""))
    image = (row["image"] or "").split("?")[0]
    if image.startswith("https://img.513sjbz.com/"):
        product["image"] = image
    faces = body.get("faces")
    if isinstance(faces, dict):
        if row["model_id"] and ("bagFront" in faces or "bagBack" in faces):
            if bag := public_bag(proof.get("bag")):
                product["bag"] = bag
        draft = resolve(row, decode(row["draft"], {}), product["hasModel"])
        product["names"] = {face["id"]: face["name"] for face in (draft or {}).get("faces", [])
                            if face["id"] in faces}
    return freeze_v4(db, body, product)


def dispatch(db, user, route, params, reply, session_id, auth_start=None):
    if route not in ("designs/upload", "designs/prepare", "designs/publish"):
        return _dispatch(db, user, route, params, reply, session_id)
    from src.services.business.design_media import Timing
    from src.engine.exceptions import DBError
    from pymysql.err import MySQLError
    from werkzeug.exceptions import HTTPException

    timing = Timing(auth_start, publishing=True)
    try:
        response = make_response(_dispatch(db, user, route, params, reply, session_id, timing.measure))
    except HTTPException as exc:
        response = exc.get_response()
    except (DBError, MySQLError, sqlite3.OperationalError):
        response = make_response(reply(503, "设计服务暂时不可用，请稍后重试"))
    response.headers["X-SJ-Timing"] = timing.header()
    current_app.logger.info("Studio %s status=%d %s", route, response.status_code, timing.header())
    return response


def _dispatch(db, user, route, params, reply, session_id, measure=None):
    try:
        if route == "customers":
            if request.method == "POST":
                return reply(msg="ok", **create_customer(db))
            return reply(**customers(db))
        if "customer_id" in params:
            return reply(**customer(db, number(params["customer_id"])))
        actor = "studio:"+str(user["id"])
        store = archive(os.environ.get("SJAGENT_STUDIO_ARCHIVE"))
        if route == "designs/approve-order":
            from design_orders.checkout import approve
            return reply(**approve(store, user, request.get_json(silent=True), lambda cid: customer(db, cid)))
        if route == "designs/upload":
            return reply(**upload(store, actor, session_id, measure))
        if route in ("designs/prepare", "designs/publish"):
            require(request.content_length and request.is_json)
            with measure("read_body"):
                body = request.get_json(silent=True)
            require(isinstance(body, dict))
            if route == "designs/prepare":
                return reply(**store.prepare(actor, body, session_id, measure))
            return reply(**store.publish_studio(
                actor, user["name"], body, lambda: customer(db, body.get("customerId")),
                session_id=session_id, product_preview=lambda: product_preview(db, body), measure=measure))
        if route == "designs/history":
            cid = number(request.args["customer_id"]) if "customer_id" in request.args else None
            return reply(**store.history(cid, request.args.get("product_code"), *pagination()))
        if "resource_id" in params:
            return download(store, actor, params["version_id"], params["resource_id"])
        return reply(**detail(store, actor, params["version_id"]))
    except sqlite3.OperationalError:
        if route == "designs/approve-order":
            return reply(503, "设计归档暂时不可用，请稍后重试", error="UNAVAILABLE")
        raise
    except Rejected as exc:
        if route == "designs/approve-order":
            return reply(exc.status, str(exc), error=exc.code)
        return reply(exc.status, str(exc))
    except (ValueError, RecursionError):
        return reply(400, "请求格式错误")
