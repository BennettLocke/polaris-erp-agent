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
        self.assertEqual(len(state["current"]["settings"]["lights"]), 2)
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
