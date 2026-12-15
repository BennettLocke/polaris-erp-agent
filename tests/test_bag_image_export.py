"""Image-only exports must not use giftbox generation or mutate product media."""
import importlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile

from PIL import Image


def image_bytes(color="red", format="PNG"):
    out = io.BytesIO()
    Image.new("RGB", (32, 64), color).save(out, format)
    return out.getvalue()


class BagImageExportTest(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.find_spec("src.services.business.bag_image_export")
        self.assertIsNotNone(spec, "bubble bags need an independent image-only export service")
        self.module = importlib.import_module(spec.name)
        self.product = {"id": 12, "spu_id": 3, "product_type": "bubble_bag", "title": "SJ1959 大红袍",
                        "main_images_list": ["https://assets.example/main.png"],
                        "detail_image_urls": ["https://assets.example/detail-2.png", "https://assets.example/detail-1.png"]}
        self.products = Mock()
        self.products.db.query.return_value = []
        self.products.info.return_value = self.product
        self.assets = [
            {"spu_id": 3, "media_type": "main_image", "url": "https://assets.example/main.png", "sort_order": 0},
            {"spu_id": 3, "media_type": "color_image", "url": "https://assets.example/color.png", "sku_color": "黄色", "sort_order": 0},
            {"spu_id": 3, "media_type": "detail_image", "url": "https://assets.example/detail-1.png", "sort_order": 1},
            {"spu_id": 3, "media_type": "detail_image", "url": "https://assets.example/detail-2.png", "sort_order": 0},
        ]
        self.products.media_assets.return_value = self.assets
        self.fetch = Mock(side_effect=lambda url: image_bytes("red" if "main" in url else "blue"))
        self.service = self.module.BagImageExportService(product_service=self.products, image_fetcher=self.fetch)

    def test_manifest_is_scoped_ordered_and_does_not_download(self):
        result = self.service.preview(12)
        self.assertEqual(result["image_count"], 4)
        self.assertEqual([g["key"] for g in result["groups"]], ["main", "color", "detail"])
        self.assertEqual([i["url"] for i in result["groups"][-1]["images"]], self.product["detail_image_urls"])
        self.products.media_assets.assert_called_once_with(spu_id=3, include_pending=False, limit=1000)
        self.fetch.assert_not_called()

    def test_zip_contains_only_original_images_in_saved_order(self):
        preview = self.service.preview(12)
        with tempfile.TemporaryDirectory() as directory:
            result = self.service.export_zip(12, Path(directory), manifest_token=preview["manifest_token"])
            with zipfile.ZipFile(result.path) as archive:
                self.assertEqual(archive.namelist(), ["主图/01-主图.jpg", "颜色图/01-黄色.jpg", "详情图/01-1-详情图.jpg", "详情图/01-2-详情图.jpg", "详情图/02-1-详情图.jpg", "详情图/02-2-详情图.jpg"])
                for name in archive.namelist():
                    with Image.open(io.BytesIO(archive.read(name))) as image:
                        self.assertEqual(image.format, 'JPEG')
            self.assertIn("SJ1959", result.filename)
            self.assertIn("泡袋图片", result.filename)
        self.assertFalse(self.products.save.called)

    def test_detail_slices_reconstruct_all_original_pixels_for_odd_height(self):
        original = Image.new('RGBA', (17, 65))
        original.putdata([(x % 255, x // 17, 5, 123) for x in range(17 * 65)])
        encoded = io.BytesIO(); original.save(encoded, 'PNG')
        self.fetch.side_effect = lambda url: encoded.getvalue()
        with tempfile.TemporaryDirectory() as directory:
            result = self.service.export_zip(12, directory)
            with zipfile.ZipFile(result.path) as archive:
                top = archive.read('详情图/01-1-详情图.jpg')
                bottom = archive.read('详情图/01-2-详情图.jpg')
                self.assertEqual(top, self.module.jpeg_bytes(original.crop((0, 0, 17, 32))))
                self.assertEqual(bottom, self.module.jpeg_bytes(original.crop((0, 32, 17, 65))))

    def test_batch_folders_are_unique_and_no_nested_archives(self):
        second = dict(self.product, id=13, spu_id=4)
        self.products.info.side_effect = lambda value: self.product if value == 12 else second
        self.products.media_assets.return_value = []
        manifest = self.service.preview([12, 13])
        with tempfile.TemporaryDirectory() as directory:
            result = self.service.export_zip([12, 13], directory, manifest_token=manifest['manifest_token'])
            with zipfile.ZipFile(result.path) as archive:
                roots = {name.split('/')[0] for name in archive.namelist()}
                self.assertEqual(len(roots), 2)
                self.assertTrue(all(name.endswith('.jpg') for name in archive.namelist()))
        self.assertFalse(self.products.save.called)

    def test_batch_rejects_giftboxes_invalid_sizes_and_duplicate_spu(self):
        for ids in ([], [12] * 21, ['12'], [True]):
            with self.assertRaises(ValueError):
                self.service.preview(ids)
        with self.assertRaisesRegex(ValueError, '同款'):
            self.service.preview([12, 13])
        self.product['product_type'] = 'gift_box'
        with self.assertRaisesRegex(ValueError, '泡袋'):
            self.service.preview([12])

    def test_giftboxes_and_untyped_products_are_rejected(self):
        for kind in ("gift_box", "service", "", None):
            self.product["product_type"] = kind
            with self.subTest(kind=kind), self.assertRaisesRegex(ValueError, "泡袋"):
                self.service.preview(12)
        self.product["product_type"] = "bag"
        self.assertEqual(self.service.preview(12)["product_id"], 12)

    def test_pending_inactive_and_other_product_assets_cannot_leak(self):
        self.assets.extend([
            {"spu_id": 4, "media_type": "detail_image", "url": "https://assets.example/other.png"},
            {"spu_id": None, "media_type": "pending", "url": "https://assets.example/pending.png"},
            {"spu_id": 3, "media_type": "detail_image", "is_active": 0, "url": "https://assets.example/inactive.png"}])
        self.assertEqual(self.service.preview(12)["image_count"], 4)

    def test_duplicate_urls_are_removed_and_empty_color_group_is_omitted(self):
        self.assets[1]["url"] = self.assets[0]["url"]
        self.assertEqual([g["key"] for g in self.service.preview(12)["groups"]], ["main", "detail"])

    def test_missing_main_or_detail_is_explicit(self):
        self.product["main_images_list"] = []
        self.products.media_assets.return_value = []
        with self.assertRaisesRegex(ValueError, "主图"):
            self.service.preview(12)
        self.product["main_images_list"] = ["https://assets.example/main.png"]
        self.product["detail_image_urls"] = []
        with self.assertRaisesRegex(ValueError, "详情图"):
            self.service.preview(12)

    def test_inactive_media_is_not_restored_from_stale_sku_urls(self):
        self.products.db.query.return_value = [{"url": self.product["detail_image_urls"][0]}]
        self.assets = [asset for asset in self.assets if asset["url"] != self.product["detail_image_urls"][0]]
        self.products.media_assets.return_value = self.assets
        result = self.service.preview(12)
        self.assertEqual(len(result["groups"][-1]["images"]), 1)

    def test_download_rejects_untrusted_hosts_before_network_access(self):
        with patch.object(self.module, "_trusted_image_hosts", return_value={"img.513sjbz.com"}), patch.object(self.module.socket, "getaddrinfo") as dns:
            with self.assertRaisesRegex(ValueError, "存储"):
                self.module.download_saved_image("https://attacker.example/image.png")
            dns.assert_not_called()

    def test_synthetic_sku_fallback_cannot_override_deleted_media(self):
        deleted = self.product["main_images_list"][0]
        self.products.db.query.return_value = [{"url": deleted}]
        self.products.media_assets.return_value = [asset for asset in self.assets if asset["url"] != deleted] + [
            {"spu_id": 3, "media_type": "color_image", "source": "sku_image", "url": deleted}]
        with self.assertRaisesRegex(ValueError, "主图"):
            self.service.preview(12)

    def test_legacy_oss_tombstones_match_normalized_cdn_urls(self):
        self.product["detail_image_urls"] = ["https://img.513sjbz.com/deleted.png", "https://img.513sjbz.com/current.png"]
        self.products.db.query.return_value = [{"url": "https://513sjbz.oss-cn-beijing.aliyuncs.com/deleted.png"}]
        self.products.media_assets.return_value = self.assets[:2]
        result = self.service.preview(12)
        self.assertEqual([image["url"] for image in result["groups"][-1]["images"]], ["https://img.513sjbz.com/current.png"])

    def test_changed_manifest_is_rejected_before_any_download(self):
        preview = self.service.preview(12)
        self.product["detail_image_urls"].reverse()
        with tempfile.TemporaryDirectory() as directory, self.assertRaisesRegex(ValueError, "变更"):
            self.service.export_zip(12, Path(directory), manifest_token=preview["manifest_token"])
        self.fetch.assert_not_called()

    def test_bad_image_or_failed_download_never_leaves_a_successful_zip(self):
        for failure in (b"<html>not an image</html>", OSError("connection failed")):
            self.fetch.side_effect = failure if isinstance(failure, Exception) else None
            self.fetch.return_value = failure
            with tempfile.TemporaryDirectory() as directory:
                with self.assertRaisesRegex(ValueError, "主图|图片"):
                    self.service.export_zip(12, Path(directory))
                self.assertFalse(list(Path(directory).glob("*.zip")))

    def test_extension_is_detected_from_real_bytes_not_filename(self):
        self.fetch.side_effect = lambda url: image_bytes(format="JPEG")
        with tempfile.TemporaryDirectory() as directory:
            result = self.service.export_zip(12, Path(directory))
            with zipfile.ZipFile(result.path) as archive:
                self.assertTrue(all(name.endswith('.jpg') for name in archive.namelist()))
                self.assertEqual(archive.read('主图/01-主图.jpg'), image_bytes(format='JPEG'))

    def test_transparency_is_composited_on_white_for_jpeg(self):
        transparent = Image.new('RGBA', (8, 8), (0, 0, 0, 0))
        with Image.open(io.BytesIO(self.module.jpeg_bytes(transparent))) as result:
            self.assertEqual(result.mode, 'RGB')
            self.assertEqual(result.getpixel((0, 0)), (255, 255, 255))

    def test_batch_failure_discards_partial_archive_and_names_product(self):
        second = dict(self.product, id=13, spu_id=4)
        self.products.info.side_effect = lambda value: self.product if value == 12 else second
        self.products.media_assets.return_value = []
        manifest = self.service.preview([12, 13])
        self.fetch.side_effect = OSError('offline')
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, 'SJ1959'):
                self.service.export_zip([12, 13], directory, manifest_token=manifest['manifest_token'])
            self.assertEqual(list(Path(directory).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
