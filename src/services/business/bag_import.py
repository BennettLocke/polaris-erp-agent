"""Serial durable bag rendering and explicit, idempotent product publication."""
from __future__ import annotations

import json
import re
import shutil
import threading
import uuid
from datetime import datetime
from pathlib import Path
from PIL import Image
from scripts.render.bag_template.bag_dimensions import bag_target_size, resolve_bag_dimensions

from src.utils import get_logger
from src.skills.bag_upload.workflow import BAG_TYPES
from .bag_import_rules import create_editor_preview, make_auto_geometry, outdated_wide_preview, prepared_fingerprint, safe_file, transform_source, validate_source, MAX_WORKING_PIXELS, WIDE_TEMPLATE_VERSION
from .bag_import_store import BagImportStore, dumps, number_lock, product_fingerprint
from .listing_terms import apply_bag_terms, check_supplier, sync_bag_binding

logger = get_logger("sjagent.bag_import")


class BagImportService(BagImportStore):
    def upload_asset(self, path, key):
        from scripts.ops.oss_uploader import OSSUploader
        from src.core.config import get_config
        result = OSSUploader(get_config().oss_config).upload(str(path), remote_path=key, content_type="image/png")
        if not isinstance(result, dict) or result.get("error") or result.get("path") != key or not result.get("url"):
            raise ValueError("泡袋图片上传失败，请核对网络后重试当前任务")
        return {"path": key, "url": result["url"]}

    def cleanup_objects(self, item_id, revision):
        """Only this attempt's deterministic keys; never touch existing product assets."""
        if not re.fullmatch(r"[a-f0-9]{32}", item_id) or type(revision) is not int or revision < 1:
            raise ValueError("无效的泡袋对象范围")
        from scripts.ops.oss_uploader import OSSUploader
        from src.core.config import get_config
        uploader = OSSUploader(get_config().oss_config)
        complete = True
        for kind in ("main", "detail"):
            key = f"product_bag_import/{item_id}/{revision}/{kind}.png"
            with self.db.cursor() as cursor:
                cursor.execute("SELECT status,worker_token FROM bag_import_item WHERE id=%s", (item_id,))
                row = cursor.fetchone()
                if row and row["status"] == "committing":
                    return False
                cursor.execute("SELECT id FROM product_media WHERE url=%s LIMIT 1", (f"{uploader.config['domain'].rstrip('/')}/{key}",))
                if cursor.fetchone():
                    continue
            try:
                if uploader._get_bucket().delete_object(key).status not in (200, 204):
                    complete = False
            except Exception:
                complete = False
                logger.warning("泡袋未入库对象清理待重试 task=%s revision=%s", item_id, revision)
        return complete

    def authorize_task(self, owner):
        from .auth import get_auth_service
        service = get_auth_service()
        user = service.current_web_user(owner)
        if not user or any(not service.has_permission(permission, user) for permission in ("设置", "图片上传")):
            raise ValueError("上传账号已失效或权限已变更，任务未执行")

    def process_one(self):
        with self.db.cursor() as cursor:
            cursor.execute("SELECT GET_LOCK('sjagent_bag_import_worker',0) AS acquired")
            if cursor.fetchone()["acquired"] != 1:
                return False
        try:
            with self.db.transaction() as cursor:
                # The advisory lock permits exactly one active renderer across processes.
                # After a restart it is released, so unfinished tasks can be reclaimed immediately.
                cursor.execute("""SELECT * FROM bag_import_item
                    WHERE (status IN ('queued','preparing','generating') AND expires_at>NOW())
                       OR status='committing'
                       OR (status='failed' AND expires_at>NOW()
                           AND JSON_UNQUOTE(JSON_EXTRACT(data_json,'$.editor_pending'))='true')
                    ORDER BY created_at,item_index LIMIT 1 FOR UPDATE""")
                row = cursor.fetchone()
                if not row:
                    return False
                token = uuid.uuid4().hex
                status = row["status"] if row["status"] in {"committing", "failed"} else "preparing"
                cursor.execute("UPDATE bag_import_item SET status=%s,worker_token=%s,lease_until=DATE_ADD(NOW(),INTERVAL 15 MINUTE) WHERE id=%s", (status, token, row["id"]))
                row.update(status=status, worker_token=token)
            try:
                self.authorize_task(row["owner_id"])
                if status == "committing":
                    self._commit(row)
                elif status == "failed":
                    self._prepare_editor(row)
                    with self.db.cursor() as cursor:
                        cursor.execute("UPDATE bag_import_item SET worker_token=NULL,lease_until=NULL WHERE id=%s AND worker_token=%s", (row["id"], token))
                else:
                    self._render(row)
            except Exception as error:
                logger.exception("泡袋任务失败 task=%s stage=%s", row["id"], status)
                fallback = "尺寸标注更新失败，请重试当前任务" if json.loads(row["data_json"]).get("render_reason") == "dimensions" else "处理失败或中断，请重试当前任务"
                message = str(error) if isinstance(error, ValueError) else fallback
                with self.db.transaction() as cursor:
                    latest = self._row(cursor, row["owner_id"], row["id"], lock=True)
                    if latest["worker_token"] == token and latest["status"] != "committed":
                        failed_data = json.loads(latest["data_json"])
                        if status == "failed":
                            failed_data["editor_pending"] = False
                            failed_data["editor_error"] = message[:1000]
                        self._persist(cursor, latest, failed_data, status="failed",
                                      generated_revision=latest["generated_revision"],
                                      error=(latest["error"] or "") if status == "failed" else message[:1000], touch=False)
                if status == "committing":
                    try:
                        self.cleanup_objects(row["id"], row["revision"])
                    except Exception:
                        logger.warning("泡袋入库失败的临时OSS对象清理未完成 task=%s", row["id"])
            return True
        finally:
            with self.db.cursor() as cursor:
                cursor.execute("SELECT RELEASE_LOCK('sjagent_bag_import_worker')")

    def _prepare_editor(self, row):
        data = json.loads(row["data_json"])
        source = safe_file(self.root, data["source_path"])
        editor_relative = data["source_path"][:-4] + "-editor.png"
        editor = safe_file(self.root, editor_relative)
        try:
            validate_source(editor, max_pixels=MAX_WORKING_PIXELS)
        except Exception:
            create_editor_preview(source, editor)
        with self.db.transaction() as cursor:
            latest = self._row(cursor, row["owner_id"], row["id"], lock=True)
            latest_data = json.loads(latest["data_json"])
            if latest_data.get("source_path") == data["source_path"] and latest["status"] not in {"expired", "removed"}:
                latest_data.update(editor_path=editor_relative, editor_pending=False, editor_error="")
                cursor.execute("UPDATE bag_import_item SET data_json=%s WHERE id=%s", (dumps(latest_data), row["id"]))
        return editor

    def _render(self, row):
        data = json.loads(row["data_json"])
        token = row["worker_token"]
        relative_dir = f"{row['batch_id']}/{row['id']}/render-{row['revision']}-{token}"
        folder = safe_file(self.root, relative_dir)
        reusable = bool(data.get("render_reason") == "dimensions" and data.get("standard_path")
                        and data.get("prepared_fingerprint") == prepared_fingerprint(data)
                        and not outdated_wide_preview(data))
        cached = safe_file(self.root, data["standard_path"]) if reusable else None
        if reusable and not cached.is_file():
            raise ValueError("已校准标准图已失效，请点击重新生成恢复")
        folder.mkdir(parents=True, exist_ok=True)
        manual = bool(data.get("crop") or data.get("quad_points"))
        if reusable:
            transformed = cached
        else:
            editor = self._prepare_editor(row)
            transformed = folder / "input.png"
            transform_source(editor, transformed, rotation=data.get("rotation", 0), crop=data.get("crop"),
                             quad_points=data.get("quad_points"),
                             target=bag_target_size(resolve_bag_dimensions(data["bag_type"])) if manual else None)
        with self.db.cursor() as cursor:
            cursor.execute("UPDATE bag_import_item SET status='generating' WHERE id=%s AND worker_token=%s AND revision=%s", (row["id"], token, row["revision"]))
            if not cursor.rowcount:
                shutil.rmtree(folder)
                return
        assets = None
        keep = False
        try:
            assets = self.workflow._generate_preview_assets(image_path=str(transformed), code=row["code"],
                title=data["title"], bag_type=data["bag_type"], already_prepared=reusable or manual, publish_preview=False,
                capture_geometry=not reusable and not manual, dimensions_mm=data.get("dimensions_mm"),
                layout_dimensions_mm=data.get("prepared_layout_dimensions_mm") if reusable else None)
            generated = {"prepared_fingerprint": prepared_fingerprint(data),
                         "prepared_layout_dimensions_mm": data.get("prepared_layout_dimensions_mm") if reusable else None,
                         "render_reason": None}
            if data["bag_type"] == "宽版":
                generated["render_template_version"] = WIDE_TEMPLATE_VERSION
            if not reusable and not manual:
                with Image.open(transformed) as image:
                    generated["auto_geometry"] = make_auto_geometry(data, assets.get("auto_geometry"), image.size)
            for kind in ("standard", "main", "detail"):
                relative = f"{relative_dir}/{kind}.png"
                shutil.copy2(assets[kind + "_path"], safe_file(self.root, relative))
                generated[kind + "_path"] = relative
            with self.db.transaction() as cursor:
                latest = self._row(cursor, row["owner_id"], row["id"], lock=True)
                if latest["revision"] == row["revision"] and latest["worker_token"] == token and latest["expires_at"] > datetime.now():
                    latest_data = json.loads(latest["data_json"])
                    latest_data.update(generated)
                    self._persist(cursor, latest, latest_data, status="ready", generated_revision=row["revision"], touch=False)
                    keep = True
        finally:
            if assets:
                self.workflow._cleanup_generated_assets(assets)
            if not keep and folder.exists():
                shutil.rmtree(folder)

    def _commit(self, row):
        data = json.loads(row["data_json"])
        if row["generated_revision"] != row["revision"] or data.get("commit_revision") != row["revision"]:
            raise ValueError("预览已失效，请重新生成并检查")
        if outdated_wide_preview(data):
            raise ValueError("宽版模板已更新，请重新生成并检查后入库")
        data["oss_revisions"] = sorted(set(data.get("oss_revisions", []) + [row["revision"]]))
        with self.db.cursor() as cursor:
            check_supplier(cursor, data.get("supplier"))
            cursor.execute("UPDATE bag_import_item SET data_json=%s WHERE id=%s AND worker_token=%s", (dumps(data), row["id"], row["worker_token"]))
            if not cursor.rowcount:
                raise ValueError("任务已更新，请核对状态")
        urls = {}
        for kind in ("main", "detail"):
            key = f"product_bag_import/{row['id']}/{row['revision']}/{kind}.png"
            urls[kind] = self.upload_asset(safe_file(self.root, data[kind + "_path"]), key)["url"]
        target = data.get("target_product")
        if target:
            try:
                product = self.workflow._products().options(target["id"]).get("data")
            except Exception:
                raise ValueError("已有商品完整资料读取失败，未执行覆盖，请稍后重试") from None
            if not isinstance(product, dict) or not product.get("product_group_data"):
                raise ValueError("原商品已失效，不能覆盖更新")
            payload = self.workflow._update_existing_product_images(existing_product={"id": target["id"], "title": target["title"]},
                code=row["code"], category_id=data["category_id"], main_url=urls["main"], detail_url=urls["detail"],
                price=data["price"], product_detail=product, is_listed=data["is_listed"], _payload_only=True)
            # In the reviewed importer, explicit name edits are authoritative too.
            payload["title"] = self.workflow._format_core_title(row["code"], data["title"], BAG_TYPES[data["bag_type"]]["suffix"])
        else:
            payload = self.workflow._save_product_to_core(title=self.workflow._format_core_title(row["code"], data["title"], BAG_TYPES[data["bag_type"]]["suffix"]),
                code=row["code"], category_id=data["category_id"], main_url=urls["main"], detail_url=urls["detail"],
                price=data["price"], is_listed=data["is_listed"], _payload_only=True)
        payload["bag_type"] = self.workflow._bag_type_from_title(payload["title"])
        apply_bag_terms(payload, data)
        if data["is_listed"]:
            payload["status"] = 0
        # Both helpers use the canonical existing product payload and price rules.
        with number_lock(self.db), self.db.transaction() as cursor:
            latest = self._row(cursor, row["owner_id"], row["id"], lock=True)
            if latest["status"] == "committed":
                return
            if (latest["worker_token"] != row["worker_token"] or latest["status"] != "committing"
                    or latest["revision"] != row["revision"]):
                raise ValueError("任务状态已改变，未执行入库")
            cursor.execute("SELECT id FROM product_category WHERE id=%s AND is_enabled=1", (data["category_id"],))
            if not cursor.fetchone():
                raise ValueError("商品分类已失效，请重新选择")
            if target:
                cursor.execute("SELECT spu_id FROM product_sku WHERE id=%s", (target["id"],))
                target_row = cursor.fetchone()
                if not target_row:
                    raise ValueError("原商品已删除")
                cursor.execute("SELECT id FROM product_spu WHERE id=%s FOR UPDATE", (target_row["spu_id"],))
                if product_fingerprint(cursor, target["id"], lock=True) != data.get("target_fingerprint"):
                    raise ValueError("已有商品在预览后被修改，请重新核对后再更新")
            supplier = check_supplier(cursor, data.get("supplier"))
            result = self.db.save_product_in_cursor(payload, cursor, operator_user_id=row["owner_id"], bag_import_task_id=row["id"])
            if not isinstance(result, dict) or result.get("code") != 0:
                raise ValueError((result or {}).get("msg") or "商品保存失败")
            saved = result["data"]
            if target and supplier:
                sync_bag_binding(cursor, saved["spu_id"], supplier, row["owner_id"])
            data.update(product_id=saved["id"], spu_id=saved["spu_id"])
            self._persist(cursor, latest, data, status="committed", generated_revision=row["revision"])
            cursor.execute("UPDATE bag_import_item SET reserved_code=NULL WHERE id=%s", (row["id"],))

    def cleanup_expired(self):
        with self.db.transaction() as cursor:
            cursor.execute("""SELECT * FROM bag_import_item WHERE
                ((expires_at<=NOW() AND status<>'committing') OR status='removed') AND cleaned_at IS NULL FOR UPDATE""")
            rows = list(cursor.fetchall())
            for row in rows:
                if row["status"] != "committed":
                    cursor.execute("UPDATE bag_import_item SET status=%s,reserved_code=NULL,worker_token=NULL,lease_until=NULL WHERE id=%s",
                        ("removed" if row["status"] == "removed" else "expired", row["id"]))
        for row in rows:
            folder = safe_file(self.root, f"{row['batch_id']}/{row['id']}")
            if folder.exists():
                shutil.rmtree(folder)
            cleaned = True
            try:
                for revision in json.loads(row["data_json"]).get("oss_revisions", []):
                    cleaned = self.cleanup_objects(row["id"], revision) and cleaned
            except Exception:
                cleaned = False
                logger.warning("泡袋过期任务的OSS回收未完成 task=%s", row["id"])
            if cleaned:
                with self.db.cursor() as cursor:
                    cursor.execute("UPDATE bag_import_item SET cleaned_at=NOW() WHERE id=%s", (row["id"],))
        return len(rows)


_manager = None
_manager_lock = threading.Lock()


def get_bag_import_service():
    global _manager
    with _manager_lock:
        if _manager is None:
            _manager = BagImportService()
    return _manager
