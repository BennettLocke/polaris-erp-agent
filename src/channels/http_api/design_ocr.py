"""Design image tools, shared by web and device-authenticated Studio clients."""

from flask import current_app, jsonify, make_response, request, send_file
from pymysql.err import MySQLError

from src.engine.exceptions import DBError
from src.engine.native_db import get_native_db_client
from src.services.business import ai_models, design_ocr, design_upscale
from src.services.business.design_media import Timing


def register_design_ocr(app):
    from src.channels import http_api as http

    @app.route("/api/design/ocr", methods=["GET", "POST"])
    def read_selection():
        return process(False)

    @app.post("/api/design/upscale")
    def upscale_selection():
        return process(True)

    def process(upscale):
        user = http._current_web_user()
        if not user:
            return reply(401, "请先登录北极星")
        if not http._has_permission("图片上传", user):
            return reply(403, "当前账号无图片上传权限")
        if request.method == "GET":
            return reply(
                0, data={"name": user.get("display_name") or user.get("username")}
            )
        return image_tool(upscale, user)


def studio_tool(upscale, user, auth_start):
    timing = Timing(auth_start)
    try:
        direct = upscale and request.headers.get("X-SJ-Upscale-Response") == "direct-url"
        response = make_response(image_tool(upscale, user, timing, direct=direct))
    except Exception:
        # Never log provider exceptions, request payloads or credentials.
        response = make_response(reply(500, "设计服务异常，未自动重试"))
    response.headers["X-SJ-Timing"] = timing.header()
    current_app.logger.info(
        "Studio %s status=%d %s",
        "upscale" if upscale else "ocr",
        response.status_code,
        timing.header(),
    )
    return response


def reply(code, message="", data=None):
    response = jsonify(code=code, msg=message, data=data)
    response.headers["Cache-Control"] = "private, no-store"
    return response, code or 200


def image_tool(upscale, user, timing=None, *, direct=False):
    if (
        request.headers.get("X-SJ-Upscale" if upscale else "X-SJ-OCR") != "confirm"
        or request.mimetype != "image/png"
        or request.headers.get("Sec-Fetch-Site") in ("cross-site", "same-site")
    ):
        return reply(400, "请从设计面板确认上传 PNG 选区")
    limit = design_upscale.MAX_BYTES if upscale else design_ocr.MAX_BYTES
    if not request.content_length or request.content_length > limit:
        return reply(413, f"预览图为空或超过 {limit // 1048576} MB")
    user_id = int(user.get("native_user_id") or user["id"])
    timing = timing or Timing()
    try:
        if upscale:
            factor = design_upscale.parse_multiple(request.headers.get("X-SJ-Multiple"))
        with timing.measure("read_body"):
            data = request.get_data(cache=False)
        if upscale:
            image = design_upscale.enlarge(
                get_native_db_client(),
                data,
                user_id,
                factor,
                timing=timing,
                direct=direct,
            )
            if isinstance(image, dict):
                response = jsonify(**image, timing=timing.values)
                response.headers["Cache-Control"] = "private, no-store"
                return response
            response = send_file(
                image, mimetype="image/png", conditional=False, etag=False
            )
            response.headers["Cache-Control"] = "private, no-store"
            response.headers["X-Content-Type-Options"] = "nosniff"
            return response
        data = design_ocr.recognize(
            get_native_db_client(),
            data,
            user_id,
            timing=timing,
        )
        return reply(0, data=data)
    except ai_models.Conflict as exc:
        return reply(429, str(exc))
    except ai_models.KeyUnavailable as exc:
        return reply(503, str(exc))
    except ValueError as exc:
        return reply(400, str(exc))
    except design_ocr.RecognitionError as exc:
        return reply(502, str(exc))
    except (DBError, MySQLError):
        return reply(503, "暂时无法读取设计服务配置")
