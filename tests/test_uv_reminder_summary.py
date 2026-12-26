import os
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent.parent))

from src.channels.http_api import app
from src.engine.native_db import NativeDBClient
from src.services.business.workflow import WorkflowService


class SqliteNativeDB(NativeDBClient):
    """In-memory SQLite adapter for executing NativeDBClient read queries in tests."""

    def __new__(cls):
        return object.__new__(cls)

    def __init__(self):
        super().__init__()
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self):
        self.conn.executescript(
            """
            CREATE TABLE workflow_order_log (
                id INTEGER PRIMARY KEY, workflow_order_id INTEGER, action TEXT,
                field_name TEXT, new_value TEXT, created_at TEXT
            );
            CREATE TABLE auth_user (
                id INTEGER PRIMARY KEY,
                username TEXT,
                display_name TEXT
            );
            CREATE TABLE workflow_order (
                id INTEGER PRIMARY KEY,
                workflow_no TEXT,
                customer_name_snapshot TEXT,
                goods_name_snapshot TEXT,
                color_snapshot TEXT,
                quantity NUMERIC,
                is_screen_print INTEGER DEFAULT 0,
                is_made INTEGER DEFAULT 0,
                status TEXT DEFAULT 'pending',
                remark TEXT DEFAULT '',
                created_by_user_id INTEGER,
                created_at TEXT,
                deleted_at TEXT
            );
            """
        )
        self.conn.commit()

    def query(self, sql: str, params=()):
        sqlite_sql = sql.replace("%s", "?")
        cur = self.conn.execute(sqlite_sql, list(params))
        return [dict(row) for row in cur.fetchall()]

    def close(self):
        self.conn.close()


class UvReminderSummaryApiTests(unittest.TestCase):
    def setUp(self):
        self.db = SqliteNativeDB()
        self.service = WorkflowService(self.db)
        self.client = app.test_client()
        self._seed_data()

    def tearDown(self):
        self.db.close()

    def _seed_data(self):
        self.db.conn.executemany(
            "INSERT INTO auth_user (id, username, display_name) VALUES (?, ?, ?)",
            [
                (1, "zhangsf", "张师傅"),
                (2, "lisf", ""),
            ],
        )
        # Target date for most tests: 2026-12-24
        # Today window:     [2026-12-24 00:00:00, 2026-12-25 00:00:00)
        # Yesterday window: [2026-12-23 00:00:00, 2026-12-24 00:00:00)
        # Older window:     < 2026-12-23 00:00:00
        rows = [
            # Today unmade (exact midnight boundary 00:00:00, UV in remark)
            (102, "WF20261224002", "茶业B", "半斤岩茶盒", "墨绿", 300, 0, 0, "pending", "局部UV", 1, "2026-12-24 00:00:00", None),
            # Today unmade (same timestamp as 102, smaller id -> must sort before 102!)
            (101, "WF20261224001", "茶业A", "半斤岩茶盒", "正红", 500, 0, 0, "pending", "双面uv", 1, "2026-12-24 00:00:00", None),
            # Today unmade (screen print only, no UV)
            (103, "WF20261224003", "茶业C", "一斤红茶盒", "金色", 200, 1, 0, "pending", "丝印", 2, "2026-12-24 10:15:30", None),
            # Today unmade (normal non-screen-print, no UV, end-of-day 23:59:59)
            (104, "WF20261224004", "茶业D", "二两白茶盒", "白色", 150, 0, 0, "pending", "烫金", None, "2026-12-24 23:59:59", None),
            # Today made via is_made=1
            (105, "WF20261224005", "茶业E", "岩茶礼盒", "正红", 400, 0, 1, "pending", "局部UV", 1, "2026-12-24 09:00:00", None),
            # Today made via status='completed' even though is_made=0
            (106, "WF20261224006", "茶业F", "岩茶礼盒", "正红", 600, 1, 0, "completed", "丝印", 1, "2026-12-24 11:00:00", None),
            # Today soft-deleted (must be completely ignored)
            (107, "WF20261224007", "茶业G", "删除盒", "黑色", 100, 0, 0, "pending", "UV", 1, "2026-12-24 12:00:00", "2026-12-24 12:05:00"),
            # Tomorrow exact boundary 2026-12-25 00:00:00 (must NOT be in today!)
            (108, "WF20261225001", "茶业H", "明日盒", "蓝色", 80, 0, 0, "pending", "UV", 1, "2026-12-25 00:00:00", None),
            # Yesterday unmade (exact midnight boundary 2026-12-23 00:00:00, UV in color)
            (201, "WF20261223001", "茶业Y1", "老白茶盒", "正红UV", 120, 0, 0, "pending", "", 1, "2026-12-23 00:00:00", None),
            # Yesterday unmade (23:59:59, screen print)
            (202, "WF20261223002", "茶业Y2", "大红袍盒", "红色", 240, 1, 0, "pending", "丝印", 2, "2026-12-23 23:59:59", None),
            # Yesterday made (excluded from yesterday_unmade)
            (203, "WF20261223003", "茶业Y3", "完成盒", "绿色", 100, 0, 1, "pending", "UV", 1, "2026-12-23 15:00:00", None),
            # Yesterday soft-deleted (excluded)
            (204, "WF20261223004", "茶业Y4", "删盒", "绿色", 100, 0, 0, "pending", "UV", 1, "2026-12-23 16:00:00", "2026-12-23 17:00:00"),
            # Older unmade (< 2026-12-23 00:00:00, 2026-12-22 23:59:59)
            (301, "WF20261222001", "茶业O1", "积压盒1", "黑色", 50, 0, 0, "pending", "局部UV", 1, "2026-12-22 23:59:59", None),
            # Older unmade (screen print)
            (302, "WF20261220001", "茶业O2", "积压盒2", "黑色", 60, 1, 0, "pending", "丝印", 1, "2026-12-20 08:00:00", None),
            # Older completed (excluded from older_unmade)
            (303, "WF20261220002", "茶业O3", "积压完成", "黑色", 60, 0, 0, "completed", "UV", 1, "2026-12-20 09:00:00", None),
            # Older soft-deleted (excluded)
            (304, "WF20261220003", "茶业O4", "积压删除", "黑色", 60, 0, 0, "pending", "UV", 1, "2026-12-20 10:00:00", "2026-12-21 00:00:00"),
        ]
        self.db.conn.executemany(
            """
            INSERT INTO workflow_order (
                id, workflow_no, customer_name_snapshot, goods_name_snapshot,
                color_snapshot, quantity, is_screen_print, is_made, status,
                remark, created_by_user_id, created_at, deleted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            rows,
        )
        self.db.conn.commit()

    def test_auth_missing_env_token_returns_401(self):
        with (
            patch.dict(os.environ, {"SJAGENT_AGENT_READ_TOKEN": ""}, clear=False),
            patch("src.channels.http_api.get_workflow_service", return_value=self.service),
        ):
            resp = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24",
                headers={"X-SJ-Agent-Token": "any-token"},
            )
        self.assertEqual(resp.status_code, 401)
        self.assertEqual(resp.get_json(), {"ok": False, "error": "unauthorized"})

    def test_auth_wrong_token_and_non_bearer_return_401(self):
        with (
            patch.dict(os.environ, {"SJAGENT_AGENT_READ_TOKEN": "secret-read-token"}, clear=False),
            patch("src.channels.http_api.get_workflow_service", return_value=self.service),
        ):
            resp_wrong = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24",
                headers={"X-SJ-Agent-Token": "wrong-token"},
            )
            resp_missing = self.client.get("/api/workflow/orders/uv-reminder-summary?date=2026-12-24")
            resp_non_bearer = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24",
                headers={"Authorization": "Basic secret-read-token"},
            )
        self.assertEqual(resp_wrong.status_code, 401)
        self.assertEqual(resp_missing.status_code, 401)
        self.assertEqual(resp_non_bearer.status_code, 401)

    def test_auth_accepts_x_sj_agent_token_and_bearer_and_does_not_bypass_other_workflow_routes(self):
        with (
            patch.dict(os.environ, {"SJAGENT_AGENT_READ_TOKEN": "secret-read-token"}, clear=False),
            patch("src.channels.http_api.get_workflow_service", return_value=self.service),
            patch("src.channels.http_api._current_web_user", return_value=None),
        ):
            resp_header = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )
            resp_bearer = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24",
                headers={"Authorization": "Bearer secret-read-token"},
            )
            resp_other_workflow = self.client.get(
                "/api/workflow/orders",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )

        self.assertEqual(resp_header.status_code, 200)
        self.assertTrue(resp_header.get_json()["ok"])
        self.assertEqual(resp_bearer.status_code, 200)
        self.assertTrue(resp_bearer.get_json()["ok"])
        self.assertEqual(resp_other_workflow.status_code, 401)

    def test_scope_all_counts_ordering_boundaries_and_schema(self):
        with (
            patch.dict(os.environ, {"SJAGENT_AGENT_READ_TOKEN": "secret-read-token"}, clear=False),
            patch("src.channels.http_api.get_workflow_service", return_value=self.service),
        ):
            resp = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24&scope=all",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )

        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertTrue(data["ok"])
        self.assertEqual(data["date"], "2026-12-24")
        self.assertIsInstance(data["generated_at"], int)
        self.assertEqual(data["scope"], "all")

        # Today valid: 101, 102, 103, 104 (unmade=4), 105 (is_made=1), 106 (status=completed) -> total=6, made=2, unmade=4
        # Soft-deleted 107 and tomorrow 108 are excluded.
        # Yesterday unmade: 201, 202 (203 made, 204 deleted) -> 2
        # Older unmade: 301, 302 (303 completed, 304 deleted) -> 2
        self.assertEqual(
            data["counts"],
            {
                "today_total": 6,
                "today_made": 2,
                "today_unmade": 4,
                "yesterday_unmade": 2,
                "older_unmade": 2,
            },
        )
        self.assertEqual(
            data["counts"]["today_total"],
            data["counts"]["today_made"] + data["counts"]["today_unmade"],
        )

        # Ordered by created_at ASC, id ASC (101 before 102 at identical 00:00:00)
        self.assertEqual([item["id"] for item in data["today_unmade_items"]], [101, 102, 103, 104])
        self.assertEqual([item["id"] for item in data["yesterday_unmade_items"]], [201, 202])

        # Verify exact item shape, types, created_by_name fallback, and full HH:MM:SS timestamp
        first = data["today_unmade_items"][0]
        self.assertEqual(
            first,
            {
                "id": 101,
                "workflow_no": "WF20261224001",
                "customer_name": "茶业A",
                "goods_name": "半斤岩茶盒",
                "color": "正红",
                "quantity": 500,
                "is_screen_print": 0,
                "remark": "双面uv",
                "created_by_name": "张师傅",
                "created_at": "2026-12-24 00:00:00",
            },
        )
        self.assertIsInstance(first["quantity"], int)
        self.assertIsInstance(first["is_screen_print"], int)
        third = data["today_unmade_items"][2]
        self.assertEqual(third["created_by_name"], "lisf")
        self.assertEqual(third["created_at"], "2026-12-24 10:15:30")
        self.assertEqual(third["is_screen_print"], 1)
        fourth = data["today_unmade_items"][3]
        self.assertEqual(fourth["created_by_name"], "")

    def test_scope_exclude_screen_print(self):
        with (
            patch.dict(os.environ, {"SJAGENT_AGENT_READ_TOKEN": "secret-read-token"}, clear=False),
            patch("src.channels.http_api.get_workflow_service", return_value=self.service),
        ):
            resp = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24&scope=exclude_screen_print",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )

        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertEqual(data["scope"], "exclude_screen_print")
        # Excludes 103, 106, 202, 302 (is_screen_print=1)
        self.assertEqual(
            data["counts"],
            {
                "today_total": 4,
                "today_made": 1,
                "today_unmade": 3,
                "yesterday_unmade": 1,
                "older_unmade": 1,
            },
        )
        self.assertEqual([item["id"] for item in data["today_unmade_items"]], [101, 102, 104])
        self.assertEqual([item["id"] for item in data["yesterday_unmade_items"]], [201])

    def test_scope_uv_only(self):
        with (
            patch.dict(os.environ, {"SJAGENT_AGENT_READ_TOKEN": "secret-read-token"}, clear=False),
            patch("src.channels.http_api.get_workflow_service", return_value=self.service),
        ):
            resp = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24&scope=uv_only",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )

        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertEqual(data["scope"], "uv_only")
        # Today UV: 101 (双面uv), 102 (局部UV), 105 (局部UV, made) -> total=3, made=1, unmade=2
        # Yesterday UV unmade: 201 (正红UV) -> 1
        # Older UV unmade: 301 (局部UV) -> 1
        self.assertEqual(
            data["counts"],
            {
                "today_total": 3,
                "today_made": 1,
                "today_unmade": 2,
                "yesterday_unmade": 1,
                "older_unmade": 1,
            },
        )
        self.assertEqual([item["id"] for item in data["today_unmade_items"]], [101, 102])
        self.assertEqual([item["id"] for item in data["yesterday_unmade_items"]], [201])

    def test_limit_truncates_items_but_preserves_full_counts(self):
        with (
            patch.dict(os.environ, {"SJAGENT_AGENT_READ_TOKEN": "secret-read-token"}, clear=False),
            patch("src.channels.http_api.get_workflow_service", return_value=self.service),
        ):
            resp = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24&scope=all&limit=2",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )
            resp_min = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24&limit=0",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )
            resp_max = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24&limit=999",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )

        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertEqual(data["counts"]["today_unmade"], 4)
        self.assertEqual(data["counts"]["yesterday_unmade"], 2)
        self.assertEqual([item["id"] for item in data["today_unmade_items"]], [101, 102])
        self.assertEqual([item["id"] for item in data["yesterday_unmade_items"]], [201, 202])

        # Clamping: limit=0 -> 1, limit=999 -> 50 (returns all 4 available)
        self.assertEqual(resp_min.status_code, 200)
        self.assertEqual(len(resp_min.get_json()["today_unmade_items"]), 1)
        self.assertEqual(resp_max.status_code, 200)
        self.assertEqual(len(resp_max.get_json()["today_unmade_items"]), 4)

    def test_invalid_query_params_return_400_and_default_date_uses_shanghai(self):
        with (
            patch.dict(os.environ, {"SJAGENT_AGENT_READ_TOKEN": "secret-read-token"}, clear=False),
            patch("src.channels.http_api.get_workflow_service", return_value=self.service),
            patch("src.channels.http_api._shanghai_today_str", return_value="2026-12-24"),
        ):
            resp_bad_date_fmt = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-1-1",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )
            resp_bad_date_cal = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-02-30",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )
            resp_bad_scope = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24&scope=unknown",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )
            resp_bad_limit = self.client.get(
                "/api/workflow/orders/uv-reminder-summary?date=2026-12-24&limit=abc",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )
            resp_default_date = self.client.get(
                "/api/workflow/orders/uv-reminder-summary",
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )

        self.assertEqual(resp_bad_date_fmt.status_code, 400)
        self.assertEqual(resp_bad_date_cal.status_code, 400)
        self.assertEqual(resp_bad_scope.status_code, 400)
        self.assertEqual(resp_bad_limit.status_code, 400)
        self.assertEqual(resp_default_date.status_code, 200)
        self.assertEqual(resp_default_date.get_json()["date"], "2026-12-24")


    def cycle_request(self, **query):
        with (
            patch.dict(os.environ, {"SJAGENT_AGENT_READ_TOKEN": "secret-read-token"}),
            patch("src.channels.http_api.get_workflow_service", return_value=self.service),
        ):
            return self.client.get(
                "/api/workflow/orders/uv-reminder-summary", query_string=query,
                headers={"X-SJ-Agent-Token": "secret-read-token"},
            )

    def cycle(self, slot, cutoff):
        response = self.cycle_request(slot=slot, morning_time="08:30", as_of=cutoff, limit=1)
        self.assertEqual(response.status_code, 200, response.get_json())
        data = response.get_json()
        self.assertEqual(data["date"], cutoff[:10])
        self.assertEqual(data["scope"], "uv_only")
        self.assertIn("today_made", data["counts"])
        self.assertIn("yesterday_unmade_items", data)
        return data["reminder"]

    def log(self, order, field, value, at):
        self.db.conn.execute(
            "INSERT INTO workflow_order_log VALUES(NULL, ?, 'status_update', ?, ?, ?)",
            (order, field, str(value), at),
        )

    def test_cross_midnight_cycle_replays_same_four_orders(self):
        conn = self.db.conn
        conn.executemany(
            """INSERT INTO workflow_order
               (id, customer_name_snapshot, goods_name_snapshot, color_snapshot, quantity,
                created_at, is_made, remark) VALUES (?, 'Customer', 'Box', ?, ?, ?, ?, 'UV')""",
            [(1, 'red', 10, '2026-12-01 11:00:00', 1),
             (2, '', 10, '2026-12-02 09:00:00', 1),
             (3, 'red', 20, '2026-12-02 09:00:00', 1),
             (4, None, 10.250, '2026-12-02 10:00:00', 0)],
        )
        self.log(1, "stage", 4, "2026-12-02 18:30:00")
        self.log(2, "is_made", 1, "2026-12-02 23:55:00")
        self.log(3, "stage", 4, "2026-12-03 00:05:00")
        for slot, cutoff, made, ids in [
            ("evening", "2026-12-02 18:00:00", 0, [1, 2, 3, 4]),
            ("night", "2026-12-02 21:00:00", 1, [2, 3, 4]),
            ("morning", "2026-12-03 08:30:00", 3, [4]),
        ]:
            result = self.cycle(slot, cutoff)
            self.assertEqual(result["cycle_start"], "2026-12-02 08:30:00")
            self.assertEqual(result["cycle_made"], made)
            self.assertEqual(result["unmade_total"], len(ids))
            items = result["unmade_items"]
            self.assertEqual([item["id"] for item in items], ids)
            self.assertEqual(items[-1], dict(id=4, customer_name="Customer", goods_name="Box",
                                             color="", quantity="10.25"))
            if slot == "evening":
                self.assertEqual(items[0]["quantity"], "10")

    def test_cycle_limit_and_filters(self):
        self.db.conn.executemany(
            "INSERT INTO workflow_order(id, created_at, remark, status, deleted_at) VALUES(?,?,?,?,?)",
            [(i, "2026-11-01 00:00:00", "UV", "pending", None) for i in range(17, 0, -1)]
            + [(18, "2026-10-01", "UV", "canceled", None), (19, "2026-10-01", "UV", "deleted", None),
               (20, "2026-10-01", "UV", "pending", "2026-11-01"), (21, "2026-10-01", "other", "pending", None)],
        )
        result = self.cycle("night", "2026-12-02T22:00:00")
        self.assertEqual(result["unmade_total"], 17)
        self.assertEqual([r["id"] for r in result["unmade_items"]], list(range(1, 16)))

    def test_cycle_boundaries_retries_and_delivery_undo(self):
        self.db.conn.executemany(
            "INSERT INTO workflow_order(id, created_at, remark, is_made) VALUES(?, '2026-11-01', 'UV', 1)",
            [(1,), (2,), (3,), (4,)],
        )
        self.log(1, "stage", 4, "2026-12-02 08:30:00")
        self.log(1, "stage", 5, "2026-12-02 12:00:00")
        self.log(1, "stage", 4, "2026-12-02 12:01:00")
        self.log(2, "is_made", 1, "2026-11-03 08:30:00")
        self.log(2, "is_made", 1, "2026-12-02 12:00:00")
        self.log(3, "is_delivered", 1, "2026-12-03 07:00:00")
        self.log(4, "is_made", 1, "2026-12-03 08:30:00")
        result = self.cycle("morning", "2026-12-03 08:30:00")
        self.assertEqual(result["cycle_made"], 1)
        self.assertEqual(result["unmade_total"], 0)
        self.assertEqual(result["unmade_items"], [])
        self.db.conn.execute("UPDATE workflow_order SET is_made=0 WHERE id=4")
        self.log(4, "stage", 2, "2026-12-03 08:30:00")
        result = self.cycle("morning", "2026-12-03 08:30:00")
        self.assertEqual(result["cycle_made"], 0)
        self.assertEqual(result["unmade_total"], 1)

    def test_invalid_cycle_parameters(self):
        for bad in [dict(slot="no"), dict(morning_time="24:00"), dict(as_of="2026-02-30T09:00:00"),
                    dict(date="2026-12-01")]:
            query = dict(slot="night", morning_time="08:30", as_of="2026-12-02T22:00:00")
            self.assertEqual(self.cycle_request(**(query | bad)).status_code, 400)


if __name__ == "__main__":
    unittest.main()
