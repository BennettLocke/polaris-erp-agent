"""Production queue endpoints for web sessions and authenticated mini clients."""
from flask import jsonify, request
from pymysql.err import MySQLError

from src.engine.exceptions import DBError
from src.engine.native_db import get_native_db_client
from src.services.business import bag_print as bag
from src.services.business.auth import workorder_scopes


def register_bag_print(app):
    from src.channels import http_api as http

    @app.get("/api/mini/workorders/summary")
    @app.route("/api/bag-print-orders", methods=["GET", "POST"])
    @app.route("/api/bag-print-orders/<int:oid>", methods=["PATCH", "DELETE"])
    @app.post("/api/bag-print-orders/<int:oid>/action")
    def bag_orders(oid=None):
        user = http._request_user_for_permission()
        scopes = workorder_scopes(user)
        summary = request.path == "/api/mini/workorders/summary"
        if not scopes or (not summary and "bag" not in scopes):
            return http._permission_denied("工单产线")
        try:
            db = get_native_db_client()
            if summary:
                result = bag.summary(db, scopes, request.args)
            elif request.method in ("GET", "HEAD"):
                result = bag.list_orders(db, request.args)
            else:
                data = request.get_json(silent=True)
                if not isinstance(data, dict):
                    raise ValueError("工单数据格式无效")
                operation = {"DELETE": "delete", "PATCH": "edit", "POST": "advance" if oid is not None else "create"}[request.method]
                if operation == "delete" and not http._has_permission("删单", user):
                    return http._permission_denied("删单")
                if (operation in ("create", "edit") or data.get("action") == "cancel") and not http._has_permission("开单", user):
                    return http._permission_denied("开单")
                result = bag.change(db, oid, data, user["id"], operation)
            return jsonify(code=0, data=result), 200, {"Cache-Control": "no-store"}
        except bag.Conflict as exc:
            return jsonify(code=409, msg=str(exc)), 409
        except ValueError as exc:
            return jsonify(code=400, msg=str(exc)), 400
        except (DBError, MySQLError):
            http.logger.exception("Production queue unavailable")
            return jsonify(code=503, msg="工单服务暂不可用"), 503
