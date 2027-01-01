import copy
import hashlib
import importlib
import io
import math
from pathlib import Path
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch
import xml.etree.ElementTree as ET

from scripts.render.bag_template import batch_generate as renderer


NS = {"s": "http://www.w3.org/2000/svg"}
CUSTOM_DIMENSIONS = (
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


def dimension_api():
    spec = importlib.util.find_spec("scripts.render.bag_template.bag_dimensions")
    if spec is None:
        raise AssertionError("shared bag_dimensions utility is missing")
    return importlib.import_module(spec.name)


def rect_values(element):
    return tuple(float(element.get(key, "0")) for key in ("x", "y", "width", "height"))


def rotated_points(box):
    angle = math.radians(box.get("angle", 0))
    c, s = math.cos(angle), math.sin(angle)
    return [(box["x"] + c * x - s * y, box["y"] + s * x + c * y)
            for x, y in ((0, 0), (box["w"], 0), (box["w"], box["h"]), (0, box["h"]))]


class BagDimensionsTest(unittest.TestCase):
    def test_defaults_and_aliases_are_fresh(self):
        api = dimension_api()
        for name in ("rock", "rock-tea", "yancha", "岩茶", "长泡袋", "长款泡袋", "15cm泡袋"):
            with self.subTest(name=name):
                result = api.resolve_bag_dimensions(name)
                self.assertEqual(result, {"width": 55, "height": 150})
                result["width"] = 99
                self.assertEqual(api.resolve_bag_dimensions(name)["width"], 55)
        self.assertEqual(api.resolve_bag_dimensions("16CM泡袋"), {"width": 55, "height": 160})
        self.assertEqual(renderer.apply_template("16cm泡袋"), "rock-tea")
        self.assertEqual(renderer.CONFIG["target_height"], 1600)
        renderer.apply_template("15cm泡袋")
        for name in ("red", "black-tea", "hongcha", "红茶", "短泡袋"):
            self.assertEqual(api.resolve_bag_dimensions(name), {"width": 52, "height": 110})
        for name in ("wide", "wide-bag", "宽版", "宽版泡袋"):
            self.assertEqual(api.resolve_bag_dimensions(name), {"width": 65, "height": 130})
            self.assertEqual(api.bag_target_size(api.resolve_bag_dimensions(name)), (650, 1300))

    def test_valid_dimensions_and_inputs_are_not_mutated(self):
        api = dimension_api()
        for value in CUSTOM_DIMENSIONS:
            before = copy.deepcopy(value)
            result = api.resolve_bag_dimensions("岩茶", value)
            self.assertEqual(result, value)
            self.assertIsNot(result, value)
            result["width"] = 999
            self.assertEqual(value, before)

    def test_exact_dict_shape_required(self):
        api = dimension_api()
        for value in ({}, [], (), "55x150", 55, True, {"width": 55},
                      {"height": 150}, {"width": 55, "height": 150, "unit": "mm"},
                      {"width_mm": 55, "height_mm": 150}):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "尺寸|宽|高"):
                api.resolve_bag_dimensions("岩茶", value)

    def test_non_real_boolean_and_nonfinite_rejected(self):
        api = dimension_api()
        for field in ("width", "height"):
            for invalid in (True, False, None, "55", complex(55, 0), math.nan,
                            math.inf, -math.inf, 10 ** 1000):
                value = {"width": 55, "height": 150, field: invalid}
                with self.subTest(field=field, invalid=str(invalid)[:20]):
                    with self.assertRaisesRegex(ValueError, "尺寸|宽|高"):
                        api.resolve_bag_dimensions("岩茶", value)

    def test_ranges_precision_and_aspect_rejected_without_mutation(self):
        api = dimension_api()
        for value in ({"width": 9.99, "height": 50}, {"width": 300.01, "height": 150},
                      {"width": 55, "height": 29.99}, {"width": 55, "height": 500.01},
                      {"width": 55.001, "height": 150}, {"width": 55, "height": 150.001},
                      {"width": 300, "height": 149.99}, {"width": 10, "height": 100.01}):
            before = copy.deepcopy(value)
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "尺寸|宽|高|小数|比例"):
                api.resolve_bag_dimensions("岩茶", value)
            self.assertEqual(value, before)

    def test_unknown_bag_type_is_rejected(self):
        api = dimension_api()
        for name in ("unknown", {}, True):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "模板|类型"):
                api.resolve_bag_dimensions(name)

    def test_decimal_aspect_boundary_is_inclusive(self):
        api = dimension_api()
        for value in ({"width": 23.13, "height": 231.3}, {"width": 60.06, "height": 30.03}):
            with self.subTest(value=value):
                self.assertEqual(api.resolve_bag_dimensions("岩茶", value), value)

    def test_pixel_defaults_and_custom_density_and_caps(self):
        api = dimension_api()
        for name, size in (("岩茶", (550, 1500)), ("红茶", (520, 1100)), ("宽版", (650, 1300))):
            self.assertEqual(api.bag_target_size(api.resolve_bag_dimensions(name)), size)
        self.assertEqual(api.bag_target_size({"width": 55.55, "height": 153.67}), (556, 1537))
        self.assertEqual(api.bag_target_size({"width": 300, "height": 500}), (3000, 5000))
        for dimensions in CUSTOM_DIMENSIONS:
            before = copy.deepcopy(dimensions)
            w, h = api.bag_target_size(dimensions)
            self.assertIsInstance(w, int)
            self.assertIsInstance(h, int)
            self.assertLessEqual(max(w, h), 6000)
            self.assertLessEqual(w * h, 16_000_000)
            self.assertAlmostEqual(w, dimensions["width"] * 10, delta=0.5)
            self.assertAlmostEqual(h, dimensions["height"] * 10, delta=0.5)
            self.assertEqual(dimensions, before)

    def test_target_size_validates_its_input(self):
        api = dimension_api()
        for dimensions in (None, {}, {"width": math.nan, "height": 150}, {"width": 301, "height": 500}):
            with self.subTest(dimensions=dimensions), self.assertRaises(ValueError):
                api.bag_target_size(dimensions)


class BagDimensionRendererTest(unittest.TestCase):
    def tearDown(self):
        renderer.apply_template("rock-tea")

    def test_default_svg_byte_compatibility(self):
        expected = {
            ("rock-tea", "main"): "4c4418b8d41727e65271185ba9bd68e8473fd1be89f23aee000c0ee9e56b3c20",
            ("rock-tea", "detail"): "edbee81c03de4402303f4ef380e2c55c2e1cc990938b64eab90661a2d7f40dd9",
            ("black-tea", "main"): "07a098d920940028bd1e846b3f8fb7f3e97b763660af05b1be4e62fec48c96e5",
            ("black-tea", "detail"): "cf51bf1a8e9c46ab91e9929afc8a4481713e112fba6ff8fa9de475227f7d4586",
        }
        with patch.object(renderer, "text_width", side_effect=lambda text, size, bold=True: len(text) * size * 0.6):
            for (template, kind), digest in expected.items():
                renderer.apply_template(template)
                self.assertEqual(renderer.CONFIG, renderer.TEMPLATE_CONFIGS[template])
                svg = getattr(renderer, kind + "_svg")("data:image/png;base64,AA==", "SJ990099", "test")
                self.assertEqual(hashlib.sha256(svg.encode()).hexdigest(), digest)

    def test_explicit_defaults_keep_config_and_svg_unchanged(self):
        for template, dimensions in (("rock-tea", {"width": 55, "height": 150}),
                                     ("black-tea", {"width": 52.0, "height": 110.0})):
            renderer.apply_template(template)
            before = (renderer.main_svg("image", "SJ1", "test"), renderer.detail_svg("image", "SJ1", "test"))
            renderer.apply_template(template, dimensions)
            self.assertEqual(renderer.CONFIG, renderer.TEMPLATE_CONFIGS[template])
            self.assertEqual(before, (renderer.main_svg("image", "SJ1", "test"), renderer.detail_svg("image", "SJ1", "test")))

    def test_custom_labels_ratio_and_template_isolation(self):
        before = copy.deepcopy(renderer.TEMPLATE_CONFIGS)
        for template in ("rock-tea", "black-tea", "宽版"):
            renderer.apply_template(template, {"width": 55.50, "height": 153.67})
            self.assertEqual(renderer.CONFIG["spec"], "55.5MMx153.67MM")
            self.assertEqual(renderer.CONFIG["width_label"], "55.5MM")
            self.assertEqual(renderer.CONFIG["height_label"], "153.67MM")
            self.assertAlmostEqual(renderer.RATIO_H_OVER_W, 153.67 / 55.5)
            self.assertEqual((renderer.CONFIG["target_width"], renderer.CONFIG["target_height"]), (555, 1537))
            for svg in (renderer.main_svg("image", "SJ1", "test"), renderer.detail_svg("image", "SJ1", "test")):
                self.assertIn("规格：55.5MMx153.67MM", svg)
        self.assertEqual(renderer.TEMPLATE_CONFIGS, before)
        renderer.apply_template("black-tea")
        self.assertEqual(renderer.CONFIG, before["black-tea"])

    def test_invalid_dimensions_do_not_partially_replace_config(self):
        renderer.apply_template("rock-tea")
        before = copy.deepcopy(renderer.CONFIG)
        ratio = renderer.RATIO_H_OVER_W
        with self.assertRaises(ValueError):
            renderer.apply_template("black-tea", {"width": 52, "height": math.inf})
        self.assertEqual(renderer.CONFIG, before)
        self.assertEqual(renderer.RATIO_H_OVER_W, ratio)

    def assert_contained(self, actual, original, tolerance=0.0000001):
        angle = math.radians(original.get("angle", 0))
        c, s = math.cos(angle), math.sin(angle)
        for x, y in rotated_points(actual):
            dx, dy = x - original["x"], y - original["y"]
            local_x, local_y = c * dx + s * dy, -s * dx + c * dy
            self.assertGreaterEqual(local_x, -tolerance)
            self.assertGreaterEqual(local_y, -tolerance)
            self.assertLessEqual(local_x, original["w"] + tolerance)
            self.assertLessEqual(local_y, original["h"] + tolerance)

    def test_custom_main_masks_images_and_rotated_scene_bounds(self):
        for template in ("rock-tea", "black-tea"):
            original = renderer.TEMPLATE_CONFIGS[template]
            for dimensions in CUSTOM_DIMENSIONS:
                with self.subTest(template=template, dimensions=dimensions):
                    renderer.apply_template(template, dimensions)
                    root = ET.fromstring(renderer.main_svg("image", "SJ1", "test"))
                    ratio = dimensions["height"] / dimensions["width"]
                    self.assertEqual((root.get("width"), root.get("height"), root.get("viewBox")), ("1600", "1600", "0 0 800 800"))
                    self.assert_contained(renderer.CONFIG["main_left"], original["main_left"])
                    for id_ in ("leftBagMask", "rightBagMask"):
                        rect = root.find(f".//s:mask[@id='{id_}']/s:rect", NS)
                        x, y, w, h = rect_values(rect)
                        self.assertAlmostEqual(h / w, ratio, places=7)
                        self.assertLessEqual(float(rect.get("rx")), min(w, h) / 2)
                        polygon = root.find(f".//s:mask[@id='{id_}']/s:polygon", NS)
                        for pair in polygon.get("points").split():
                            px, py = map(float, pair.split(","))
                            self.assertTrue(x <= px <= x + w and y <= py <= y + h)
                    for image in root.findall(".//s:image", NS):
                        self.assertAlmostEqual(float(image.get("height")) / float(image.get("width")), ratio, delta=0.001)
                        self.assertEqual(image.get("preserveAspectRatio"), "xMidYMid slice")
                    scene = original["main_scene"]
                    right = renderer.CONFIG["main_right"]
                    self.assert_contained(right, original["main_right"])
                    expected = renderer.inset_box(original["main_right"], *renderer.contained_size(
                        original["main_right"]["w"], original["main_right"]["h"], ratio))
                    self.assertEqual(right, expected)

    def test_custom_detail_images_clips_and_containment(self):
        for template in ("rock-tea", "black-tea"):
            original = renderer.TEMPLATE_CONFIGS[template]
            original_ratio = original["target_height"] / original["target_width"]
            for dimensions in CUSTOM_DIMENSIONS:
                with self.subTest(template=template, dimensions=dimensions):
                    renderer.apply_template(template, dimensions)
                    root = ET.fromstring(renderer.detail_svg("image", "SJ1", "test"))
                    ratio = dimensions["height"] / dimensions["width"]
                    self.assertEqual(root.get("width"), "1000")
                    self.assertEqual(root.get("height"), str(original.get("detail_height", 3591)))
                    for image in root.findall(".//s:image", NS):
                        self.assertAlmostEqual(float(image.get("height")) / float(image.get("width")), ratio, delta=0.001)
                        self.assertEqual(image.get("preserveAspectRatio"), "xMidYMid slice")
                    top_rect = root.find(".//s:mask[@id='detailFullMask']/s:rect", NS)
                    _, _, tw, th = rect_values(top_rect)
                    self.assertAlmostEqual(th / tw, ratio, delta=0.001)
                    radius = float(top_rect.get("rx"))
                    self.assertLessEqual(radius, min(tw, th) * 0.1)
                    notch = root.find(".//s:mask[@id='detailFullMask']/s:polygon", NS)
                    notch_right = float(notch.get("points").split()[1].split(",")[0])
                    self.assertLessEqual(notch_right, tw - radius)
                    for name in ("top_left", "top_right"):
                        top, old = renderer.CONFIG[name], original[name]
                        scale = old["size"] / 350
                        old_box = {"x": old["x"], "y": old["y"], "w": old["size"], "h": old["size"] * original_ratio}
                        raw_w, raw_h = renderer.CONFIG["_detail_bag_size"]
                        self.assert_contained({"x": top["x"], "y": top["y"], "w": raw_w * scale, "h": raw_h * scale}, old_box)
                        # The SVG serializes mask height to .2f before scaling.
                        self.assert_contained({"x": top["x"], "y": top["y"], "w": tw * scale, "h": th * scale}, old_box, tolerance=0.01)
                    for name, prefix in (("corner", "detailCorner"), ("big", "detailBig")):
                        current, old = renderer.CONFIG[name], original[name]
                        height = current.get("h", current["w"] * ratio)
                        old_height = old.get("h", old["w"] * original_ratio)
                        self.assert_contained(dict(current, h=height), dict(old, h=old_height))
                        rect = root.find(f".//s:mask[@id='{prefix}Mask']/s:rect", NS)
                        _, _, w, h = rect_values(rect)
                        self.assertAlmostEqual(h / w, ratio, delta=0.001)
                        path = root.find(f".//s:clipPath[@id='{prefix}Clip']/s:path", NS).get("d")
                        radius = round(min(w, h) * (0.075 if name == "corner" else 0.08))
                        self.assertEqual(path, renderer.notched_clip_path(current["w"], height, radius))
                        polygon = root.find(f".//s:mask[@id='{prefix}Mask']/s:polygon", NS)
                        for pair in polygon.get("points").split():
                            px, py = map(float, pair.split(","))
                            self.assertTrue(0 <= px <= w and 0 <= py <= h)

    def test_custom_spec_text_fits_its_box_and_canvas(self):
        for template in ("rock-tea", "black-tea"):
            for dimensions in CUSTOM_DIMENSIONS:
                renderer.apply_template(template, dimensions)
                for kind, canvas_width in (("main", 800), ("detail", 1000)):
                    with self.subTest(template=template, dimensions=dimensions, kind=kind):
                        root = ET.fromstring(getattr(renderer, kind + "_svg")("image", "SJ1", "test"))
                        group = next(group for group in root.findall("s:g", NS)
                                     if any((text.text or "").startswith("规格：") for text in group.findall("s:text", NS)))
                        rect = group.find("s:rect", NS)
                        text = next(text for text in group.findall("s:text", NS) if text.text.startswith("规格："))
                        x, _, w, _ = rect_values(rect)
                        text_width = renderer.text_width(text.text, int(text.get("font-size")))
                        self.assertLessEqual(text_width + 12, w)
                        self.assertGreaterEqual(x, 0)
                        self.assertLessEqual(x + w, canvas_width - 20)
                        self.assertAlmostEqual(float(text.get("x")), x + w / 2, delta=0.01)

    def test_custom_slice_only_adds_subpercent_rounding_crop(self):
        api = dimension_api()
        for dimensions in CUSTOM_DIMENSIONS:
            w, h = api.bag_target_size(dimensions)
            physical_ratio = dimensions["height"] / dimensions["width"]
            pixel_ratio = h / w
            cropped_fraction = 1 - min(physical_ratio, pixel_ratio) / max(physical_ratio, pixel_ratio)
            self.assertLess(cropped_fraction, 0.006)

    def test_custom_detail_footprints_do_not_overlap(self):
        for template in ("rock-tea", "black-tea"):
            for dimensions in CUSTOM_DIMENSIONS:
                with self.subTest(template=template, dimensions=dimensions):
                    renderer.apply_template(template, dimensions)
                    boxes = []
                    top_w, top_h = renderer.CONFIG["_detail_bag_size"]
                    for name in ("top_left", "top_right"):
                        box = renderer.CONFIG[name]
                        scale = box["size"] / 350
                        boxes.append(dict(box, w=top_w * scale, h=top_h * scale))
                    boxes.extend(renderer.CONFIG[name] for name in ("corner", "big"))
                    for index, first in enumerate(boxes):
                        for second in boxes[index + 1:]:
                            a, b = rotated_points(first), rotated_points(second)
                            separated = False
                            for polygon in (a, b):
                                for i, (x, y) in enumerate(polygon):
                                    next_x, next_y = polygon[(i + 1) % 4]
                                    axis = (y - next_y, next_x - x)
                                    pa = [px * axis[0] + py * axis[1] for px, py in a]
                                    pb = [px * axis[0] + py * axis[1] for px, py in b]
                                    separated |= max(pa) <= min(pb) or max(pb) <= min(pa)
                            self.assertTrue(separated, (first, second))

    def test_cli_requires_paired_dimensions(self):
        for extra in (("--width-mm", "80"), ("--height-mm", "160")):
            stderr = io.StringIO()
            with patch("sys.argv", ["batch_generate.py", "--input", "missing.png", "--start", "SJ1", *extra]), redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as error:
                    renderer.main()
            self.assertEqual(error.exception.code, 2)
            self.assertIn("--width-mm", stderr.getvalue())
            self.assertIn("--height-mm", stderr.getvalue())
            self.assertIn("同时", stderr.getvalue())

    def test_cli_custom_and_default_dimensions(self):
        for extra, spec in (([], "55MMx150MM"),
                            (["--width-mm", "55", "--height-mm", "150"], "55MMx150MM"),
                            (["--width-mm", "80.50", "--height-mm", "160"], "80.5MMx160MM")):
            with self.subTest(extra=extra), patch("sys.argv", ["batch_generate.py", "--input", "source.png", "--start", "SJ1", *extra]), \
                    patch.object(renderer, "input_files", return_value=[Path("source.png")]), \
                    patch.object(renderer, "generate_one", return_value=(Path("standard.png"), Path("main.png"), Path("detail.png"))) as generate, \
                    redirect_stdout(io.StringIO()):
                renderer.main()
                generate.assert_called_once()
                self.assertEqual(renderer.CONFIG["spec"], spec)

    def test_cli_invalid_dimensions_report_chinese_validation_error(self):
        for width, height in (("nan", "150"), ("55.001", "150"), ("300", "30")):
            stderr = io.StringIO()
            with patch("sys.argv", ["batch_generate.py", "--input", "missing.png", "--start", "SJ1", "--width-mm", width, "--height-mm", height]), redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as error:
                    renderer.main()
            self.assertEqual(error.exception.code, 2)
            self.assertRegex(stderr.getvalue(), "尺寸|宽|高|小数|比例")


if __name__ == "__main__":
    unittest.main()
