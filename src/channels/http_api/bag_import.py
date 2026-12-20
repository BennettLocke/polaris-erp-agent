"""Product-page bag drafts: authenticated files, no chat state dependencies."""
from functools import wraps
import io
from pathlib import Path
import tempfile
import uuid
import zipfile

from flask import jsonify, request, send_file
from werkzeug.exceptions import RequestEntityTooLarge

from src.services.business.bag_import import get_bag_import_service
from src.services.business.bag_import_rules import validate_source
from src.services.bag_import_limits import (
    MAX_BAG_IMPORT_ARCHIVE_BYTES,
    MAX_BAG_IMPORT_BATCH_BYTES,
    MAX_BAG_IMPORT_FILES,
    MAX_BAG_IMPORT_IMAGE_BYTES,
    MAX_BAG_IMPORT_IMAGE_PIXELS,
)
from src.skills.bag_upload.workflow import BagUploadWorkflow, parse_bag_upload_options


def register_bag_import_routes(app):
    from src.channels import http_api
    from .bag_image_export import register_bag_image_export_routes

    register_bag_image_export_routes(app)

    def guarded(handler):
        @wraps(handler)
        def wrapped(*args, **kwargs):
            user = http_api._current_web_user()
            if not isinstance(user, dict) or not user.get("id"):
                return jsonify({"code": 401, "msg": "请先登录北极星"}), 401
            for permission in ("设置", "图片上传"):
                if not http_api._has_permission(permission):
                    return http_api._permission_denied(permission)
            if not http_api.feature_enabled("bag_upload"):
                return jsonify({"code": 403, "msg": "当前未启用泡袋上传"}), 403
            actor = int(user.get("native_user_id") or user["id"])
            try:
                result = handler(actor, get_bag_import_service(), *args, **kwargs)
                return result if not isinstance(result, dict) else jsonify({"code": 0, "data": result})
            except RequestEntityTooLarge:
                raise
            except LookupError as error:
                return jsonify({"code": 404, "msg": str(error)}), 404
            except (ValueError, zipfile.BadZipFile) as error:
                return jsonify({"code": 400, "msg": str(error) or "压缩包无效"}), 400
            except Exception:
                http_api.logger.exception("泡袋任务接口失败")
                return jsonify({"code": 503, "msg": "泡袋任务暂时不可用，请刷新核对任务状态，勿重复入库"}), 503
        return wrapped

    def body():
        value = request.get_json(silent=True)
        if not isinstance(value, dict):
            raise ValueError("请求数据格式错误")
        return value

    def size_error(label, limit):
        return RequestEntityTooLarge(description=f"{label}最多允许 {limit / (1024 * 1024):g}MB。")

    def check_upload_sizes(files, *, limit, label):
        # Multipart parser streams are seekable; check actual files, not their headers.
        total = 0
        selected = {id(file) for file in files}
        for _, file in request.files.items(multi=True):
            file.stream.seek(0, io.SEEK_END)
            size = file.stream.tell()
            file.stream.seek(0)
            if id(file) in selected and size > limit:
                raise size_error(label, limit)
            total += size
        if total > MAX_BAG_IMPORT_BATCH_BYTES:
            raise size_error("本批上传文件合计", MAX_BAG_IMPORT_BATCH_BYTES)

    def save_upload(file, folder, *, limit, label):
        name = str(file.filename or "").replace("\\", "/").rsplit("/", 1)[-1]
        dest = folder / (uuid.uuid4().hex + Path(name).suffix.lower())
        size = 0
        with dest.open("wb") as target:
            while chunk := file.stream.read(256 * 1024):
                size += len(chunk)
                if size > limit:
                    raise size_error(label, limit)
                target.write(chunk)
        return {"filename": name, "path": dest}

    @app.route("/api/product/bag-import/suppliers", methods=["GET"])
    @guarded
    def bag_import_suppliers(actor, service):
        return {"suppliers": [{"id": r["id"], "name": r["name"]}
                              for r in service.db.product_manufacturers(active_only=True)]}

    @app.route("/api/product/bag-import/limits", methods=["GET"])
    @guarded
    def bag_import_limits(actor, service):
        return {
            "image_bytes": MAX_BAG_IMPORT_IMAGE_BYTES,
            "archive_bytes": MAX_BAG_IMPORT_ARCHIVE_BYTES,
            "batch_bytes": MAX_BAG_IMPORT_BATCH_BYTES,
            "image_pixels": MAX_BAG_IMPORT_IMAGE_PIXELS,
            "max_files": MAX_BAG_IMPORT_FILES,
        }

    @app.route("/api/product/bag-import/batches", methods=["GET", "POST"])
    @guarded
    def bag_import_batches(actor, service):
        if request.method == "GET":
            return service.list_batches(actor)
        options = parse_bag_upload_options(request.form.get("bag_type"), request.form.get("price"), request.form.get("is_listed"))
        options.update({k: request.form[k] for k in ("supplier", "cost_price") if k in request.form})
        files = request.files.getlist("files")
        archive = request.files.get("archive")
        if (archive is not None and files) or (archive is None and not files):
            raise ValueError("请选择多张PNG或一个ZIP，不支持混合提交")
        if archive is not None:
            if not archive.filename or not archive.filename.lower().endswith(".zip"):
                raise ValueError("请选择ZIP压缩包")
            check_upload_sizes([archive], limit=MAX_BAG_IMPORT_ARCHIVE_BYTES, label="ZIP压缩包")
        else:
            if len(files) > MAX_BAG_IMPORT_FILES or any(not file.filename or not file.filename.lower().endswith(".png") for file in files):
                raise ValueError(f"每批最多选择{MAX_BAG_IMPORT_FILES}张PNG图片")
            check_upload_sizes(files, limit=MAX_BAG_IMPORT_IMAGE_BYTES, label="单张PNG")
        service.root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="intake-", dir=service.root) as tmp:
            folder = Path(tmp)
            if archive is not None:
                saved = save_upload(archive, folder, limit=MAX_BAG_IMPORT_ARCHIVE_BYTES, label="ZIP压缩包")
                (folder / "extracted").mkdir()
                sources = BagUploadWorkflow()._collect_batch_images(
                    saved["path"], folder / "extracted", max_member_bytes=MAX_BAG_IMPORT_IMAGE_BYTES)
            else:
                sources = [save_upload(file, folder, limit=MAX_BAG_IMPORT_IMAGE_BYTES, label="单张PNG") for file in files]
            if not sources:
                raise ValueError("没有找到PNG图片")
            for source in sources:
                try:
                    validate_source(source["path"], max_bytes=MAX_BAG_IMPORT_IMAGE_BYTES, max_pixels=MAX_BAG_IMPORT_IMAGE_PIXELS)
                except Exception as error:
                    source["error"] = str(error) if isinstance(error, ValueError) else "PNG损坏或无法读取，请替换原图"
            return service.create_batch(actor, request.form.get("request_id"), options, sources)

    @app.route("/api/product/bag-import/batches/<batch_id>", methods=["GET"])
    @guarded
    def bag_import_batch(actor, service, batch_id):
        return service.get_batch(actor, batch_id)

    @app.route("/api/product/bag-import/items/<item_id>", methods=["PATCH", "DELETE"])
    @guarded
    def bag_import_item(actor, service, item_id):
        data = body()
        revision = data.pop("revision", None)
        if request.method == "DELETE":
            return service.remove_item(actor, item_id, revision)
        return service.update_item(actor, item_id, revision, data)

    @app.route("/api/product/bag-import/items/<item_id>/source", methods=["POST"])
    @guarded
    def bag_import_source(actor, service, item_id):
        file = request.files.get("file")
        if file is None or not file.filename or not file.filename.lower().endswith(".png"):
            raise ValueError("请选择PNG原图")
        try:
            revision = int(request.form.get("revision", ""))
        except ValueError:
            raise ValueError("缺少有效任务版本") from None
        check_upload_sizes([file], limit=MAX_BAG_IMPORT_IMAGE_BYTES, label="单张PNG")
        service.root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="intake-", dir=service.root) as tmp:
            saved = save_upload(file, Path(tmp), limit=MAX_BAG_IMPORT_IMAGE_BYTES, label="单张PNG")
            validate_source(saved["path"], max_bytes=MAX_BAG_IMPORT_IMAGE_BYTES, max_pixels=MAX_BAG_IMPORT_IMAGE_PIXELS)
            return service.replace_source(actor, item_id, revision, saved["path"])

    @app.route("/api/product/bag-import/items/<item_id>/generate", methods=["POST"])
    @guarded
    def bag_import_generate(actor, service, item_id):
        return service.queue_generation(actor, item_id, body().get("revision"))

    @app.route("/api/product/bag-import/batches/<batch_id>/commit", methods=["POST"])
    @guarded
    def bag_import_commit(actor, service, batch_id):
        data = body()
        return service.request_commit(actor, batch_id, data.get("items"), data.get("confirm_updates") is True)

    @app.route("/api/product/bag-import/items/<item_id>/files/<kind>", methods=["GET"])
    @guarded
    def bag_import_file(actor, service, item_id, kind):
        result = send_file(service.asset_path(actor, item_id, kind), mimetype="image/png", conditional=True)
        result.headers["Cache-Control"] = "private, no-cache"
        result.headers["X-Content-Type-Options"] = "nosniff"
        return result
