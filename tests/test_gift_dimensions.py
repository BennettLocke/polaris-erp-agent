import sqlite3
import unittest
from contextlib import contextmanager
from decimal import Decimal

from src.services.business.gift_dimensions import list_gift_dimensions, save_gift_dimensions


class TestDB:
    def __init__(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.create_function("NOW", 0, lambda: "updated")
        self.db.executescript("""
            CREATE TABLE product_spu(id INTEGER PRIMARY KEY, title, product_type, default_category_id,
                length_mm, width_mm, height_mm, updated_at, deleted_at);
            CREATE TABLE product_category(id, name);
            CREATE TABLE product_sku(spu_id, id, sku_no, deleted_at);
            INSERT INTO product_spu(id,title,product_type) VALUES
                (1,'A','gift_box'),(2,'B','gift_box'),(3,'C','bag'),(4,'D','gift_box');
            INSERT INTO product_sku VALUES (1,1,'SJ1',NULL),(1,2,'SJ2',NULL),
                (2,3,'SJ3',NULL),(3,4,'SJ4',NULL),(4,5,'SJ5','deleted');
        """)

    def query(self, sql):
        return self.db.execute(sql).fetchall()

    @contextmanager
    def transaction(self):
        with self.db:
            yield self

    def execute(self, sql, args):
        self.cursor = self.db.execute(sql.replace("%s", "?").replace("FOR UPDATE", ""),
                                      [float(v) if isinstance(v, Decimal) else v for v in args])

    def fetchone(self):
        return self.cursor.fetchone()


def change(spu_id, dims, previous=None):
    return {"id": spu_id, "dimensions_mm": dims, "previous_mm": previous}


class GiftDimensionsTest(unittest.TestCase):
    def setUp(self):
        self.db = TestDB()
        self.addCleanup(self.db.db.close)

    def test_group_write_retry_and_clear(self):
        items = list_gift_dimensions(self.db)
        self.assertEqual(len(items), 2)
        self.assertEqual(items[1]["codes"], ["SJ1", "SJ2"])
        dims = [350, 223, 72.25]
        for _ in range(2):
            save_gift_dimensions(self.db, [change(1, dims)])
        self.assertEqual(list_gift_dimensions(self.db)[1]["dimensions_mm"], dims)
        save_gift_dimensions(self.db, [change(1, None, dims)])
        self.assertIsNone(list_gift_dimensions(self.db)[1]["dimensions_mm"])

    def test_invalid_changes(self):
        for value in ([], [1, 2], [0, 5, 2], [True, 10, 2], [0.001, 1, 1], ["35", 5, 7]):
            with self.assertRaises(ValueError):
                save_gift_dimensions(self.db, [change(1, value)])
        with self.assertRaises(ValueError):
            save_gift_dimensions(self.db, [{"id": 1, "previous_mm": None}])

    def test_atomic_on_conflict_non_gift_and_missing_sku(self):
        for invalid in (change(2, [8, 8, 8], [5, 5, 5]), change(3, [2, 2, 2]), change(4, [2, 2, 2])):
            with self.assertRaises(ValueError):
                save_gift_dimensions(self.db, [change(1, [10, 10, 10]), invalid])
            self.assertIsNone(list_gift_dimensions(self.db)[1]["dimensions_mm"])
