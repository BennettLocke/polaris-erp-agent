"""Illustrator CEP panel, authenticated via the regular web login."""

from flask import jsonify, request
from pymysql.err import MySQLError

from src.engine.exceptions import DBError
from src.engine.native_db import get_native_db_client
from src.services.business import ai_models, design_ocr


def register_design_ocr(app):
    from src.channels import http_api as http

    def reply(code, message="", data=None):
        response = jsonify(code=code, msg=message, data=data)
        response.headers["Cache-Control"] = "private, no-store"
        return response, code or 200

    @app.route("/api/design/ocr", methods=["GET", "POST"])
    def read_selection():
        user = http._current_web_user()
        if not user:
            return reply(401, "请先登录北极星")
        if not http._has_permission("图片上传", user):
            return reply(403, "当前账号无图片上传权限")
        if request.method == "GET":
            return reply(
                0, data={"name": user.get("display_name") or user.get("username")}
            )
        if (
            request.headers.get("X-SJ-OCR") != "confirm"
            or request.mimetype != "image/png"
            or request.headers.get("Sec-Fetch-Site") in ("cross-site", "same-site")
        ):
            return reply(400, "请从文字识别面板确认上传 PNG 选区")
        if not request.content_length or request.content_length > design_ocr.MAX_BYTES:
            return reply(413, "预览图为空或超过 8 MB")
        try:
            data = design_ocr.recognize(
                get_native_db_client(),
                request.get_data(cache=False),
                int(user.get("native_user_id") or user["id"]),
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
            return reply(503, "暂时无法读取识别服务配置")
