"""Dedicated saved-image exports for bag products, separate from giftbox rendering."""
from functools import wraps
import re

from flask import jsonify, request, send_file

from src.services.business.bag_image_export import BagImageExportService
from src.services.business.bag_image_export_jobs import get_bag_image_export_job_manager


def register_bag_image_export_routes(app):
    from src.channels import http_api

    def guarded(handler):
        @wraps(handler)
        def wrapped(*args, **kwargs):
            user = http_api._current_web_user()
            if not isinstance(user, dict) or not user.get("id"):
                return jsonify({"code": 401, "msg": "请先登录北极星"}), 401
            if not http_api._has_permission("设置"):
                return http_api._permission_denied("设置")
            try:
                actor = int(user.get("native_user_id") or user["id"])
                result = handler(actor, *args, **kwargs)
                return jsonify({"code": 0, "data": result}) if isinstance(result, dict) else result
            except LookupError as error:
                return jsonify({"code": 404, "msg": str(error)}), 404
            except ValueError as error:
                return jsonify({"code": 400, "msg": str(error)}), 400
            except Exception:
                http_api.logger.exception("泡袋图片导出接口失败")
                return jsonify({"code": 503, "msg": "泡袋图片导出暂时不可用，请稍后查看任务"}), 503
        return wrapped

    @app.get("/api/product/<int:product_id>/bag-image-export/preview")
    @guarded
    def bag_image_export_preview(actor, product_id):
        return BagImageExportService().preview(product_id)

    @app.post("/api/product/<int:product_id>/bag-image-export/jobs")
    @guarded
    def bag_image_export_start(actor, product_id):
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or set(data) != {"manifest_token", "request_id"}:
            raise ValueError("请提交泡袋预览标识和导出请求标识，不支持自定义图片地址")
        return get_bag_image_export_job_manager().start(actor, product_id, data["manifest_token"], data["request_id"])

    @app.get("/api/product/bag-image-export/jobs")
    @guarded
    def bag_image_export_jobs(actor):
        ids = list(dict.fromkeys(request.args.get("ids", "").split(",")))
        if len(ids) > 50 or any(not re.fullmatch(r"bix-[a-f0-9]{32}", item) for item in ids):
            raise ValueError("导出任务标识无效，每次最多查询50项")
        return {"list": get_bag_image_export_job_manager().list_snapshots(actor, ids)}

    @app.post("/api/product/bag-image-export/batch/preview")
    @guarded
    def bag_image_batch_preview(actor):
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or set(data) != {'product_ids'} or not isinstance(data['product_ids'], list):
            raise ValueError("请选择泡袋商品")
        return BagImageExportService().preview(data['product_ids'])

    @app.post("/api/product/bag-image-export/batch/jobs")
    @guarded
    def bag_image_batch_start(actor):
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or set(data) != {'product_ids', 'manifest_token', 'request_id'} or not isinstance(data['product_ids'], list):
            raise ValueError("批量导出参数无效")
        return get_bag_image_export_job_manager().start(actor, data['product_ids'], data['manifest_token'], data['request_id'])

    @app.get("/api/product/bag-image-export/jobs/<job_id>/download")
    @guarded
    def bag_image_export_download(actor, job_id):
        if not re.fullmatch(r"bix-[a-f0-9]{32}", job_id):
            raise LookupError("泡袋导出任务不存在或已过期，请重新导出")
        manager = get_bag_image_export_job_manager()
        job = manager.get(actor, job_id)
        if job is None:
            raise LookupError("泡袋导出任务不存在或已过期，请重新导出")
        if job["status"] != "completed":
            return jsonify({"code": 409, "msg": "泡袋图片尚未打包完成"}), 409
        result = manager.open_download(actor, job_id)
        if result is None:
            raise LookupError("泡袋压缩包已过期，请重新导出")
        try:
            response = send_file(result.stream, mimetype="application/zip", as_attachment=True,
                                 download_name=result.filename, conditional=False)
        except Exception:
            result.stream.close()
            raise
        response.call_on_close(result.stream.close)
        response.headers["Cache-Control"] = "private, no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response
