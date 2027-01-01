import tempfile
import unittest
from pathlib import Path

from PIL import Image


class BagImportRulesTest(unittest.TestCase):
    def test_physical_suffix(self):
        from src.skills.bag_upload.workflow import bag_suffix, BagUploadWorkflow
        workflow = BagUploadWorkflow()
        self.assertEqual(bag_suffix("岩茶"), "15cm泡袋")
        for height, cm in [(150, "15"), (160, "16"), (170, "17"), (155, "15.5"), (153.67, "15.367")]:
            suffix = bag_suffix("岩茶", {"width": 55, "height": height})
            title = workflow._format_core_title("SJ1234", "奇兰-15CM泡袋", suffix)
            self.assertEqual(title, f"【SJ1234】奇兰-{cm}cm泡袋")
            self.assertEqual(workflow._bag_type_from_title(title), suffix)
        self.assertEqual(bag_suffix("红茶"), "短泡袋")
        self.assertEqual(bag_suffix("宽版"), "宽版泡袋")

    def rules(self):
        from src.services.business import bag_import_rules
        return bag_import_rules

    def test_defaults_and_metadata_edits_do_not_stale_preview(self):
        rules = self.rules()
        item = {"title": "奇兰", "bag_type": "岩茶", "price": 18,
                "is_listed": True, "category_id": 9, "rotation": 0, "crop": None}
        result, changed = rules.edit_item(item, {"price": "19.80", "is_listed": False})
        self.assertFalse(changed)
        self.assertEqual(result["price"], 19.8)
        self.assertFalse(result["is_listed"])
        self.assertEqual(item["price"], 18)

    def test_render_edits_make_preview_stale_and_strip_variety_marker(self):
        result, changed = self.rules().edit_item(
            {"title": "旧名称", "bag_type": "岩茶"}, {"title": " 奇兰品种 ", "rotation": 90})
        self.assertTrue(changed)
        self.assertEqual(result["title"], "奇兰")
        self.assertEqual(result["rotation"], 90)

    def test_bad_crop_rotation_price_and_client_generated_fields_rejected(self):
        bad = [{"rotation": 1}, {"rotation": True}, {"price": "NaN"}, {"price": "1.234"},
               {"is_listed": "false"}, {"code": "SJ6666"}, {"source_path": "/etc/passwd"},
               {"crop": {"x": .8, "y": 0, "width": .4, "height": 1}},
               {"crop": {"x": 0, "y": 0, "width": 0, "height": 1}},
               {"crop": {"x": float("nan"), "y": 0, "width": .5, "height": 1}}]
        for patch in bad:
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                self.rules().edit_item({"bag_type": "岩茶", "price": 18, "is_listed": True}, patch)

    def test_rotation_crop_are_applied_to_original_without_repeated_loss(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "original.png"
            Image.new("RGBA", (20, 40), (40, 70, 100, 80)).save(source)
            before = source.read_bytes()
            output = Path(folder) / "result.png"
            rules = self.rules()
            rules.transform_source(source, output, rotation=90,
                                   crop={"x": 0, "y": 0, "width": .5, "height": 1},
                                   target=(55, 150))
            with Image.open(output) as image:
                self.assertEqual(image.size, (55, 150))
                self.assertEqual(image.mode, "RGBA")
            self.assertEqual(source.read_bytes(), before)

    def test_paths_cannot_escape_task_storage(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            self.assertEqual(self.rules().safe_file(root, "batch/item/source.png"), root / "batch/item/source.png")
            for path in ("../secret.png", str(root.parent / "secret.png")):
                with self.subTest(path=path), self.assertRaises(ValueError):
                    self.rules().safe_file(root, path)

    def test_existing_code_requires_complete_unambiguous_token(self):
        self.assertEqual(self.rules().existing_code("【SJ123456】奇兰.png"), "SJ123456")
        self.assertEqual(self.rules().existing_code("奇兰SJ1234-长泡袋.png"), "SJ1234")
        for filename in ("SJ1234567.png", "XSJ123456.png", "SJ1234A.png", "SJ1234-SJ5678.png"):
            with self.subTest(filename=filename), self.assertRaises(ValueError):
                self.rules().existing_code(filename)


if __name__ == "__main__":
    unittest.main()
