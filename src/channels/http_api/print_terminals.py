"""Server-side dispatch; desktop credentials are not web user sessions."""
from pathlib import Path
from flask import jsonify, request, send_file
from src.services.business import print_terminals as terminals


def register_print_terminals(app):
    from src.channels import http_api as api

    @app.get("/api/print-terminals/installer")
    def print_terminal_installer():
        user = api._current_web_user()
        if not user:
            return api._web_auth_required_response()
        if not api._has_permission("设置", user):
            return api._permission_denied("设置")
        path = Path(__file__).resolve().parents[3] / "scripts/print/print_terminal/SijiPrintSetup.exe"
        if not path.is_file():
            return jsonify(code=404, msg="暂无可用的终端安装包"), 404
        response = send_file(path, as_attachment=True, mimetype="application/octet-stream", conditional=True)
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.post("/api/print-terminals")
    @app.post("/api/print-agent/terminals/<action>")
    def print_terminals(action=None):
        if not request.content_length or request.content_length > 8192:
            return jsonify(code=400, msg="请求格式有误"), 400
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify(code=400, msg="请求格式有误"), 400
        try:
            db = api._native_db()
            if action is None:
                user = api._current_web_user()
                if not user:
                    return api._web_auth_required_response()
                permission = "打印" if body.get("action")=="list" else "设置"
                if not api._has_permission(permission, user):
                    return api._permission_denied(permission)
                data = terminals.manage(db,int(user.get("native_user_id") or user["id"]),body)
            elif action == "pair":
                data = terminals.pair(db, body)
            elif action == "poll":
                data = terminals.poll(db, request.headers.get("X-Terminal-Token"),body)
                task = data.get("task", {})
                if "sale" in task:
                    try:
                        task["html"] = api.get_sales_service().sales_print_html(
                            task.pop("sale"), auto_print=False, show_actions=False)
                    except Exception:
                        terminals.poll(db, request.headers.get("X-Terminal-Token"), dict(
                            id=task["id"],claim=task["claim"],state="failed",message="销售单页面生成失败"))
                        raise
            else:
                return jsonify(code=404, msg="不支持此操作"), 404
            response = jsonify(code=0,data=data)
            response.headers["Cache-Control"] = "no-store"
            return response
        except PermissionError as exc:
            return jsonify(code=403,msg=str(exc)),403
        except ValueError as exc:
            return jsonify(code=400,msg=str(exc)),400
        except Exception:
            api.logger.exception("Print terminal request failed")
            return jsonify(code=503,msg="打印终端服务暂不可用，请核对任务记录"),503
