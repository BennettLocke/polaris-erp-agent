"""Dimension annotations must not re-detect or shrink calibrated products."""
import copy
import os
from pathlib import Path
import tempfile
import unittest
import xml.etree.ElementTree as ET

from scripts.render.bag_template import batch_generate as renderer
from PIL import Image, ImageChops, ImageOps

NS = {"s": "http://www.w3.org/2000/svg"}


class DimensionLabelRendererTest(unittest.TestCase):
    def tearDown(self):
        renderer.apply_template("rock-tea")

    def test_label_only_dimensions_keep_every_product_position_and_shape(self):
        sizes = ({"width": 55, "height": 149.99}, {"width": 65, "height": 130},
                 {"width": 55.55, "height": 153.67}, {"width": 299.99, "height": 499.99})
        for template in ("rock-tea", "black-tea", "wide"):
            renderer.apply_template(template)
            before = copy.deepcopy(renderer.CONFIG)
            old_svgs = {kind: ET.fromstring(getattr(renderer, kind + "_svg")("image", "SJ1959", "Test"))
                        for kind in ("main", "detail")}
            for size in sizes:
                with self.subTest(template=template, size=size):
                    renderer.apply_template(template, label_dimensions=size)
                    for key in ("main_left", "main_right", "main_scene", "corner", "big", "top_left", "top_right",
                                "embed_scale", "embed_x", "embed_y", "target_width", "target_height"):
                        self.assertEqual(renderer.CONFIG[key], before[key])
                    for kind, old in old_svgs.items():
                        root = ET.fromstring(getattr(renderer, kind + "_svg")("image", "SJ1959", "Test"))
                        self.assertEqual([ET.tostring(e) for e in root.findall(".//s:image", NS)],
                                         [ET.tostring(e) for e in old.findall(".//s:image", NS)])
                        self.assertEqual(ET.tostring(root.find("s:defs", NS)), ET.tostring(old.find("s:defs", NS)))
                        for text in root.findall(".//s:text", NS):
                            if (text.text or "").startswith("规格："):
                                self.assertEqual(text.text, f"规格：{size['width']:g}MMx{size['height']:g}MM")

    def test_physical_layout_does_not_force_the_right_closeup_into_full_view(self):
        for template, size in (("rock-tea", {"width": 55, "height": 149.99}),
                               ("black-tea", {"width": 52, "height": 109.99}),
                               ("wide", {"width": 65, "height": 129.99})):
            renderer.apply_template(template)
            before = copy.deepcopy(renderer.CONFIG["main_right"])
            renderer.apply_template(template, size)
            after = renderer.CONFIG["main_right"]
            self.assertGreater(after["w"] * after["h"] / before["w"] / before["h"], .99)

    @unittest.skipUnless(os.getenv("SJAGENT_RUN_BAG_RENDER_TESTS") == "1", "requires local Node/resvg")
    def test_real_product_pixels_are_unchanged_when_labels_change_in_all_templates(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            renders = []
            for template in ("rock-tea", "black-tea", "wide"):
                renderer.apply_template(template)
                source = folder / f"{template}-standard.png"
                with Image.open(renderer.ROOT / "SJ0506-raw-standard.png") as image:
                    ImageOps.fit(image, (renderer.CONFIG["target_width"], renderer.CONFIG["target_height"])).save(source)
                href = renderer.image_data_uri(source)
                for kind in ("main", "detail"):
                    renders.append((getattr(renderer, kind + "_svg")(href, "SJ1959", "Test"), folder / f"{template}-{kind}-before.png"))
                size = {"width": renderer.CONFIG["target_width"] / 10, "height": renderer.CONFIG["target_height"] / 10 - .01}
                renderer.apply_template(template, label_dimensions=size)
                for kind in ("main", "detail"):
                    renders.append((getattr(renderer, kind + "_svg")(href, "SJ1959", "Test"), folder / f"{template}-{kind}-after.png"))
            renderer.render_svgs(renders)
            for template in ("rock-tea", "black-tea", "wide"):
                # Exclude the rotated height label beside the left product.
                for kind, box in (("main", (840, 600, 1600, 1600)), ("detail", (0, 0, 500, 1400))):
                    with self.subTest(template=template, kind=kind), \
                            Image.open(folder / f"{template}-{kind}-before.png") as before, \
                            Image.open(folder / f"{template}-{kind}-after.png") as after:
                        self.assertIsNotNone(ImageChops.difference(before.convert("RGB"), after.convert("RGB")).getbbox())
                        self.assertIsNone(ImageChops.difference(before.crop(box).convert("RGB"), after.crop(box).convert("RGB")).getbbox())


if __name__ == "__main__":
    unittest.main()
