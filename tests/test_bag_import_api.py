import io
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import MagicMock, patch

from PIL import Image

from src.channels import http_api


def png():
    stream = io.BytesIO()
    Image.new("RGBA", (30, 80), "red").save(stream, "PNG")
    return stream.getvalue()


class BagImportApiTest(unittest.TestCase):
    def setUp(self):
        from src.channels.http_api import bag_import
        self.routes = bag_import
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.service = MagicMock()
        self.service.root = Path(self.folder.name)
        self.service.create_batch.return_value = {"id": "test", "items": []}
        for patcher in (
            patch.object(http_api, "_current_web_user", return_value={"id": 77, "native_user_id": 88}),
            patch.object(http_api, "_has_permission", return_value=True),
            patch.object(http_api, "feature_enabled", return_value=True),
            patch.object(bag_import, "get_bag_import_service", return_value=self.service),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.client = http_api.app.test_client()

    def upload(self, **changes):
        data = {"request_id": "batch-test-123", "bag_type": "岩茶", "price": "18", "is_listed": "1",
                "files": [(io.BytesIO(png()), "奇兰.png"), (io.BytesIO(png()), "水仙.png")]}
        data.update(changes)
        return self.client.post("/api/product/bag-import/batches", data=data)

    def test_multiselect_creates_drafts_only_and_cleans_intake(self):
        self.assertEqual(self.upload().status_code, 200)
        args = self.service.create_batch.call_args.args
        self.assertEqual(args[0], 88)
        self.assertEqual([item["filename"] for item in args[3]], ["奇兰.png", "水仙.png"])
        self.assertFalse(any(self.service.root.glob("intake-*")))
        self.service.request_commit.assert_not_called()

    def test_zip_and_images_cannot_be_mixed(self):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as archive:
            archive.writestr("image.png", png())
        response = self.upload(archive=(io.BytesIO(stream.getvalue()), "images.zip"))
        self.assertEqual(response.status_code, 400)
        self.service.create_batch.assert_not_called()

    def test_valid_zip_extracts_pngs_without_missing_output_directory(self):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as archive:
            archive.writestr("folder/奇兰.png", png())
        response = self.upload(files=[], archive=(io.BytesIO(stream.getvalue()), "images.zip"))
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
        self.assertEqual(len(self.service.create_batch.call_args.args[3]), 1)
        self.assertFalse(self.service.create_batch.call_args.args[3][0].get("error"))

    def test_ownership_is_server_derived_and_preview_is_private(self):
        self.service.asset_path.return_value = self.service.root / "source.png"
        self.service.asset_path.return_value.write_bytes(png())
        response = self.client.get("/api/product/bag-import/items/test/files/source")
        self.assertEqual(response.status_code, 200)
        self.assertIn("private", response.headers["Cache-Control"])
        self.service.asset_path.assert_called_once_with(88, "test", "source")

    def test_no_permission_and_feature_disabled_do_not_invoke_service(self):
        for name in ("_has_permission", "feature_enabled"):
            with self.subTest(name=name), patch.object(http_api, name, return_value=False):
                self.assertEqual(self.client.get("/api/product/bag-import/batches").status_code, 403)
        self.service.list_batches.assert_not_called()

    def test_invalid_form_and_partial_png_errors(self):
        self.assertEqual(self.upload(price="-1").status_code, 400)
        self.assertEqual(self.upload(files=[(io.BytesIO(b"bad"), "wrong.png")]).status_code, 200)
        self.assertTrue(self.service.create_batch.call_args.args[3][0]["error"])


if __name__ == "__main__":
    unittest.main()
