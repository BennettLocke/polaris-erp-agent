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
            if not request.content_length or request.content_length > (262144 if workbench else 65536) or not request.is_json:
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

    @app.route("/api/product/models/upload", methods=["POST"])
    @app.post("/api/making/pouches/<style>/model")
    def product_model_upload_api(style=None):
        actor, error = actor_or_error()
        if error:
            return error
        auto = request.values.get("auto_bind", "false").lower()
        spu = request.values.get("spu_id", "")
        if auto not in ("1", "0", "true", "false") or (auto in ("1", "true") and
                not (spu.isascii() and spu.isdigit() and len(spu) <= 18 and int(spu) > 0)):
            return jsonify(code=400, msg="自动绑定需要有效的 spu_id 和 auto_bind"), 400
        binding = {"bind_spu_id": int(spu)} if auto in ("1", "true") else {}
        if style is not None:
            from src.services.business import making_pouches
            expected = request.form.get("expected_asset_id", type=int)
            if binding or style not in making_pouches.SPECS or not expected:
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
                if style is not None:
                    making_pouches.validate(style, metadata)
                result = upload_model_file(data, filename)
                del data
                if not isinstance(result, dict) or result.get("error") or not result.get("url") or not result.get("path"):
                    raise RuntimeError("模型 OSS 上传未返回完整结果")
                uploaded_key = result["path"]
                metadata.update({"url": result["url"], "oss_key": uploaded_key, "file_name": filename[:255]})
                if style is not None:
                    with get_product_service().db.transaction() as cur:
                        asset_id = making_pouches.bind(cur, style, metadata, actor, apply=True, expected=expected)
                        if not asset_id:
                            raise ValueError("该模型与当前版本相同")
                    asset = dict(id=asset_id)
                else:
                    asset = get_product_service().record_model_asset(metadata, operator_user_id=actor, **binding)
                if not isinstance(asset, dict) or not asset.get("id"):
                    raise RuntimeError("模型资产未成功保存")
                registered_asset = asset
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
            if isinstance(exc, ValueError):
                return jsonify({"code": 400, "msg": str(exc)}), 400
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
