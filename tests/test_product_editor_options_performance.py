import unittest
from unittest.mock import Mock

from src.engine.native_db import NativeDBClient


class ProductEditorOptionsPerformanceTest(unittest.TestCase):
    def test_existing_product_does_not_load_unrelated_lists_or_global_media(self):
        db = object.__new__(NativeDBClient)
        row = {'id': 20, 'spu_id': 10, 'color': 'Red'}
        db.product_info = Mock(return_value={**row, 'model': {'id': 7}})
        db.product_categories = Mock(return_value=[])
        db.product_manufacturers = Mock(return_value=[])
        db.query = Mock(return_value=[row])
        db._row_to_product = lambda value: dict(value)
        db.product_media_assets = Mock(return_value=[{'url': 'current.png'}])
        db.product_list = Mock(side_effect=AssertionError('unrelated product list must not be loaded'))
        result = db.product_options(20)
        db.product_list.assert_not_called()
        db.product_info.assert_called_once_with(20)
        db.product_media_assets.assert_called_once_with(spu_id=10, sku_ids=[20], include_pending=True)
        self.assertEqual(result['data']['model'], {'id': 7})
        self.assertEqual(result['media_assets'], result['data']['media_assets'])
