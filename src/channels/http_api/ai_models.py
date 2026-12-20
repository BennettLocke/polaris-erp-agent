"""Only website administrators may configure or test AI services."""

from flask import jsonify, request
from pymysql.err import MySQLError

from src.core.config import get_config
from src.engine.exceptions import DBError
from src.engine.native_db import get_native_db_client
from src.services.business import ai_models


def register_ai_model_routes(app):
    from src.channels import http_api as http

    def reply(data=None, code=0, msg=""):
        response = jsonify(code=code, msg=msg, data=data)
        response.headers["Cache-Control"] = "private, no-store"
        return response, code or 200

    @app.get("/api/settings/ai-models")
    @app.post("/api/settings/ai-models/<provider>")
    def ai_model_settings(provider=None):
        user = http._current_web_user()
        if not http.get_auth_service().is_admin(user) or not http._has_permission(
            "设置", user
        ):
            return reply(code=403, msg="只有管理员可以管理 AI 模型")
        try:
            db = get_native_db_client()
            if provider is None:
                data = ai_models.snapshot(db)
                data["business_model"] = get_config().llm_model
                return reply(data)
            if request.headers.get("Sec-Fetch-Site") in ("cross-site", "same-site"):
                return reply(code=403, msg="请从本站设置页发起操作")
            if not request.is_json or (request.content_length or 0) > 8192:
                return reply(code=400, msg="请检查配置格式及长度")
            body = request.get_json(silent=True)
            if not isinstance(body, dict) or provider not in ai_models.PROVIDERS:
                return reply(code=400, msg="模型配置无效")
            actor = {
                "id": int(user.get("native_user_id") or user["id"]),
                "name": user.get("display_name")
                or user.get("username")
                or str(user["id"]),
            }
            if body.get("action") == "test":
                return reply(ai_models.probe(db, provider, body, actor))
            ai_models.configure(db, provider, body, actor)
            return reply({"saved": True})
        except ai_models.Conflict as exc:
            return reply(code=409, msg=str(exc))
        except ai_models.KeyUnavailable as exc:
            return reply(code=503, msg=str(exc))
        except ValueError as exc:
            return reply(code=400, msg=str(exc))
        except (DBError, MySQLError):
            http.logger.error("AI model settings storage unavailable")
            return reply(code=503, msg="模型设置暂不可用，请刷新后核对")
