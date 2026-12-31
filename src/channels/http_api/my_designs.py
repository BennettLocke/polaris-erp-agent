"""ERP HTTP surface for importing confirmed archive versions into sales."""

import json
import os
import sqlite3
import time

from flask import Blueprint, jsonify, request, send_file, redirect

from design_orders import checkout as archive, sharing
from design_orders.archive import Rejected, require
from src.engine.exceptions import DBError
from src.services.business import design_checkout as sales
from .studio_publish import archive as open_archive, customer

design_checkout = Blueprint("design_checkout", __name__, url_prefix="/api/my-designs")


@design_checkout.after_request
def private(response):
    response.headers["Cache-Control"] = "private, no-store"
    return response


def listing(db, c, user, oid):
    sql, args = archive.VERSIONS, []
    if oid:
        archive.authorized(c, user, oid)
        sql += " AND o.id=?"
        args.append(oid)
    elif user["role"] != "admin":
        sql += " AND o.owner IN (?,?)"
        args.extend(archive.owners(user["id"]))
    rows = c.execute(sql + " ORDER BY o.updated_at DESC,o.id", args)
    items = [archive.describe(c, row)[0] for row in rows]
    sales.claims(db, c, items)
    if oid:
        require(items, "设计稿不可用", "NOT_FOUND", 404)
        return items[0]
    return dict(items=items)


@design_checkout.get("")
@design_checkout.get("/<oid>")
@design_checkout.get("/<oid>/<vid>/faces/<face>")
@design_checkout.get("/<oid>/<vid>/preview")
@design_checkout.post("/approve-order")
@design_checkout.post("/prefill")
@design_checkout.post("/checkout")
def designs(oid=None, vid=None, face=None):
    from . import _current_web_user, get_auth_service, get_sales_service

    user = _current_web_user()
    if not user:
        return jsonify(code=401, msg="请登录后台"), 401
    auth = get_auth_service()
    if auth.is_admin(user):
        user = dict(user, role="admin")
    if user["role"] not in ("admin", "designer") or (
        request.method == "POST" and not auth.has_permission("开单", user)
    ):
        return jsonify(code=403, msg="无权访问设计稿"), 403
    try:
        store = open_archive(os.environ.get("SJAGENT_STUDIO_ARCHIVE"))
        service = get_sales_service()
        if request.method == "POST" and request.path.endswith("/approve-order"):
            actor = dict(user, name=user.get("display_name") or user["username"])
            result = archive.approve(
                store, actor, request.get_json(silent=True), lambda cid: customer(service.db, cid), own_only=False
            )
            return jsonify(code=0, data=result)
        sales.ensure_schema(service.db)
        # Serialize publication against the final version check through ERP commit.
        with store.connection(write=request.path.endswith("/checkout")) as c:
            if vid:
                row = archive.authorized(c, user, oid)
                require(
                    row["status"] == "published" and row["current_version"] == vid, "版本不可用", "NOT_FOUND", 404
                )
                raw = json.loads(store.version(c, oid, vid)["manifest"])
                if not face:
                    from .mini_designs import PREVIEW_TOKEN_TTL, sign_preview

                    until = int(time.time()) + PREVIEW_TOKEN_TTL

                    def sign(item):
                        sign_preview(item, until)

                    styles = sharing.build_styles([raw], sign, service.db)
                    manifest = {}
                    if not styles:
                        manifest = sharing.preview(raw)
                        sign(manifest)
                    return jsonify(code=0, data=dict(
                        styles=styles, manifest=manifest, expiresAt=until,
                        customerName=sharing.clean_customer_name(row["customer"], raw), note=raw.get("note", ""),
                    ))
                spec = archive.faces(raw).get(face)
                require(spec, "面图不存在", "NOT_FOUND", 404)
                if store.local_valid(spec):
                    return send_file(
                        store.files / spec["sha256"], mimetype="image/png", etag=False, conditional=False
                    )
                url = store.object_url(spec)
                require(url, "面图不存在", "NOT_FOUND", 404)
                if request.args.get("thumbnail") == "1":
                    url += "?x-oss-process=image/resize,w_800/format,webp"
                return redirect(url)
            if request.method == "GET":
                return jsonify(code=0, data=listing(service.db, c, user, oid))
            body = request.get_json(silent=True)
            require(isinstance(body, dict))
            if request.path.endswith("/prefill"):
                refs = archive.references(body.get("items"))
                return jsonify(code=0, data=sales.prepare_selection(service.db, c, user, refs))
            return jsonify(sales.checkout(service, c, user, body))
    except Rejected as exc:
        return jsonify(code=exc.status, msg=str(exc), error=exc.code), exc.status
    except (DBError, ValueError) as exc:
        return jsonify(code=400, msg=str(exc)), 400
    except sqlite3.OperationalError:
        return jsonify(code=503, msg="设计归档暂时不可用，请稍后重试"), 503
