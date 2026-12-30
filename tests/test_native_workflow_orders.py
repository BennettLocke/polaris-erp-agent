import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from src.engine.native_db import NativeDBClient


class CapturingNativeDB(NativeDBClient):
    def __new__(cls):
        return object.__new__(cls)

    def __init__(self):
        super().__init__()
        self.queries: list[tuple[str, list]] = []

    def query(self, sql: str, params=()):
        self.queries.append((sql, list(params)))
        if "FROM sales_order" in sql:
            return [{"count": 0, "amount": 0}]
        if "COUNT" in sql:
            return [{"total": 0}]
        return []


class NativeWorkflowOrderQueryTests(unittest.TestCase):
    def test_workflow_orders_keyword_searches_card_id_and_workflow_no(self):
        db = CapturingNativeDB()

        db.workflow_orders(keyword="WF20260527173319001", page=1, page_size=20, status_filter="active")

        count_sql = db.queries[0][0]
        params = db.queries[0][1]
        self.assertIn("CAST(wo.id AS CHAR) LIKE %s", count_sql)
        self.assertIn("wo.workflow_no LIKE %s", count_sql)
        self.assertIn("%WF20260527173319001%", params)

    def test_dashboard_pending_workflow_count_matches_unfinished_order_state(self):
        db = CapturingNativeDB()

        db.dashboard_summary()

        workflow_sql = db.queries[1][0]
        self.assertIn("status <> 'completed'", workflow_sql)
        self.assertIn("(COALESCE(is_made, 0) <> 1 OR COALESCE(is_delivered, 0) <> 1)", workflow_sql)
        self.assertNotIn("status <> 'completed' OR is_made", workflow_sql)


class OrderBoardTests(unittest.TestCase):
    def test_global_summary_and_paginated_board_use_the_same_stages(self):
        import sqlite3
        from src.services.business.workflow import WorkflowService

        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        conn.row_factory = sqlite3.Row
        conn.executescript("""
            CREATE TABLE auth_user(id, display_name, username);
            CREATE TABLE sales_order(id, sales_no);
            INSERT INTO sales_order VALUES(8, 'SO8');
            CREATE TABLE workflow_order(id, status, is_made, is_delivered, is_screen_print,
                deleted_at, created_at, created_by_user_id, sales_order_id, remark);
            INSERT INTO workflow_order VALUES
                (1,'pending',0,0,0,NULL,'2020-01-01',NULL,NULL,''),
                (2,'pending',1,0,1,NULL,'2020-01-01',NULL,8,'【加急】送样'),
                (3,'pending',0,1,0,NULL,'2020-01-01',NULL,NULL,''),
                (4,'completed',0,0,1,NULL,'2020-01-01',NULL,NULL,''),
                (5,'completed',1,1,1,'deleted','2020-01-01',NULL,NULL,'');
        """)
        db = CapturingNativeDB()
        db.query = lambda sql, params=(): [
            dict(row) for row in conn.execute(sql.replace("%s", "?"), params)
        ]
        service = WorkflowService(db)
        for stage, count in (("all", 4), ("pending_make", 1), ("pending_delivery", 1), ("completed", 2)):
            result = service.order_board(keyword="", page=1, page_size=1, status_filter=stage,
                                         screen_print=False, urgent=False)
            self.assertEqual(result["total"], count)
            self.assertEqual(len(result["list"]), 1)
            self.assertEqual(result["summary"], {
                "total": 4, "pending_make": 1, "pending_delivery": 1, "completed": 2, "screen_print": 2,
            })
        result = service.order_board(keyword="", page=1, page_size=1, status_filter="all",
                                     screen_print=True, urgent=True)
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["list"][0]["sales_no"], "SO8")
        conn.execute("DELETE FROM workflow_order")
        self.assertEqual(set(db.workflow_summary().values()), {0})

    def test_uv_search_treats_wildcards_as_literal_in_count_and_page(self):
        import sqlite3

        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        conn.row_factory = sqlite3.Row
        conn.executescript("""
            CREATE TABLE auth_user(id, display_name, username);
            CREATE TABLE sales_order(id, sales_no);
            CREATE TABLE workflow_order(id, workflow_no, customer_name_snapshot, customer_phone_snapshot,
                goods_name_snapshot, color_snapshot, deleted_at, created_at, created_by_user_id, sales_order_id);
            INSERT INTO workflow_order VALUES
                (1,'UV_A','张%三',NULL,'礼盒=红',NULL,NULL,'2026',NULL,NULL),
                (2,'UVBA','张小三',NULL,'礼盒红',NULL,NULL,'2026',NULL,NULL);
        """)
        db = CapturingNativeDB()
        db.query = lambda sql, params=(): [
            dict(row) for row in conn.execute(sql.replace("%s", "?"), params)
        ]
        for keyword in ("%", "UV_A", "礼盒=红"):
            rows, total = db.workflow_orders(keyword=keyword, status_filter="all")
            self.assertEqual(total, 1)
            self.assertEqual([r["id"] for r in rows], [1])

    def test_stage_updates_flags_and_completion_in_one_transaction(self):
        from unittest.mock import MagicMock

        db = CapturingNativeDB()
        db.transaction = MagicMock()
        db._operator_user_id = lambda: 7
        cursor = db.transaction.return_value.__enter__.return_value
        cursor.rowcount = 1
        for stage, expected in [(2, (0, 0, "pending")), (4, (1, 0, "pending")), (5, (1, 1, "completed"))]:
            cursor.reset_mock()
            self.assertEqual(db.update_workflow_status(21, "stage", stage)["code"], 0)
            update, log = cursor.execute.call_args_list
            self.assertEqual(update.args[1][:3], expected)
            self.assertIn("deleted_at IS NULL", update.args[0])
            self.assertEqual(log.args[1][:3], (21, str(stage), 7))
        self.assertEqual(db.update_workflow_status(21, "stage", 3)["code"], 400)
        cursor.rowcount = 0
        self.assertEqual(db.update_workflow_status(21, "stage", 5)["code"], 409)


if __name__ == "__main__":
    unittest.main()
