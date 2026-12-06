"""Wide template upgrades must not publish previews made with the old layout."""
import json
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from src.services.business.bag_import import BagImportService
from src.services.business.bag_import_rules import edit_item
from src.services.business.bag_import_rules import WIDE_TEMPLATE_VERSION


class WideBagCompatibilityTest(unittest.TestCase):
    def setUp(self):
        self.service = object.__new__(BagImportService)

    def row(self, status="ready", **data):
        return dict(id="task", batch_id="batch", item_index=1, code="SJ9999", revision=2,
                    generated_revision=2, status=status, error="", expires_at=datetime.now() + timedelta(hours=1),
                    data_json=json.dumps(dict(bag_type="宽版", title="奇兰", price=18,
                                              main_path="batch/task/main.png", **data)))

    def test_old_ready_wide_is_stale_and_uses_new_default_without_rewriting_assets(self):
        row = self.row()
        before = row["data_json"]
        item = self.service._snapshot(row)
        self.assertTrue(item["preview_stale"])
        self.assertIn("宽版模板已更新", item["error"])
        self.assertEqual(item["dimensions_mm"], {"width": 65, "height": 130})
        self.assertIn("/files/main?", item["main_url"])
        self.assertEqual(row["data_json"], before)

    def test_old_committed_wide_keeps_its_actual_legacy_size_and_readonly_preview(self):
        item = self.service._snapshot(self.row(status="committed"))
        self.assertFalse(item["preview_stale"])
        self.assertEqual(item["dimensions_mm"], {"width": 55, "height": 150})
        self.assertEqual(item["error"], "")

    def test_old_custom_dimensions_are_preserved_but_need_new_layout_generation(self):
        size = {"width": 70, "height": 140}
        item = self.service._snapshot(self.row(dimensions_mm=size))
        self.assertEqual(item["dimensions_mm"], size)
        self.assertTrue(item["dimensions_custom"])
        self.assertTrue(item["preview_stale"])

    def test_current_wide_generation_is_not_stale(self):
        item = self.service._snapshot(self.row(render_template_version=WIDE_TEMPLATE_VERSION))
        self.assertFalse(item["preview_stale"])
        self.assertEqual(item["dimensions_mm"], {"width": 65, "height": 130})

    def test_previous_full_bag_layout_needs_regeneration_but_committed_size_is_preserved(self):
        for version in ("wide-65x130-v1", "wide-65x130-v2-closeups", "wide-65x130-v3-main"):
            for status in ("ready", "committed"):
                item = self.service._snapshot(self.row(status=status, render_template_version=version))
                self.assertEqual(item["preview_stale"], status == "ready")
                self.assertEqual(item["dimensions_mm"], {"width": 65, "height": 130})

    def test_worker_rejects_old_pending_commit_before_any_oss_or_product_write(self):
        for version in (None, "wide-65x130-v1", "wide-65x130-v2-closeups", "wide-65x130-v3-main"):
            row = self.row(commit_revision=2, render_template_version=version)
            with self.subTest(version=version), patch.object(self.service, "upload_asset") as upload:
                with self.assertRaisesRegex(ValueError, "宽版模板已更新"):
                    self.service._commit(row)
                upload.assert_not_called()

    def test_client_cannot_forge_a_current_render_template_version(self):
        with self.assertRaisesRegex(ValueError, "不可编辑"):
            edit_item(json.loads(self.row()["data_json"]), {"render_template_version": "wide-65x130-v1"})


if __name__ == "__main__":
    unittest.main()
