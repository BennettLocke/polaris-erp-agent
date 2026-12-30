"""Native administrator reads and isolated anonymous preview capabilities."""
import base64
import hmac
import json
import os
import re
import time

from flask import Blueprint, current_app, jsonify, request, send_file, url_for

from src.services.business import get_auth_service, get_settings_service
from src.services.business.auth import is_internal_user
from design_orders import sharing
from design_orders.studio_archive import CUSTOM_BOX, viewer_manifest
from design_orders.archive import Rejected, require, resource
from .studio_publish import archive, number, pagination

designs = Blueprint("mini_designs", __name__, url_prefix="/api/mini/designs")
admin_designs = Blueprint("admin_designs", __name__, url_prefix="/api/admin/designs")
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


def issue_preview_token(oid, vid, until):
    raw = json.dumps([oid, vid, until], separators=(",", ":")).encode("utf-8")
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
        oid, vid, until = json.loads(base64.urlsafe_b64decode(padded))
    except (ValueError, TypeError):
        raise Rejected("预览签名无效，请重新打开设计稿", "RESOURCE_INVALID", 403) from None
    require(isinstance(oid, str) and isinstance(vid, str) and type(until) is int
            and 0 < until <= time.time() + PREVIEW_TOKEN_TTL + 1,
            "预览签名无效，请重新打开设计稿", "RESOURCE_INVALID", 403)
    require(until > time.time(), "预览已过期，请返回重新打开", "RESOURCE_EXPIRED", 410)
    return oid, vid, until


def preview_file_signature(vid, rid, until):
    message = json.dumps(["mini-admin-preview-file-v1", vid, rid, until]).encode()
    return hmac.digest(_secret_bytes(), message, "sha256").hex()


def sign_preview(manifest, until):
    vid = manifest["versionId"]
    archive_store = store()
    for rid, spec in manifest["resources"].items():
        if not rid.startswith("proof3d_") and (url := archive_store.object_url(spec)):
            spec.update(url=url)
            continue
        sig = preview_file_signature(vid, rid, until)
        spec.update(expiresAt=until, url=url_for("design_preview.preview_file",
                                                 vid=vid, rid=rid, until=until, sig=sig))


@designs.after_request
@admin_designs.after_request
@public_preview.after_request
def private(response):
    if not response.headers.get("Cache-Control"):
        response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@designs.errorhandler(Rejected)
@admin_designs.errorhandler(Rejected)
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
    manifest = data["manifest"] = viewer_manifest(raw)
    manifest.pop("source", None)
    if styles:
        manifest["face_shas"] = styles[0]["items"][0]["face_shas"]
    sign(manifest, principal, until)
    data["styles"] = styles
    return reply(data)


@designs.post("/<oid>/preview-token")
def preview_token(oid):
    body = payload() if request.content_length else {}
    vid_arg = body.get("versionId")
    if vid_arg is not None:
        require(isinstance(vid_arg, str) and bool(vid_arg), "版本编号无效")
    data = store().detail(dict(orderId=oid, versionId=vid_arg))
    raw = data["manifest"]
    require(raw.get("schema") == "studio-v1" and raw.get("templateId") != CUSTOM_BOX and viewer_manifest(raw).get("faces"),
            "当前版本不支持 V3 立体预览", "VERSION_UNAVAILABLE", 400)
    vid = raw["versionId"]
    until = int(time.time()) + PREVIEW_TOKEN_TTL
    return reply(dict(token=issue_preview_token(oid, vid, until), versionId=vid, expiresAt=until))


@designs.route("/<oid>/shares", methods=["GET", "POST"])
def shares(oid):
    if request.method == "POST":
        return reply(sharing.create(store(), actor(), oid, payload(64 * 1024)))
    return reply(sharing.listing(store(), oid, *pagination()))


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


@designs.post("/<oid>/shares/<sid>/reset-claim")
def reset_claim(oid, sid):
    return reply(sharing.reset_claim(store(), actor(), oid, sid))


def _admin_actor():
    from . import _current_web_user

    user = _current_web_user() or {}
    uid = user.get("native_user_id") or user.get("id") or "web"
    return f"web:{uid}"


@admin_designs.get("")
def admin_orders():
    page, size = pagination()
    args = request.args
    cid = number(args["customer_id"]) if "customer_id" in args else None
    archive_store = store()
    data = archive_store.listing(
        dict(
            customerId=cid,
            customer=args.get("customer"),
            status=args.get("status"),
            keyword=args.get("keyword", ""),
            page=page,
            pageSize=size,
        ),
        grouped=False,
    )
    for item in data["items"]:
        shares_data = sharing.listing(archive_store, item["orderId"], 1, 20)
        item["shares"] = shares_data["items"]
        item["shareTotal"] = shares_data["total"]
    return reply(data)


@admin_designs.get("/<oid>/shares")
def admin_shares(oid):
    return reply(sharing.listing(store(), oid, *pagination()))


@admin_designs.post("/<oid>/shares/<sid>/reset-claim")
def admin_reset_claim(oid, sid):
    return reply(sharing.reset_claim(store(), _admin_actor(), oid, sid))


@admin_designs.post("/<oid>/shares/<sid>/revoke")
def admin_revoke(oid, sid):
    return reply(sharing.revoke(store(), _admin_actor(), oid, sid))


@admin_designs.post("/<oid>/shares/<sid>/reveal")
def admin_reveal(oid, sid):
    return _no_cache_reply(sharing.reveal(store(), _admin_actor(), oid, sid))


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
        oid, vid, until = verify_preview_token(body.get("previewToken"))
        data = store().detail(dict(orderId=oid, versionId=vid))
        raw = data["manifest"]
        manifest = sharing.preview(raw)
        sign_preview(manifest, until)
        styles = sharing.build_styles([raw], lambda item: sign_preview(item, until), get_settings_service().db)
        return _resolve_reply(manifest=manifest, expiresAt=until, styles=styles, internalPreview=True)
    snapshots = []
    archive_store = store()
    sid, expiry, manifest = sharing.resolve(archive_store, token=body.get("token"), bundle=snapshots)
    until = min(expiry, int(time.time())+600)
    sign(manifest, sid, until, public=True)
    styles = sharing.build_styles(snapshots, lambda item: sign(item, sid, until, public=True),
                                  get_settings_service().db, confirmed=bool(manifest.get("confirmedAt")))
    with archive_store.connection() as c:
        cover = sharing.cover_url(c, snapshots)
    return _resolve_reply(manifest=manifest, expiresAt=expiry, styles=styles, coverUrl=cover)


def signature(principal, vid, rid, until, public):
    message = json.dumps(["mini-preview-v1", public, principal, vid, rid, until]).encode()
    return hmac.digest(_secret_bytes(), message, "sha256").hex()


def sign(manifest, principal, until, public=False):
    vid = manifest["versionId"]
    archive_store = store()
    for rid, spec in manifest["resources"].items():
        if not rid.startswith("proof3d_") and (url := archive_store.object_url(spec)):
            spec.update(url=url)
            continue
        sig = signature(principal, vid, rid, until, public)
        target = "design_preview.file" if public else "mini_designs.admin_file"
        spec.update(expiresAt=until, url=url_for(target, sid=principal if public else None,
                                                vid=vid, rid=rid, until=until, sig=sig))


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
    return send_file(archive_store.download_target(spec), mimetype=spec["mime"], conditional=False, etag=False)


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
    return send_file(archive_store.download_target(spec), mimetype=spec["mime"], conditional=False, etag=False)
