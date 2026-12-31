from flask import Response, jsonify, request

from src.engine.native_db import get_native_db_client
from src.services.business import supplier_accounts as accounts


def register_supplier_accounts(app):
    from src.channels import http_api

    @app.post("/api/supplier-accounts/<action>")
    def supplier_accounts(action):
        user = (http_api._request_user_for_permission() if action in ("balances", "record")
                else http_api._current_web_user())
        if not user or not http_api._has_permission("供货商对账", user):
            return http_api._permission_denied("供货商对账")
        body = http_api._ledger_json() if action == "record" else request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify(code=400, msg="请求格式无效"), 400
        try:
            db = get_native_db_client()
            if action == "month":
                result = accounts.overview(db, body.get("month"))
            elif action == "balances":
                result = accounts.balances(db, body.get("month"))
            elif action == "record":
                result = accounts.balances(
                    db, body.get("month"), int(user.get("native_user_id") or user["id"]), body
                )
            elif action == "change":
                result = accounts.change(db, int(user.get("native_user_id") or user["id"]), body)
            elif action in ("statement", "excel"):
                result = accounts.statement(db, body.get("month"), body.get("supplier"))
                if action == "excel":
                    if body.get("token") != result["token"]:
                        return jsonify(code=409, msg="对账数据有变化，请重新预览"), 409
                    return Response(
                        accounts.excel(result),
                        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        headers={
                            "Content-Disposition": "attachment; filename=statement.xlsx",
                            "Cache-Control": "no-store",
                        },
                    )
            else:
                return jsonify(code=404, msg="无效操作"), 404
            response = jsonify(code=0, data=result)
            response.headers["Cache-Control"] = "no-store"
            return response
        except ValueError as exc:
            return jsonify(code=400, msg=str(exc)), 400
        except Exception:
            http_api.logger.exception("Supplier account operation failed: %s", action)
            return jsonify(code=503, msg="对账服务暂不可用，请刷新后核对"), 503
