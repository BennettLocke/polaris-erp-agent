import unittest

from src.engine.product_model_config import project_config, validate_config


class MultiMaterialConfigTest(unittest.TestCase):
    def config(self, **overrides):
        return dict(version=2, asset_id=7, material_indices=[0, 2],
                    sku_colors={"new_0": "#abcdef"}, default_sku_key="new_0",
                    camera_direction=None, default_pose="open", **overrides)

    def test_multiple_indices_save_and_project(self):
        config = self.config()
        saved = validate_config(config, {"id": 7, "materials": [{"index": 0}, {"index": 2}]}, {"new_0": "21"})
        self.assertEqual(saved["material_indices"], [0, 2])
        self.assertEqual(saved["sku_colors"], {"21": "#ABCDEF"})
        self.assertNotIn("material_index", saved)
        self.assertEqual(project_config(saved, ["21"]), saved)

    def test_per_material_mapping_and_visibility(self):
        asset = {"id": 7, "materials": [{"index": 0}, {"index": 2}]}
        original = self.config(material_colors={"new_0": {"2": "#aabbcc"}})
        saved = validate_config(original, asset, {"new_0": "21"})
        self.assertEqual(saved["material_colors"], {"21": {"2": "#AABBCC"}})
        self.assertEqual(project_config(saved, ["21"]), saved)
        self.assertNotIn("material_colors", project_config(saved, []))
        self.assertNotIn("material_colors", project_config(dict(saved,material_indices=[]), ["21"]))
        for bad in ({"new_0":{"3":"#123456"}},{"new_0":{"0":"bad"}},{"other":{"2":"#abcdef"}},[],None):
            with self.assertRaises(ValueError):
                validate_config(self.config(material_colors=bad), asset, {"new_0": "21"})

    def test_samples_are_private_and_follow_the_actual_sku_and_material(self):
        asset = {"id": 7, "materials": [{"index": 0}, {"index": 2}]}
        point = dict(image="abc11111", lighting="def22222", center=[501, 539], radius=87,
                     target="#FD601E", seen="#F96932", value="#F34400", material=2, state="confirmed")
        config = self.config(material_colors={"new_0": {"2": "#f34400"}},
                             samples={"new_0": {"closed": point}})
        saved = validate_config(config, asset, {"new_0": "21"})
        self.assertEqual(project_config(saved, ["21"], include_samples=True)["samples"]["21"]["closed"], point)
        self.assertNotIn("samples", project_config(saved, ["21"]))
        self.assertNotIn("samples", project_config(saved, [], include_samples=True))
        self.assertNotIn("samples", project_config(dict(saved, material_colors={}), ["21"], include_samples=True))
        for invalid in (dict(center=[True, 0]), dict(center=[1, 1001]), dict(image="https://other"),
                        dict(target="red"), dict(radius=0), dict(url="x"), dict(state="invalid")):
            config["samples"]["new_0"]["closed"] = point | invalid
            with self.assertRaises(ValueError):
                validate_config(config, asset, {"new_0": "21"})

    def test_invalid_indices_rejected(self):
        for indices in ([0, 0], [True], [-1], [99], [2.0], "0", None):
            with self.subTest(indices=indices), self.assertRaises(ValueError):
                config = self.config()
                config["material_indices"] = indices
                validate_config(config, {"id": 7, "materials": [{"index": 0}, {"index": 2}]}, {"new_0": "21"})

    def test_legacy_shape_remains_readable(self):
        legacy = self.config()
        legacy.pop("material_indices")
        legacy.update(version=1, material_index=2)
        saved = validate_config(legacy, {"id": 7, "materials": [{"index": 2}]}, {"new_0": "21"})
        self.assertEqual(project_config(saved, ["21"])["material_index"], 2)

    def test_reset_selection_can_keep_colors_for_replacement(self):
        config = self.config()
        config["material_indices"] = []
        saved = validate_config(config, {"id": 7, "materials": []}, {"new_0": "21"})
        self.assertEqual(saved["material_indices"], [])
