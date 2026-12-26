"""Authenticated admin endpoints for tea packing."""

import json
import re
from io import BytesIO

from flask import Response, jsonify, request
from PIL import Image, ImageOps
from pymysql.err import MySQLError

from src.engine.exceptions import DBError
from src.engine.native_db import get_native_db_client
from src.services.business import tea_packing as tea


def photo_bytes(upload, max_pixels):
    if upload.stream.seek(0, 2) > 12 * 1024 * 1024:
        raise ValueError("单张实物照片不能超过 12MB")
    upload.stream.seek(0)
    try:
        with Image.open(upload.stream, formats=("JPEG", "PNG", "WEBP")) as image:
            if image.width * image.height > max_pixels:
                raise ValueError("照片像素过大")
            image.thumbnail((1600, 1600))
            rgb = ImageOps.exif_transpose(image).convert("RGB")
            output = BytesIO()
            rgb.save(output, "JPEG", quality=85, optimize=True)
            if output.tell() > 2 * 1024 * 1024:
                raise ValueError("压缩后照片仍超过 2MB，请更换")
            return output.getvalue()
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("照片无效，请选择 JPG、PNG 或 WebP") from exc


def register_tea_packing(app):
    from src.channels import http_api as http

    @app.get("/api/tea-orders")
    @app.get("/api/tea-orders/lookup")
    @app.get("/api/tea-orders/<int:oid>")
    @app.get("/api/tea-orders/photos/<photo_id>")
    @app.post("/api/tea-orders")
    @app.post("/api/tea-orders/<int:oid>/action")
    def tea_orders(oid=None, photo_id=None):
        user = http._request_user_for_permission()
        if not http.get_auth_service().web_user_can_access_admin(
            user
        ) or not http._has_permission("查看", user):
            return http._permission_denied("查看")

        def can(permission):
            return http._has_permission(permission, user)

        actor = {
            "id": int(user.get("native_user_id") or user["id"]),
            "name": user.get("display_name") or user.get("username") or str(user["id"]),
        }
        try:
            db = get_native_db_client()
            if request.method == "POST":
                if oid is None and not can("开单"):
                    return http._permission_denied("开单")
                data = (
                    request.get_json(silent=True)
                    if request.is_json
                    else json.loads(request.form.get("data", "null"))
                )
                if not isinstance(data, dict):
                    raise ValueError("工单数据格式无效")
                if oid is not None:
                    if data.get("action") == "cancel" and not can("删单"):
                        return http._permission_denied("删单")
                    if data.get("action") == "reopen":
                        data.setdefault("reason", "取消完成")
                    result = tea.advance(db, oid, data, actor)
                else:
                    if request.files and not can("图片上传"):
                        return http._permission_denied("图片上传")
                    photos = {
                        kind: photo_bytes(request.files[kind], http.MAX_IMAGE_PIXELS)
                        for kind in ("bag", "box")
                        if kind in request.files
                    }
                    result = tea.save(db, data, actor, photos)
            elif photo_id is not None:
                if not re.fullmatch("[a-f0-9]{32}", photo_id):
                    raise ValueError("照片编号无效")
                with db.transaction() as cur:
                    cur.execute(
                        "SELECT image_data FROM tea_packing_photo WHERE photo_id=%s",
                        (photo_id,),
                    )
                    row = cur.fetchone()
                if not row:
                    return jsonify(code=404, msg="照片不存在"), 404
                return Response(
                    row["image_data"],
                    mimetype="image/jpeg",
                    headers={"Cache-Control": "private, no-store"},
                )
            elif oid is not None:
                result = tea.get_order(db, oid)
            elif request.path.endswith("/lookup"):
                result = tea.lookup(db, request.args)
            else:
                result = tea.list_orders(db, request.args)
                result["permissions"] = {
                    "edit": can("开单"),
                    "advance": can("工单推进"),
                    "reverse": can("开单") and can("删单"),
                    "upload": can("图片上传"),
                }
            response = jsonify(code=0, data=result)
            response.headers["Cache-Control"] = "no-store"
            return response
        except tea.Conflict as exc:
            return jsonify(code=409, msg=str(exc)), 409
        except ValueError as exc:
            return jsonify(code=400, msg=str(exc)), 400
        except (DBError, MySQLError):
            http.logger.exception("Tea packing operation failed")
            return jsonify(code=503, msg="包茶工单服务暂不可用，请刷新核对"), 503
