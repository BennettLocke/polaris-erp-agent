import json
import re
import zipfile
from functools import wraps

from flask import jsonify,request,send_file
from werkzeug.exceptions import RequestEntityTooLarge

from src.engine.native_db import get_native_db_client
from src.services.business import gift_import as gift
from src.services.business.listing_terms import gift_suppliers


def register_gift_import_routes(app):
    from src.channels import http_api
    prefix = "/api/product/gift-import"

    def guard(fn):
        @wraps(fn)
        def run(**args):
            user = http_api._current_web_user()
            if not user or not user.get("id"):
                return jsonify(code=401,msg="请先登录"),401
            for name in ("设置","图片上传"):
                if not http_api._has_permission(name):
                    return http_api._permission_denied(name)
            try:
                result = fn(get_native_db_client(),int(user.get("native_user_id") or user["id"]),**args)
                return jsonify(code=0,data=result) if isinstance(result,dict) else result
            except RequestEntityTooLarge:
                raise
            except LookupError:
                return jsonify(code=404,msg="任务不存在或已过期"),404
            except (ValueError,zipfile.BadZipFile,NotImplementedError) as e:
                return jsonify(code=400,msg=str(e)[:200]),400
            except Exception:
                http_api.logger.exception("礼盒任务异常")
                return jsonify(code=503,msg="任务暂时不可用，请刷新核对状态"),503
        return run

    @app.get(prefix+"/options")
    @guard
    def gift_options(db,owner):
        with db.cursor() as cur:
            bindings = gift_suppliers(cur)
        return dict(categories=gift.categories(db), bindings=bindings, suppliers=[
            dict(id=r["id"],name=r["name"]) for r in db.product_manufacturers(active_only=True)])

    @app.route(prefix,methods=["GET","POST"])
    @guard
    def gift_tasks(db,owner):
        if request.method=="GET":
            return gift.listing(db,owner)
        files = request.files.getlist("files")
        for f in files:
            if f.stream.seek(0,2)>90*gift.MB:
                raise ValueError("单批上限 90MB")
            f.stream.seek(0)
        return gift.create(db,owner,files,request.form.getlist("names"),
                           json.loads(request.form.get("settings","{}")),request.form.get("request_id",""))

    @app.post(prefix+"/change")
    @guard
    def gift_update(db,owner):
        body = request.get_json(silent=True)
        if not isinstance(body,dict):
            raise ValueError("请求格式错误")
        return gift.change(db,owner,body)

    @app.get(prefix+"/<tid>/<int:i>/<kind>")
    @guard
    def gift_file(db,owner,tid,i,kind):
        if not re.fullmatch("[a-f0-9]{32}",tid) or not 1<=i<=100 or kind not in ("view","thumb"):
            raise LookupError
        if not db.query("SELECT id FROM gift_import_task WHERE id=%s AND owner_id=%s AND "
                        "expires_at>NOW() AND status!='removed'",(tid,owner)):
            raise LookupError
        path = gift.ROOT/tid/f"{i}.{kind}"
        if not path.is_file():
            raise LookupError
        response = send_file(path,mimetype="image/jpeg")
        response.headers["Cache-Control"]="private, no-store"
        return response
