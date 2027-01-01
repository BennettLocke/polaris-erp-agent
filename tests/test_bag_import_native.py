"""Native product-save integration contract for durable bag imports."""

import copy
import unittest
from unittest.mock import patch

from src.engine.native_db import NativeDBClient, _ProductModelBindingSnapshotChanged
from tests.test_native_product_models import ModelConnection, ModelCursor


class BagConnection(ModelConnection):
    def __init__(self):
        super().__init__()
        self.state.update(codes={20: "SJ1000"}, tasks={})
        self.table_present = True
        self.lock_depth = 0
        self.fail_commit = False
        self.events = []

    def cursor(self):
        return BagCursor(self)

    def commit(self):
        self.events.append(("commit", self.lock_depth))
        if self.fail_commit:
            raise RuntimeError("commit failed")
        super().commit()

    def rollback(self):
        self.events.append(("rollback", self.lock_depth))
        super().rollback()


class BagCursor(ModelCursor):
    def execute(self, sql, params=()):
        normalized = " ".join(sql.split())
        connection = self.connection
        state = connection.state
        self.rows = []
        self.rowcount = 1
        if normalized.startswith(("UPDATE product_spu SET size_label=", "SELECT id, normalized_alias",
                                  "INSERT INTO product_alias")):
            pass
        elif "GET_LOCK(" in normalized:
            connection.lock_depth += 1
            connection.events.append(("get_lock", connection.lock_depth))
            self.rows = [{"acquired": 1}]
        elif "RELEASE_LOCK(" in normalized:
            connection.events.append(("release_lock", connection.lock_depth))
            connection.lock_depth -= 1
            self.rows = [{"released": 1}]
        elif "IS_USED_LOCK(" in normalized:
            self.rows = [{"owned": int(connection.lock_depth > 0)}]
        elif "INFORMATION_SCHEMA.TABLES" in normalized.upper():
            self.rows = [{"TABLE_NAME": "bag_import_item"}] if connection.table_present else []
        elif "FROM number_sequence_setting" in normalized:
            self.rows = [{"prefix": "SJ", "start_number": 1001, "next_number": 1001,
                          "pad_width": 4, "skipped_numbers": "[]"}]
        elif "FROM bag_import_item" in normalized:
            if not connection.table_present:
                raise AssertionError("queried absent reservation table")
            self.rows = [{"id": task_id} for task_id, task in state["tasks"].items()
                         if str(task.get("reserved_code") or "").lower() == str(params[0]).lower()
                         and task.get("status", "draft") not in ("removed", "committed", "expired", "deleted")
                         and not task.get("expired")
                         and (len(params) < 2 or task_id != params[1])]
        elif normalized.startswith("UPDATE bag_import_item"):
            state["tasks"][params[0]]["status"] = "committed"
            state["tasks"][params[0]]["reserved_code"] = None
        elif normalized.startswith("SELECT id FROM product_sku WHERE sku_no="):
            self.rows = [{"id": sku} for sku, code in state["codes"].items()
                         if code.lower() == str(params[0]).lower()]
        elif normalized.startswith("SELECT sku_no FROM product_sku"):
            codes = list(state["codes"].values())
            if "REGEXP" in normalized:
                self.rows = [{"sku_no": max(codes)}] if codes else []
            else:
                self.rows = [{"sku_no": code} for code in codes if code.startswith(params[0][:-1])]
        else:
            result = super().execute(sql, params)
            if normalized.startswith("INSERT INTO product_sku"):
                state["codes"][self.lastrowid] = params[1]
            if normalized.startswith("UPDATE product_sku SET sku_no="):
                state["codes"][params[-1]] = params[0]
            return result
        connection.statements.append((normalized, tuple(params)))
        return self.rowcount


class BagImportNativeTest(unittest.TestCase):
    def setUp(self):
        self.db = object.__new__(NativeDBClient)
        self.connection = BagConnection()
        self.db._get_connection = lambda: self.connection
        self.db._ensure_number_sequence_tables = lambda: None
        self.db._sku_sequence_row = lambda *_args, **_kwargs: {
            "prefix": "SJ", "start_number": 1001, "next_number": 1001, "pad_width": 4,
            "skipped_numbers": "[]"}
        self.db.resolve_sku_id = lambda sku_id, **_kwargs: sku_id
        self.db._default_is_stock_item_for_product = lambda *_args: 1
        self.db._replace_product_media = lambda *_args, **_kwargs: None

    def payload(self, code="SJ1001"):
        return {"title": "Bag test", "product_type": "bag", "base": {
            "new_0": {"spec": "Red", "coding": code, "unit_id": 1}}}

    def reserve(self, task_id="own", code="SJ1001", **extra):
        self.connection.state["tasks"][task_id] = {
            "reserved_code": code, "status": "draft", **extra}

    def test_cm_bag_save_writes_size_search_and_aliases(self):
        payload = dict(self.payload(), title="【SJ1001】奇兰-16cm泡袋", bag_type="16cm泡袋")
        result = self.db.save_product(payload)
        self.assertEqual(result["code"], 0)
        statements = self.connection.statements
        size, = [args[0] for sql, args in statements if sql.startswith("UPDATE product_spu SET size_label=")]
        self.assertEqual(size, "奇兰-16cm泡袋")
        sku, = [args for sql, args in statements if sql.startswith("INSERT INTO product_sku")]
        self.assertIn("16cm泡袋", sku)
        self.assertIn("【SJ1001】奇兰-16cm泡袋 Red SJ1001", sku)
        names = {args[1] for sql, args in statements if sql.startswith("INSERT INTO product_alias")}
        self.assertTrue({"16厘米", "长泡袋", "16CM"} <= names)
        self.assertNotIn("15CM", names)

    def test_external_cursor_never_owns_transaction_or_runs_schema_ddl(self):
        self.reserve()
        with self.db.cursor() as lock_cursor, self.db.product_sku_number_lock(lock_cursor):
            with self.db.transaction() as cursor:
                with patch.object(self.db, "transaction", side_effect=AssertionError("nested transaction")), \
                     patch.object(self.db, "_ensure_number_sequence_tables", side_effect=AssertionError("DDL")):
                    result = self.db.save_product_in_cursor(self.payload(), cursor, bag_import_task_id="own")
                self.assertEqual(result["code"], 0)
                self.assertEqual(self.connection.commits, 0)
                self.assertFalse(self.connection.get_autocommit())
                cursor.execute("UPDATE bag_import_item SET status='committed', reserved_code=NULL WHERE id=%s", ("own",))
        self.assertEqual(self.connection.commits, 1)
        self.assertEqual(self.connection.events[-2:], [("commit", 1), ("release_lock", 1)])
        self.assertEqual(self.connection.state["tasks"]["own"]["status"], "committed")

    def test_external_cursor_commit_failure_rolls_back_product_and_task(self):
        self.reserve()
        before = copy.deepcopy(self.connection.state)
        self.connection.fail_commit = True
        with self.assertRaisesRegex(RuntimeError, "commit failed"):
            with self.db.cursor() as lock_cursor, self.db.product_sku_number_lock(lock_cursor):
                with self.db.transaction() as cursor:
                    result = self.db.save_product_in_cursor(self.payload(), cursor, bag_import_task_id="own")
                    self.assertEqual(result["code"], 0)
                    cursor.execute("UPDATE bag_import_item SET status='committed' WHERE id=%s", ("own",))
        self.assertEqual(self.connection.state, before)
        self.assertEqual(self.connection.rollbacks, 1)
        self.assertTrue(self.connection.get_autocommit())
        self.assertEqual(self.connection.events[-2:], [("rollback", 1), ("release_lock", 1)])

    def test_internal_non_import_number_generation_never_runs_lazy_ddl(self):
        del self.db._sku_sequence_row
        with self.db.cursor() as lock_cursor, self.db.product_sku_number_lock(lock_cursor):
            with self.db.transaction() as cursor:
                with patch.object(self.db, "_ensure_number_sequence_tables", side_effect=AssertionError("number DDL")), \
                     patch.object(self.db, "_ensure_system_settings_tables", side_effect=AssertionError("settings DDL")):
                    result = self.db.save_product_in_cursor(self.payload(""), cursor)
                self.assertEqual(result["code"], 0)

    def test_own_reservation_is_accepted_only_via_internal_task_argument(self):
        self.reserve()
        with self.db.cursor() as cursor:
            self.assertFalse(self.db._sku_no_available(cursor, "SJ1001"))
            self.assertTrue(self.db._sku_no_available(cursor, "SJ1001", bag_import_task_id="own"))
            self.assertFalse(self.db._sku_no_available(cursor, "SJ1001", bag_import_task_id="other"))

    def test_both_number_generators_skip_other_reservations(self):
        self.reserve(code="SJ1001")
        self.reserve("other", code="SJ1002")
        with self.db.cursor() as cursor:
            self.assertEqual(self.db._next_sku_no(cursor), "SJ1003")
            self.assertEqual(self.db._next_sku_no(cursor, compact_from_start=True), "SJ1003")
            self.assertEqual(self.db._next_sequence_code(cursor, prefix="SJ", start_number=1001,
                                                       pad_width=4), "SJ1003")

    def test_inactive_or_expired_reservations_do_not_block(self):
        for extra in ({"expired": True}, {"status": "removed"}, {"status": "committed"},
                      {"status": "expired"}, {"status": "deleted"}, {"reserved_code": None}):
            with self.subTest(extra=extra):
                self.reserve(**extra)
                with self.db.cursor() as cursor:
                    self.assertTrue(self.db._sku_no_available(cursor, "SJ1001"))

    def test_missing_table_is_not_queried_or_negatively_cached(self):
        self.connection.table_present = False
        with self.db.cursor() as cursor:
            self.assertTrue(self.db._sku_no_available(cursor, "SJ1001"))
            self.connection.table_present = True
            self.reserve()
            self.assertFalse(self.db._sku_no_available(cursor, "SJ1001"))
            self.assertFalse(self.db._sku_no_available(cursor, "SJ1001"))
        probes = [sql for sql, _ in self.connection.statements if "INFORMATION_SCHEMA.TABLES" in sql.upper()]
        self.assertEqual(len(probes), 2)

    def test_capability_cache_is_per_connection_not_a_shared_last_connection(self):
        first = self.connection
        with self.db.cursor() as cursor:
            self.assertTrue(self.db._sku_no_available(cursor, "SJ1001"))
        self.connection = second = BagConnection()
        with self.db.cursor() as cursor:
            self.assertTrue(self.db._sku_no_available(cursor, "SJ1001"))
        self.connection = first
        with self.db.cursor() as cursor:
            self.assertTrue(self.db._sku_no_available(cursor, "SJ1001"))
        for connection in (first, second):
            probes = [sql for sql, _ in connection.statements if "INFORMATION_SCHEMA.TABLES" in sql.upper()]
            self.assertEqual(len(probes), 1)

    def test_strict_conflict_returns_error_without_generating_another_code(self):
        for conflict in ("reservation", "product", "missing_code"):
            with self.subTest(conflict=conflict):
                self.connection.state["tasks"].clear()
                self.connection.state["codes"] = {20: "SJ1000"}
                if conflict == "reservation":
                    self.reserve("other")
                elif conflict == "product":
                    self.connection.state["codes"][20] = "SJ1001"
                with self.db.cursor() as lock_cursor, self.db.product_sku_number_lock(lock_cursor):
                    with self.db.transaction() as cursor, patch.object(self.db, "_next_sku_no", side_effect=AssertionError("renumbered")):
                        result = self.db.save_product_in_cursor(self.payload("" if conflict == "missing_code" else "SJ1001"),
                                                               cursor, bag_import_task_id="own")
                        self.assertIn(result["code"], (400, 409))

    def test_public_save_still_renumbers_conflict_and_ignores_payload_task_id(self):
        self.reserve()
        payload = dict(self.payload(), bag_import_task_id="own")
        result = self.db.save_product(payload)
        self.assertEqual(result["code"], 0)
        self.assertEqual(self.connection.state["codes"][result["data"]["id"]], "SJ1002")
        self.assertEqual(self.connection.commits, 1)
        self.assertEqual(self.connection.events[-2:], [("commit", 1), ("release_lock", 1)])

    def test_internal_save_requires_caller_number_lock(self):
        with self.db.transaction() as cursor:
            with self.assertRaisesRegex(ValueError, "number.*lock"):
                self.db.save_product_in_cursor(self.payload(), cursor, bag_import_task_id="own")

    def test_unresolved_numeric_spec_key_still_takes_number_lock(self):
        self.db.resolve_sku_id = lambda sku_id, **_kwargs: 20 if sku_id == 20 else None
        result = self.db.save_product({"id": 20, "title": "Bag test", "base": {"88": {"spec": "New"}}})
        self.assertEqual(result["code"], 0)
        self.assertEqual(self.connection.events[-2:], [("commit", 1), ("release_lock", 1)])

    def test_existing_sku_without_code_request_does_not_take_number_lock(self):
        result = self.db.save_product({"id": 20, "title": "Bag test", "base": {"20": {"spec": "Red"}}})
        self.assertEqual(result["code"], 0)
        self.assertEqual(self.connection.events, [("commit", 0)])

    def test_public_commit_failure_is_not_retried_and_releases_after_rollback(self):
        before = copy.deepcopy(self.connection.state)
        self.connection.fail_commit = True
        with self.assertRaisesRegex(RuntimeError, "commit failed"):
            self.db.save_product(self.payload())
        self.assertEqual(self.connection.state, before)
        self.assertEqual(self.connection.events, [
            ("get_lock", 1), ("commit", 1), ("rollback", 1), ("release_lock", 1)])

    def test_nested_lock_contexts_release_only_their_own_acquisition(self):
        with self.db.cursor() as cursor, self.db.product_sku_number_lock(cursor):
            with self.db.product_sku_number_lock(cursor):
                self.assertGreater(self.connection.lock_depth, 0)
            self.assertGreater(self.connection.lock_depth, 0)
        self.assertEqual(self.connection.lock_depth, 0)

    def test_public_snapshot_retry_is_preserved_but_internal_does_not_retry(self):
        with patch.object(self.db, "_save_product_once", side_effect=[
                _ProductModelBindingSnapshotChanged(), {"code": 0}]) as save:
            self.assertEqual(self.db.save_product(self.payload()), {"code": 0})
            self.assertEqual(save.call_count, 2)
        with patch.object(self.db, "_save_product_once", side_effect=_ProductModelBindingSnapshotChanged()) as save:
            with self.assertRaises(_ProductModelBindingSnapshotChanged):
                self.db.save_product_in_cursor(self.payload(), object(), bag_import_task_id="own")
            self.assertEqual(save.call_count, 1)


if __name__ == "__main__":
    unittest.main()
