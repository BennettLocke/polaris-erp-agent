"""Opt-in real renderer checks, using only bundled sample art and temporary output."""
import os
from pathlib import Path
import tempfile
import unittest
import numpy as np

from PIL import Image

from src.skills.bag_upload import workflow
from scripts.render.bag_template.prepare_bag_image_v2 import load_image, warp_to_target


@unittest.skipUnless(os.getenv("SJAGENT_RUN_BAG_RENDER_TESTS") == "1", "requires local Node/resvg renderer")
class BagImportRenderTest(unittest.TestCase):
    def test_all_templates_render_with_no_public_preview_copies(self):
        processor = workflow.BagUploadWorkflow()
        for bag_type in ("岩茶", "红茶", "宽版"):
            with self.subTest(template=bag_type):
                assets = processor._generate_preview_assets(
                    str(workflow.BAG_TEMPLATE_DIR / "SJ0506-raw-standard.png"), "SJ990099",
                    "奇兰测试", bag_type=bag_type, publish_preview=False, capture_geometry=True)
                try:
                    self.assertIsNone(assets["main_url"])
                    self.assertIsNone(assets["web_main_path"])
                    geometry = assets["auto_geometry"]
                    original = load_image(workflow.BAG_TEMPLATE_DIR / "SJ0506-raw-standard.png")
                    height, width = original.shape[:2]
                    self.assertEqual((geometry["image_width"], geometry["image_height"]), (width, height))
                    points = np.array([[p["x"] * (width - 1), p["y"] * (height - 1)] for p in geometry["quad_points"]], dtype=np.float32)
                    actual = load_image(assets["standard_path"])
                    target = {"岩茶": (1500, 550), "红茶": (1100, 520), "宽版": (1300, 650)}[bag_type]
                    self.assertEqual(actual.shape[:2], target)
                    expected = warp_to_target(original, points, target_w=actual.shape[1], target_h=actual.shape[0], ordered=True)
                    np.testing.assert_array_equal(actual, expected)
                    for kind in ("main", "detail"):
                        with Image.open(assets[kind + "_path"]) as image:
                            self.assertGreater(image.width, 700)
                            self.assertGreater(image.height, 700)
                            self.assertGreater(sum(image.convert("RGB").getextrema()[0]), 100)
                finally:
                    processor._cleanup_generated_assets(assets)


if __name__ == "__main__":
    unittest.main()
