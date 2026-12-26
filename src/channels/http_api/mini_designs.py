"""Native administrator reads and isolated anonymous preview capabilities."""
import hmac
import json
import os
import time

from flask import Blueprint, current_app, jsonify, request, send_file, url_for

from design_orders import sharing
from design_orders.studio_archive import viewer_manifest
from design_orders.archive import Rejected, require, resource
from .studio_publish import archive, number, pagination

designs = Blueprint("mini_designs", __name__, url_prefix="/api/mini/designs")
public_preview = Blueprint("design_preview", __name__, url_prefix="/api/mini/design-share")


def store():
    return archive(os.environ.get("SJAGENT_STUDIO_ARCHIVE"))


def actor():
    return "mini:"+str(request.native_user["id"])


@designs.after_request
@public_preview.after_request
def private(response):
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@designs.errorhandler(Rejected)
@public_preview.errorhandler(Rejected)
def rejected(exc):
    return jsonify(code=exc.status, error=exc.code, msg=str(exc), data={}), exc.status


def reply(data):
    return jsonify(code=0, msg="", data=data)


def payload():
    require(request.content_length and request.content_length <= 4096 and request.is_json, "请提交 JSON 对象")
    body = request.get_json(silent=True)
    require(isinstance(body, dict), "请提交 JSON 对象")
    return body


@designs.get("")
def orders():
    page, size = pagination()
    args = request.args
    cid = number(args["customer_id"]) if "customer_id" in args else None
    return reply(store().listing(dict(customerId=cid, customer=args.get("customer"), status=args.get("status"),
                                      keyword=args.get("keyword", ""), page=page, pageSize=size)))


@designs.get("/<oid>")
def detail(oid):
    data = store().detail(dict(orderId=oid, versionId=request.args.get("version_id")))
    # Do not issue Studio source credentials to a miniapp session.
    manifest = data["manifest"] = viewer_manifest(data["manifest"])
    manifest.pop("source", None)
    sign(manifest, actor(), int(time.time())+600)
    return reply(data)


@designs.route("/<oid>/shares", methods=["GET", "POST"])
def shares(oid):
    if request.method == "POST":
        return reply(sharing.create(store(), actor(), oid, payload()))
    return reply(sharing.listing(store(), oid, *pagination()))


@designs.post("/<oid>/shares/<sid>/revoke")
def revoke(oid, sid):
    return reply(sharing.revoke(store(), actor(), oid, sid))


@public_preview.get("/3d")
def viewer():
    from . import ADMIN_DIST_DIR
    page = ADMIN_DIST_DIR / "suite.html"
    require(page.is_file(), "预览页尚未构建", "UNAVAILABLE", 503)
    return send_file(page)


@public_preview.post("/confirm")
def confirm():
    body = payload()
    return reply(sharing.confirm(store(), body.get("token"), body.get("versionId")))


@public_preview.post("/resolve")
def resolve():
    snapshots = []
    sid, expiry, manifest = sharing.resolve(store(), token=payload().get("token"), bundle=snapshots)
    until = min(expiry, int(time.time())+600)
    sign(manifest, sid, until, public=True)
    styles = {}
    for i, raw in enumerate(snapshots):
        if raw.get("schema") != "studio-v1":
            continue
        item = sharing.preview(raw)
        if not item["faces"]:
            continue
        sign(item, sid, until, public=True)
        product = raw.get("productPreview", {})
        url = product.get("glb_url", "") if product.get("hasModel") else ""
        group = raw.get("style_group_name", "")
        item.update(style_group_name=group, product_kind=raw.get("product_kind", ""),
                    bag_diff_sides=raw.get("bag_diff_sides", False),
                    pouch_shared_side=raw.get("pouch_shared_side", True),
                    glb_url=url, has_3d_model=bool(url),
                    base_color_hex=raw.get("base_color_hex") or product.get("colorHex") or "#ffffff",
                    face_urls={k: item["resources"][v]["url"] for k, v in item["faces"].items()})
        style = styles.setdefault(group or i, dict(name=group or item["title"], items=[]))
        style["items"].append(item)
    return reply(dict(manifest=manifest, expiresAt=expiry, styles=list(styles.values())))


def signature(principal, vid, rid, until, public):
    key = current_app.secret_key
    message = json.dumps(["mini-preview-v1", public, principal, vid, rid, until]).encode()
    return hmac.digest(key.encode() if isinstance(key, str) else key, message, "sha256").hex()


def sign(manifest, principal, until, public=False):
    vid = manifest["versionId"]
    for rid, spec in manifest["resources"].items():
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
    resource(rid != "source" and spec and archive_store.valid(spec))
    return send_file(archive_store.files/spec["sha256"], mimetype=spec["mime"], conditional=False, etag=False)
