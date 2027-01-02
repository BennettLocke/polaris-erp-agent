"""Native administrator reads and isolated anonymous preview capabilities."""
import base64
import hashlib
import hmac
import json
import os
import re
import tempfile
import time
from contextlib import suppress

from flask import Blueprint, current_app, jsonify, request, send_file, url_for
from PIL import Image

from design_orders import sharing, storage
from design_orders.archive import Rejected, require, resource
from design_orders.studio_archive import CUSTOM_BOX, viewer_manifest
from src.services.business import get_auth_service, get_settings_service
from src.services.business.auth import is_internal_user, token_hash

from .studio_publish import archive, number, pagination

designs = Blueprint("mini_designs", __name__, url_prefix="/api/mini/designs")
customer_designs = Blueprint("mini_customer_designs", __name__, url_prefix="/api/mini/customer/designs")
public_preview = Blueprint("design_preview", __name__, url_prefix="/api/mini/design-share")
PREVIEW_TOKEN_TTL = 600


def store():
    return archive(os.environ.get("SJAGENT_STUDIO_ARCHIVE"))


def actor():
    return "mini:"+str(request.native_user["id"])


def _secret_bytes():
    key = current_app.secret_key
    return key.encode() if isinstance(key, str) else key


def _preview_token_sig(encoded):
    message = b"mini-admin-preview-3d-v1:" + encoded.encode("ascii")
    return hmac.digest(_secret_bytes(), message, "sha256").hex()


def issue_preview_token(oid, vid, until, *, customer=None, batch=None):
    payload = [oid, vid, until]
    if batch:
        payload.append({"batch": batch})
    elif customer:
        payload.append(customer)
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    encoded = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    return f"adm1.{encoded}.{_preview_token_sig(encoded)}"


def verify_preview_token(token):
    require(isinstance(token, str) and len(token) <= 400, "预览签名无效，请重新打开设计稿", "RESOURCE_INVALID", 403)
    parts = token.split(".")
    require(len(parts) == 3 and parts[0] == "adm1"
            and re.fullmatch(r"[A-Za-z0-9_-]{8,256}", parts[1])
            and re.fullmatch(r"[0-9a-f]{64}", parts[2])
            and hmac.compare_digest(parts[2], _preview_token_sig(parts[1])),
            "预览签名无效，请重新打开设计稿", "RESOURCE_INVALID", 403)
    try:
        padded = parts[1] + "=" * (-len(parts[1]) % 4)
        oid, vid, until, *scope = json.loads(base64.urlsafe_b64decode(padded))
    except (ValueError, TypeError):
        raise Rejected("预览签名无效，请重新打开设计稿", "RESOURCE_INVALID", 403) from None
    require(isinstance(oid, str) and isinstance(vid, str) and type(until) is int
            and 0 < until <= time.time() + PREVIEW_TOKEN_TTL + 1,
            "预览签名无效，请重新打开设计稿", "RESOURCE_INVALID", 403)
    require(until > time.time(), "预览已过期，请返回重新打开", "RESOURCE_EXPIRED", 410)
    if scope and not isinstance(scope[0], dict):
        cid, session_id = scope[0]
        _check_customer_session(cid, session_id)
        _customer_order_or_forbid(store(), cid, oid)
    return oid, vid, until, scope[0] if scope else None


def preview_file_signature(vid, rid, until):
    message = json.dumps(["mini-admin-preview-file-v1", vid, rid, until]).encode()
    return hmac.digest(_secret_bytes(), message, "sha256").hex()


def pouch_thumbnail(manifest):
    if manifest.get("pouchFlat") == "pouch_flat":
        flat = manifest["resources"]["pouch_flat"]
        url = flat["url"]
        # Private endpoints serve the signed original. Only OSS supports resizing.
        flat["thumbnailUrl"] = (url + "?x-oss-process=image/resize,w_800/format,webp"
                                if url.startswith(storage.DOMAIN + "/design_archive/") else url)


def _texture_url(spec, url):
    # Only signed face URLs are eligible. Originals, proof channels and 2D downloads stay intact.
    spec["textureUrl"] = url + "&texture=" + spec["sha256"]


def _send_resource(archive_store, rid, spec, until):
    digest = request.args.get("texture")
    if not digest:
        return send_file(archive_store.download_target(spec), mimetype=spec["mime"], conditional=False, etag=False)
    resource(rid.startswith("face_") and spec["mime"] == storage.PNG and digest == spec["sha256"]
             and re.fullmatch("[0-9a-f]{64}", digest))
    # Immutable archive data. Authenticate before looking up any derived file, even on a cache hit.
    path = archive_store.root / "textures-v1" / (digest + ".webp")
    if not path.is_file():
        source = archive_store.download_target(spec)
        temporary = None
        try:
            path.parent.mkdir(exist_ok=True)
            with Image.open(source) as image:
                image.thumbnail((1280, 1280), Image.Resampling.BICUBIC)
                with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
                    temporary = output.name
                    image.save(output, "WEBP", quality=85, method=3)
            os.replace(temporary, path)
            temporary = None
        except (OSError, ValueError, KeyError, Image.DecompressionBombError):
            current_app.logger.warning("3D WebP unavailable, serving original", exc_info=True)
            return send_file(archive_store.download_target(spec), mimetype=spec["mime"], conditional=False, etag=False)
        finally:
            if temporary:
                with suppress(FileNotFoundError):
                    os.unlink(temporary)
    response = send_file(path, mimetype="image/webp", conditional=False, etag=False)
    response.headers["Cache-Control"] = f"private, max-age={max(0, int(until - time.time()))}, immutable"
    return response


def sign_preview(manifest, until):
    vid = manifest["versionId"]
    archive_store = store()
    for rid, spec in manifest["resources"].items():
        sig = preview_file_signature(vid, rid, until)
        signed = url_for("design_preview.preview_file", vid=vid, rid=rid, until=until, sig=sig)
        if rid.startswith("face_"):
            _texture_url(spec, signed)
        if not rid.startswith("proof3d_") and (url := archive_store.object_url(spec)):
            spec.update(url=url)
        else:
            spec.update(expiresAt=until, url=signed)
    pouch_thumbnail(manifest)


@designs.after_request
@customer_designs.after_request
@public_preview.after_request
def private(response):
    if not response.headers.get("Cache-Control"):
        response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@designs.errorhandler(Rejected)
@customer_designs.errorhandler(Rejected)
@public_preview.errorhandler(Rejected)
def rejected(exc):
    return jsonify(code=exc.status, error=exc.code, msg=str(exc), data={}), exc.status


def reply(data):
    return jsonify(code=0, msg="", data=data)


def payload(limit=4096):
    require(request.content_length and request.content_length <= limit and request.is_json, "请提交 JSON 对象")
    body = request.get_json(silent=True)
    require(isinstance(body, dict), "请提交 JSON 对象")
    return body


@designs.get("")
def orders():
    page, size = pagination()
    args = request.args
    cid = number(args["customer_id"]) if "customer_id" in args else None
    archive_store = store()
    data = archive_store.listing(dict(customerId=cid, customer=args.get("customer"), status=args.get("status"),
                                      keyword=args.get("keyword", ""), page=page, pageSize=size), grouped=True)
    with archive_store.connection() as c:
        for card in data["items"]:
            versions = card.get("versionIds") or [card["versionId"]]
            rows = c.execute("""SELECT v.manifest FROM json_each(?) ids
                                JOIN design_version v ON v.id=ids.value ORDER BY ids.key""", (json.dumps(versions),))
            card["coverUrl"] = sharing.cover_url(c, (json.loads(row[0]) for row in rows))
    return reply(data)


@designs.get("/<oid>")
def detail(oid):
    data = store().detail(dict(orderId=oid, versionId=request.args.get("version_id")))
    raw = data["manifest"]
    until = int(time.time()) + 600
    principal = actor()
    styles = sharing.build_styles([raw], lambda item: sign(item, principal, until), get_settings_service().db)
    # Do not issue Studio source credentials to a miniapp session.
    manifest = data["manifest"] = dict(viewer_manifest(raw), displayTitle=sharing.display_title(raw))
    manifest.pop("source", None)
    if styles:
        manifest["face_shas"] = styles[0]["items"][0]["face_shas"]
    sign(manifest, principal, until)
    data["styles"] = styles
    data["customerName"] = sharing.clean_customer_name((data.get("order") or {}).get("customer"), raw)
    return reply(data)


def _preview_batch(archive_store, oid, vid):
    # Same authoritative membership and ordering as grouped_listing and wholeBatch shares.
    # Bind the short grant to this exact snapshot, never to future additions to the group.
    with archive_store.connection() as c:
        c.execute("BEGIN")
        order = archive_store.order(c, oid)
        group, customer = order["publish_group_id"], order["customer_id"]
        require(group and customer and order["current_version"] == vid and order["status"] == "published",
                "批次已更新，请刷新后重试", "VERSION_CONFLICT", 409)
        members = c.execute("""SELECT v.id, v.manifest FROM design_order o
            JOIN design_version v ON v.id=o.current_version AND v.order_id=o.id
            WHERE o.customer_id=? AND o.publish_group_id=? AND o.status='published'
            ORDER BY product_rank(v.manifest),o.updated_at DESC,o.id""", (customer, group)).fetchall()
    ids = [row["id"] for row in members]
    digest = hashlib.sha256(json.dumps([customer, group, ids]).encode()).hexdigest()
    return ids, digest, members


@designs.post("/<oid>/preview-token")
def preview_token(oid):
    body = payload(64 * 1024) if request.content_length else {}
    vid_arg = body.get("versionId")
    if vid_arg is not None:
        require(isinstance(vid_arg, str) and bool(vid_arg), "版本编号无效")
    archive_store = store()
    raw = archive_store.detail({"orderId": oid, "versionId": vid_arg})["manifest"]
    vid = raw["versionId"]
    batch = None
    if "versionIds" in body:
        ids, batch, _ = _preview_batch(archive_store, oid, vid)
        require(ids == body["versionIds"], "批次已更新，请刷新后重试", "VERSION_CONFLICT", 409)
    else:
        require(raw.get("schema") == "studio-v1" and raw.get("templateId") != CUSTOM_BOX and viewer_manifest(raw).get("faces"),
                "当前版本不支持 V3 立体预览", "VERSION_UNAVAILABLE", 400)
    until = int(time.time()) + PREVIEW_TOKEN_TTL
    return reply({"token": issue_preview_token(oid, vid, until, batch=batch), "versionId": vid, "expiresAt": until})


@designs.route("/<oid>/shares", methods=["GET", "POST"])
def shares(oid):
    if request.method == "POST":
        return reply(sharing.create(store(), actor(), oid, payload(64 * 1024)))
    active_only = str(request.args.get("active_only") or "").strip().lower() in ("1", "true", "yes") or (
        str(request.args.get("status") or "").strip().lower() == "active"
    )
    return reply(sharing.listing(store(), oid, *pagination(), active_only=active_only))


@designs.post("/<oid>/shares/<sid>/revoke")
def revoke(oid, sid):
    return reply(sharing.revoke(store(), actor(), oid, sid))


def _no_cache_reply(data):
    resp = reply(data)
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    resp.headers["Pragma"] = "no-cache"
    return resp


@designs.post("/<oid>/shares/<sid>/reveal")
def reveal(oid, sid):
    return _no_cache_reply(sharing.reveal(store(), actor(), oid, sid))


def _require_bound_customer_id() -> int:
    user = getattr(request, "native_user", None)
    if not isinstance(user, dict) or str(user.get("role") or "").strip().lower() != "customer":
        raise Rejected("仅已绑定客户账号可查看历史设计稿", "FORBIDDEN", 403)
    try:
        cid = int(user.get("linked_party_id") or 0)
    except (TypeError, ValueError):
        cid = 0
    require(cid > 0, "当前账号未绑定客户档案", "CUSTOMER_NOT_BOUND", 403)
    rows = get_auth_service().db.query(
        "SELECT id FROM party WHERE id = %s AND kind = 'customer' AND deleted_at IS NULL LIMIT 1",
        (cid,),
    )
    require(rows, "客户档案不存在或已停用", "CUSTOMER_NOT_BOUND", 403)
    return cid


def _check_customer_session(cid, session_id):
    # The web-view can't send the miniapp bearer. Recheck the signed session
    # reference on every 3D resolve and file read, including after unbinding.
    rows = get_auth_service().db.query(
        """SELECT s.id FROM auth_session s
           JOIN auth_user u ON u.id = s.user_id
           JOIN party p ON p.id = u.linked_party_id
           WHERE s.id = %s AND s.revoked_at IS NULL AND s.expires_at > NOW()
             AND u.is_active = 1 AND u.approval_status = 'approved'
             AND u.role = 'customer' AND u.is_admin = 0
             AND p.id = %s AND p.kind = 'customer' AND p.deleted_at IS NULL""",
        (session_id, cid),
    )
    require(rows, "客户授权已失效，请重新打开设计稿", "FORBIDDEN", 403)


def _customer_order_or_forbid(archive_store, cid: int, oid: str):
    with archive_store.connection() as c:
        row = archive_store.order(c, oid)
    require(
        row["status"] == "published" and row["customer_id"] is not None and int(row["customer_id"]) == cid,
        "无权查看该设计稿",
        "FORBIDDEN",
        403,
    )
    return row


def _customer_safe_order(c, row, raw_manifest: dict) -> dict:
    preview_meta = raw_manifest.get("productPreview") or {}
    dimensions = preview_meta.get("dimensions") or raw_manifest.get("dimensions")
    is_custom_2d = raw_manifest.get("templateId") == CUSTOM_BOX
    confirmed_row = c.execute(
        """SELECT MAX(conf.confirmed_at) AS confirmed_at
           FROM design_share s
           JOIN design_share_confirmation conf ON conf.share_id = s.id
           WHERE s.order_id = ? AND s.issued_version = ?""",
        (row["id"], raw_manifest["versionId"]),
    ).fetchone()
    confirmed_at = confirmed_row["confirmed_at"] if confirmed_row else None
    has_model = bool(
        not is_custom_2d
        and raw_manifest.get("schema") == "studio-v1"
        and (preview_meta.get("hasModel") or raw_manifest.get("has_3d_model"))
    )
    return dict(
        orderId=row["id"],
        orderNo=row["number"],
        customerName=sharing.clean_customer_name(row["customer"], raw_manifest),
        title=row["title"],
        boxLabel=row["box_label"],
        productCode=row["product_code"],
        color=row["color_label"],
        versionId=raw_manifest["versionId"],
        versionNo=raw_manifest["versionNo"],
        publishedAt=raw_manifest.get("publishedAt") or row["updated_at"],
        updatedAt=row["updated_at"],
        dimensions=dimensions,
        isCustom2d=is_custom_2d,
        has3dModel=has_model,
        confirmedAt=confirmed_at,
        coverUrl=sharing.cover_url(c, [raw_manifest]),
    )


def customer_file_signature(cid, oid, vid, rid, until, session_id=None):
    message = json.dumps(["mini-customer-preview-v1", cid, oid, vid, rid, until, session_id]).encode()
    return hmac.digest(_secret_bytes(), message, "sha256").hex()


def sign_customer(manifest: dict, cid: int, oid: str, until: int, session_id=None):
    vid = manifest["versionId"]
    endpoint = "design_preview.customer_model_file" if session_id else "mini_customer_designs.customer_file"
    for rid, spec in manifest["resources"].items():
        sig = customer_file_signature(cid, oid, vid, rid, until, session_id)
        spec.update(
            expiresAt=until,
            url=url_for(
                endpoint,
                cid=cid if session_id else None,
                session_id=session_id,
                oid=oid,
                vid=vid,
                rid=rid,
                until=until,
                sig=sig,
            ),
        )
        if session_id and rid.startswith("face_"):
            _texture_url(spec, spec["url"])
    pouch_thumbnail(manifest)


@customer_designs.get("")
def customer_orders():
    cid = _require_bound_customer_id()
    page, size = pagination()
    keyword = str(request.args.get("keyword") or "").strip()[:100]
    archive_store = store()
    filters = ["o.status = 'published'", "o.customer_id = ?"]
    params: list = [cid]
    if keyword:
        cols = [
            "o.number",
            "v.title",
            "v.product_code",
            "v.box_label",
            "v.color_label",
            "json_extract(v.manifest, '$.style_group_name')",
        ]
        filters.append("(" + " OR ".join(f"instr(lower({col}),lower(?))" for col in cols) + ")")
        params.extend([keyword] * len(cols))
    where_sql = " WHERE " + " AND ".join(filters)
    base_sql = (
        "SELECT o.*, v.seq, v.product_code, v.color_label, v.title, v.box_label, v.manifest "
        "FROM design_order o JOIN design_version v ON o.current_version = v.id"
        + where_sql
    )
    with archive_store.connection() as c:
        c.execute("BEGIN")
        total = c.execute(f"SELECT COUNT(*) FROM ({base_sql})", params).fetchone()[0]
        rows = c.execute(
            base_sql + " ORDER BY product_rank(v.manifest), o.updated_at DESC, o.id LIMIT ? OFFSET ?",
            [*params, size, (page - 1) * size],
        ).fetchall()
        items = [_customer_safe_order(c, row, json.loads(row["manifest"])) for row in rows]
    return reply(dict(items=items, total=total, page=page, pageSize=size))


@customer_designs.get("/<oid>")
def customer_detail(oid):
    cid = _require_bound_customer_id()
    archive_store = store()
    row = _customer_order_or_forbid(archive_store, cid, oid)
    vid_arg = request.args.get("version_id")
    data = archive_store.detail(dict(orderId=oid, versionId=vid_arg))
    raw = data["manifest"]
    until = int(time.time()) + 600
    manifest = sharing.preview(raw)
    sign_customer(manifest, cid, oid, until)
    styles = sharing.build_styles(
        [raw],
        lambda item: sign_customer(item, cid, oid, until),
        get_settings_service().db,
    )
    with archive_store.connection() as c:
        safe_order = _customer_safe_order(c, row, raw)
        confirmed_row = c.execute(
            """SELECT MAX(conf.confirmed_at) AS confirmed_at, MAX(conf.terms_version) AS terms_version
               FROM design_share s
               JOIN design_share_confirmation conf ON conf.share_id = s.id
               WHERE s.order_id = ? AND s.issued_version = ?""",
            (oid, raw["versionId"]),
        ).fetchone()
    if confirmed_row and confirmed_row["confirmed_at"]:
        manifest["confirmedAt"] = confirmed_row["confirmed_at"]
        if confirmed_row["terms_version"]:
            manifest["termsVersion"] = confirmed_row["terms_version"]
    return reply(
        dict(
            order=safe_order,
            customerName=safe_order["customerName"],
            manifest=manifest,
            styles=styles,
            readOnly=True,
        )
    )


def _current_user_wechat_openid(user_id: int) -> str:
    rows = get_auth_service().db.query(
        """SELECT openid, external_user_id
           FROM auth_identity
           WHERE user_id = %s AND provider = 'wechat' AND is_enabled = 1
           ORDER BY id DESC
           LIMIT 1""",
        (int(user_id),),
    )
    if not rows:
        return ""
    row = rows[0]
    return str(row.get("openid") or row.get("external_user_id") or "").strip()


@customer_designs.post("/<oid>/forward-share")
def customer_forward_share(oid):
    cid = _require_bound_customer_id()
    archive_store = store()
    _customer_order_or_forbid(archive_store, cid, oid)
    body = payload() if request.content_length else {}
    vid_arg = body.get("versionId")
    if vid_arg is not None:
        require(isinstance(vid_arg, str) and bool(vid_arg), "版本编号无效")
    user = request.native_user
    user_id = int(user.get("id") or 0)
    require(user_id > 0, "请先登录", "LOGIN_REQUIRED", 401)
    openid = _current_user_wechat_openid(user_id)
    result = sharing.customer_forward_share(
        archive_store,
        user_id=user_id,
        party_id=cid,
        openid=openid,
        oid=oid,
        version_id=vid_arg,
    )
    return _no_cache_reply(result)


@customer_designs.post("/<oid>/preview-token")
def customer_preview_token(oid):
    cid = _require_bound_customer_id()
    archive_store = store()
    _customer_order_or_forbid(archive_store, cid, oid)
    body = payload() if request.content_length else {}
    vid_arg = body.get("versionId")
    if vid_arg is not None:
        require(isinstance(vid_arg, str) and bool(vid_arg), "版本编号无效")
    data = archive_store.detail(dict(orderId=oid, versionId=vid_arg))
    raw = data["manifest"]
    require(
        raw.get("schema") == "studio-v1" and raw.get("templateId") != CUSTOM_BOX and viewer_manifest(raw).get("faces"),
        "当前版本不支持 V3 立体预览",
        "VERSION_UNAVAILABLE",
        400,
    )
    vid = raw["versionId"]
    until = int(time.time()) + PREVIEW_TOKEN_TTL
    user = request.native_user
    sessions = get_auth_service().db.query(
        "SELECT id FROM auth_session WHERE user_id = %s AND token_hash = %s LIMIT 1",
        (user["id"], token_hash(user["token"])),
    )
    require(sessions, "请先登录", "LOGIN_REQUIRED", 401)
    grant = issue_preview_token(oid, vid, until, customer=[cid, sessions[0]["id"]])
    return reply(dict(token=grant, versionId=vid, expiresAt=until))


@customer_designs.get("/file/<oid>/<vid>/<rid>")
def customer_file(oid, vid, rid):
    return _customer_download(_require_bound_customer_id(), oid, vid, rid)


@public_preview.get("/customer-file/<int:cid>/<int:session_id>/<oid>/<vid>/<rid>")
def customer_model_file(cid, session_id, oid, vid, rid):
    return _customer_download(cid, oid, vid, rid, session_id)


def _customer_download(cid, oid, vid, rid, session_id=None):
    until = request.args.get("until", 0, type=int)
    require(
        0 < until <= time.time() + 601
        and hmac.compare_digest(
            request.args.get("sig", "").encode(),
            customer_file_signature(cid, oid, vid, rid, until, session_id).encode(),
        ),
        "资源签名无效，请重新打开设计稿",
        "RESOURCE_INVALID",
        403,
    )
    require(until > time.time(), "资源已过期，请重新打开设计稿", "RESOURCE_EXPIRED", 410)
    if session_id is not None:
        _check_customer_session(cid, session_id)
    archive_store = store()
    _customer_order_or_forbid(archive_store, cid, oid)
    with archive_store.connection() as c:
        version_row = archive_store.version(c, oid, vid)
    manifest = sharing.preview(json.loads(version_row["manifest"]))
    spec = manifest["resources"].get(rid)
    resource(rid != "source" and spec)
    return _send_resource(archive_store, rid, spec, until)


def _resolve_wechat_openid(body):
    login_code = str(body.get("loginCode") or body.get("login_code") or body.get("code") or "").strip()
    require(bool(login_code), "缺少微信登录凭证", "INVALID_INPUT", 400)
    appid = str(body.get("appid") or os.environ.get("WECHAT_MINIAPP_APPID") or os.environ.get("WX_MINIAPP_APPID") or "").strip()
    auth_service = get_auth_service()
    wx_result = auth_service.wechat_session_from_code(login_code, appid)
    if int(wx_result.get("code", -1)) != 0:
        raise Rejected(wx_result.get("msg") or "微信身份校验失败", "WECHAT_AUTH_FAILED", 401)
    wx_data = wx_result.get("data") or {}
    openid = str(wx_data.get("openid") or "").strip()
    unionid = str(wx_data.get("unionid") or "").strip()
    require(bool(openid), "微信身份校验未返回有效标识", "WECHAT_AUTH_FAILED", 401)
    return auth_service, openid, unionid


@public_preview.post("/claim")
def claim():
    body = payload()
    auth_service, openid, _unionid = _resolve_wechat_openid(body)
    existing = auth_service.user_by_identity("wechat", openid)
    internal = is_internal_user(existing)
    result = sharing.claim_first_external(store(), body.get("token"), openid, is_internal=internal)
    return reply(result)


@public_preview.post("/authorize")
def authorize():
    body = payload()
    auth_service, openid, unionid = _resolve_wechat_openid(body)
    existing = auth_service.user_by_identity("wechat", openid)
    if is_internal_user(existing):
        raise Rejected("内部员工账号不能通过客户设计分享绑定为客户", "INTERNAL_ACCOUNT_FORBIDDEN", 403)
    archive_store = store()
    claim_info = sharing.verify_first_claim_for_authorize(archive_store, body.get("token"), openid)
    profile = body.get("profile") if isinstance(body.get("profile"), dict) else {}
    auth_result = auth_service.authorize_design_share_wechat(
        openid=openid,
        unionid=unionid,
        customer_id=claim_info["customerId"],
        profile=profile,
        ip=(request.remote_addr or ""),
        user_agent=str(request.headers.get("User-Agent") or ""),
    )
    if int(auth_result.get("code") or 0) != 0:
        status = int(auth_result.get("_http_status") or 400)
        return jsonify(
            code=status,
            error=auth_result.get("error") or "AUTHORIZE_FAILED",
            msg=auth_result.get("msg") or "一键授权失败",
            data=auth_result.get("data") or {},
        ), status
    data = auth_result.get("data") or {}
    user = data.get("user") or {}
    user_id = int(user.get("id") or user.get("user_id") or 0)
    authorized_at = sharing.mark_claim_authorized(
        archive_store,
        claim_info["shareId"],
        openid,
        user_id=user_id,
        party_id=claim_info["customerId"],
    )
    return reply(
        dict(
            token=data.get("token") or "",
            user=user,
            authStatus="authorized",
            authorizedAt=authorized_at,
            customerId=claim_info["customerId"],
            customerName=claim_info.get("customerName") or user.get("linked_party_name") or "",
            bindStatus=(data.get("bind") or {}).get("bind_status") or "",
        )
    )


@public_preview.get("/3d")
def viewer():
    from . import ADMIN_DIST_DIR
    page = ADMIN_DIST_DIR / "suite.html"
    require(page.is_file(), "预览页尚未构建", "UNAVAILABLE", 503)
    return send_file(page)


@public_preview.post("/confirm")
def confirm():
    body = payload()
    return reply(sharing.confirm(store(), body.get("token"), body.get("versionId"), body.get("termsVersion")))


def _resolve_reply(**data):
    # Preserve the display order of faces and face_urls for older clients.
    body = current_app.json.dumps(dict(code=0, msg="", data=data), sort_keys=False)
    return current_app.response_class(body, mimetype="application/json")


@public_preview.post("/resolve")
def resolve():
    body = payload()
    if "previewToken" in body:
        oid, vid, until, scope = verify_preview_token(body.get("previewToken"))
        archive_store = store()
        data = archive_store.detail({"orderId": oid, "versionId": vid})
        raw = data["manifest"]
        snapshots = [raw]
        customer = scope if isinstance(scope, list) else None
        if isinstance(scope, dict):
            _, digest, rows = _preview_batch(archive_store, oid, vid)
            require(scope["batch"] == digest, "批次已更新，请刷新后重试", "VERSION_CONFLICT", 409)
            snapshots = [json.loads(row["manifest"]) for row in rows]
        manifest = sharing.preview(raw)

        def sign_item(item):
            if customer:
                sign_customer(item, customer[0], oid, until, customer[1])
            else:
                sign_preview(item, until)
        sign_item(manifest)
        styles = sharing.build_styles(snapshots, sign_item, get_settings_service().db)
        customer_name = sharing.clean_customer_name((data.get("order") or {}).get("customer"), raw)
        return _resolve_reply(
            manifest=manifest,
            expiresAt=until,
            styles=styles,
            customerName=customer_name,
            internalPreview=True,
        )
    snapshots = []
    meta = {}
    archive_store = store()
    sid, expiry, manifest = sharing.resolve(archive_store, token=body.get("token"), bundle=snapshots, meta=meta)
    now_plus = int(time.time()) + 600
    until = min(expiry, now_plus) if expiry is not None else now_plus
    sign(manifest, sid, until, public=True)
    styles = sharing.build_styles(snapshots, lambda item: sign(item, sid, until, public=True),
                                  get_settings_service().db, confirmed=bool(manifest.get("confirmedAt")))
    with archive_store.connection() as c:
        cover = sharing.cover_url(c, snapshots)
    return _resolve_reply(
        manifest=manifest,
        expiresAt=expiry,
        isPermanent=bool(meta.get("isPermanent")),
        customerName=meta.get("customerName") or "",
        styles=styles,
        coverUrl=cover,
    )


def signature(principal, vid, rid, until, public):
    message = json.dumps(["mini-preview-v1", public, principal, vid, rid, until]).encode()
    return hmac.digest(_secret_bytes(), message, "sha256").hex()


def sign(manifest, principal, until, public=False):
    vid = manifest["versionId"]
    archive_store = store()
    for rid, spec in manifest["resources"].items():
        sig = signature(principal, vid, rid, until, public)
        target = "design_preview.file" if public else "mini_designs.admin_file"
        signed = url_for(target, sid=principal if public else None, vid=vid, rid=rid, until=until, sig=sig)
        if public and rid.startswith("face_"):
            _texture_url(spec, signed)
        if not rid.startswith("proof3d_") and (url := archive_store.object_url(spec)):
            spec.update(url=url)
        else:
            spec.update(expiresAt=until, url=signed)
    pouch_thumbnail(manifest)


@designs.get("/file/<vid>/<rid>")
def admin_file(vid, rid):
    return download(actor(), vid, rid, False)


@public_preview.get("/file/<sid>/<vid>/<rid>")
def file(sid, vid, rid):
    return download(sid, vid, rid, True)


@public_preview.get("/preview-file/<vid>/<rid>")
def preview_file(vid, rid):
    until = request.args.get("until", 0, type=int)
    require(0 < until <= time.time() + PREVIEW_TOKEN_TTL + 1 and hmac.compare_digest(
        request.args.get("sig", "").encode(), preview_file_signature(vid, rid, until).encode()),
        "资源签名无效，请重新打开设计稿", "RESOURCE_INVALID", 403)
    require(until > time.time(), "资源已过期，请重新打开设计稿", "RESOURCE_EXPIRED", 410)
    archive_store = store()
    raw = archive_store.snapshot(vid)["manifest"]
    manifest = sharing.preview(raw)
    spec = manifest["resources"].get(rid)
    resource(rid != "source" and spec)
    return _send_resource(archive_store, rid, spec, until)


def download(principal, vid, rid, public):
    until = request.args.get("until", 0, type=int)
    require(0 < until <= time.time()+601 and hmac.compare_digest(
        request.args.get("sig", "").encode(), signature(principal, vid, rid, until, public).encode()),
        "资源签名无效，请重新打开设计稿", "RESOURCE_INVALID", 403)
    archive_store = store()
    if public:
        _, _, manifest = sharing.resolve(archive_store, sid=principal, version=vid)
        resource(manifest["versionId"] == vid)
    else:
        manifest = viewer_manifest(archive_store.snapshot(vid)["manifest"])
    require(until > time.time(), "资源已过期，请重新打开设计稿", "RESOURCE_EXPIRED", 410)
    spec = manifest["resources"].get(rid)
    resource(rid != "source" and spec)
    return _send_resource(archive_store, rid, spec, until)
