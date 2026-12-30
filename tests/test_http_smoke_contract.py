import unittest

from scripts.ops.smoke_http_routes import run_smoke_tests


class HttpSmokeContractTests(unittest.TestCase):
    def test_smoke_runner_checks_core_static_and_auth_routes(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from unittest.mock import patch

        with TemporaryDirectory() as tmp:
            dist = Path(tmp) / "src/channels/http_api/admin_dist"
            (dist / "assets").mkdir(parents=True)
            (dist / "index.html").write_text('<div id="root"></div><script src="/admin/assets/test.js"></script>')
            (dist / "design-share.html").write_text('<div id="root"></div>')
            (dist / "assets/test.js").write_text("console.log(1)")
            with patch("src.channels.http_api.ADMIN_DIST_DIR", dist), patch("scripts.ops.smoke_http_routes.ROOT", Path(tmp)):
                result = run_smoke_tests()

        self.assertEqual(result["code"], 0, result)
        checked = {item["name"] for item in result["checks"]}
        self.assertIn("health", checked)
        self.assertIn("root_redirects_admin", checked)
        self.assertIn("admin_shell", checked)
        self.assertIn("admin_login_shell", checked)
        self.assertIn("design_share_shell", checked)
        self.assertIn("admin_assets", checked)
        self.assertIn("web_auth_me_unauthorized", checked)


if __name__ == "__main__":
    unittest.main()
