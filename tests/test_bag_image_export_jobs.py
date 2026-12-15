import importlib
from pathlib import Path
import time
import unittest
from unittest.mock import Mock, patch


class BagImageExportJobsTest(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.find_spec("src.services.business.bag_image_export_jobs")
        self.assertIsNotNone(spec, "bag image jobs must be independent from giftbox export jobs")
        self.module = importlib.import_module(spec.name)
        self.service = Mock()
        self.service.preview.return_value = {"manifest_token": "manifest", "title": "泡袋", "image_count": 2}
        def export(product_id, directory, **options):
            options["progress_callback"]("images", 50, "已读取1/2张图片")
            directory.mkdir(parents=True, exist_ok=True)
            target = directory / "images.zip"
            target.write_bytes(b"test zip")
            from src.services.business.bag_image_export import BagImageExportResult
            return BagImageExportResult("SJ1234-泡袋图片.zip", target)
        self.service.export_zip.side_effect = export
        self.manager = self.module.BagImageExportJobManager(service_factory=lambda: self.service, ttl_seconds=1)
        self.addCleanup(self.manager.close)

    def ready(self, job_id):
        for _ in range(200):
            job = self.manager.get(7, job_id)
            if job["status"] in {"completed", "failed"}:
                return job
            time.sleep(.005)
        self.fail("job did not complete")

    def test_jobs_are_owned_and_use_only_bag_download_routes(self):
        job = self.manager.start(7, 12, "manifest", "request_0001")
        completed = self.ready(job["job_id"])
        self.assertEqual(completed["status"], "completed")
        self.assertEqual(completed["progress"], 100)
        self.assertNotIn("html_filename", completed)
        self.assertIn("/bag-image-export/", completed["download_url"])
        self.assertIsNone(self.manager.get(8, job["job_id"]))
        self.assertEqual(self.manager.list_snapshots(8, [job["job_id"]]), [])
        self.assertIsNone(self.manager.download(8, job["job_id"]))
        self.assertEqual(self.manager.download(7, job["job_id"]).path.read_bytes(), b"test zip")

    def test_same_request_does_not_duplicate_download_or_create_another_job(self):
        first = self.manager.start(7, 12, "manifest", "request_0002")
        self.ready(first["job_id"])
        again = self.manager.start(7, 12, "manifest", "request_0002")
        self.assertEqual(first["job_id"], again["job_id"])
        self.service.export_zip.assert_called_once()
        with self.assertRaises(ValueError):
            self.manager.start(7, 13, "manifest", "request_0002")

    def test_invalid_manifest_is_rejected_before_queuing(self):
        with self.assertRaisesRegex(ValueError, "变更"):
            self.manager.start(7, 12, "wrong", "request_0003")
        self.service.export_zip.assert_not_called()

    def test_batch_jobs_share_one_archive_and_request_identity(self):
        first = self.manager.start(7, [12, 13], 'manifest', 'request_batch')
        self.ready(first['job_id'])
        self.assertEqual(first['product_id'], 12)
        self.assertEqual(first['product_ids'], [12, 13])
        self.assertEqual(self.manager.start(7, [12, 13], 'manifest', 'request_batch')['job_id'], first['job_id'])
        self.assertEqual(self.service.export_zip.call_args.args[0], [12, 13])
        with self.assertRaises(ValueError):
            self.manager.start(7, [12, 14], 'manifest', 'request_batch')

    def test_failure_is_visible_and_never_downloadable(self):
        self.service.export_zip.side_effect = ValueError("详情图第1张下载失败")
        job = self.manager.start(7, 12, "manifest", "request_0004")
        failed = self.ready(job["job_id"])
        self.assertEqual(failed["status"], "failed")
        self.assertIn("详情图", failed["error"])
        self.assertIsNone(self.manager.download(7, job["job_id"]))

    def test_expiry_removes_only_the_job_archive(self):
        job = self.manager.start(7, 12, "manifest", "request_0005")
        completed = self.ready(job["job_id"])
        archive = self.manager.download(7, job["job_id"]).path
        with patch.object(self.module.time, "time", return_value=completed["completed_at"] + 10):
            self.assertIsNone(self.manager.get(7, job["job_id"]))
        self.assertFalse(archive.exists())

    def test_idle_jobs_expire_without_further_requests(self):
        job = self.manager.start(7, 12, "manifest", "request_idle")
        self.ready(job["job_id"])
        archive = self.manager.download(7, job["job_id"]).path
        deadline = time.monotonic() + 3
        while archive.exists() and time.monotonic() < deadline:
            time.sleep(.05)
        self.assertFalse(archive.exists())

    def test_download_opens_archive_under_the_ownership_lock(self):
        job = self.manager.start(7, 12, "manifest", "request_open")
        completed = self.ready(job["job_id"])
        self.assertIsNone(self.manager.open_download(8, job["job_id"]))
        download = self.manager.open_download(7, job["job_id"])
        try:
            with patch.object(self.module.time, "time", return_value=completed["completed_at"] + 10):
                self.manager._cleanup()
            self.assertEqual(download.stream.read(), b"test zip")
        finally:
            download.stream.close()


if __name__ == "__main__":
    unittest.main()
