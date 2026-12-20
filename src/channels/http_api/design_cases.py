"""Staff-only case library. OSS object keys and source files are never sent to clients."""
import re
import tempfile
import zipfile

from flask import Blueprint, current_app, g, jsonify, request, send_file
from pymysql.err import IntegrityError
from werkzeug.exceptions import HTTPException

from src.engine.native_db import get_native_db_client
from src.services.business.design_cases import CaseError, DesignCases, number


def payload():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise CaseError("请提交有效的案例参数")
    return data


def success(data):
    return jsonify(code=0, data=data)


def register_design_case_routes(app):
    from src.channels import http_api
    bp = Blueprint("design_cases", __name__, url_prefix="/api/cases")

    @bp.before_request
    def authorize():
        user = http_api._current_web_user()
        if not user:
            raise CaseError("请先登录", 401)
        if not http_api.get_auth_service().web_user_can_access_admin(user) or not http_api._has_permission("查看", user):
            raise CaseError("没有查看案例权限", 403)
        g.configure_cases = http_api._has_permission("设置", user)
        g.manage_cases = all(http_api._has_permission(p, user) for p in ("图片上传", "图片绑定"))
        if request.method not in {"GET", "HEAD", "OPTIONS"} and request.endpoint != "design_cases.download":
            if request.endpoint in ("design_cases.categories", "design_cases.rules"):
                if not g.configure_cases:
                    raise CaseError("没有设置分类权限", 403)
            elif not g.manage_cases:
                raise CaseError("没有管理案例权限", 403)
        g.cases = DesignCases(get_native_db_client(), int(user["id"]))

    @bp.errorhandler(Exception)
    def error(exc):
        if isinstance(exc, HTTPException):
            return exc
        if isinstance(exc, CaseError):
            return jsonify(code=exc.status, msg=str(exc)), exc.status
        if isinstance(exc, IntegrityError) and exc.args[0] == 1062:
            return jsonify(code=409, msg="分类名称或案例重复"), 409
        current_app.logger.exception("案例操作失败")
        return jsonify(code=500, msg="案例操作失败，请稍后重试或联系管理员"), 500

    @bp.route("/categories", methods=["GET", "POST"])
    @bp.route("/categories/<int:ident>", methods=["PATCH", "DELETE"])
    def categories(ident=None):
        if request.method in ("GET", "HEAD"):
            result = g.cases.category_config() if g.manage_cases or g.configure_cases else dict(list=g.cases.categories())
            return success(dict(result, can_manage=g.manage_cases, can_configure=g.configure_cases))
        return success(g.cases.category(None if request.method == "DELETE" else payload(),
                                        number(ident) if ident is not None else None))

    @bp.put("/categories/rules")
    def rules():
        return success(g.cases.save_rules(payload()))

    @bp.post("/drafts")
    def upload():
        files = list(request.files.items(multi=True))
        if len(files) != 1 or files[0][0] != "file" or not files[0][1].filename:
            raise CaseError("每次请求请选择一个案例文件")
        return success(g.cases.draft(files[0][1]))

    @bp.delete("/drafts/<asset>")
    def discard(asset):
        g.cases.discard(asset)
        return success({"deleted": True})

    @bp.get("/images/<asset>/<filename>")
    def image(asset, filename):
        if filename not in ("thumb.jpg", "image.jpg"):
            raise CaseError("图片不存在", 404)
        content = g.cases.image(asset, filename == "thumb.jpg")
        return current_app.response_class(content, mimetype="image/jpeg", headers={
            "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})

    @bp.route("", methods=["GET", "POST"])
    @bp.route("/<int:ident>", methods=["PATCH", "DELETE"])
    def cases(ident=None):
        if request.method in ("GET", "HEAD"):
            return success(g.cases.listing(request.args))
        if ident is not None:
            ident = number(ident)
        if request.method == "DELETE":
            g.cases.remove(ident, request.args.get("eagle_key"))
            return success({"deleted": True})
        return success(g.cases.save(payload(), ident))

    @bp.post("/download")
    def download():
        ids = payload().get("ids")
        if not isinstance(ids, list) or not 1 <= len(ids) <= 50:
            raise CaseError("一次请选择 1 至 50 个案例")
        ids = list(dict.fromkeys(number(i) for i in ids))
        stream = tempfile.SpooledTemporaryFile(max_size=8 << 20)
        try:
            with zipfile.ZipFile(stream, "w") as archive:
                for ident in ids:
                    rows = g.cases.db.query("SELECT title,asset_id FROM design_case WHERE id=%s", (ident,))
                    if not rows:
                        raise CaseError("有案例已删除，请刷新列表", 409)
                    row = rows[0]
                    title = re.sub(r'[\\/:*?"<>|\x00-\x1f]', '_', row["title"])[:60]
                    archive.writestr(f"AL{ident:06d}-{title}.jpg", g.cases.image(row["asset_id"], False))
            stream.seek(0)
            response = send_file(stream, mimetype="application/zip", as_attachment=True, download_name="cases.zip")
            response.headers["Cache-Control"] = "private, no-store"
            return response
        except Exception:
            stream.close()
            raise

    mini = Blueprint("mini_cases", __name__, url_prefix="/api/mini/cases")
    mini.register_error_handler(Exception, error)

    @mini.after_request
    def no_store(response):
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @mini.get("/categories")
    def public_categories():
        cases = DesignCases(get_native_db_client())
        if request.args.get("first_page") == "1":
            return success(cases.public_start(request.args))
        return success(dict(list=cases.public_categories()))

    @mini.get("/list")
    def public_list():
        return success(DesignCases(get_native_db_client()).public_list(request.args))

    @mini.get("/images/<token>/<filename>")
    def public_image(token, filename):
        if filename not in ("image.jpg", "thumb.jpg", "cover.jpg") or not re.fullmatch("[a-f0-9]{32}", token):
            raise CaseError("图片不存在", 404)
        content = DesignCases(get_native_db_client()).public_image(token, filename)
        return current_app.response_class(content, mimetype="image/jpeg", headers={"X-Content-Type-Options": "nosniff"})

    app.register_blueprint(mini)
    app.register_blueprint(bp)
