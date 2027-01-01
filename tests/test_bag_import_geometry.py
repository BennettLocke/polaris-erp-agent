import hashlib
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

from PIL import Image, ImageDraw


class BagImportGeometryTest(unittest.TestCase):
    def rules(self):
        from src.services.business import bag_import_rules
        return bag_import_rules

    def test_filename_repeat_numbers_only_and_dimensions_kept(self):
        cases = {
            "大红袍1.png": "大红袍", "大红袍_02.png": "大红袍", "大红袍（3）.png": "大红袍",
            "大红袍 (12).png": "大红袍", "奇兰品种2.png": "奇兰", "奇兰2品种.png": "奇兰",
            "2024大红袍.png": "2024大红袍", "大红袍55MM.png": "大红袍55MM",
            "大红袍55x150.png": "大红袍55x150", "大红袍55×150.png": "大红袍55×150",
            "奇兰-长款泡袋.png": "奇兰", "奇兰-15CM泡袋.png": "奇兰",
            "奇兰-长泡袋-15.5cm泡袋.png": "奇兰", "奇兰16cm泡袋.png": "奇兰",
            "001_大红袍_02.png": "大红袍",
            "3两红茶1.png": "3两红茶", "【SJ1234】大红袍_02-长泡袋.png": "大红袍",
        }
        for name, expected in cases.items():
            with self.subTest(name=name):
                self.assertEqual(self.rules().filename_title(name), expected)
        result, changed = self.rules().edit_item({"title": "旧名称", "bag_type": "岩茶", "price": 18, "is_listed": True}, {"title": "大红袍2024"})
        self.assertEqual(result["title"], "大红袍2024")

    def test_quad_validation_and_mutual_exclusion(self):
        quad = [{"x": .1, "y": .1}, {"x": .9, "y": .2}, {"x": .8, "y": .9}, {"x": .2, "y": .8}]
        item = {"title": "泡袋", "bag_type": "岩茶", "price": 18, "is_listed": True,
                "rotation": 0, "crop": {"x": 0, "y": 0, "width": 1, "height": 1}}
        result, changed = self.rules().edit_item(item, {"quad_points": quad})
        self.assertTrue(changed)
        self.assertIsNone(result["crop"])
        rotated, _ = self.rules().edit_item(result, {"rotation": 90})
        self.assertIsNone(rotated["quad_points"])
        cropped, _ = self.rules().edit_item(result, {"crop": item["crop"]})
        self.assertIsNone(cropped["quad_points"])
        for invalid in (quad[:3], [quad[0]] * 4, [quad[0], quad[2], quad[1], quad[3]],
                        [{"x": -1, "y": 0}] + quad[1:], [{"x": True, "y": 0}] + quad[1:]):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.rules().edit_item(item, {"quad_points": invalid})
        with self.assertRaises(ValueError):
            self.rules().edit_item(item, {"quad_points": quad, "crop": item["crop"]})

    def test_ordered_diamond_quad_does_not_collapse_and_preserves_alpha(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "source.png"
            image = Image.new("RGBA", (200, 200), (255, 255, 255, 0))
            ImageDraw.Draw(image).polygon([(100, 0), (199, 100), (100, 199), (0, 100)], fill=(20, 100, 200, 170))
            image.save(source)
            before = hashlib.sha256(source.read_bytes()).digest()
            output = Path(tmp) / "warped.png"
            self.rules().transform_source(source, output, target=(55, 150), quad_points=[
                {"x": .5, "y": 0}, {"x": 1, "y": .5}, {"x": .5, "y": 1}, {"x": 0, "y": .5}])
            with Image.open(output) as result:
                self.assertEqual(result.size, (55, 150))
                self.assertEqual(result.getpixel((27, 75)), (20, 100, 200, 170))
            self.assertEqual(hashlib.sha256(source.read_bytes()).digest(), before)

    def test_working_preview_bounded_and_original_not_changed(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "large.png"
            Image.new("L", (7000, 4000), 145).save(source)
            before = hashlib.sha256(source.read_bytes()).digest()
            self.rules().validate_source(source)
            output = Path(tmp) / "preview.png"
            self.rules().create_editor_preview(source, output)
            with Image.open(output) as image:
                self.assertLessEqual(max(image.size), 6000)
                self.assertLessEqual(image.width * image.height, 16_000_000)
            self.assertEqual(hashlib.sha256(source.read_bytes()).digest(), before)

    def test_interrupted_proxy_write_never_publishes_partial_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            source, output = Path(tmp) / "source.png", Path(tmp) / "editor.png"
            Image.new("RGB", (20, 50), "red").save(source)
            Image.new("RGB", (20, 50), "blue").save(output)
            before = output.read_bytes()
            def fail_save(image, filename, *args, **kwargs):
                Path(filename).write_bytes(b"partial")
                raise OSError("interrupted disk write")
            with patch.object(Image.Image, "save", fail_save), self.assertRaises(OSError):
                self.rules().create_editor_preview(source, output)
            self.assertEqual(output.read_bytes(), before)
            self.assertEqual(list(Path(tmp).glob("*.tmp")), [])


if __name__ == "__main__":
    unittest.main()
