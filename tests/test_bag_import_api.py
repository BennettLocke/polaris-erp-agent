import io
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import MagicMock, PropertyMock, patch

from PIL import Image
from werkzeug.datastructures import FileStorage, MultiDict

from src.channels import http_api


def png():
    stream = io.BytesIO()
    Image.new("RGBA", (30, 80), "red").save(stream, "PNG")
    return stream.getvalue()


class SizedUpload(io.BytesIO):
    """Seekable size-only fixture; rejected uploads never need a large body."""

    def __init__(self, size):
        super().__init__(png())
        self.size = size

    def seek(self, offset, whence=0):
        if whence == io.SEEK_END and offset == 0:
            return super().seek(self.size)
        return super().seek(offset, whence)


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

    def sized_upload(self, sizes, *, replace=False, archive=False):
        key = "file" if replace else "archive" if archive else "files"
        suffix = "zip" if archive else "png"
        files = MultiDict((key, FileStorage(SizedUpload(size), f"{index}.{suffix}"))
                          for index, size in enumerate(sizes))
        path = "/api/product/bag-import/items/test/source" if replace else "/api/product/bag-import/batches"
        with patch.object(http_api.WorkbenchUploadRequest, "files", new_callable=PropertyMock, return_value=files):
            return self.client.post(path, data={"revision": "1", "request_id": "limit-test-123",
                                               "bag_type": "岩茶", "price": "18", "is_listed": "1"})

    def test_limits_endpoint_is_bag_specific(self):
        response = self.client.get("/api/product/bag-import/limits")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["data"], {
            "image_bytes": 100 * 1024**2, "archive_bytes": 500 * 1024**2,
            "batch_bytes": 500 * 1024**2, "image_pixels": 100_000_000, "max_files": 100,
        })

    def test_limits_endpoint_preserves_auth_permission_and_feature_guards(self):
        for name, value, status in (("_current_web_user", None, 401),
                                    ("_has_permission", False, 403), ("feature_enabled", False, 403)):
            with self.subTest(name=name), patch.object(http_api, name, return_value=value):
                self.assertEqual(self.client.get("/api/product/bag-import/limits").status_code, status)

    def test_initial_and_replacement_use_bag_validation_caps(self):
        for replace in (False, True):
            with self.subTest(replace=replace), patch.object(self.routes, "validate_source") as validate:
                self.service.replace_source.return_value = {}
                response = self.sized_upload([26 * 1024**2], replace=replace)
                self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
                self.assertEqual(validate.call_args.kwargs, {"max_bytes": 100 * 1024**2, "max_pixels": 100_000_000})

    def test_initial_and_replacement_reject_image_above_100_mib(self):
        for replace in (False, True):
            with self.subTest(replace=replace):
                response = self.sized_upload([100 * 1024**2 + 1], replace=replace)
                self.assertEqual(response.status_code, 413)
                self.assertIn("100", response.get_json()["msg"])
                self.assertIn("PNG", response.get_json()["msg"])
        self.service.create_batch.assert_not_called()
        self.service.replace_source.assert_not_called()
        self.assertFalse(any(self.service.root.glob("intake-*")))

    def test_application_sum_rejects_batch_above_500_mib(self):
        response = self.sized_upload([100 * 1024**2] * 5 + [1])
        self.assertEqual(response.status_code, 413)
        self.assertIn("500", response.get_json()["msg"])
        self.assertIn("批", response.get_json()["msg"])
        self.service.create_batch.assert_not_called()

    def test_archive_above_500_mib_is_rejected_before_opening(self):
        response = self.sized_upload([500 * 1024**2 + 1], archive=True)
        self.assertEqual(response.status_code, 413)
        self.assertIn("ZIP", response.get_json()["msg"])
        self.assertIn("500", response.get_json()["msg"])

    def test_request_envelope_cap_only_applies_to_bag_prefix(self):
        for path, size, expected in (("/api/product/bag-import/batches", 501 * 1024**2 + 1, 413),
                                     ("/api/product/bag-import/missing", 501 * 1024**2, 404),
                                     ("/api/product/upload", 26 * 1024**2, 413)):
            with self.subTest(path=path, size=size):
                response = self.client.post(path, environ_overrides={
                    "CONTENT_LENGTH": str(size), "wsgi.input": io.BytesIO(),
                    "CONTENT_TYPE": "multipart/form-data; boundary=test",
                })
                self.assertEqual(response.status_code, expected)
                if path.endswith("batches"):
                    self.assertIn("500", response.get_json()["msg"])

    def test_pixel_validation_is_400_for_replacement_not_byte_413(self):
        with patch.object(self.routes, "validate_source", side_effect=ValueError("图片像素过大，最多100000000像素")):
            response = self.sized_upload([1], replace=True)
        self.assertEqual(response.status_code, 400)
        self.assertIn("像素", response.get_json()["msg"])

    def test_zip_collection_opts_into_100_mib_members(self):
        with patch.object(self.routes.BagUploadWorkflow, "_collect_batch_images", return_value=[{"path": Path("unused")}]) as collect, \
                patch.object(self.routes, "validate_source"):
            response = self.sized_upload([1], archive=True)
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
        self.assertEqual(collect.call_args.kwargs, {"max_member_bytes": 100 * 1024**2})


if __name__ == "__main__":
    unittest.main()
