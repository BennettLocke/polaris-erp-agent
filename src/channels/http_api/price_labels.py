from flask import jsonify, request

from src.engine.native_db import get_native_db_client
from src.services.business import price_labels as labels


def register_price_labels(app):
    from src.channels import http_api as api

    @app.post("/api/price-labels/<action>")
    @app.post("/api/print-agent/price-labels", defaults={"action": "device"})
    def price_labels_api(action):
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify(code=400, msg="请求格式错误"), 400
        try:
            db = get_native_db_client()
            if action == "device":
                data = labels.agent(db, request.headers.get("X-Label-Token"), body)
            else:
                user = api._current_web_user()
                if not user:
                    return api._web_auth_required_response()
                permission = "设置" if action == "configure" else "打印"
                if not api._has_permission(permission, user):
                    return api._permission_denied(permission)
                uid = int(user.get("native_user_id") or user["id"])
                if action in ("catalog", "status"):
                    with db.transaction() as cur:
                        data = labels.info(labels.station(cur))
                        from src.services.business.print_terminals import listing
                        data["terminals"] = listing(cur)
                        if action == "catalog":
                            data["preferred_label_id"] = labels.preferred_terminal(cur, uid)
                            data["items"] = labels.catalog(cur)
                elif action == "remember":
                    data = labels.remember_terminal(db, uid, body.get("terminal_id"))
                elif action == "configure":
                    data = labels.configure(db, uid, body)
                elif action == "preview":
                    data = labels.preview(db, body)
                elif action == "submit":
                    data = labels.submit(db, uid, user.get("display_name") or user.get("username") or str(uid), body)
                elif action == "history":
                    data = labels.history(db, body.get("batch"))
                elif action == "cancel":
                    data = labels.cancel(db, body.get("batch"), uid, api._current_web_user_is_admin())
                else:
                    return jsonify(code=404, msg="无效操作"), 404
            result = jsonify(code=0, data=data)
            result.headers["Cache-Control"] = "no-store"
            return result
        except PermissionError as exc:
            return jsonify(code=403, msg=str(exc)), 403
        except ValueError as exc:
            return jsonify(code=400, msg=str(exc)), 400
        except Exception:
            api.logger.exception("Price label operation failed: %s", action)
            return jsonify(code=503, msg="价签服务暂不可用，请检查打印记录"), 503

