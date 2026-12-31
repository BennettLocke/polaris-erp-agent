"""Authenticated product GLB upload, isolated from image processing."""
from hashlib import sha256
import json
from pathlib import Path
from threading import BoundedSemaphore
import tempfile

from flask import jsonify, request
from werkzeug.exceptions import RequestEntityTooLarge

from src.services.business.products import get_product_service

_vision_slots = BoundedSemaphore(3)


def register_product_model_routes(app):
    from src.channels import http_api

    def actor_or_error():
        user = http_api._current_web_user()
        if not isinstance(user, dict) or not user.get("id"):
            return None, (jsonify({"code": 401, "msg": "请先登录北极星"}), 401)
        for permission in ("设置", "图片上传"):
            if not http_api._has_permission(permission):
                return None, http_api._permission_denied(permission)
        return user.get("native_user_id") or user["id"], None

    @app.get("/api/foil-swatches")
    @app.route("/api/making/foil-swatches", methods=["GET", "POST"])
    @app.put("/api/making/foil-swatches/<code>")
    def foil_api(code=None):
        from src.services.business import foil_swatches

        admin = request.path.startswith("/api/making/")
        user = http_api._current_web_user() if admin else http_api._request_user_for_permission()
        if not user:
            return jsonify(code=401, msg="请先登录"), 401
        if admin and not http_api._has_permission("设置", user):
            return http_api._permission_denied("设置")
        db = get_product_service().db
        if request.method in ("POST", "PUT"):
            if not request.content_length or request.content_length > 8192:
                return jsonify(code=400, msg="请检查色卡数据大小"), 400
            try:
                foil_swatches.save(db, request.get_json(silent=True), code)
            except ValueError as exc:
                return jsonify(code=400, msg=str(exc)), 400
        return jsonify(code=0, data=foil_swatches.swatches(db, all_rows=admin)), 200, {"Cache-Control": "no-store"}

    @app.get("/api/making/projects")
    @app.put("/api/making/projects/<project_code>")
    @app.post("/api/making/quote")
    def making_api(project_code=None):
        from src.services.business import making_projects as making
        from pydantic import ValidationError

        user = http_api._current_web_user()
        if not user:
            return jsonify(code=401, msg="请先登录"), 401
        admin = http_api._has_permission("设置")
        if not admin and (project_code or not http_api._has_permission("开单")):
            return http_api._permission_denied("设置" if project_code else "开单")
        if (request.content_length or 0) > 262144:
            return jsonify(code=413, msg="加工服务配置过大"), 413
        body = request.get_json(silent=True)
        if project_code and project_code not in making.PROJECTS:
            return jsonify(code=404, msg="未知加工服务"), 404
        try:
            with get_product_service().db.transaction() as cur:
                items = making.projects(cur, (project_code, body) if project_code else None,
                                        user.get("native_user_id") or user["id"])
                data = items
                if request.method == "POST":
                    draft = body.pop("draft", None) if isinstance(body, dict) else None
                    if draft is not None and not admin:
                        return http_api._permission_denied("设置")
                    data = making.calculate(items, making.selection(body), draft)
            return jsonify(code=0, data=data), 200, {"Cache-Control": "no-store"}
        except ValidationError as exc:
            issue = exc.errors()[0]
            return jsonify(code=400, msg="请检查加工服务配置 " + ".".join(map(str, issue["loc"])) + " " + issue["msg"]), 400
        except ValueError as exc:
            return jsonify(code=400, msg=str(exc)), 400

    @app.route("/api/pouch/config/<int:spu_id>", methods=["GET", "PUT"])
    @app.post("/api/pouch/quote")
    def pouch_printing(spu_id=None):
        from pydantic import ValidationError
        from src.services.business import pouch_config as printing

        actor, error = actor_or_error()
        if error:
            return error
        if request.method != "GET" and (not request.content_length or request.content_length > 262144):
            return jsonify(code=400, msg="请检查泡袋配置大小"), 400
        try:
            db = get_product_service().db
            if spu_id is None:
                order = printing.Order.model_validate(request.get_json(silent=True))
                current, _ = printing.settings(db, order.spu_id)
                data = printing.quote(order.draft or current, order)
            else:
                body = printing.Config.model_validate(request.get_json(silent=True)) if request.method == "PUT" else None
                config, meta = printing.settings(db, spu_id, body, actor)
                data = config.model_dump()
                if request.args.get("detail") == "1":
                    data = dict(config=data, **meta)
            return jsonify(code=0, data=data), 200, {"Cache-Control": "no-store"}
        except ValidationError as exc:
            issue = exc.errors()[0]
            field = ".".join(map(str, issue["loc"]))
            return jsonify(code=400, msg=f"请检查 {field} · {issue['msg']}"), 400
        except ValueError as exc:
            return jsonify(code=400, msg=str(exc)), 400

    @app.route("/api/product/models/<int:asset_id>/workbench", methods=["GET", "POST"], defaults={"workbench": True})
    @app.route("/api/product/models/<int:asset_id>/proof", methods=["GET", "POST"], defaults={"workbench": False})
    def product_proof_settings(asset_id, workbench):
        actor, error = actor_or_error()
        if error:
            return error
        from src.services.business import model_proof, model_render
        body = None
        if request.method == "POST":
            if not request.content_length or request.content_length > (16 * 1024 * 1024) or not request.is_json:
                return jsonify(code=400, msg="打样设置格式无效"), 400
            if request.content_length > (262144 if workbench else 65536):
                rows = get_product_service().db.query(
                    "SELECT materials_json FROM product_model_asset WHERE id=%s", (asset_id,))
                envelope = model_proof.decode(rows[0]["materials_json"], {}) if rows else {}
                if not isinstance(envelope, dict) or envelope.get("packaging", {}).get("schemaVersion") != 4:
                    return jsonify(code=400, msg="打样设置格式无效"), 400
            body = request.get_json(silent=True) or {}
        try:
            save = model_proof.workbench if workbench else model_proof.settings
            data = save(get_product_service().db, asset_id, body, actor)
            return jsonify(code=0, data=data), 200, {"Cache-Control": "no-store"}
        except model_render.Conflict as exc:
            return jsonify(code=409, msg=str(exc)), 409
        except ValueError as exc:
            return jsonify(code=400, msg=str(exc)), 400

    @app.get("/api/product/models/proof-library")
    def product_proof_library():
        user = http_api._current_web_user()
        if not user:
            return jsonify(code=401, msg="请先登录北极星"), 401
        if not http_api.get_auth_service().web_user_can_access_admin(user):
            return jsonify(code=403, msg="本账号没有后台访问权限"), 403
        from src.services.business import model_proof
        data = model_proof.catalog(get_product_service().db)
        supported = {"2": 2, "3": 3}.get(request.args.get("layout"), 1)
        data["items"] = [row for row in data["items"]
                         if row.get("layout", {}).get("version", 1) <= supported]
        # Include SKU-only edits and lighting changes even if the GLB revision is unchanged.
        version = sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        response = jsonify(code=0, data=dict(data, catalogVersion=version))
        response.cache_control.private = True
        response.cache_control.no_store = True
        response.set_etag(version)
        return response.make_conditional(request)

    @app.get("/api/product/models/series-calibration")
    def series_calibration():
        _, error = actor_or_error()
        if error:
            return error
        spu_id = request.args.get("spu_id", type=int)
        if not spu_id or not 0 < spu_id < 10**18:
            return jsonify(code=400, msg="商品编号无效"), 400
        from src.services.business.series_calibration import read
        db = get_product_service().db
        db._ensure_system_settings_tables()
        try:
            with db.transaction() as cur:
                data = read(cur, spu_id)
            return jsonify(code=0, data=http_api._safe_json(data)), 200, {"Cache-Control": "no-store"}
        except ValueError as exc:
            return jsonify(code=400, msg=str(exc)), 400

    @app.post("/api/product/models/lid")
    def product_lid():
        _, error = actor_or_error()
        if error:
            return error
        if not request.content_length or request.content_length > 768 * 1024:
            return jsonify(code=413, msg="校色图片过大"), 413
        from src.services.business.model_lid import locate
        if not _vision_slots.acquire(blocking=False):
            return jsonify(code=429, msg="校色繁忙，请稍后重试"), 429
        try:
            result = locate(request.get_json(silent=True))
            return jsonify(code=0, data=result)
        except ValueError:
            return jsonify(code=400, msg="校色图片或颜色列表不正确"), 400
        except Exception:
            return jsonify(code=503, msg="暂时无法定位盒盖"), 503
        finally:
            _vision_slots.release()

    @app.get("/api/making/pouches")
    def pouch_templates():
        from src.services.business import making_pouches
        actor, error = actor_or_error()
        if error:
            return error
        with get_product_service().db.transaction() as cur:
            items = making_pouches.listing(cur)
        return jsonify(code=0, data=items), 200, {"Cache-Control": "no-store"}

    def save_thumbnail(actor, style, expected):
        from src.services.business.making_pouches import update_thumbnail
        image = request.files.get("thumbnail")
        if image is None or not expected or expected < 1:
            raise ValueError("请提供缩略图和当前模型版本")
        return update_thumbnail(get_product_service().db, actor, style, image.stream, expected,
                                request.form.get("sha256", ""), request.form.get("default_color", ""))

    @app.post("/api/making/pouches/<style>/thumbnail")
    def pouch_thumbnail(style):
        actor, error = actor_or_error()
        if error:
            return error
        if (request.content_length or 0) > 1024 * 1024:
            return jsonify(code=413, msg="缩略图文件过大"), 413
        try:
            saved = save_thumbnail(actor, style, request.form.get("expected_asset_id", type=int))
            return jsonify(code=0, data=saved)
        except ValueError as exc:
            return jsonify(code=400, msg=str(exc)), 400
        except Exception:
            http_api.logger.exception("泡袋缩略图上传失败")
            return jsonify(code=502, msg="缩略图上传失败，请稍后重试"), 502

    @app.route("/api/product/models/upload", methods=["POST"])
    @app.post("/api/making/pouches", defaults={"template": True})
    @app.post("/api/making/pouches/<style>", defaults={"template": True})
    @app.post("/api/making/pouches/<style>/model")
    def product_model_upload_api(style=None, template=False):
        actor, error = actor_or_error()
        if error:
            return error
        from src.services.business import making_pouches
        from pydantic import ValidationError

        def template_error(exc):
            if isinstance(exc, ValidationError):
                field = ".".join(map(str, exc.errors()[0]["loc"]))
                return jsonify(code=400, msg="请检查泡袋模板字段 " + field), 400
            return jsonify(code=400, msg=str(exc)), 400

        if template and request.is_json:
            if (request.content_length or 0) > 262144:
                return jsonify(code=413, msg="泡袋配置过大"), 413
            try:
                with get_product_service().db.transaction() as cur:
                    saved = making_pouches.save(cur, actor, style, request.get_json(silent=True))
                return jsonify(code=0, data=saved)
            except ValueError as exc:
                return template_error(exc)
        auto = request.values.get("auto_bind", "false").lower()
        spu = request.values.get("spu_id", "")
        if auto not in ("1", "0", "true", "false") or (auto in ("1", "true") and
                not (spu.isascii() and spu.isdigit() and len(spu) <= 18 and int(spu) > 0)):
            return jsonify(code=400, msg="自动绑定需要有效的 spu_id 和 auto_bind"), 400
        binding = {"bind_spu_id": int(spu)} if auto in ("1", "true") else {}
        if template and (binding or style == "sort"):
            return jsonify(code=400, msg="泡袋模板不能绑定商品"), 400
        if style is not None and not template:
            expected = request.form.get("expected_asset_id", type=int)
            if binding or not expected:
                return jsonify(code=400, msg="请选择有效的泡袋及当前模型版本"), 400
        file = request.files.get("model")
        if file is None:
            return jsonify({"code": 400, "msg": "请选择 GLB 模型文件"}), 400
        filename = str(file.filename or "").replace("\\", "/").rsplit("/", 1)[-1].strip()
        if not filename.lower().endswith(".glb"):
            return jsonify({"code": 400, "msg": "只支持贴图内嵌的 GLB 模型"}), 400
        from src.services.business.product_models import PreparedModel, upload_model_file, cleanup_model_object, normalize_model_filename

        http_api.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        uploaded_key = None
        registered_asset = None
        try:
            filename = normalize_model_filename(filename)
            with tempfile.TemporaryDirectory(prefix="product_model_", dir=http_api.UPLOAD_DIR) as folder:
                path = Path(folder) / "model.glb"
                size = 0
                with path.open("wb") as target:
                    while chunk := file.stream.read(1024 * 256):
                        size += len(chunk)
                        if size > http_api.MAX_MODEL_UPLOAD_BYTES:
                            raise RequestEntityTooLarge()
                        target.write(chunk)
                data = PreparedModel(path, max_bytes=http_api.MAX_MODEL_UPLOAD_BYTES)
                metadata = data.metadata
                if template or style is not None:
                    parsed = making_pouches.inspect(metadata)
                    if template and style == "inspect":
                        return jsonify(code=0, data=parsed)
                    if template:
                        body = json.loads(request.form.get("template", "{}"))
                        fields = making_pouches.upload_fields(style, body, metadata, parsed)
                    else:
                        if style in making_pouches.SPECS:
                            making_pouches.validate(style, metadata)
                        fields = dict(expected_asset_id=expected)
                result = upload_model_file(data, filename)
                del data
                if not isinstance(result, dict) or result.get("error") or not result.get("url") or not result.get("path"):
                    raise RuntimeError("模型 OSS 上传未返回完整结果")
                uploaded_key = result["path"]
                metadata.update({"url": result["url"], "oss_key": uploaded_key, "file_name": filename[:255]})
                if template or style is not None:
                    with get_product_service().db.transaction() as cur:
                        asset = making_pouches.save(cur, actor, style, fields, metadata, replace=not template)
                else:
                    asset = get_product_service().record_model_asset(metadata, operator_user_id=actor, **binding)
                if not isinstance(asset, dict) or not asset.get("id"):
                    raise RuntimeError("模型资产未成功保存")
                registered_asset = asset
                if (template or style is not None) and "thumbnail" in request.files:
                    try:
                        registered_asset = save_thumbnail(actor, asset["bag_style"], asset["id"])
                    except Exception:
                        http_api.logger.warning("泡袋已保存，缩略图更新失败", exc_info=True)
                        asset["thumbnail_warning"] = "模板已保存，缩略图上传失败，请在列表中补图"
                detached = (asset.get("model_cleanup") or {}).get("asset_ids")
                if detached:
                    from src.services.business.product_model_cleanup import cleanup_product_model_assets
                    asset["model_cleanup"] = cleanup_product_model_assets(get_product_service().db, detached)
            return jsonify({"code": 0, "data": http_api._safe_json(registered_asset)})
        except RequestEntityTooLarge:
            raise
        except Exception as exc:
            # A local temporary-file cleanup failure must not compensate a committed asset.
            if registered_asset is not None:
                http_api.logger.warning("模型资料已保存，本地临时文件清理未完成")
                return jsonify({"code": 0, "data": http_api._safe_json(registered_asset)})
            if uploaded_key:
                try:
                    if not cleanup_model_object(uploaded_key):
                        http_api.logger.warning("模型上传失败后的 OSS 对象回收未完成")
                except Exception:
                    http_api.logger.warning("模型上传失败后的 OSS 对象回收异常")
            if hasattr(exc, "conflicts"):
                return jsonify(code=409, msg=str(exc), conflicts=exc.conflicts), 409
            if isinstance(exc, ValueError):
                return template_error(exc)
            http_api.logger.exception("商品模型上传失败")
            return jsonify({"code": 500, "msg": "模型上传或保存失败，请稍后重试"}), 500

    @app.route("/api/product/models/<int:asset_id>/pending", methods=["DELETE"])
    def product_model_pending_delete_api(asset_id):
        actor, error = actor_or_error()
        if error:
            return error
        try:
            asset = get_product_service().delete_pending_model_asset(asset_id, operator_user_id=actor)
            from src.services.business.product_models import cleanup_model_object

            deleted = False
            if asset.get("oss_key"):
                try:
                    deleted = cleanup_model_object(asset["oss_key"])
                except Exception:
                    http_api.logger.warning("未绑定商品模型的 OSS 对象清理异常")
            if not deleted:
                http_api.logger.warning(f"未绑定商品模型的 OSS 对象清理未完成，asset_id={asset_id}")
            return jsonify({"code": 0, "data": {"id": asset_id, "storage_deleted": deleted}})
        except ValueError as exc:
            return jsonify({"code": 400, "msg": str(exc)}), 400
        except Exception:
            http_api.logger.exception("未绑定商品模型清理失败")
            return jsonify({"code": 500, "msg": "模型清理失败"}), 500
