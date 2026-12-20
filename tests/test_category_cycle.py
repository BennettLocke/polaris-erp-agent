from collections import Counter
from datetime import datetime, timezone, timedelta
import unittest
from unittest.mock import patch, Mock

from src.services.business import category_cycle as cycle


class CategoryCycleTest(unittest.TestCase):
    def test_beijing(self):
        start = datetime(2026,12,14,0,tzinfo=timezone(timedelta(hours=8)))
        for hour, n in [(0,0),(8,0),(9,1),(11,1),(12,2),(16,2),(17,3),(23,3),(24,4)]:
            self.assertEqual(cycle.current_slot(start + timedelta(hours=hour)), cycle.current_slot(start)+n)
        self.assertEqual(cycle.current_slot(start) % 28, 0)

    def test_weeks(self):
        for w in range(10):
            counts = Counter(cycle.scheduled_digit(i+w*28) for i in range(28))
            self.assertEqual(counts.pop(None), 8)
            self.assertEqual(counts, {i: 2 for i in range(10)})
            self.assertEqual(cycle.scheduled_digit(w*28), w*3 % 10)

    def test_multiple_rounds_and_exposure(self):
        codes = {1:"SJ103", 2:"SJ113", 3:"SJ123", 4:"SJ124"}
        self.assertEqual(cycle.rank(codes, {}, {1:2, 2:0, 3:4}, 4)[:2], [2,4])
        history, turns = {}, []
        for slot in range(280):
            order = cycle.rank(codes, history, {2:slot}, slot)
            self.assertEqual(sorted(order), [1,2,3,4])
            first = order[0]
            history[first] = history.get(first,(0,0))[0]+1, slot
            if first != 4:
                turns.append(first)
        for index in range(0,len(turns)-2,3):
            self.assertEqual(sorted(turns[index:index+3]), [1,2,3])
        self.assertTrue(all(a!=b for a,b in zip(turns, turns[1:])))

    def test_empty_and_compensation(self):
        self.assertEqual(cycle.rank({}, {}, {}, 0), [])
        self.assertEqual(cycle.rank({1:'A3',2:'A5'}, {}, {1:10}, 2), [2,1])
        self.assertEqual(cycle.rank({1:'A3',2:'A5',3:'A3'}, {}, {}, 2), [1,2,3])

    def test_off(self):
        db = Mock()
        db.query.return_value = [{"enabled":0}]
        self.assertIsNone(cycle.category_page(db, 2, 1, 20, 0, 0))
        db.query.assert_called_once()

    def test_pinned_after_delisting(self):
        db = Mock()
        db.grouped_products_by_ids.side_effect = lambda ids,n: ([dict(spu_id=i) for i in ids],n)
        with patch.object(cycle, "enabled", return_value=True), patch.object(cycle,"current_slot",return_value=11), \
                patch.object(cycle,"eligible",return_value=[2,3,4,5]), \
                patch.object(cycle,"snapshot",return_value=[1,2,3,4,5]):
            items, total, meta = cycle.category_page(db, 2, 2, 2, 10, 2)
            self.assertEqual([p["spu_id"] for p in items], [3,4])
            self.assertEqual(total,4)
            self.assertGreater(meta.pop("cycle_ttl"), 0)
            self.assertEqual(meta, dict(cycle_slot=10,cycle_cursor=4,cycle_more=True))

    def test_invalid_events(self):
        db = Mock()
        with patch.object(cycle,'snapshot',return_value=[1]):
            for index in (-1,1,True,None):
                self.assertFalse(cycle.record(db,2,cycle.current_slot(),'abc123456789',[dict(position=index,seen=True)]))
        db.transaction.assert_not_called()
