"""Renderer contracts for the independent 65 x 130 mm wide bag template."""

import copy
import hashlib
import math
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

from PIL import Image, ImageOps

from scripts.render.bag_template import batch_generate as renderer


NS = {"s": "http://www.w3.org/2000/svg"}
CUSTOM = (
    {"width": 80, "height": 160},
    {"width": 300, "height": 150},
    {"width": 10, "height": 100},
    {"width": 60, "height": 30},
    {"width": 50, "height": 500},
    {"width": 300, "height": 500},
    {"width": 55.55, "height": 153.67},
    {"width": 299.99, "height": 499.99},
    {"width": 10.05, "height": 100.5},
)


def points(box):
    angle = math.radians(box.get("angle", 0))
    c, s = math.cos(angle), math.sin(angle)
    return [(box["x"] + c * x - s * y, box["y"] + s * x + c * y)
            for x, y in ((0, 0), (box["w"], 0), (box["w"], box["h"]), (0, box["h"]))]


def separated(first, second):
    a, b = points(first), points(second)
    for polygon in (a, b):
        for index, (x, y) in enumerate(polygon):
            nx, ny = polygon[(index + 1) % 4]
            axis = (y - ny, nx - x)
            pa = [px * axis[0] + py * axis[1] for px, py in a]
            pb = [px * axis[0] + py * axis[1] for px, py in b]
            if max(pa) <= min(pb) or max(pb) <= min(pa):
                return True
    return False


class WideBagTemplateTest(unittest.TestCase):
    def tearDown(self):
        renderer.apply_template("rock-tea")

    def test_aliases_select_an_independent_configuration(self):
        self.assertIn("wide", renderer.TEMPLATE_CONFIGS)
        wide = renderer.TEMPLATE_CONFIGS["wide"]
        for alias in ("wide", "wide-bag", "宽版", "宽版泡袋"):
            with self.subTest(alias=alias):
                self.assertEqual(renderer.normalize_template_name(alias), "wide")
                self.assertEqual(renderer.apply_template(alias), "wide")
                self.assertEqual(renderer.CONFIG, wide)
        self.assertEqual((wide["target_width"], wide["target_height"]), (650, 1300))
        self.assertEqual((wide["spec"], wide["width_label"], wide["height_label"], wide["category"]),
                         ("65MMx130MM", "65MM", "130MM", "宽版泡袋"))
        for legacy in ("rock-tea", "black-tea"):
            for key in ("main_left", "main_right", "top_left", "top_right", "corner", "big"):
                self.assertIsNot(wide[key], renderer.TEMPLATE_CONFIGS[legacy][key])
                self.assertNotEqual(wide[key], renderer.TEMPLATE_CONFIGS[legacy][key])

    def test_default_and_custom_bags_keep_physical_aspect_not_canvas_aspect(self):
        for dimensions in (None, {"width": 65, "height": 130}, *CUSTOM):
            with self.subTest(dimensions=dimensions):
                renderer.apply_template("wide", dimensions)
                ratio = 2 if dimensions is None else dimensions["height"] / dimensions["width"]
                self.assertAlmostEqual(renderer.RATIO_H_OVER_W, ratio)
                for kind in ("main", "detail"):
                    root = ET.fromstring(getattr(renderer, kind + "_svg")("image", "SJ990099", "宽版泡袋"))
                    if kind == "main":
                        self.assertEqual(root.get("viewBox"), "0 0 800 800")
                    for image in root.findall(".//s:image", NS):
                        self.assertAlmostEqual(float(image.get("height")) / float(image.get("width")), ratio, delta=0.001)
                        self.assertEqual(image.get("preserveAspectRatio"), "xMidYMid slice")
                    full_masks = ("leftBagMask", "rightBagMask") if kind == "main" else ("detailFullMask",)
                    for mask in full_masks:
                        rect = root.find(f".//s:mask[@id='{mask}']/s:rect", NS)
                        self.assertAlmostEqual(float(rect.get("height")) / float(rect.get("width")), ratio, delta=0.001)
                if dimensions is None:
                    self.assertNotIn("_custom_dimensions", renderer.CONFIG)

    def test_main_left_is_complete_and_diagonal_right_overscans_below_labels(self):
        for dimensions in (None, *CUSTOM):
            renderer.apply_template("wide", dimensions)
            config = renderer.CONFIG
            left, right, scene = (config[key] for key in ("main_left", "main_right", "main_scene"))
            for x, y in points(left):
                self.assertTrue(25 <= x <= 375 and 55 <= y <= 760)
            for x, y in points(right):
                self.assertGreaterEqual(y, config["main_text"]["category_y"] + 20)
            self.assertLess(left["x"] + left["w"] + 48, config["main_text"]["title_x"])
            self.assertTrue(config.get("main_overscan"))
            self.assertTrue(-30 <= right["angle"] <= -15)
            root = ET.fromstring(renderer.main_svg("image", "SJ1", "宽版"))
            clip = root.find(".//s:clipPath[@id='rightSceneClip']/s:rect", NS)
            self.assertGreater(float(clip.get("x")), left["x"] + left["w"] + 39)
            if dimensions is None or dimensions == {"width": 80, "height": 160}:
                self.assertGreater(right["w"], left["w"] * 1.1)
                self.assertGreater(max(y for _, y in points(right)), 800)
                self.assertGreater(max(x for x, _ in points(right)), 800)

    def test_complete_detail_bags_remain_unclipped_and_separate_from_closeups(self):
        for dimensions in (None, *CUSTOM):
            renderer.apply_template("wide", dimensions)
            config = renderer.CONFIG
            ratio = renderer.RATIO_H_OVER_W
            raw_w, raw_h = config.get("_detail_bag_size", (350, 350 * ratio))
            boxes = []
            for name in ("top_left", "top_right"):
                top = config[name]
                boxes.append(dict(top, w=raw_w * top["size"] / 350, h=raw_h * top["size"] / 350))
            for index, box in enumerate(boxes):
                for x, y in points(box):
                    self.assertTrue(35 <= x <= 965, (dimensions, box, x))
                    self.assertTrue(50 <= y <= config["detail_height"] - 50)
                for other in boxes[index + 1:]:
                    self.assertTrue(separated(box, other), (dimensions, box, other))
            self.assertLessEqual(max(x for x, _ in points(boxes[0])), 500)
            self.assertGreaterEqual(min(y for _, y in points(boxes[1])), 500)
            callout = config["detail_callout"]
            self.assertGreaterEqual(callout["y"] - 60, max(y for _, y in points(boxes[1])))
            self.assertGreaterEqual(config["corner"]["y"] - 30, max(y for _, y in points(boxes[1])))

    def test_closeups_use_rotated_overscan_and_uniform_source_scale_not_full_bag_fit(self):
        for dimensions in (None, *CUSTOM):
            renderer.apply_template("wide", dimensions)
            config = renderer.CONFIG
            self.assertTrue(config.get("detail_closeups"))
            self.assertGreaterEqual(config["corner"]["w"], 750)
            self.assertGreaterEqual(config["big"]["w"], 800)
            self.assertTrue(40 <= config["corner"]["angle"] <= 55)
            self.assertTrue(40 <= config["big"]["angle"] <= 55)
            self.assertTrue(40 <= config["detail_callout"]["angle"] <= 55)
            # These are deliberate viewport crops, not miniature full products.
            self.assertLess(min(x for x, _ in points(config["corner"])), 0)
            self.assertGreater(max(x for x, _ in points(config["big"])), 1000)
            root = ET.fromstring(renderer.detail_svg("image", "SJ990099", "宽版泡袋"))
            for name, clip in (("corner", "detailCornerClip"), ("big", "detailBigClip")):
                box = config[name]
                group = root.find(f"s:g[@clip-path='url(#{clip})']", NS)
                image = group.find("s:image", NS)
                x, y, w, h = (float(image.get(key)) for key in ("x", "y", "width", "height"))
                self.assertAlmostEqual(h / w, renderer.RATIO_H_OVER_W, delta=.001)
                self.assertLessEqual(x, .01)
                self.assertLessEqual(y, .01)
                self.assertGreaterEqual(x + w + .01, box["w"])
                self.assertGreaterEqual(y + h + .01, box["h"])
                self.assertEqual(image.get("preserveAspectRatio"), "xMidYMid slice")
            if dimensions is None:
                corner_image = root.find("s:g[@clip-path='url(#detailCornerClip)']/s:image", NS)
                self.assertGreater(float(corner_image.get("height")), config["corner"]["h"] * 1.5)

    def test_spec_and_text_fit_without_collisions(self):
        for dimensions in (None, *CUSTOM):
            renderer.apply_template("wide", dimensions)
            for kind, width in (("main", 800), ("detail", 1000)):
                root = ET.fromstring(getattr(renderer, kind + "_svg")("image", "SJ990099", "宽版泡袋"))
                for group in root.findall("s:g", NS):
                    texts = group.findall("s:text", NS)
                    if not any((text.text or "").startswith("规格：") for text in texts):
                        continue
                    spec = group.find("s:rect", NS)
                    sx, sy, sw = (float(spec.get(key)) for key in ("x", "y", "width"))
                    self.assertLessEqual(sx + sw, width - 20)
                    for text in texts:
                        value = text.text or ""
                        size = int(text.get("font-size"))
                        tw = renderer.text_width(value, size)
                        x, y = float(text.get("x")), float(text.get("y"))
                        if text.get("text-anchor") == "middle":
                            x -= tw / 2
                        self.assertGreaterEqual(x, 0)
                        self.assertLessEqual(x + tw, width - 20)
                        if value.startswith("规格："):
                            self.assertLessEqual(tw + 12, sw)
                        else:
                            self.assertTrue(x + tw + 10 <= sx or x >= sx + sw + 10
                                            or y + 6 <= sy or y - size >= sy + float(spec.get("height")), value)

    def test_main_spec_is_close_to_category_with_a_small_readable_gap(self):
        renderer.apply_template("wide")
        config = renderer.CONFIG
        text, spec = config["main_text"], config["main_spec"]
        gap = spec["x"] - text["category_x"] - renderer.text_width(config["category"], text["category_size"])
        self.assertGreaterEqual(gap, 8)
        self.assertLessEqual(gap, 16)
        self.assertTrue(spec.get("fit_text"))
        self.assertEqual((spec["y"], spec["text_y"], spec["size"]), (233, 248, 11))

    def test_main_left_product_guides_and_labels_are_scaled_as_one_group(self):
        renderer.apply_template("wide")
        config = renderer.CONFIG
        transform = config.get("main_left_group")
        self.assertIsNotNone(transform)
        self.assertTrue(1.05 <= transform["scale"] <= 1.08)
        root = ET.fromstring(renderer.main_svg("image", "SJ1959", "大红袍"))
        group = root.find("s:g[@id='leftDimensionedProduct']", NS)
        self.assertEqual(group.get("transform"),
                         f"translate({transform['x']} {transform['y']}) scale({transform['scale']})")
        self.assertIsNotNone(group.find("s:g[@stroke='#bfc3c8']", NS))
        self.assertEqual(len(group.findall("s:text", NS)), 2)
        self.assertIsNotNone(group.find("s:g[@filter='url(#leftBagShadow)']", NS))
        left = config["main_left"]
        self.assertAlmostEqual(left["w"] * transform["scale"], 296.8)
        for x, y in points(left):
            self.assertTrue(25 < x * transform["scale"] + transform["x"] < 380)
            self.assertTrue(55 < y * transform["scale"] + transform["y"] < 760)
        self.assertLess((left["x"] + left["w"] + 48) * transform["scale"] + transform["x"], config["main_scene"]["x"])

    def test_main_text_block_moves_down_together_without_moving_right_product(self):
        renderer.apply_template("wide")
        config = renderer.CONFIG
        text = config["main_text"]
        self.assertEqual([text[key] for key in ("code_y", "title_y", "subtitle_y", "category_y")],
                         [85, 166, 210, 250])
        self.assertEqual([text[key] for key in ("code_size", "title_size", "subtitle_size", "category_size")],
                         [20, 76, 24, 22])
        self.assertEqual(config["main_right"], {"x": 410, "y": 395, "angle": -22, "w": 330, "h": 660})

    def test_main_spec_border_tracks_text_width_with_small_equal_padding(self):
        for dimensions in (None, *CUSTOM):
            renderer.apply_template("wide", dimensions)
            root = ET.fromstring(renderer.main_svg("image", "SJ1959", "大红袍"))
            group = next(g for g in root.findall("s:g", NS)
                         if any((t.text or "").startswith("规格：") for t in g.findall("s:text", NS)))
            text = next(t for t in group.findall("s:text", NS) if (t.text or "").startswith("规格："))
            rect = group.find("s:rect", NS)
            expected = renderer.text_width(text.text, int(text.get("font-size")))
            self.assertAlmostEqual(float(rect.get("width")) - expected, 20, delta=.02)
            self.assertAlmostEqual(float(text.get("x")), float(rect.get("x")) + float(rect.get("width")) / 2, delta=.02)

    def test_custom_config_does_not_mutate_defaults(self):
        before = copy.deepcopy(renderer.TEMPLATE_CONFIGS)
        for dimensions in CUSTOM:
            renderer.apply_template("wide", dimensions)
        self.assertEqual(renderer.TEMPLATE_CONFIGS, before)
        renderer.apply_template("wide", {"width": 65.0, "height": 130.0})
        self.assertEqual(renderer.CONFIG, before["wide"])

    def test_detail_composition_is_unchanged_except_product_corners(self):
        renderer.apply_template("wide")
        with patch.object(renderer, "text_width", side_effect=lambda text, size, bold=True: len(text) * size * 0.6):
            svg = renderer.detail_svg("image", "SJ990065", "wide")
            renderer.CONFIG = dict(renderer.CONFIG, square_corners=False)
            rounded_svg = renderer.detail_svg("image", "SJ990065", "wide")
        self.assertEqual(hashlib.sha256(rounded_svg.encode()).hexdigest(),
                         "ccf4b17f1c8c96c8fcee9a65d6652e576fe0becf3aaab247bf2ec3659fb1d41e")
        roots = [ET.fromstring(value) for value in (svg, rounded_svg)]
        for root in roots:
            for mask in ("detailFullMask", "detailCornerMask", "detailBigMask"):
                root.find(f".//s:mask[@id='{mask}']/s:rect", NS).attrib.pop("rx", None)
            for clip in ("detailCornerClip", "detailBigClip"):
                root.find(f".//s:clipPath[@id='{clip}']/s:path", NS).set("d", "product-outline")
        self.assertEqual(ET.tostring(roots[0]), ET.tostring(roots[1]))

    def test_crop_anchor_keeps_top_opening_visible_without_changing_source_aspect(self):
        for dimensions in (None, {"width": 300, "height": 150}, {"width": 50, "height": 500}):
            renderer.apply_template("wide", dimensions)
            box = renderer.CONFIG["corner"]
            x, y, w, h = renderer.detail_crop_image(box)
            self.assertEqual(y, 0)
            self.assertAlmostEqual(x + w * .8, box["w"] * .8)
            self.assertAlmostEqual(h / w, renderer.RATIO_H_OVER_W)
            self.assertGreaterEqual(h, box["h"])

    def test_opening_callout_does_not_overlap_either_detail_crop(self):
        renderer.apply_template("wide")
        config = renderer.CONFIG
        callout = config["detail_callout"]
        angle = math.radians(callout["angle"])
        for value, x, y, size in (("易撕拉满！！", 0, -56, 56), ("边缘开口设计", -28, 2, 70)):
            box = dict(x=callout["x"] + math.cos(angle) * x - math.sin(angle) * y,
                       y=callout["y"] + math.sin(angle) * x + math.cos(angle) * y,
                       angle=callout["angle"], w=renderer.text_width(value, size), h=size * 1.2)
            for name in ("corner", "big"):
                self.assertTrue(separated(box, config[name]), (value, name))

    def test_bottom_surface_crop_covers_lower_left_corner_instead_of_leaving_a_large_empty_wedge(self):
        renderer.apply_template("wide")
        box = renderer.CONFIG["big"]
        angle = math.radians(box["angle"])
        dx, dy = -box["x"], renderer.CONFIG["detail_height"] - box["y"]
        x = math.cos(angle) * dx + math.sin(angle) * dy
        y = -math.sin(angle) * dx + math.cos(angle) * dy
        self.assertTrue(0 < x < box["w"])
        self.assertTrue(0 < y < box["h"])

    def test_legacy_svg_bytes_are_unchanged(self):
        expected = {
            ("rock-tea", "main"): "4c4418b8d41727e65271185ba9bd68e8473fd1be89f23aee000c0ee9e56b3c20",
            ("rock-tea", "detail"): "edbee81c03de4402303f4ef380e2c55c2e1cc990938b64eab90661a2d7f40dd9",
            ("black-tea", "main"): "07a098d920940028bd1e846b3f8fb7f3e97b763660af05b1be4e62fec48c96e5",
            ("black-tea", "detail"): "cf51bf1a8e9c46ab91e9929afc8a4481713e112fba6ff8fa9de475227f7d4586",
        }
        with patch.object(renderer, "text_width", side_effect=lambda text, size, bold=True: len(text) * size * 0.6):
            for (template, kind), digest in expected.items():
                renderer.apply_template(template)
                svg = getattr(renderer, kind + "_svg")("data:image/png;base64,AA==", "SJ990099", "test")
                self.assertEqual(hashlib.sha256(svg.encode()).hexdigest(), digest)

    @unittest.skipUnless(os.getenv("SJAGENT_RUN_BAG_RENDER_TESTS") == "1", "requires local Node/resvg")
    def test_real_wide_render_preserves_standard_and_produces_nonblank_images(self):
        renderer.apply_template("wide")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source.png"
            with Image.open(renderer.ROOT / "SJ0506-raw-standard.png") as image:
                ImageOps.fit(image, (650, 1300)).save(source)
            before = source.read_bytes()
            standard, main, detail = renderer.generate_one(source, root / "output", "SJ990099", "宽版泡袋", True)
            self.assertEqual(standard.read_bytes(), before)
            self.assertEqual(source.read_bytes(), before)
            for path, size in ((standard, (650, 1300)), (main, (1600, 1600)),
                               (detail, (1000, renderer.CONFIG["detail_height"]))):
                with Image.open(path) as image:
                    self.assertEqual(image.size, size)
                    self.assertGreater(sum(hi - lo for lo, hi in image.convert("RGB").getextrema()), 100)


if __name__ == "__main__":
    unittest.main()
