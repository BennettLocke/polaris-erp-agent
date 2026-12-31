import copy
import json
import unittest
from contextlib import contextmanager
from src.services.business import model_render as render


class DB:
    row = None
    logs = 0

    @contextmanager
    def transaction(self):
        yield self

    cursor = transaction

    def execute(self, query, args):
        if "INSERT INTO system_setting_log" in query:
            self.logs += 1
        elif query.startswith("UPDATE system_setting"):
            self.row = {"setting_value": args[0]}
        elif query.startswith("INSERT INTO system_setting") and not self.row:
            self.row = {"setting_value": args[1]}

    def fetchone(self):
        return self.row


class TestGlobalRender(unittest.TestCase):
    def test_calibration_status_only_uses_closed_and_ignores_manual_and_removed_colors(self):
        closed = dict(state="confirmed", lighting="11223344", material=1, image="abababab",
                      center=[475, 525], radius=87, target="#121212", seen="#111111", value="#123456")
        inner = dict(closed, lighting="deadbeef", material=2, value="#654321")
        config = dict(version=2, material_indices=[1, 2], sku_colors=dict.fromkeys("1234", "#123456"),
                      material_colors={"1": {"2": "#654321"}},
                      samples={"1": {"closed": closed, "open": inner},
                               "2": {"closed": dict(closed, state="manual")},
                               "3": {"closed": dict(closed, value="#333333")},
                               "4": {"closed": closed}})

        class Page:
            def query(self, sql, args):
                return [{"spu_id": args[0], "model_config": json.dumps(config), "sku_ids": "1,2,3"},
                        {"spu_id": args[1], "model_config": None, "sku_ids": "4"}]

        self.assertEqual(render.calibration_sources(Page(), "462,463"), {"462": [["11223344"]]})
        with self.assertRaises(ValueError):
            render.calibration_sources(Page(), "462,other")

    def test_revision_and_recovery(self):
        db = DB()
        base = render.read(db)
        self.assertEqual(base["current"]["settings"]["reflection"]["mode"], "soft")
        self.assertEqual(base["current"]["settings"]["environment"], render.DEFAULT["settings"]["environment"])
        raw = copy.deepcopy(base["current"])
        raw["settings"]["exposure"] = .9
        raw["settings"]["motion"] = {"spin": False}
        raw["settings"]["reflection"]["mode"] = "follow"
        raw["settings"]["lights"][0]["type"] = "spot"
        raw["settings"]["lights"][1]["enabled"] = False
        raw["settings"]["lights"][2]["url"] = "invalid"
        payload = dict(action="publish", revision=0, profile=raw)
        state = render.publish(db, payload, 1)
        self.assertEqual(render.read(db), state)
        self.assertNotIn("motion", state["current"]["settings"])
        self.assertNotIn("invalid", json.dumps(state))
        self.assertEqual([l["enabled"] for l in state["current"]["settings"]["lights"]], [True, False, True])
        self.assertEqual(state["current"]["settings"]["environment"]["type"], "RoomEnvironment")
        self.assertEqual(db.logs, 1)
        with self.assertRaises(render.Conflict):
            render.publish(db, payload, 1)
        restored = render.publish(db, dict(action="rollback", revision=1), 1)
        self.assertEqual(restored["current"], base["current"])
        self.assertEqual(restored["previous"], state["current"])
        self.assertEqual(db.logs, 2)

    def test_invalid(self):
        for key, value in (("lights", [{}]*7), ("fill", None), ("view", {}), ("exposure", float("nan")),
                           ("exposure", True), ("fillSky", "invalid"), ("reflection", {"mode": "remote"})):
            raw = copy.deepcopy(render.DEFAULT)
            raw["settings"][key] = value
            with self.assertRaises(ValueError):
                render.normalize(raw)
        with self.assertRaises(ValueError):
            render.normalize({"version": 9})

    def test_disabled_lamps_cannot_light_a_dark_profile(self):
        raw = copy.deepcopy(render.DEFAULT)
        settings = raw["settings"]
        for source in [*settings["lights"], settings["fill"], settings["reflection"]]:
            source["enabled"] = False
        with self.assertRaises(ValueError):
            render.normalize(raw)

    def test_shadow_profile_round_trip_and_legacy(self):
        raw = copy.deepcopy(render.DEFAULT)
        settings = raw["settings"]
        self.assertEqual([l["type"] for l in settings["lights"]], ["spot", "point", "point"])
        self.assertFalse(settings["shadows"]["enabled"])
        custom = dict(enabled=True, type="PCF", mapSize=1024, opacity=.24, radius=3, bias=-.002, normalBias=.02)
        settings["shadows"] = custom
        self.assertEqual(render.normalize(raw)["settings"]["shadows"], dict(custom, enabled=False))
        for field, bad in (("type", "VSM"), ("mapSize", 1234), ("mapSize", 2048.0), ("radius", -1),
                           ("bias", 1), ("normalBias", -1), ("opacity", 1.1), ("enabled", 1)):
            settings["shadows"] = dict(custom, **{field: bad})
            with self.assertRaises(ValueError):
                render.normalize(raw)
        del settings["shadows"]
        self.assertFalse(render.normalize(raw)["settings"]["shadows"]["enabled"])
