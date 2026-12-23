"""Opt-in SQL checks, pinned to the disposable loopback database only."""

from contextlib import contextmanager
import os
from pathlib import Path
import threading
import unittest
from unittest.mock import patch
import uuid

import pymysql
from pymysql.cursors import DictCursor

from scripts.ops.deploy_database_schema import split_sql
from scripts.migrations.migrate_product_model_config import migrate
from scripts.migrations.migrate_product_model_cleanup import migrate as migrate_cleanup
from src.engine.native_db import NativeDBClient


ROOT = Path(__file__).resolve().parents[1]


def disposable_database():
    # Deliberately never read environment-selected database names or credentials.
    connection = pymysql.connect(host="127.0.0.1", port=13319, user="root", password="",
        database="sjagent_model_test", charset="utf8mb4", cursorclass=DictCursor, autocommit=True)
    with connection.cursor() as cursor:
        cursor.execute("SELECT DATABASE() AS name")
        if cursor.fetchone()["name"] != "sjagent_model_test":
            connection.close()
            raise AssertionError("Refusing writes outside sjagent_model_test")
    db = object.__new__(NativeDBClient)
    db._local = threading.local()
    db._local.connection = connection
    db.db_config = {"host": "127.0.0.1", "port": 13319, "name": "sjagent_model_test",
                    "user": "root", "password": "", "charset": "utf8mb4"}
    return db


@unittest.skipUnless(os.getenv("SJAGENT_RUN_BAG_IMPORT_MYSQL_TESTS") == "1",
                     "requires disposable MariaDB at 127.0.0.1:13319/sjagent_model_test")
class BagImportMysqlTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = disposable_database()
        cls.addClassCleanup(cls.db._get_connection().close)
        with cls.db.cursor() as cursor:
            for filename in ("001_product_catalog.sql", "002_business_core.sql",
                             "003_system_settings.sql", "005_product_models.sql", "006_bag_import.sql"):
                for sql in split_sql((ROOT / "database/schema" / filename).read_text(encoding="utf-8")):
                    cursor.execute(sql)
            migrate(cursor)
            migrate_cleanup(cursor)
            cursor.execute("INSERT IGNORE INTO product_unit (id,name,code,unit_type,created_at,updated_at) "
                           "VALUES (1,'Bag test unit','bagtest','sale',NOW(),NOW())")
        # All lazy DDL must run before an outer application transaction starts.
        cls.db._ensure_number_sequence_tables()
        cls.db._ensure_system_settings_tables()

    def setUp(self):
        self.task_ids = []
        self.spu_ids = []
        self.nonce = uuid.uuid4().hex
        self.code = "SJ" + str(int(self.nonce[:12], 16))

    def tearDown(self):
        with self.db.cursor() as cursor:
            for task_id in self.task_ids:
                cursor.execute("DELETE FROM bag_import_item WHERE id=%s", (task_id,))
            for spu_id in self.spu_ids:
                cursor.execute("DELETE FROM product_model_binding WHERE spu_id=%s", (spu_id,))
                cursor.execute("DELETE FROM product_media WHERE spu_id=%s", (spu_id,))
                cursor.execute("DELETE FROM product_sku WHERE spu_id=%s", (spu_id,))
                cursor.execute("DELETE FROM product_spu WHERE id=%s", (spu_id,))

    def payload(self, code=None):
        return {"title": "Bag SQL test " + self.nonce, "product_type": "bag", "base": {
            "new_0": {"coding": code or self.code, "unit_id": 1, "spec": "Red"}}}

    @contextmanager
    def allocation_transaction(self):
        with self.db.cursor() as lock_cursor, self.db.product_sku_number_lock(lock_cursor):
            with self.db.transaction() as cursor:
                yield cursor

    def reserve(self, cursor, *, code=None):
        task_id = uuid.uuid4().hex
        self.task_ids.append(task_id)
        code = code or self.code
        cursor.execute("""INSERT INTO bag_import_item
            (id,owner_id,batch_id,item_index,code,reserved_code,status,expires_at,revision,data_json,created_at,updated_at)
            VALUES (%s,9007,%s,0,%s,%s,'draft',DATE_ADD(NOW(),INTERVAL 1 HOUR),1,'{}',NOW(),NOW())""",
            (task_id, self.nonce, code, code))
        return task_id

    def test_own_reservation_commits_product_and_task_together(self):
        with self.allocation_transaction() as cursor:
            task_id = self.reserve(cursor)
        with self.allocation_transaction() as cursor:
            cursor.execute("SELECT id FROM bag_import_item WHERE id=%s FOR UPDATE", (task_id,))
            result = self.db.save_product_in_cursor(self.payload(), cursor, bag_import_task_id=task_id)
            self.assertEqual(result["code"], 0, result)
            self.spu_ids.append(result["data"]["spu_id"])
            cursor.execute("UPDATE bag_import_item SET status='committed',reserved_code=NULL WHERE id=%s", (task_id,))
        self.assertEqual(self.db.query("SELECT sku_no FROM product_sku WHERE id=%s",
                                     (result["data"]["id"],))[0]["sku_no"], self.code)
        self.assertEqual(self.db.query("SELECT status FROM bag_import_item WHERE id=%s",
                                     (task_id,))[0]["status"], "committed")

    def test_commit_failure_rolls_back_product_and_task(self):
        with self.allocation_transaction() as cursor:
            task_id = self.reserve(cursor)
        connection = self.db._get_connection()
        with patch.object(connection, "commit", side_effect=RuntimeError("forced commit failure")):
            with self.assertRaisesRegex(RuntimeError, "forced commit failure"):
                with self.allocation_transaction() as cursor:
                    result = self.db.save_product_in_cursor(self.payload(), cursor, bag_import_task_id=task_id)
                    self.assertEqual(result["code"], 0, result)
                    self.spu_ids.append(result["data"]["spu_id"])
                    cursor.execute("UPDATE bag_import_item SET status='committed',reserved_code=NULL WHERE id=%s", (task_id,))
        self.assertEqual(self.db.query("SELECT id FROM product_spu WHERE title=%s", (self.payload()["title"],)), [])
        task = self.db.query("SELECT status,reserved_code FROM bag_import_item WHERE id=%s", (task_id,))[0]
        self.assertEqual(task, {"status": "draft", "reserved_code": self.code})
        self.assertTrue(connection.get_autocommit())

    def test_other_reservation_is_rejected_not_renumbered(self):
        with self.allocation_transaction() as cursor:
            self.reserve(cursor)
        with self.assertRaisesRegex(ValueError, "conflict"):
            with self.allocation_transaction() as cursor:
                result = self.db.save_product_in_cursor(self.payload(), cursor, bag_import_task_id="other-task")
                self.assertEqual(result["code"], 409, result)
                raise ValueError("conflict")
        self.assertEqual(self.db.query("SELECT id FROM product_spu WHERE title=%s", (self.payload()["title"],)), [])

    def test_product_collision_is_explicit_and_never_renumbered(self):
        product = self.db.save_product(self.payload())
        self.assertEqual(product["code"], 0, product)
        self.spu_ids.append(product["data"]["spu_id"])
        with self.allocation_transaction() as cursor:
            task_id = self.reserve(cursor)
        with self.assertRaisesRegex(ValueError, "conflict"):
            with self.allocation_transaction() as cursor:
                result = self.db.save_product_in_cursor(self.payload(), cursor, bag_import_task_id=task_id)
                self.assertEqual(result["code"], 409, result)
                raise ValueError("conflict")
        self.assertEqual(len(self.db.query("SELECT id FROM product_spu WHERE title=%s", (self.payload()["title"],))), 1)

    def test_public_save_skips_reservation_without_internal_exemption(self):
        with self.allocation_transaction() as cursor:
            code = self.db._next_sku_no(cursor, start_number=1001, compact_from_start=True)
            task_id = self.reserve(cursor, code=code)
        payload = dict(self.payload(code), bag_import_task_id=task_id)
        result = self.db.save_product(payload)
        self.assertEqual(result["code"], 0, result)
        self.spu_ids.append(result["data"]["spu_id"])
        actual = self.db.query("SELECT sku_no FROM product_sku WHERE id=%s", (result["data"]["id"],))[0]["sku_no"]
        self.assertNotEqual(actual, code)
        self.assertEqual(self.db.query("SELECT reserved_code FROM bag_import_item WHERE id=%s", (task_id,))[0]["reserved_code"], code)

    def test_reservation_check_sees_commits_after_an_earlier_rr_snapshot(self):
        contender = disposable_database()
        self.addCleanup(contender._get_connection().close)
        with self.db.transaction() as cursor:
            cursor.execute("SELECT COUNT(*) FROM bag_import_item")
            with contender.cursor() as other, contender.product_sku_number_lock(other):
                with contender.transaction() as transaction_cursor:
                    self.reserve(transaction_cursor)
            with self.db.cursor() as lock_cursor, self.db.product_sku_number_lock(lock_cursor):
                self.assertFalse(self.db._sku_no_available(cursor, self.code))

    def test_generators_skip_active_reservation_and_accept_expired(self):
        with self.allocation_transaction() as cursor:
            code = self.db._next_sku_no(cursor, start_number=1001, compact_from_start=True)
            task_id = self.reserve(cursor, code=code)
            self.assertNotEqual(self.db._next_sku_no(cursor, start_number=1001, compact_from_start=True), code)
            self.assertFalse(self.db._sku_no_available(cursor, code))
            cursor.execute("UPDATE bag_import_item SET expires_at=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE id=%s", (task_id,))
            self.assertTrue(self.db._sku_no_available(cursor, code))

    def test_other_session_cannot_allocate_until_outer_transaction_commits(self):
        contender = disposable_database()
        self.addCleanup(contender._get_connection().close)
        with self.db.cursor() as lock_cursor, self.db.product_sku_number_lock(lock_cursor):
            with self.db.transaction() as cursor:
                task_id = self.reserve(cursor)
                result = self.db.save_product_in_cursor(self.payload(), cursor, bag_import_task_id=task_id)
                self.assertEqual(result["code"], 0, result)
                self.spu_ids.append(result["data"]["spu_id"])
                with contender.cursor() as other:
                    with self.assertRaisesRegex(ValueError, "allocation lock"):
                        with contender.product_sku_number_lock(other, timeout=0):
                            self.fail("another session acquired the allocation lock before commit")
            with contender.cursor() as other:
                with self.assertRaisesRegex(ValueError, "allocation lock"):
                    with contender.product_sku_number_lock(other, timeout=0):
                        self.fail("outer lock released too early")
        with contender.cursor() as other, contender.product_sku_number_lock(other, timeout=0):
            self.assertFalse(contender._sku_no_available(other, self.code))


if __name__ == "__main__":
    unittest.main()
