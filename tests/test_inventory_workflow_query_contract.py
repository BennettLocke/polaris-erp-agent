import unittest

from src.core.skill_engine import SkillEngine
from src.skills.inventory.workflow import InventoryWorkflow


class InventoryNaturalQueryContractTest(unittest.TestCase):
    def test_fast_inventory_extracts_spec_color_without_series(self):
        engine = object.__new__(SkillEngine)

        result = engine._extract_inventory_params("三两红色还有吗")

        self.assertEqual(result, {"intent": "inventory", "color": "红色", "product_name": "二三两"})

    def test_fast_inventory_without_warehouse_keeps_lookup_unscoped(self):
        engine = object.__new__(SkillEngine)

        result = engine._extract_inventory_params("喜悦半斤库存")

        self.assertEqual(result["intent"], "inventory")
        self.assertEqual(result["product_name"].replace(" ", ""), "喜悦半斤")
        self.assertNotIn("warehouse_id", result)

    def test_fast_inventory_extracts_warehouse_spec_and_color(self):
        engine = object.__new__(SkillEngine)

        result = engine._extract_inventory_params("查百鑫三两红色库存")

        self.assertEqual(
            result,
            {
                "intent": "inventory",
                "warehouse": "百鑫仓库",
                "warehouse_id": 2,
                "color": "红色",
                "product_name": "二三两",
            },
        )

    def test_inventory_query_passes_warehouse_filter_to_search(self):
        from unittest.mock import patch

        with patch("src.skills.inventory.workflow.get_native_db_client") as factory:
            search = factory.return_value.search_available_inventory
            search.return_value = [dict(title="【云岭】二三两", color="红色", warehouse="百鑫仓库",
                                        available_qty=12, unit="套", sku_no="SJ1")]
            result = InventoryWorkflow().execute(
                "查百鑫三两红色库存",
                {"product_name": "二三两", "color": "红色", "warehouse": "百鑫仓库", "warehouse_id": 2},
            )
        search.assert_called_once()
        query = search.call_args.args[0]
        self.assertEqual((query.size, query.color, query.warehouse_id), ("三两", "红色", 2))
        self.assertIn("二三两", query.sizes)
        self.assertIn("百鑫仓库", result["reply"])
        self.assertIn("【云岭】二三两", result["reply"])


if __name__ == "__main__":
    unittest.main()
