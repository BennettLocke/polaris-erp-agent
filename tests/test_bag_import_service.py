"""Guarded real-SQL tests: never use caller environment for integration writes."""
import os
import tempfile
import threading
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

import pymysql
from PIL import Image
from pymysql.cursors import DictCursor

from src.engine.native_db import NativeDBClient


def disposable_db():
    db = object.__new__(NativeDBClient)
    db._local = threading.local()
    db.db_config = dict(host="127.0.0.1", port=13319, name="sjagent_model_test", user="root", password="", charset="utf8mb4")
    with db.cursor() as cursor:
        cursor.execute("SELECT DATABASE() AS name")
        assert cursor.fetchone()["name"] == "sjagent_model_test"
    return db


@unittest.skipUnless(os.getenv("SJAGENT_RUN_MODEL_MYSQL_TESTS") == "1", "requires guarded loopback database")
class BagImportServiceTest(unittest.TestCase):
    def setUp(self):
        from scripts.migrations.migrate_bag_import import migrate
        from src.services.business.bag_import import BagImportService
        self.db = disposable_db()
        with self.db.cursor() as cursor:
            migrate(cursor)
            for cid, name in ((9, "公版泡袋"), (19, "品种茶泡袋"), (7, "肉桂泡袋"), (6, "水仙泡袋"), (12, "红茶泡袋"), (21, "宽版泡袋")):
                cursor.execute("INSERT IGNORE INTO product_category (id,name,product_type,created_at,updated_at) VALUES (%s,%s,'bubble_bag',NOW(),NOW())", (cid, name))
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.service = BagImportService(db=self.db, root=Path(self.folder.name))
        authorization = patch.object(self.service, "authorize_task")
        authorization.start()
        self.addCleanup(authorization.stop)
        self.owner = 98000000 + int(uuid.uuid4().hex[:6], 16)
        self.addCleanup(self.cleanup)

    def cleanup(self):
        with self.db.cursor() as cursor:
            cursor.execute("SELECT data_json FROM bag_import_item WHERE owner_id=%s", (self.owner,))
            import json
            for row in cursor.fetchall():
                data = json.loads(row["data_json"])
                if data.get("spu_id"):
                    cursor.execute("DELETE FROM product_media WHERE spu_id=%s", (data["spu_id"],))
                    cursor.execute("DELETE FROM product_sku WHERE spu_id=%s", (data["spu_id"],))
                    cursor.execute("DELETE FROM product_spu WHERE id=%s", (data["spu_id"],))
            cursor.execute("DELETE FROM bag_import_item WHERE owner_id=%s", (self.owner,))
            cursor.execute("DELETE FROM bag_import_batch WHERE owner_id=%s", (self.owner,))

    def create(self, count=2, request_id=None):
        files = []
        for index in range(count):
            path = Path(self.folder.name) / f"incoming-{uuid.uuid4().hex}.png"
            Image.new("RGBA", (100, 300), (200, 120, 20, 255)).save(path)
            files.append({"filename": f"奇兰品种{index}.png", "path": path})
        return self.service.create_batch(self.owner, request_id or uuid.uuid4().hex,
            {"bag_type": "岩茶", "price": "18", "is_listed": True}, files)

    def render(self, **kwargs):
        root = Path(self.folder.name) / uuid.uuid4().hex
        root.mkdir()
        result = {"generated_dir": str(root)}
        if kwargs.get("capture_geometry"):
            with Image.open(kwargs["image_path"]) as source:
                width, height = source.size
            result["auto_geometry"] = {"version": 1, "method": "linefit", "image_width": width, "image_height": height,
                "quad_points": [{"x": .1, "y": .1}, {"x": .9, "y": .12}, {"x": .88, "y": .9}, {"x": .12, "y": .88}]}
        for kind in ("standard", "main", "detail"):
            path = root / f"{kind}.png"
            Image.new("RGB", (100, 300), "red").save(path)
            result[kind + "_path"] = str(path)
        return result

    def test_create_drafts_does_not_write_products_and_replay_is_idempotent(self):
        before = self.db.query("SELECT COUNT(*) AS n FROM product_spu")[0]["n"]
        request_id = uuid.uuid4().hex
        batch = self.create(request_id=request_id)
        again = self.create(request_id=request_id)
        self.assertEqual(batch["id"], again["id"])
        self.assertEqual(len(batch["items"]), 2)
        self.assertNotEqual(batch["items"][0]["code"], batch["items"][1]["code"])
        self.assertEqual(self.db.query("SELECT COUNT(*) AS n FROM product_spu")[0]["n"], before)
        self.assertEqual(batch["items"][0]["category_id"], 19)
        self.assertNotIn("品种", batch["items"][0]["title"])

    def test_ownership_revision_and_non_render_metadata(self):
        batch = self.create(1)
        item = batch["items"][0]
        with self.assertRaises(LookupError):
            self.service.get_batch(self.owner + 1, batch["id"])
        with self.assertRaises(ValueError):
            self.service.update_item(self.owner, item["id"], 999, {"title": "bad"})
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.assertTrue(self.service.process_one())
        ready = self.service.get_batch(self.owner, batch["id"])["items"][0]
        updated = self.service.update_item(self.owner, ready["id"], ready["revision"], {"price": "20"})
        self.assertFalse(updated["preview_stale"])
        stale = self.service.update_item(self.owner, updated["id"], updated["revision"], {"title": "新标题"})
        self.assertTrue(stale["preview_stale"])
        with self.assertRaises(ValueError):
            self.service.request_commit(self.owner, batch["id"], [{"id": stale["id"], "revision": stale["revision"]}], False)

    def test_dimensions_defaults_custom_persistence_stale_preview_and_render_contract(self):
        item = self.ready_batch()["items"][0]
        self.assertEqual(item.get("dimensions_mm"), {"width": 55, "height": 150})
        self.assertFalse(item.get("dimensions_custom"))
        automatic = item["auto_quad_points"]
        size = {"width": 65.5, "height": 160}
        updated = self.service.update_item(self.owner, item["id"], item["revision"], {"dimensions_mm": size})
        self.assertTrue(updated["preview_stale"])
        self.assertEqual(updated["status"], "queued")
        self.assertTrue(updated["dimensions_updating"])
        self.assertEqual(updated["auto_quad_points"], automatic)
        self.assertTrue(updated["dimensions_custom"])
        self.assertEqual(self.service.get_item(self.owner, item["id"])["dimensions_mm"], size)
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render) as renderer:
            self.service.process_one()
            self.assertEqual(renderer.call_args.kwargs["dimensions_mm"], size)
        ready = self.service.get_item(self.owner, item["id"])
        self.assertFalse(ready["preview_stale"])
        reset = self.service.update_item(self.owner, item["id"], ready["revision"], {"dimensions_mm": None, "bag_type": "红茶"})
        self.assertEqual(reset["dimensions_mm"], {"width": 52, "height": 110})
        self.assertFalse(reset["dimensions_custom"])

    def test_dimension_save_reuses_standard_without_preparation_or_geometry_changes(self):
        item = self.ready_batch()["items"][0]
        old = self.service.asset_path(self.owner, item["id"], "standard").read_bytes()
        updated = self.service.update_item(self.owner, item["id"], item["revision"],
                                           {"dimensions_mm": {"width": 55, "height": 149.99}})
        self.assertEqual(updated["status"], "queued")
        with patch.object(self.service, "_prepare_editor", side_effect=AssertionError("must reuse standard")), \
                patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render) as render:
            self.service.process_one()
        self.assertTrue(render.call_args.kwargs["already_prepared"])
        self.assertFalse(render.call_args.kwargs["capture_geometry"])
        ready = self.service.get_item(self.owner, item["id"])
        self.assertEqual(ready["status"], "ready", ready)
        self.assertFalse(ready["dimensions_updating"])
        self.assertFalse(ready["preview_stale"])
        self.assertEqual(ready["auto_quad_points"], item["auto_quad_points"])
        self.assertEqual(self.service.asset_path(self.owner, item["id"], "standard").read_bytes(), old)

    def test_metadata_during_dimension_refresh_keeps_queue_and_does_not_allow_commit(self):
        item = self.ready_batch()["items"][0]
        updated = self.service.update_item(self.owner, item["id"], item["revision"],
                                           {"dimensions_mm": {"width": 55, "height": 145}})
        latest = self.service.update_item(self.owner, item["id"], updated["revision"], {"price": 20})
        self.assertEqual(latest["status"], "queued")
        with self.assertRaises(ValueError):
            self.service.request_commit(self.owner, item["batch_id"], [{"id": item["id"], "revision": latest["revision"]}])

    def test_old_dimension_render_cannot_replace_latest_size_or_images(self):
        item = self.ready_batch()["items"][0]
        updated = self.service.update_item(self.owner, item["id"], item["revision"],
                                           {"dimensions_mm": {"width": 55, "height": 145}})
        def delayed(**kwargs):
            self.service.update_item(self.owner, item["id"], updated["revision"],
                                     {"dimensions_mm": {"width": 55, "height": 140}})
            return self.render(**kwargs)
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=delayed):
            self.service.process_one()
        latest = self.service.get_item(self.owner, item["id"])
        self.assertEqual(latest["dimensions_mm"], {"width": 55, "height": 140})
        self.assertEqual(latest["main_url"], item["main_url"])
        self.assertEqual(latest["status"], "queued")
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
        ready = self.service.get_item(self.owner, item["id"])
        self.assertEqual(ready["dimensions_mm"], {"width": 55, "height": 140})
        self.assertFalse(ready["preview_stale"])

    def test_same_dimension_values_only_save_metadata_without_queuing(self):
        item = self.ready_batch()["items"][0]
        updated = self.service.update_item(self.owner, item["id"], item["revision"],
                                           {"dimensions_mm": {"width": 55, "height": 150}})
        self.assertEqual(updated["status"], "ready")
        self.assertFalse(updated["preview_stale"])
        self.assertFalse(updated["dimensions_updating"])

    def test_unmatched_sj_cannot_bypass_rejection_by_changing_dimensions(self):
        source = Path(self.folder.name) / "unknown.png"
        Image.new("RGB", (100, 300), "red").save(source)
        batch = self.service.create_batch(self.owner, uuid.uuid4().hex,
            {"bag_type": "岩茶", "price": "18", "is_listed": True},
            [{"path": source, "filename": "SJ999999998-不存在.png"}])
        item = batch["items"][0]
        self.assertEqual(item["status"], "failed")
        with self.assertRaisesRegex(ValueError, "SJ编号"):
            self.service.update_item(self.owner, item["id"], item["revision"],
                                     {"dimensions_mm": {"width": 55, "height": 145}})
        self.assertEqual(self.service.get_item(self.owner, item["id"])["status"], "failed")

    def test_outdated_wide_standard_is_not_reused_for_size_refresh(self):
        import json
        item = self.ready_batch()["items"][0]
        data = json.loads(self.db.query("SELECT data_json FROM bag_import_item WHERE id=%s", (item["id"],))[0]["data_json"])
        data.update(bag_type="宽版", render_template_version="wide-65x130-v1")
        data.pop("prepared_fingerprint", None)
        with self.db.cursor() as cursor:
            cursor.execute("UPDATE bag_import_item SET data_json=%s WHERE id=%s", (json.dumps(data), item["id"]))
        updated = self.service.update_item(self.owner, item["id"], item["revision"],
                                           {"dimensions_mm": {"width": 65, "height": 125}})
        self.assertFalse(updated["dimensions_updating"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render) as render:
            self.service.process_one()
        self.assertTrue(render.call_args.kwargs["capture_geometry"])
        self.assertFalse(render.call_args.kwargs["already_prepared"])

    def test_metadata_edit_does_not_downgrade_explicit_full_regeneration(self):
        import json
        item = self.ready_batch()["items"][0]
        data = json.loads(self.db.query("SELECT data_json FROM bag_import_item WHERE id=%s", (item["id"],))[0]["data_json"])
        data.pop("auto_geometry", None)
        with self.db.cursor() as cursor:
            cursor.execute("UPDATE bag_import_item SET data_json=%s WHERE id=%s", (json.dumps(data), item["id"]))
        self.service.queue_generation(self.owner, item["id"], item["revision"])
        saved = self.service.update_item(self.owner, item["id"], item["revision"], {"price": 19})
        self.assertEqual(saved["status"], "queued")
        self.assertFalse(saved["dimensions_updating"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render) as render:
            self.service.process_one()
        self.assertTrue(render.call_args.kwargs["capture_geometry"])
        self.assertEqual(self.service.get_item(self.owner, item["id"])["auto_quad_points"], item["auto_quad_points"])

    def test_replaced_source_is_never_reused_by_dimension_refresh(self):
        item = self.ready_batch()["items"][0]
        source = Path(self.folder.name) / "replacement.png"
        Image.new("RGB", (300, 500), "blue").save(source)
        replaced = self.service.replace_source(self.owner, item["id"], item["revision"], source)
        updated = self.service.update_item(self.owner, item["id"], replaced["revision"],
                                           {"dimensions_mm": {"width": 55, "height": 145}})
        self.assertEqual(updated["status"], "queued")
        self.assertFalse(updated["dimensions_updating"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render) as render:
            self.service.process_one()
        self.assertFalse(render.call_args.kwargs["already_prepared"])
        self.assertTrue(render.call_args.kwargs["capture_geometry"])

    def test_geometry_and_size_save_queues_full_processing_not_stale_standard(self):
        item = self.ready_batch()["items"][0]
        quad = [{"x": .1, "y": .1}, {"x": .9, "y": .1}, {"x": .9, "y": .9}, {"x": .1, "y": .9}]
        updated = self.service.update_item(self.owner, item["id"], item["revision"],
            {"quad_points": quad, "dimensions_mm": {"width": 55, "height": 145}})
        self.assertEqual(updated["status"], "queued")
        self.assertFalse(updated["dimensions_updating"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render) as render, \
                patch.object(self.service, "_prepare_editor", wraps=self.service._prepare_editor) as prepare:
            self.service.process_one()
        prepare.assert_called_once()
        with Image.open(render.call_args.kwargs["image_path"]) as image:
            self.assertEqual(image.size, (550, 1500))

    def test_failed_dimension_refresh_preserves_old_files_and_retries_without_redetection(self):
        item = self.ready_batch()["items"][0]
        updated = self.service.update_item(self.owner, item["id"], item["revision"],
                                           {"dimensions_mm": {"width": 55, "height": 145}})
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=ValueError("尺寸标注更新测试失败")):
            self.service.process_one()
        failed = self.service.get_item(self.owner, item["id"])
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["main_url"], item["main_url"])
        self.assertTrue(failed["preview_stale"])
        self.service.queue_generation(self.owner, item["id"], updated["revision"])
        with patch.object(self.service, "_prepare_editor", side_effect=AssertionError("must reuse standard")), \
                patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
        self.assertEqual(self.service.get_item(self.owner, item["id"])["status"], "ready")

    def test_legacy_current_standard_can_be_reused_but_stale_geometry_cannot(self):
        import json
        item = self.ready_batch()["items"][0]
        data = json.loads(self.db.query("SELECT data_json FROM bag_import_item WHERE id=%s", (item["id"],))[0]["data_json"])
        data.pop("prepared_fingerprint", None)
        data.pop("prepared_layout_dimensions_mm", None)
        with self.db.cursor() as cursor:
            cursor.execute("UPDATE bag_import_item SET data_json=%s WHERE id=%s", (json.dumps(data), item["id"]))
        updated = self.service.update_item(self.owner, item["id"], item["revision"],
                                           {"dimensions_mm": {"width": 55, "height": 145}})
        with patch.object(self.service, "_prepare_editor", side_effect=AssertionError("must reuse legacy standard")), \
                patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
        ready = self.service.get_item(self.owner, item["id"])
        self.assertEqual(ready["status"], "ready", ready)
        rotated = self.service.update_item(self.owner, item["id"], ready["revision"], {"rotation": 90})
        queued = self.service.update_item(self.owner, item["id"], rotated["revision"],
                                          {"dimensions_mm": {"width": 55, "height": 140}})
        self.assertEqual(queued["status"], "queued")
        self.assertFalse(queued["dimensions_updating"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render), \
                patch.object(self.service, "_prepare_editor", wraps=self.service._prepare_editor) as prepare:
            self.service.process_one()
        prepare.assert_called_once()

    def test_wide_template_upgrade_blocks_old_previews_until_explicit_generation(self):
        import json
        from src.services.business.bag_import_rules import WIDE_TEMPLATE_VERSION
        item = self.ready_batch()["items"][0]
        item = self.service.update_item(self.owner, item["id"], item["revision"], {"bag_type": "宽版"})
        self.assertEqual(item["dimensions_mm"], {"width": 65, "height": 130})
        self.assertEqual(float(item["price"]), 18)
        self.assertEqual(item["category_id"], 21)
        self.service.queue_generation(self.owner, item["id"], item["revision"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
        row = self.db.query("SELECT data_json FROM bag_import_item WHERE id=%s", (item["id"],))[0]
        data = json.loads(row["data_json"])
        self.assertEqual(data.pop("render_template_version"), WIDE_TEMPLATE_VERSION)
        with self.db.cursor() as cursor:
            cursor.execute("UPDATE bag_import_item SET data_json=%s WHERE id=%s", (json.dumps(data), item["id"]))
        old = self.service.get_item(self.owner, item["id"])
        self.assertTrue(old["preview_stale"])
        self.assertIn("宽版模板已更新", old["error"])
        for changes in ({}, {"price": "19"}):
            if changes:
                old = self.service.update_item(self.owner, old["id"], old["revision"], changes)
            with self.assertRaisesRegex(ValueError, "宽版模板已更新"):
                self.service.request_commit(self.owner, old["batch_id"], [{"id": old["id"], "revision": old["revision"]}])
        self.service.queue_generation(self.owner, old["id"], old["revision"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
        current = self.service.get_item(self.owner, old["id"])
        self.assertFalse(current["preview_stale"])
        self.assertEqual(current["error"], "")

    def test_old_wide_pending_commit_stops_without_upload_and_can_regenerate(self):
        import json
        item = self.ready_batch()["items"][0]
        row = self.db.query("SELECT data_json FROM bag_import_item WHERE id=%s", (item["id"],))[0]
        data = json.loads(row["data_json"])
        data.update(bag_type="宽版", commit_revision=item["revision"])
        data.pop("render_template_version", None)
        with self.db.cursor() as cursor:
            cursor.execute("UPDATE bag_import_item SET status='committing',data_json=%s WHERE id=%s",
                           (json.dumps(data), item["id"]))
        with patch.object(self.service, "upload_asset") as upload, \
                patch.object(self.service, "cleanup_objects", return_value=True):
            self.service.process_one()
            upload.assert_not_called()
        stopped = self.service.get_item(self.owner, item["id"])
        self.assertEqual(stopped["status"], "failed")
        self.assertIn("宽版模板已更新", stopped["error"])
        self.service.queue_generation(self.owner, stopped["id"], stopped["revision"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
        ready = self.service.get_item(self.owner, stopped["id"])
        self.assertFalse(ready["preview_stale"])
        batch = self.service.request_commit(self.owner, ready["batch_id"], [{"id": ready["id"], "revision": ready["revision"]}])
        self.assertEqual(batch["items"][0]["status"], "committing")

    def test_quad_is_durable_manual_render_and_replacement_clears_coordinates(self):
        item = self.ready_batch()["items"][0]
        self.assertEqual(item["title"], "奇兰")
        self.assertIn("/files/editor?", item["editor_url"])
        automatic = item.get("auto_quad_points")
        self.assertIsNotNone(automatic)
        quad = [{"x": .1, "y": .1}, {"x": .9, "y": .2}, {"x": .8, "y": .9}, {"x": .2, "y": .8}]
        updated = self.service.update_item(self.owner, item["id"], item["revision"], {"quad_points": quad})
        self.assertEqual(self.service.get_item(self.owner, item["id"])["quad_points"], quad)
        self.assertEqual(updated["auto_quad_points"], automatic)
        self.assertTrue(updated["preview_stale"])
        with self.assertRaises(ValueError):
            self.service.request_commit(self.owner, item["batch_id"], [{"id": item["id"], "revision": updated["revision"]}], False)
        self.service.queue_generation(self.owner, item["id"], updated["revision"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render) as renderer:
            self.service.process_one()
            self.assertTrue(renderer.call_args.kwargs["already_prepared"])
            self.assertFalse(renderer.call_args.kwargs["capture_geometry"])
        ready = self.service.get_item(self.owner, item["id"])
        self.assertFalse(ready["preview_stale"])
        self.assertEqual(ready["auto_quad_points"], automatic)
        rotated = self.service.update_item(self.owner, item["id"], ready["revision"], {"rotation": 90})
        self.assertIsNone(rotated["quad_points"])
        self.assertIsNone(rotated["auto_quad_points"])
        path = Path(self.folder.name) / "replacement.png"
        Image.new("RGB", (200, 300), "blue").save(path)
        replaced = self.service.replace_source(self.owner, item["id"], rotated["revision"], path)
        self.assertIsNone(replaced["crop"])
        self.assertIsNone(replaced["quad_points"])
        self.assertEqual(replaced["rotation"], 0)
        self.assertIsNone(replaced["auto_quad_points"])
        self.assertNotEqual(replaced["editor_url"], item["editor_url"])
        with Image.open(self.service.asset_path(self.owner, item["id"], "editor")) as proxy:
            self.assertEqual(proxy.size, (200, 300))

    def test_selected_commit_is_atomic_and_repeated_requests_do_not_duplicate(self):
        batch = self.create(2)
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
            self.service.process_one()
        item = self.service.get_batch(self.owner, batch["id"])["items"][0]
        selected = [{"id": item["id"], "revision": item["revision"]}]
        self.service.request_commit(self.owner, batch["id"], selected, False)
        with patch.object(self.service, "upload_asset", side_effect=lambda path, key: {"url": "https://example.invalid/" + key, "path": key}):
            self.assertTrue(self.service.process_one())
        done = self.service.get_batch(self.owner, batch["id"])
        self.assertEqual(done["items"][0]["status"], "committed")
        self.assertEqual(done["items"][1]["status"], "ready")
        self.service.request_commit(self.owner, batch["id"], selected, False)
        self.assertEqual(self.service.get_batch(self.owner, batch["id"])["items"][0]["product_id"], done["items"][0]["product_id"])

    def test_expired_item_cannot_be_committed_and_poll_does_not_renew_ttl(self):
        batch = self.create(1)
        item = batch["items"][0]
        with self.db.cursor() as cursor:
            cursor.execute("UPDATE bag_import_item SET expires_at=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE id=%s", (item["id"],))
        self.assertEqual(self.service.get_batch(self.owner, batch["id"])["items"][0]["status"], "expired")
        with self.assertRaises(ValueError):
            self.service.request_commit(self.owner, batch["id"], [{"id": item["id"], "revision": 1}], False)
        self.service.cleanup_expired()
        self.assertIsNone(self.db.query("SELECT reserved_code FROM bag_import_item WHERE id=%s", (item["id"],))[0]["reserved_code"])

    def ready_batch(self, count=1):
        batch = self.create(count)
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            for _ in range(count):
                self.service.process_one()
        return self.service.get_batch(self.owner, batch["id"])

    def commit_first(self, batch):
        item = batch["items"][0]
        self.service.request_commit(self.owner, batch["id"], [{"id": item["id"], "revision": item["revision"]}], False)
        with patch.object(self.service, "upload_asset", side_effect=lambda path, key: {"url": "https://example.invalid/" + key, "path": key}):
            self.service.process_one()
        return self.service.get_batch(self.owner, batch["id"])["items"][0]

    def test_second_invalid_source_rolls_back_whole_draft_batch(self):
        path = Path(self.folder.name) / "valid.png"
        Image.new("RGB", (20, 50), "red").save(path)
        with self.assertRaises(FileNotFoundError):
            self.service.create_batch(self.owner, uuid.uuid4().hex,
                {"bag_type": "岩茶", "price": 18, "is_listed": True},
                [{"path": path, "filename": "第一张.png"}, {"path": path.parent / "missing.png", "filename": "第二张.png"}])
        self.assertEqual(self.service.list_batches(self.owner), {"batches": []})

    def test_snapshot_failure_after_commit_preserves_sources_for_retry(self):
        with patch.object(self.service, "get_batch", side_effect=RuntimeError("temporary read failure")):
            with self.assertRaises(RuntimeError):
                self.create(1)
        recovered = self.service.list_batches(self.owner)["batches"][0]
        item = recovered["items"][0]
        self.assertTrue(self.service.asset_path(self.owner, item["id"], "source").is_file())

    def test_code_is_validated_before_display_name_truncation(self):
        path = Path(self.folder.name) / "input.png"
        Image.new("RGB", (20, 50), "red").save(path)
        batch = self.service.create_batch(self.owner, uuid.uuid4().hex,
            {"bag_type": "岩茶", "price": 18, "is_listed": True},
            [{"path": path, "filename": "x" * 121 + "-SJ1234567.png"}])
        item = batch["items"][0]
        self.assertEqual(item["status"], "failed")
        self.assertIsNone(item["target_product"])
        self.assertNotEqual(item["code"], "SJ123456")
        self.service.process_one()
        with self.assertRaisesRegex(ValueError, "SJ编号"):
            self.service.queue_generation(self.owner, item["id"], item["revision"])

    def test_valid_image_with_failed_sj_match_still_gets_private_editor_proxy(self):
        path = Path(self.folder.name) / "input.png"
        Image.new("RGB", (30, 90), "red").save(path)
        batch = self.service.create_batch(self.owner, uuid.uuid4().hex,
            {"bag_type": "岩茶", "price": 18, "is_listed": True},
            [{"path": path, "filename": "SJ1234567-大红袍1.png"}])
        item = batch["items"][0]
        self.assertEqual(item["status"], "failed")
        self.assertIsNone(item["editor_url"])
        with patch.object(self.service.workflow, "_generate_preview_assets") as generate:
            self.assertTrue(self.service.process_one())
            generate.assert_not_called()
        result = self.service.get_item(self.owner, item["id"])
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["error"], item["error"])
        self.assertTrue(self.service.asset_path(self.owner, item["id"], "editor").is_file())
        self.assertIn("/files/editor?", result["editor_url"])
        self.assertFalse(self.service.process_one(), "proxy-only work must not loop or publish")

    def test_failed_proxy_can_be_explicitly_retried_without_business_generation(self):
        path = Path(self.folder.name) / "input.png"
        Image.new("RGB", (30, 90), "red").save(path)
        batch = self.service.create_batch(self.owner, uuid.uuid4().hex,
            {"bag_type": "岩茶", "price": 18, "is_listed": True},
            [{"path": path, "filename": "SJ1234567-大红袍1.png"}])
        item = batch["items"][0]
        with patch("src.services.business.bag_import.create_editor_preview", side_effect=OSError("temporary disk issue")):
            self.service.process_one()
        failed = self.service.get_item(self.owner, item["id"])
        self.assertEqual(failed["error"], item["error"])
        self.assertTrue(failed["editor_error"])
        self.assertFalse(failed["editor_pending"])
        retried = self.service.queue_generation(self.owner, item["id"], item["revision"])
        self.assertTrue(retried["editor_pending"])
        with patch.object(self.service.workflow, "_generate_preview_assets") as generate:
            self.service.process_one()
            generate.assert_not_called()
        result = self.service.get_item(self.owner, item["id"])
        self.assertFalse(result["editor_pending"])
        self.assertFalse(result["editor_error"])
        self.assertIn("/files/editor?", result["editor_url"])
        self.assertEqual(result["status"], "failed")

    def test_generation_changes_asset_urls_without_changing_draft_revision(self):
        batch = self.ready_batch()
        item = batch["items"][0]
        self.service.queue_generation(self.owner, item["id"], item["revision"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
        regenerated = self.service.get_item(self.owner, item["id"])
        self.assertEqual(regenerated["revision"], item["revision"])
        self.assertNotEqual(regenerated["main_url"], item["main_url"])

    def test_automatic_points_survive_metadata_edits_and_legacy_tasks_get_regeneration_guidance(self):
        batch = self.ready_batch()
        item = batch["items"][0]
        self.assertIsNotNone(item.get("auto_quad_points"))
        self.assertIsNone(item["quad_points"], "automatic points are never silently saved as manual")
        original = item["auto_quad_points"]
        updated = self.service.update_item(self.owner, item["id"], item["revision"], {"price": 19})
        self.assertEqual(updated["auto_quad_points"], original)
        with self.db.cursor() as cursor:
            import json
            cursor.execute("SELECT data_json FROM bag_import_item WHERE id=%s", (item["id"],))
            data = json.loads(cursor.fetchone()["data_json"])
            data.pop("auto_geometry", None)
            cursor.execute("UPDATE bag_import_item SET data_json=%s WHERE id=%s", (json.dumps(data), item["id"]))
        legacy = self.service.get_item(self.owner, item["id"])
        self.assertIsNone(legacy["auto_quad_points"])
        self.assertIn("重新生成", legacy["auto_quad_error"])
        self.assertEqual(legacy["main_url"], item["main_url"])
        self.service.queue_generation(self.owner, item["id"], legacy["revision"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
        self.assertEqual(self.service.get_item(self.owner, item["id"])["auto_quad_points"], original)

    def test_corrupted_cached_proxy_is_rebuilt_before_regeneration(self):
        batch = self.ready_batch()
        item = batch["items"][0]
        proxy = self.service.asset_path(self.owner, item["id"], "editor")
        proxy.write_bytes(b"truncated png")
        self.service.queue_generation(self.owner, item["id"], item["revision"])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
        self.assertEqual(self.service.get_item(self.owner, item["id"])["status"], "ready")
        with Image.open(proxy) as image:
            self.assertEqual(image.size, (100, 300))

    def test_save_failure_rolls_back_product_and_keeps_task_retryable(self):
        batch = self.ready_batch()
        before = self.db.query("SELECT COUNT(*) AS n FROM product_spu")[0]["n"]
        original = self.service._persist

        def fail_after_product(cursor, row, data, **kwargs):
            if kwargs["status"] == "committed":
                raise ValueError("模拟任务结果保存失败")
            return original(cursor, row, data, **kwargs)

        with patch.object(self.service, "_persist", side_effect=fail_after_product), patch.object(self.service, "cleanup_objects", return_value=True):
            result = self.commit_first(batch)
        self.assertEqual(result["status"], "failed")
        self.assertEqual(self.db.query("SELECT COUNT(*) AS n FROM product_spu")[0]["n"], before)
        self.assertFalse(result.get("product_id"))

    def test_old_render_result_cannot_replace_edited_task(self):
        batch = self.create(1)
        item = batch["items"][0]

        def delayed_render(**kwargs):
            self.service.update_item(self.owner, item["id"], 1, {"title": "纠正后的标题"})
            return self.render(**kwargs)

        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=delayed_render):
            self.service.process_one()
        result = self.service.get_item(self.owner, item["id"])
        self.assertEqual(result["title"], "纠正后的标题")
        self.assertTrue(result["preview_stale"])
        self.assertFalse(result["main_url"])
        self.assertIsNone(result["auto_quad_points"])

    def test_interrupted_generation_is_recovered_by_new_worker(self):
        batch = self.create(1)
        item = batch["items"][0]
        with self.db.cursor() as cursor:
            cursor.execute("UPDATE bag_import_item SET status='generating',worker_token='old-process',lease_until=DATE_ADD(NOW(),INTERVAL 15 MINUTE) WHERE id=%s", (item["id"],))
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.assertTrue(self.service.process_one())
        self.assertEqual(self.service.get_item(self.owner, item["id"])["status"], "ready")

    def test_existing_product_requires_confirmation_and_blocks_concurrent_changes(self):
        old = self.commit_first(self.ready_batch())
        path = Path(self.folder.name) / "update.png"
        Image.new("RGB", (100, 300), "red").save(path)
        batch = self.service.create_batch(self.owner, uuid.uuid4().hex,
            {"bag_type": "岩茶", "price": "22", "is_listed": False},
            [{"path": path, "filename": old["code"] + "-奇兰.png"}])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
        item = self.service.get_batch(self.owner, batch["id"])["items"][0]
        selected = [{"id": item["id"], "revision": item["revision"]}]
        with self.assertRaisesRegex(ValueError, "确认更新"):
            self.service.request_commit(self.owner, batch["id"], selected, False)
        with self.db.cursor() as cursor:
            cursor.execute("UPDATE product_sku SET retail_price=99 WHERE id=%s", (old["product_id"],))
        self.service.request_commit(self.owner, batch["id"], selected, True)
        with patch.object(self.service, "upload_asset", side_effect=lambda path, key: {"url": "https://example.invalid/" + key, "path": key}), patch.object(self.service, "cleanup_objects", return_value=True):
            self.service.process_one()
        result = self.service.get_item(self.owner, item["id"])
        self.assertEqual(result["status"], "failed")
        self.assertIn("被修改", result["error"])
        self.assertEqual(float(self.db.query("SELECT retail_price FROM product_sku WHERE id=%s", (old["product_id"],))[0]["retail_price"]), 99)

        refreshed = self.service.create_batch(self.owner, uuid.uuid4().hex,
            {"bag_type": "岩茶", "price": "22", "is_listed": False},
            [{"path": path, "filename": old["code"] + "-奇兰.png"}])
        with patch.object(self.service.workflow, "_generate_preview_assets", side_effect=self.render):
            self.service.process_one()
        refreshed = self.service.get_batch(self.owner, refreshed["id"])
        current = refreshed["items"][0]
        self.service.request_commit(self.owner, refreshed["id"], [{"id": current["id"], "revision": current["revision"]}], True)
        with patch.object(self.service, "upload_asset", side_effect=lambda path, key: {"url": "https://example.invalid/" + key, "path": key}):
            self.service.process_one()
        saved = self.service.get_item(self.owner, current["id"])
        self.assertEqual(saved["status"], "committed", saved)
        self.assertEqual(saved["product_id"], old["product_id"])
        product = self.db.query("SELECT retail_price,is_listed FROM product_sku WHERE id=%s", (old["product_id"],))[0]
        self.assertEqual(float(product["retail_price"]), 22)
        self.assertEqual(product["is_listed"], 0)


if __name__ == "__main__":
    unittest.main()
