"""Durable, account-scoped bag draft state; no rendering or OSS operations."""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path

from src.skills.bag_upload.workflow import BAG_TYPES, BagUploadWorkflow, parse_bag_upload_options
from .listing_terms import check_supplier, cost_value, supplier_id
from scripts.render.bag_template.bag_dimensions import resolve_bag_dimensions
from .base import BusinessService
from .products import ProductService
from .bag_import_rules import automatic_quad, create_editor_preview, edit_item, existing_code, filename_title, outdated_wide_preview, prepared_fingerprint, remember_prepared, safe_file, validate_source

ROOT = Path(__file__).resolve().parents[3] / "data/generated/bag_import"
LIVE_WORK = {"queued", "preparing", "generating", "committing"}


def dumps(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, default=str)


def wire_time(value):
    return value.astimezone().isoformat()


@contextmanager
def number_lock(db):
    with db.cursor() as cursor:
        cursor.execute("SELECT GET_LOCK('sjagent_product_sku_numbers',10) AS acquired")
        if cursor.fetchone()["acquired"] != 1:
            raise ValueError("编号分配繁忙，请稍后重试")
    try:
        yield
    finally:
        with db.cursor() as cursor:
            cursor.execute("SELECT RELEASE_LOCK('sjagent_product_sku_numbers')")


def product_fingerprint(cursor, product_id, *, lock=False):
    cursor.execute("""SELECT s.id,s.spu_id,s.sku_no,s.color,s.retail_price,s.status,s.is_listed,
        s.updated_at,s.main_image_url,s.detail_image_urls,sp.title,sp.updated_at AS spu_updated_at
        FROM product_sku s JOIN product_spu sp ON sp.id=s.spu_id
        WHERE s.spu_id=(SELECT spu_id FROM product_sku WHERE id=%s)
          AND s.deleted_at IS NULL AND sp.deleted_at IS NULL ORDER BY s.id""" + (" FOR UPDATE" if lock else ""), (product_id,))
    rows = list(cursor.fetchall())
    return hashlib.sha256(dumps(rows).encode()).hexdigest() if rows else None


class BagImportStore(BusinessService):
    def __init__(self, db=None, root=None, workflow=None):
        super().__init__(db)
        self.root = Path(root or ROOT).resolve()
        self.workflow = workflow or BagUploadWorkflow(product_service=ProductService(self.db))

    def _row(self, cursor, owner, item_id, *, lock=False):
        cursor.execute("SELECT * FROM bag_import_item WHERE id=%s AND owner_id=%s" + (" FOR UPDATE" if lock else ""), (item_id, owner))
        row = cursor.fetchone()
        if not row:
            raise LookupError("泡袋任务不存在或无权访问")
        return row

    def _editable(self, row, revision):
        if type(revision) is not int or row["revision"] != revision:
            raise ValueError("任务已更新，请刷新后操作")
        if row["expires_at"] <= datetime.now() or row["status"] in {"removed", "expired"}:
            raise ValueError("泡袋任务已过期或移除，请重新添加")
        if row["status"] in {"committing", "committed"}:
            raise ValueError("入库中或已入库的任务不能编辑")

    def _snapshot(self, row):
        data = json.loads(row["data_json"])
        expired = row["expires_at"] <= datetime.now() and row["status"] not in {"committed", "removed", "committing"}
        result = {key: data.get(key) for key in ("filename", "title", "bag_type", "category_id", "category_name",
            "price", "cost_price", "supplier", "is_listed", "rotation", "crop", "quad_points", "target_product", "product_id", "spu_id")}
        result["auto_quad_points"], result["auto_quad_error"] = automatic_quad(data)
        result["dimensions_mm"] = resolve_bag_dimensions(data["bag_type"], data.get("dimensions_mm"))
        result["dimensions_custom"] = data.get("dimensions_mm") is not None
        old_wide = outdated_wide_preview(data)
        if old_wide and not data.get("render_template_version") and row["status"] == "committed" and not result["dimensions_custom"]:
            result["dimensions_mm"] = {"width": 55, "height": 150}
        needs_template_refresh = old_wide and row["generated_revision"] is not None and row["status"] != "committed"
        result.update(id=row["id"], batch_id=row["batch_id"], index=row["item_index"], code=row["code"],
            revision=row["revision"], generated_revision=row["generated_revision"],
            status="expired" if expired else row["status"], error=row["error"] or "",
            expires_at=wire_time(row["expires_at"]),
            editor_pending=bool(data.get("editor_pending")), editor_error=data.get("editor_error") or "",
            dimensions_updating=data.get("render_reason") == "dimensions" and row["status"] in {"queued", "preparing", "generating"},
            preview_stale=row["revision"] != row["generated_revision"] or needs_template_refresh)
        if needs_template_refresh and not result["error"]:
            result["error"] = "宽版模板已更新，请重新生成并检查后入库"
        for kind in ("source", "standard", "main", "detail"):
            asset = data.get(kind + "_path")
            asset_tag = hashlib.sha256(str(asset).encode()).hexdigest()[:20]
            result[kind + "_url"] = (f"/api/product/bag-import/items/{row['id']}/files/{kind}?asset={asset_tag}"
                if data.get(kind + "_path") and not expired and row["status"] not in {"expired", "removed"} else None)
        editor_path = data.get("editor_path")
        if not editor_path and "editor_pending" not in data:
            # Older tasks were admitted under the smaller, 24MP cap.
            result["editor_url"] = result["source_url"]
        else:
            asset_tag = hashlib.sha256(str(editor_path).encode()).hexdigest()[:20]
            result["editor_url"] = (f"/api/product/bag-import/items/{row['id']}/files/editor?asset={asset_tag}"
                if editor_path and not expired and row["status"] not in {"expired", "removed"} else None)
        return result

    def list_batches(self, owner):
        batches = self.db.query("SELECT id FROM bag_import_batch WHERE owner_id=%s AND expires_at>NOW() ORDER BY created_at DESC LIMIT 100", (owner,))
        return {"batches": [self.get_batch(owner, batch["id"]) for batch in batches]}

    def get_batch(self, owner, batch_id):
        with self.db.cursor() as cursor:
            cursor.execute("SELECT * FROM bag_import_batch WHERE id=%s AND owner_id=%s", (batch_id, owner))
            batch = cursor.fetchone()
            if not batch:
                raise LookupError("泡袋批次不存在或无权访问")
            cursor.execute("SELECT * FROM bag_import_item WHERE batch_id=%s AND owner_id=%s ORDER BY item_index", (batch_id, owner))
            items = [self._snapshot(row) for row in cursor.fetchall()]
        return dict(id=batch_id, created_at=wire_time(batch["created_at"]), expires_at=wire_time(batch["expires_at"]),
                    defaults=json.loads(batch["defaults_json"]), items=items)

    def _touch_batch(self, cursor, batch_id):
        cursor.execute("UPDATE bag_import_batch SET updated_at=NOW(),expires_at=DATE_ADD(NOW(),INTERVAL 24 HOUR) WHERE id=%s", (batch_id,))

    def _persist(self, cursor, row, data, *, status, revision=None, generated_revision=None, error="", touch=True):
        cursor.execute("""UPDATE bag_import_item SET data_json=%s,status=%s,revision=%s,generated_revision=%s,
            error=%s,worker_token=NULL,lease_until=NULL,updated_at=NOW(),
            expires_at=CASE WHEN %s THEN DATE_ADD(NOW(),INTERVAL 24 HOUR) ELSE expires_at END WHERE id=%s""",
            (dumps(data), status, revision if revision is not None else row["revision"], generated_revision,
             error, bool(touch), row["id"]))
        if touch:
            self._touch_batch(cursor, row["batch_id"])

    def create_batch(self, owner, request_id, defaults, files):
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", str(request_id or "")):
            raise ValueError("缺少有效批次防重复标识")
        cost, supplier = cost_value(defaults.get("cost_price")), supplier_id(defaults.get("supplier"))
        defaults = parse_bag_upload_options(defaults.get("bag_type"), defaults.get("price"), defaults.get("is_listed"))
        defaults.update(cost_price=cost, supplier=supplier)
        if not 1 <= len(files) <= 100:
            raise ValueError("每批支持1至100张PNG")
        # Legacy sequence setup can issue DDL: never run it inside a draft transaction.
        self.db._ensure_number_sequence_tables()
        batch_id = uuid.uuid4().hex
        folder = safe_file(self.root, batch_id)
        committed = False
        try:
            with number_lock(self.db), self.db.transaction() as cursor:
                cursor.execute("SELECT id FROM bag_import_batch WHERE owner_id=%s AND request_id=%s", (owner, request_id))
                prior = cursor.fetchone()
                if prior:
                    return self.get_batch(owner, prior["id"])
                check_supplier(cursor, supplier)
                cursor.execute("UPDATE bag_import_item SET reserved_code=NULL WHERE expires_at<=NOW() AND status<>'committing' AND reserved_code IS NOT NULL")
                cursor.execute("INSERT INTO bag_import_batch (id,owner_id,request_id,defaults_json,created_at,updated_at,expires_at) VALUES (%s,%s,%s,%s,NOW(),NOW(),DATE_ADD(NOW(),INTERVAL 24 HOUR))", (batch_id, owner, request_id, dumps(defaults)))
                existing_codes = set()
                for index, source in enumerate(files, 1):
                    item_id = uuid.uuid4().hex
                    full_filename = str(source["filename"]).replace("\\", "/").rsplit("/", 1)[-1]
                    filename = full_filename[:255]
                    classification_title = Path(full_filename).stem
                    title = filename_title(full_filename)
                    category = self.workflow._classify_category(classification_title, defaults["bag_type"]) or self.workflow._default_category(defaults["bag_type"])
                    reserved = None
                    target = None
                    error = str(source.get("error") or "")
                    try:
                        code = existing_code(full_filename)
                    except ValueError as invalid_code:
                        code = ""
                        error = str(invalid_code)
                    if code:
                        cursor.execute("SELECT s.id,sp.title,sp.product_type FROM product_sku s JOIN product_spu sp ON sp.id=s.spu_id WHERE s.sku_no=%s AND s.deleted_at IS NULL AND sp.deleted_at IS NULL", (code,))
                        candidates = list(cursor.fetchall())
                        if len(candidates) != 1 or candidates[0].get("product_type") != "bubble_bag":
                            error = f"编号{code}未匹配到唯一泡袋商品，不能自动新增或更新"
                        else:
                            target = {"id": candidates[0]["id"], "title": candidates[0]["title"]}
                            title = self.workflow._display_title_from_filename(target["title"])
                            if code in existing_codes:
                                error = "同一批次多项指向相同SJ编号，请移除重复项"
                                cursor.execute("UPDATE bag_import_item SET status='failed',error=%s WHERE batch_id=%s AND code=%s", (error, batch_id, code))
                            existing_codes.add(code)
                    else:
                        code = self.db._next_sku_no(cursor, start_number=1001, compact_from_start=True, ensure_tables=False)
                        # The native allocator also skips unexpired draft reservations.
                        reserved = code
                    relative = f"{batch_id}/{item_id}/source-{uuid.uuid4().hex}.png"
                    dest = safe_file(self.root, relative)
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(source["path"], dest)
                    data = {**defaults, "filename": filename, "title": title, "raw_title": classification_title,
                            **category, "rotation": 0, "crop": None, "quad_points": None,
                            "source_path": relative, "editor_pending": not bool(source.get("error")),
                            "target_product": target, "existing_code": bool(self.workflow._extract_sj_code(classification_title)),
                            "target_fingerprint": product_fingerprint(cursor, target["id"]) if target else None}
                    cursor.execute("""INSERT INTO bag_import_item
                        (id,batch_id,owner_id,item_index,code,reserved_code,status,revision,data_json,error,created_at,updated_at,expires_at)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,1,%s,%s,NOW(),NOW(),DATE_ADD(NOW(),INTERVAL 24 HOUR))""",
                        (item_id, batch_id, owner, index, code, reserved, "failed" if error else "queued", dumps(data), error))
            committed = True
            return self.get_batch(owner, batch_id)
        except Exception:
            if not committed and folder.exists():
                # A dropped COMMIT reply is ambiguous: preserve durable source files.
                try:
                    persisted = self.db.query("SELECT id FROM bag_import_batch WHERE id=%s", (batch_id,))
                except Exception:
                    persisted = True
                if not persisted:
                    shutil.rmtree(folder)
            raise

    def update_item(self, owner, item_id, revision, changes):
        with self.db.transaction() as cursor:
            row = self._row(cursor, owner, item_id, lock=True)
            self._editable(row, revision)
            data = json.loads(row["data_json"])
            remember_prepared(row, data)
            updated, render_changed = edit_item(data, changes)
            if "supplier" in changes:
                check_supplier(cursor, updated["supplier"])
            if "category_id" in changes:
                cursor.execute("SELECT id,name FROM product_category WHERE id=%s AND is_enabled=1", (updated["category_id"],))
                category = cursor.fetchone()
                if not category:
                    raise ValueError("所选分类已失效")
                updated.update(category_name=category["name"], category_manual=True)
            elif "bag_type" in changes and not data.get("category_manual"):
                updated.update(self.workflow._classify_category(data["raw_title"], updated["bag_type"]) or self.workflow._default_category(updated["bag_type"]))
            next_revision = row["revision"] + 1
            generated = row["generated_revision"]
            if not render_changed and generated == row["revision"]:
                generated = next_revision
            size_changed = resolve_bag_dimensions(data["bag_type"], data.get("dimensions_mm")) != resolve_bag_dimensions(updated["bag_type"], updated.get("dimensions_mm"))
            status = "ready" if generated else "failed"
            if size_changed or row["status"] in {"queued", "preparing", "generating"}:
                if updated.get("existing_code") and not updated.get("target_product"):
                    raise ValueError("原文件的SJ编号没有对应泡袋商品，请重新添加正确文件")
                status = "queued"
                full_pending = row["status"] in {"queued", "preparing", "generating"} and data.get("render_reason") != "dimensions"
                updated["render_reason"] = ("dimensions" if updated.get("standard_path")
                    and updated.get("prepared_fingerprint") == prepared_fingerprint(updated)
                    and not outdated_wide_preview(updated) and not full_pending else "full")
            self._persist(cursor, row, updated, status=status, revision=next_revision,
                          generated_revision=generated, error="" if status == "queued" else "资料已修改，请重新生成" if render_changed else row["error"] or "")
        return self.get_item(owner, item_id)

    def get_item(self, owner, item_id):
        with self.db.cursor() as cursor:
            return self._snapshot(self._row(cursor, owner, item_id))

    def replace_source(self, owner, item_id, revision, source):
        validate_source(source)
        relative = None
        editor_relative = None
        try:
            with self.db.transaction() as cursor:
                row = self._row(cursor, owner, item_id, lock=True)
                self._editable(row, revision)
                data = json.loads(row["data_json"])
                relative = f"{row['batch_id']}/{item_id}/source-{uuid.uuid4().hex}.png"
                shutil.copy2(source, safe_file(self.root, relative))
                editor_relative = relative[:-4] + "-editor.png"
                create_editor_preview(safe_file(self.root, relative), safe_file(self.root, editor_relative))
                data.update(source_path=relative, rotation=0, crop=None, quad_points=None,
                            auto_geometry=None, editor_path=editor_relative, editor_pending=False, editor_error="")
                self._persist(cursor, row, data, status="ready" if row["generated_revision"] else "failed", revision=revision + 1,
                              generated_revision=row["generated_revision"], error="原图已替换，请重新生成")
        except Exception:
            # Never remove potentially committed sources after an ambiguous COMMIT.
            persisted = True
            try:
                with self.db.cursor() as cursor:
                    latest = self._row(cursor, owner, item_id)
                    persisted = json.loads(latest["data_json"]).get("source_path") == relative
            except Exception:
                pass
            if not persisted:
                for value in (relative, editor_relative):
                    if value:
                        safe_file(self.root, value).unlink(missing_ok=True)
            raise
        return self.get_item(owner, item_id)

    def queue_generation(self, owner, item_id, revision):
        with self.db.transaction() as cursor:
            row = self._row(cursor, owner, item_id, lock=True)
            self._editable(row, revision)
            data = json.loads(row["data_json"])
            if row["status"] == "failed" and not data.get("editor_path"):
                if not data.get("editor_pending"):
                    data.update(editor_pending=True, editor_error="")
                    self._persist(cursor, row, data, status="failed", generated_revision=row["generated_revision"], error=row["error"] or "")
                return self.get_item(owner, item_id)
            if data.get("existing_code") and not data.get("target_product"):
                raise ValueError("原文件的SJ编号没有对应泡袋商品，请重新添加正确文件")
            if row["status"] in {"queued", "preparing", "generating"}:
                return self._snapshot(row)
            remember_prepared(row, data)
            # An explicit retry may rebuild a missing cache, never fake an update.
            if data.get("standard_path"):
                try:
                    validate_source(safe_file(self.root, data["standard_path"]))
                except (OSError, ValueError):
                    data.pop("prepared_fingerprint", None)
            data["render_reason"] = ("dimensions" if data.get("render_reason") == "dimensions"
                and data.get("prepared_fingerprint") == prepared_fingerprint(data)
                and not outdated_wide_preview(data) else "full")
            self._persist(cursor, row, data, status="queued", generated_revision=row["generated_revision"])
        return self.get_item(owner, item_id)

    def remove_item(self, owner, item_id, revision):
        with self.db.transaction() as cursor:
            row = self._row(cursor, owner, item_id, lock=True)
            self._editable(row, revision)
            data = json.loads(row["data_json"])
            self._persist(cursor, row, data, status="removed", revision=revision + 1)
            cursor.execute("UPDATE bag_import_item SET reserved_code=NULL WHERE id=%s", (item_id,))
        return self.get_item(owner, item_id)

    def request_commit(self, owner, batch_id, selected, confirm_updates=False):
        if not isinstance(selected, list) or not selected or len(selected) > 100:
            raise ValueError("请先勾选检查通过的商品")
        ids = [item.get("id") for item in selected if isinstance(item, dict)]
        if len(ids) != len(selected) or len(set(ids)) != len(ids):
            raise ValueError("任务选择重复或无效")
        with self.db.transaction() as cursor:
            for selected_item in sorted(selected, key=lambda value: value["id"]):
                row = self._row(cursor, owner, selected_item["id"], lock=True)
                if row["batch_id"] != batch_id:
                    raise ValueError("任务不属于当前批次")
                if row["revision"] != selected_item.get("revision"):
                    raise ValueError("任务已修改，请重新检查预览")
                if row["status"] in {"committed", "committing"}:
                    continue
                self._editable(row, selected_item["revision"])
                if row["status"] != "ready" or row["generated_revision"] != row["revision"]:
                    raise ValueError("请先重新生成并检查勾选项，失败或过期预览不能入库")
                data = json.loads(row["data_json"])
                if outdated_wide_preview(data):
                    raise ValueError("宽版模板已更新，请重新生成并检查后入库")
                if data.get("target_product") and confirm_updates is not True:
                    raise ValueError("包含更新已有商品，请先确认更新目标")
                cursor.execute("SELECT COUNT(*) AS n FROM bag_import_item WHERE batch_id=%s AND code=%s AND status NOT IN ('removed','expired')", (batch_id, row["code"]))
                if cursor.fetchone()["n"] > 1:
                    raise ValueError("同批多个文件指向同一编号，请先移除重复项")
                data["commit_revision"] = row["revision"]
                self._persist(cursor, row, data, status="committing", generated_revision=row["generated_revision"])
        return self.get_batch(owner, batch_id)

    def asset_path(self, owner, item_id, kind):
        if kind not in {"source", "editor", "standard", "main", "detail"}:
            raise LookupError("图片不存在")
        with self.db.cursor() as cursor:
            row = self._row(cursor, owner, item_id)
            if row["expires_at"] <= datetime.now() or row["status"] in {"removed", "expired"}:
                raise LookupError("预览已过期")
            relative = json.loads(row["data_json"]).get(kind + "_path")
        if not relative:
            raise LookupError("图片尚未生成")
        path = safe_file(self.root, relative)
        if not path.is_file():
            raise LookupError("预览文件已清理")
        return path
