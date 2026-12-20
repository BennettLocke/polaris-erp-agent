import unittest

from src.services.business.bag_import_rules import edit_item
from src.services.business.listing_terms import (
    apply_bag_terms, check_supplier, cost_value, gift_suppliers, resolve_gift_supplier, sync_bag_binding,
)
from tests.test_supplier_accounts import Store


class ListingTests(unittest.TestCase):
    def test_optional_cost(self):
        for value in (None, ""):
            self.assertIsNone(cost_value(value))
        for value in (True, -1, 0, "1.432", "nan", "1e3", "100000000"):
            with self.assertRaises(ValueError):
                cost_value(value)
        self.assertEqual(cost_value("15.50"), 15.5)

    def test_series(self):
        db = Store()
        with db.transaction() as cur:
            form = dict(title="【喜悦】一斤")
            resolve_gift_supplier(cur, form)
            self.assertEqual(form["supplier"], 7)
            with self.assertRaises(ValueError):
                resolve_gift_supplier(cur, dict(title=form["title"], supplier=8))
            cur.execute("UPDATE product_spu SET default_supplier_id=8 WHERE id=2")
            self.assertEqual(gift_suppliers(cur)["喜悦"], 0)
            with self.assertRaises(ValueError):
                resolve_gift_supplier(cur, form)
            cur.execute("INSERT INTO supplier_series(series_key,supplier_id,updated_at) VALUES ('gift:喜悦',8,1)")
            self.assertEqual(gift_suppliers(cur)["喜悦"], 8)
            cur.execute("UPDATE party SET status='inactive' WHERE id=8")
            with self.assertRaises(ValueError):
                check_supplier(cur, 8)

    def test_bag_terms(self):
        item = dict(title="水仙", bag_type="岩茶", price=18, is_listed=True)
        edited, render = edit_item(item, {"cost_price": "8.30", "supplier": "7"})
        self.assertFalse(render)
        unit = dict(price=18, cost_price=0)
        payload = dict(base={"new_0": dict(unit={"new_0": unit})})
        apply_bag_terms(payload, edited)
        self.assertEqual(payload["default_supplier_id"], 7)
        self.assertEqual(unit, dict(price=18, cost_price=8.3))

    def test_sj(self):
        units = [dict(cost_price=n) for n in [9, 10]]
        payload = dict(base={str(i): dict(unit={"1": u}) for i,u in enumerate(units)})
        item = dict(target_product={"id":1}, cost_price=None, supplier=0)
        apply_bag_terms(payload, item)
        self.assertNotIn("default_supplier_id", payload)
        self.assertEqual(units[1]["cost_price"],10)
        apply_bag_terms(payload, dict(item, cost_price=8,supplier=8))
        self.assertEqual([u["cost_price"] for u in units],[9,8])
        db = Store()
        db.conn.create_function("NOW",0,lambda:1)
        with db.transaction() as cur:
            cur.execute("INSERT INTO supplier_series(series_key,supplier_id,updated_at) VALUES ('spu:3',7,1)")
            sync_bag_binding(cur,3,8,1)
            cur.execute("SELECT supplier_id FROM supplier_series WHERE series_key='spu:3'")
            self.assertEqual(cur.fetchone()["supplier_id"],8)
