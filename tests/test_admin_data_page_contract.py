from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


class AdminDataPageContractTest(unittest.TestCase):
    def test_admin_navigation_exposes_data_page(self):
        app_source = (ROOT / "apps" / "admin" / "src" / "App.tsx").read_text(encoding="utf-8")

        self.assertIn('"data"', app_source)
        self.assertIn('{ key: "data", label: "经营数据"', app_source)
        self.assertRegex(app_source, r'label: "数据与系统",\s*items: \[\s*\{ key: "data"')
        self.assertIn('data: { title: "经营数据"', app_source)
        self.assertIn("<DataPage />", app_source)

    def test_data_page_api_and_component_contract(self):
        root = ROOT / "apps/admin/src"
        app = (root / "App.tsx").read_text(encoding="utf-8")
        source = (root / "components/business/data/data-page.tsx").read_text(encoding="utf-8")
        self.assertIn('item.key !== "data" || canViewData', app)
        self.assertIn('route === "data" && canViewData', app)
        self.assertIn('selectedRoute === "data" && !canViewData', app)
        self.assertIn("/api/analytics/cockpit", source)
        for label in ("已核成本覆盖率", "销售回款参考", "厂家未建账", "经营趋势", "设计稿转化", "工单履约"):
            self.assertIn(label, source)


if __name__ == "__main__":
    unittest.main()
