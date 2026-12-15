import importlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from src.channels import http_api


class BagImageExportApiTest(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.find_spec("src.channels.http_api.bag_image_export")
        self.assertIsNotNone(spec, "bag exports need their own routes")
        self.routes = importlib.import_module(spec.name)
        self.manager = Mock()
        self.manager.start.return_value = {"job_id": "bix-" + "a" * 32, "status": "pending"}
        self.service = Mock()
        self.service.preview.return_value = {"title": "岩茶泡袋", "image_count": 2, "manifest_token": "token", "groups": []}
        for patcher in (patch.object(http_api, "_current_web_user", return_value={"id": 77, "native_user_id": 88}),
                        patch.object(http_api, "_has_permission", return_value=True),
                        patch.object(self.routes, "BagImageExportService", return_value=self.service),
                        patch.object(self.routes, "get_bag_image_export_job_manager", return_value=self.manager)):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.client = http_api.app.test_client()

    def test_preview_and_start_use_bag_only_services_and_server_account(self):
        response = self.client.get("/api/product/12/bag-image-export/preview")
        self.assertEqual(response.status_code, 200)
        self.service.preview.assert_called_once_with(12)
        response = self.client.post("/api/product/12/bag-image-export/jobs", json={"manifest_token": "token", "request_id": "request-123"})
        self.assertEqual(response.status_code, 200)
        self.manager.start.assert_called_once_with(88, 12, "token", "request-123")

    def test_auth_and_permission_guard_every_new_route_including_miniapp_header(self):
        for url in ("/api/product/12/bag-image-export/preview", "/api/product/bag-image-export/jobs?ids=bix-" + "a" * 32,
                    "/api/product/bag-image-export/jobs/bix-" + "a" * 32 + "/download"):
            with patch.object(http_api, "_current_web_user", return_value=None):
                self.assertEqual(self.client.get(url, headers={"X-SJ-Client": "miniapp"}).status_code, 401)
            with patch.object(http_api, "_has_permission", return_value=False):
                self.assertEqual(self.client.get(url).status_code, 403)
        self.manager.list_snapshots.assert_not_called()
        self.manager.download.assert_not_called()

    def test_bag_jobs_are_scoped_and_unknown_jobs_do_not_download(self):
        self.manager.list_snapshots.return_value = []
        url = "/api/product/bag-image-export/jobs?ids=bix-" + "a" * 32
        self.assertEqual(self.client.get(url).get_json()["data"], {"list": []})
        self.manager.list_snapshots.assert_called_once_with(88, ["bix-" + "a" * 32])
        self.manager.get.return_value = None
        response = self.client.get("/api/product/bag-image-export/jobs/bix-" + "a" * 32 + "/download")
        self.assertEqual(response.status_code, 404)

    def test_client_cannot_supply_urls_or_owner_or_giftbox_options(self):
        for extra in ({"urls": ["http://127.0.0.1"]}, {"owner": 1}, {"include_main_image": True}):
            response = self.client.post("/api/product/12/bag-image-export/jobs", json={"manifest_token": "token", "request_id": "request-123", **extra})
            self.assertEqual(response.status_code, 400)
        self.manager.start.assert_not_called()

    def test_batch_routes_are_guarded_and_use_server_owner(self):
        for path in ('preview', 'jobs'):
            with patch.object(http_api, '_current_web_user', return_value=None):
                self.assertEqual(self.client.post('/api/product/bag-image-export/batch/' + path, json={}, headers={'X-SJ-Client': 'miniapp'}).status_code, 401)
        response = self.client.post('/api/product/bag-image-export/batch/preview', json={'product_ids': [12, 13]})
        self.assertEqual(response.status_code, 200)
        self.service.preview.assert_called_once_with([12, 13])
        response = self.client.post('/api/product/bag-image-export/batch/jobs', json={'product_ids': [12, 13], 'manifest_token': 'token', 'request_id': 'request-123'})
        self.assertEqual(response.status_code, 200)
        self.manager.start.assert_called_once_with(88, [12, 13], 'token', 'request-123')
        self.assertEqual(self.client.post('/api/product/bag-image-export/batch/preview', json={'product_ids': [12], 'urls': ['http://localhost']}).status_code, 400)

    def test_archive_is_private_and_only_completed_jobs_download(self):
        from src.services.business.bag_image_export_jobs import BagImageDownload
        job_id = "bix-" + "a" * 32
        self.manager.get.return_value = {"status": "running"}
        self.assertEqual(self.client.get(f"/api/product/bag-image-export/jobs/{job_id}/download").status_code, 409)
        with tempfile.TemporaryDirectory() as folder:
            archive = Path(folder) / "images.zip"
            archive.write_bytes(b"ZIP")
            self.manager.get.return_value = {"status": "completed"}
            self.manager.open_download.return_value = BagImageDownload("泡袋图片.zip", archive.open("rb"))
            response = self.client.get(f"/api/product/bag-image-export/jobs/{job_id}/download")
            self.assertEqual(response.data, b"ZIP")
            self.assertIn("private", response.headers["Cache-Control"])
            self.assertIn("no-store", response.headers["Cache-Control"])
            response.close()


if __name__ == "__main__":
    unittest.main()
