"""Task dimensions are physical metadata, never source-coordinate edits."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from src.services.business import bag_import_rules as rules
from src.skills.bag_upload import workflow


class BagImportDimensionsTest(unittest.TestCase):
    def test_wide_workflow_uses_independent_template_size_price_and_category(self):
        meta = workflow.BAG_TYPES["宽版"]
        self.assertEqual(meta["render_template"], "wide")
        self.assertEqual((meta["target_width"], meta["target_height"]), (650, 1300))
        self.assertEqual(meta["price"], 18)
        self.assertEqual(workflow.BagUploadWorkflow()._default_category("宽版")["category_name"], "宽版泡袋")

    def item(self, **extra):
        return dict(title="奇兰", bag_type="岩茶", price=18, is_listed=True,
                    rotation=0, crop=None, quad_points=None, **extra)

    def test_custom_dimensions_are_validated_stale_and_keep_geometry(self):
        quad = [{"x": .1, "y": .1}, {"x": .9, "y": .1}, {"x": .9, "y": .9}, {"x": .1, "y": .9}]
        item = self.item(auto_geometry={"original": True})
        item["quad_points"] = quad
        result, changed = rules.edit_item(item, {"dimensions_mm": {"width": 65.5, "height": 160}})
        self.assertTrue(changed)
        self.assertEqual(result["dimensions_mm"], {"width": 65.5, "height": 160})
        self.assertEqual(result["quad_points"], quad)
        self.assertEqual(result["auto_geometry"], item["auto_geometry"])
        self.assertNotIn("dimensions_mm", item)

    def test_template_switch_follows_default_but_preserves_explicit_custom_size(self):
        custom = {"width": 70, "height": 130}
        result, changed = rules.edit_item(self.item(dimensions_mm=custom), {"bag_type": "红茶"})
        self.assertTrue(changed)
        self.assertEqual(result["dimensions_mm"], custom)
        reset, changed = rules.edit_item(result, {"dimensions_mm": None})
        self.assertTrue(changed)
        self.assertIsNone(reset["dimensions_mm"])

    def test_equal_dimensions_and_reset_of_explicit_default_do_not_stale_previews(self):
        size = {"width": 55, "height": 150}
        _, changed = rules.edit_item(self.item(), {"dimensions_mm": size})
        self.assertFalse(changed)
        _, changed = rules.edit_item(self.item(dimensions_mm=size), {"dimensions_mm": None})
        self.assertFalse(changed)

    def test_invalid_dimensions_are_rejected_without_mutating_task(self):
        for size in ({}, {"width": 65}, {"width": True, "height": 150},
                     {"width": 0, "height": 150}, {"width": -1, "height": 150},
                     {"width": 65, "height": float("nan")},
                     {"width": "65", "height": 150}, {"width": 65.555, "height": 150},
                     {"width": 301, "height": 150}, {"width": 65, "height": 501}):
            item = self.item()
            with self.subTest(size=size), self.assertRaises(ValueError):
                rules.edit_item(item, {"dimensions_mm": size})
            self.assertNotIn("dimensions_mm", item)

    def test_workflow_passes_custom_size_only_to_labels_not_detection_or_layout(self):
        processor = workflow.BagUploadWorkflow()
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            source = folder / "source.png"
            Image.new("RGB", (100, 300), "red").save(source)
            commands = []
            def command(cmd, **kwargs):
                commands.append(cmd)
                if "--target-width" in cmd:
                    target = Path(cmd[3]); target.parent.mkdir(parents=True, exist_ok=True)
                    Image.new("RGB", (20, 30), "red").save(target)
            with patch.object(workflow, "BAG_GENERATED_DIR", folder / "generated"), \
                    patch.object(processor, "_run_command", side_effect=command), \
                    patch.object(processor, "_find_generated_images", return_value=(source, source)):
                for custom in (None, {"width": 65.5, "height": 160}):
                    commands.clear()
                    assets = processor._generate_preview_assets(str(source), "SJ990099", "Test",
                        publish_preview=False, dimensions_mm=custom)
                    try:
                        prepare, render = commands
                        self.assertEqual(prepare[prepare.index("--target-width") + 1], "550")
                        self.assertEqual(prepare[prepare.index("--target-height") + 1], "1500")
                        self.assertNotIn("--width-mm", render)
                        self.assertEqual("--label-width-mm" in render, custom is not None)
                        if custom:
                            self.assertEqual(render[render.index("--label-width-mm") + 1], "65.5")
                            self.assertEqual(float(render[render.index("--label-height-mm") + 1]), 160)
                    finally:
                        processor._cleanup_generated_assets(assets)


if __name__ == "__main__":
    unittest.main()
