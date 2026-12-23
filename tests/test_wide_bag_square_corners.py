"""Wide products have square corners in every full-bag and close-up shape."""

import os
from pathlib import Path
import tempfile
import unittest
import xml.etree.ElementTree as ET

from PIL import Image

from scripts.render.bag_template import batch_generate as renderer
from src.services.business.bag_import_rules import WIDE_TEMPLATE_VERSION, outdated_wide_preview
from tests.test_wide_bag_template import CUSTOM, NS


class WideBagSquareCornersTest(unittest.TestCase):
    def tearDown(self):
        renderer.apply_template("rock-tea")

    def test_every_wide_product_mask_and_closeup_has_square_corners(self):
        for dimensions in (None, *CUSTOM):
            renderer.apply_template("wide", dimensions)
            for kind, masks in (("main", ("leftBagMask", "rightBagMask")),
                                ("detail", ("detailFullMask", "detailCornerMask", "detailBigMask"))):
                root = ET.fromstring(getattr(renderer, kind + "_svg")("image", "SJ1959", "大红袍"))
                for mask in masks:
                    with self.subTest(dimensions=dimensions, mask=mask):
                        rect = root.find(f".//s:mask[@id='{mask}']/s:rect", NS)
                        self.assertEqual(float(rect.get("rx", "0")), 0)
                        self.assertEqual(float(rect.get("ry", "0")), 0)
                        self.assertIsNotNone(root.find(f".//s:mask[@id='{mask}']/s:polygon", NS))
                if kind == "detail":
                    for name in ("detailCornerClip", "detailBigClip"):
                        path = root.find(f".//s:clipPath[@id='{name}']/s:path", NS)
                        self.assertNotRegex(path.get("d"), r"[QqCcAaSsTt]")
                        self.assertIn("L", path.get("d"))  # Keep the tear notch.
                spec = root.find("s:g/s:rect[@stroke]", NS)
                self.assertEqual(spec.get("rx"), "3")

    def test_old_round_corner_previews_require_regeneration(self):
        self.assertEqual(WIDE_TEMPLATE_VERSION, "wide-65x130-v4-square")
        for version in (None, "wide-65x130-v1", "wide-65x130-v2-closeups", "wide-65x130-v3-main"):
            self.assertTrue(outdated_wide_preview({"bag_type": "宽版", "render_template_version": version}))
        self.assertFalse(outdated_wide_preview({"bag_type": "宽版", "render_template_version": WIDE_TEMPLATE_VERSION}))
        self.assertFalse(outdated_wide_preview({"bag_type": "岩茶"}))

    @unittest.skipUnless(os.getenv("SJAGENT_RUN_BAG_RENDER_TESTS") == "1", "requires local Node/resvg")
    def test_rendered_corners_are_opaque_and_tear_notches_remain_transparent(self):
        renderer.apply_template("wide")
        with tempfile.TemporaryDirectory() as directory:
            items = []
            for kind, names in (("main", ("leftBagMask", "rightBagMask")),
                                ("detail", ("detailFullMask", "detailCornerMask", "detailBigMask",
                                            "detailCornerClip", "detailBigClip"))):
                root = ET.fromstring(getattr(renderer, kind + "_svg")("image", "SJ1959", "大红袍"))
                defs = ET.tostring(root.find("s:defs", NS), encoding="unicode")
                for name in names:
                    shape = root.find(f".//*[@id='{name}']")
                    rect = shape.find("s:rect", NS)
                    if rect is not None:
                        x, y, width, height = (float(rect.get(key, "0")) for key in ("x", "y", "width", "height"))
                        attribute = "mask"
                    else:
                        box = renderer.CONFIG["corner" if name == "detailCornerClip" else "big"]
                        x, y, width, height = 0, 0, box["w"], box["h"]
                        attribute = "clip-path"
                    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" '
                           f'viewBox="{x} {y} {width} {height}" preserveAspectRatio="none">{defs}'
                           f'<rect x="{x}" y="{y}" width="{width}" height="{height}" '
                           f'fill="#d02030" {attribute}="url(#{name})"/></svg>')
                    items.append((svg, Path(directory) / f"{name}.png"))
            renderer.render_svgs(items)
            for _, output in items:
                with self.subTest(shape=output.stem), Image.open(output) as image:
                    alpha = image.convert("RGBA").getchannel("A")
                    for point in ((1, 1), (198, 1), (1, 198), (198, 198), (130, 1)):
                        self.assertGreaterEqual(alpha.getpixel(point), 250)
                    self.assertEqual(alpha.getpixel((150, 1)), 0)


if __name__ == "__main__":
    unittest.main()
