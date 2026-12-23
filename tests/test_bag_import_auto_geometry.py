"""Automatic boundary capture must describe the exact perspective transform."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image

from scripts.render.bag_template import prepare_bag_image_v2 as prepare_script
from src.services.business import bag_import_rules as rules
from src.skills.bag_upload import workflow


class BagAutoGeometryTest(unittest.TestCase):
    def image(self):
        image = np.full((400, 200, 3), 255, dtype=np.uint8)
        image[20:380, 20:180] = [40, 120, 180]
        image[60:80, 40:160] = [210, 60, 20]
        return image

    def test_captured_four_points_are_the_points_used_for_warp(self):
        rect = np.array([[17, 11], [182, 22], [177, 388], [24, 375]], dtype=np.float32)
        with tempfile.TemporaryDirectory() as tmp:
            metadata = Path(tmp) / "geometry.json"
            image = self.image()
            with patch.object(prepare_script, "linefit_rect", return_value=rect):
                rendered, method = prepare_script.prepare(image, target_w=55, target_h=150, geometry_output=metadata)
            geometry = json.loads(metadata.read_text())
            self.assertEqual(geometry["version"], 1)
            self.assertEqual((geometry["image_width"], geometry["image_height"]), (200, 400))
            self.assertEqual(geometry["method"], method)
            recovered = np.array([[p["x"] * 199, p["y"] * 399] for p in geometry["quad_points"]], dtype=np.float32)
            np.testing.assert_array_equal(recovered, rect)
            expected = prepare_script.warp_to_target(image, recovered, target_w=55, target_h=150, ordered=True)
            np.testing.assert_array_equal(rendered, expected)

    def test_fallback_records_actual_raw_rectangle_without_changing_legacy_return(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(prepare_script, "linefit_rect", return_value=None):
            path = Path(tmp) / "geometry.json"
            rendered, method = prepare_script.prepare(self.image(), target_w=55, target_h=150, geometry_output=path)
            self.assertEqual(method, "raw")
            self.assertEqual(json.loads(path.read_text())["method"], "raw")
            self.assertEqual(rendered.shape[:2], (150, 55))
            self.assertEqual(len(prepare_script.prepare(self.image(), target_w=55, target_h=150)), 2)

    def metadata(self):
        return {"version": 1, "method": "linefit", "image_width": 200, "image_height": 400,
            "quad_points": [{"x": .1, "y": .05}, {"x": .9, "y": .06}, {"x": .88, "y": .95}, {"x": .12, "y": .94}]}

    def test_automatic_record_is_source_and_rotation_bound_and_never_clamped(self):
        item = {"source_path": "batch/task/source.png", "rotation": 90}
        metadata = self.metadata()
        record = rules.make_auto_geometry(item, metadata, (200, 400))
        points, error = rules.automatic_quad({**item, "auto_geometry": record})
        self.assertEqual(points, metadata["quad_points"])
        self.assertFalse(error)
        for changes in ({"source_path": "replacement.png"}, {"rotation": 180}):
            self.assertIsNone(rules.automatic_quad({**item, "auto_geometry": record, **changes})[0])
        metadata["quad_points"][0]["x"] = -.02
        invalid = rules.make_auto_geometry(item, metadata, (200, 400))
        points, error = rules.automatic_quad({**item, "auto_geometry": invalid})
        self.assertEqual(points, invalid["quad_points"])
        self.assertTrue(error)
        self.assertEqual(invalid["quad_points"][0]["x"], -.02)
        with self.assertRaises(ValueError):
            rules.make_auto_geometry(item, self.metadata(), (300, 400))

    def test_rotation_clears_automatic_record_but_manual_quad_is_independent(self):
        item = {"title": "大红袍", "bag_type": "岩茶", "price": 18, "is_listed": True,
            "source_path": "source.png", "rotation": 0}
        item["auto_geometry"] = rules.make_auto_geometry(item, self.metadata(), (200, 400))
        manual = [{"x": .05, "y": .05}, {"x": .95, "y": .05}, {"x": .95, "y": .95}, {"x": .05, "y": .95}]
        edited, _ = rules.edit_item(item, {"quad_points": manual})
        self.assertEqual(edited["auto_geometry"], item["auto_geometry"])
        self.assertEqual(edited["quad_points"], manual)
        rotated, _ = rules.edit_item(edited, {"rotation": 90})
        self.assertIsNone(rotated.get("auto_geometry"))
        self.assertIsNone(rotated["quad_points"])

    def test_workflow_captures_metadata_only_when_requested_and_not_manual(self):
        processor = workflow.BagUploadWorkflow()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "source.png"
            Image.new("RGB", (200, 400), "red").save(source)
            commands = []
            def command(cmd, **kwargs):
                commands.append(cmd)
                if "--target-width" in cmd:
                    prepared = Path(cmd[3]); prepared.parent.mkdir(parents=True, exist_ok=True)
                    Image.new("RGB", (55, 150), "red").save(prepared)
                    if "--geometry-output" in cmd:
                        Path(cmd[cmd.index("--geometry-output") + 1]).write_text(json.dumps(self.metadata()))
            with patch.object(workflow, "BAG_GENERATED_DIR", root / "generated"), \
                    patch.object(processor, "_run_command", side_effect=command), \
                    patch.object(processor, "_find_generated_images", return_value=(source, source)):
                for capture, manual in ((True, False), (False, False), (True, True)):
                    commands.clear()
                    assets = processor._generate_preview_assets(str(source), "SJ990099", "Test", publish_preview=False,
                        capture_geometry=capture, already_prepared=manual)
                    try:
                        self.assertEqual(assets.get("auto_geometry"), self.metadata() if capture and not manual else None)
                        self.assertEqual(any("--geometry-output" in cmd for cmd in commands), capture and not manual)
                    finally:
                        processor._cleanup_generated_assets(assets)

    def test_missing_or_malformed_sidecar_fails_before_rendering_and_cleans_attempt(self):
        processor = workflow.BagUploadWorkflow()
        for malformed in (False, True):
            with self.subTest(malformed=malformed), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                source = root / "source.png"
                Image.new("RGB", (200, 400), "red").save(source)
                def command(cmd, **kwargs):
                    if malformed:
                        metadata = Path(cmd[cmd.index("--geometry-output") + 1])
                        metadata.parent.mkdir(parents=True, exist_ok=True)
                        metadata.write_text("{broken")
                with patch.object(workflow, "BAG_GENERATED_DIR", root / "generated"), \
                        patch.object(processor, "_run_command", side_effect=command) as execute, \
                        patch.object(processor, "_find_generated_images") as images:
                    with self.assertRaisesRegex(ValueError, "自动定位信息保存失败"):
                        processor._generate_preview_assets(str(source), "SJ990099", "Test", publish_preview=False, capture_geometry=True)
                    self.assertEqual(execute.call_count, 1)
                    images.assert_not_called()
                    self.assertEqual(list((root / "generated").iterdir()), [])

    def test_missing_outline_has_actionable_manual_correction_error_for_drafts(self):
        processor = workflow.BagUploadWorkflow()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "source.png"
            Image.new("RGB", (200, 400), "white").save(source)
            with patch.object(workflow, "BAG_GENERATED_DIR", root / "generated"), \
                    patch.object(processor, "_run_command", side_effect=RuntimeError("No bag outline found.")):
                with self.assertRaisesRegex(ValueError, "手动选四点"):
                    processor._generate_preview_assets(str(source), "SJ990099", "Test", publish_preview=False, capture_geometry=True)
                with self.assertRaises(RuntimeError):
                    processor._generate_preview_assets(str(source), "SJ990099", "Test", publish_preview=False)


if __name__ == "__main__":
    unittest.main()
