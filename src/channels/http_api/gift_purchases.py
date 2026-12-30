from flask import jsonify, request

from src.engine.exceptions import DBError
from src.engine.native_db import get_native_db_client
from src.services.business import gift_purchases as purchases


def register_gift_purchases(app):
    from src.channels import http_api

    @app.route("/api/inventory/gift-purchases", methods=["GET", "POST"])
    @app.post("/api/inventory/gift-purchases/<int:document_id>/undo")
    def gift_purchases(document_id=None):
        user = http_api._current_web_user()
        for permission in ("调库存", "供货商对账"):
            if not user or not http_api._has_permission(permission, user):
                return http_api._permission_denied(permission)
        actor = int(user.get("native_user_id") or user["id"])
        body = request.get_json(silent=True)
        if request.method == "POST" and not isinstance(body, dict):
            return jsonify(code=400, msg="请求格式无效"), 400
        try:
            db = get_native_db_client()
            db.ensure_gift_purchase_schema()
            if document_id is not None:
                result = purchases.undo(db, actor, document_id, body.get("reason"))
            elif request.method == "POST":
                result = purchases.create(db, actor, body, http_api._has_permission("设置", user))
            else:
                result = purchases.overview(db)
            response = jsonify(code=0, data=result)
            response.headers["Cache-Control"] = "no-store"
            return response
        except PermissionError:
            return http_api._permission_denied("设置")
        except purchases.Conflict as exc:
            return jsonify(code=409, msg=str(exc)), 409
        except ValueError as exc:
            return jsonify(code=400, msg=str(exc)), 400
        except DBError as exc:
            if "库存不足" in str(exc):
                return jsonify(code=400, msg=f"{exc}，无法撤销整单"), 400
            http_api.logger.exception("Gift purchase database error")
        except Exception:
            http_api.logger.exception("Gift purchase failed")
        return jsonify(code=503, msg="进货服务暂不可用，请核对最近进货记录"), 503
