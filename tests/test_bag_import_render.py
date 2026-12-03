"""Opt-in real renderer checks, using only bundled sample art and temporary output."""
import os
from pathlib import Path
import tempfile
import unittest

from PIL import Image

from src.skills.bag_upload import workflow


@unittest.skipUnless(os.getenv("SJAGENT_RUN_BAG_RENDER_TESTS") == "1", "requires local Node/resvg renderer")
class BagImportRenderTest(unittest.TestCase):
    def test_all_templates_render_with_no_public_preview_copies(self):
        processor = workflow.BagUploadWorkflow()
        for bag_type in ("岩茶", "红茶", "宽版"):
            with self.subTest(template=bag_type):
                assets = processor._generate_preview_assets(
                    str(workflow.BAG_TEMPLATE_DIR / "SJ0506-raw-standard.png"), "SJ990099",
                    "奇兰测试", bag_type=bag_type, publish_preview=False)
                try:
                    self.assertIsNone(assets["main_url"])
                    self.assertIsNone(assets["web_main_path"])
                    for kind in ("main", "detail"):
                        with Image.open(assets[kind + "_path"]) as image:
                            self.assertGreater(image.width, 700)
                            self.assertGreater(image.height, 700)
                            self.assertGreater(sum(image.convert("RGB").getextrema()[0]), 100)
                finally:
                    processor._cleanup_generated_assets(assets)


if __name__ == "__main__":
    unittest.main()
