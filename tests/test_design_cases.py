"""Case file lifetime tests. Optional SQL tests use loopback and a fake OSS only."""
from io import BytesIO
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid
import zipfile

from PIL import Image
from werkzeug.datastructures import FileStorage

from src.services.business import design_cases as lib


class PublicStartTests(unittest.TestCase):
    def setUp(self):
        from unittest.mock import Mock
        self.cases = lib.DesignCases(Mock())
        self.cases.public_categories = Mock(return_value=[
            dict(id=5, parent_id=0, label="泡袋案例", parent_name=None),
            dict(id=13, parent_id=10, label="肉桂", parent_name="礼盒案例")])
        self.cases.public_list = Mock(return_value=dict(list=[{"token":"one"}], next_cursor="9:12"))
        self.cases.db.query.return_value = [dict(id=10, public_id="one", weight=9, title="test")]

    def test_default_and_child(self):
        result = self.cases.public_start({})
        self.assertEqual(result["parent_id"], 10)
        self.assertEqual(result["page"]["next_cursor"], "9:12")
        self.cases.public_list.assert_called_with(dict(category_id=10, keyword=""))
        self.cases.public_start(dict(parent_id="10", category_id="13", keyword="茶"))
        self.cases.public_list.assert_called_with(dict(category_id=13, keyword="茶"))
        self.cases.public_start(dict(parent_id="5", category_id="13"))
        self.cases.public_list.assert_called_with(dict(category_id=5, keyword=""))

    def test_version_invalidation(self):
        args = dict(parent_id="10", version=self.cases.public_start({})["version"])
        self.assertTrue(self.cases.public_start(args)["unchanged"])
        self.cases.public_list.assert_called_once()
        for field, value in [("public_id","two"),("weight",99),("title","new")]:
            with patch.dict(self.cases.db.query.return_value[0], {field:value}):
                self.assertIn("page", self.cases.public_start(args))
        self.cases.db.query.return_value.clear()
        self.cases.public_categories.return_value.clear()
        self.assertEqual(self.cases.public_start(args)["page"]["list"], [])


def png():
    stream = BytesIO()
    Image.new("RGBA", (920, 460), (255, 0, 0, 180)).save(stream, "PNG")
    stream.seek(0)
    return stream


class SourceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.enterContext(patch.object(lib, "TEMP", Path(tmp.name)))

    def test_conversion_discards_source_even_on_error(self):
        for good in [True, False]:
            upload = FileStorage(png(), filename="肉桂.png" if good else "肉桂.eps")
            if good:
                name, w, h, jpg, thumb = lib.convert(upload)
                self.assertEqual((name, w, h), ("肉桂", 920, 460))
                self.assertEqual(Image.open(BytesIO(jpg)).format, "JPEG")
                self.assertEqual(Image.open(BytesIO(thumb)).size, (600, 300))
            else:
                with self.assertRaises(lib.CaseError):
                    lib.convert(upload)
            self.assertTrue(upload.stream.closed)
            self.assertFalse(list(lib.TEMP.iterdir()))

    def test_size_and_crash_cleanup(self):
        with patch.object(lib, "MAX_BYTES", 10), self.assertRaises(lib.CaseError):
            lib.convert(FileStorage(png(), filename="test.png"))
        for name in ("job-active", "other", "job-aborted"):
            path = lib.TEMP / name
            path.mkdir()
            if name != "job-active":
                os.utime(path, (0, 0))
        lib.reap_sources()
        self.assertEqual({p.name for p in lib.TEMP.iterdir()}, {"job-active", "other"})


class Store:
    fail_delete = fail_second = False

    def __init__(self):
        self.objects = {}

    def put_object(self, path, content, headers):
        assert not list(lib.TEMP.iterdir()), "source remains on disk during upload"
        assert headers["x-oss-object-acl"] == "private"
        assert path.endswith(".bin") and headers["Content-Type"] == "application/octet-stream"
        assert lib.cipher().decrypt(content[:12], content[12:], path.encode()).startswith(b"\xff\xd8")
        if self.fail_second and path.endswith("thumb.bin"):
            raise OSError("temporary outage")
        self.objects[path] = content

    def delete_object(self, path):
        if self.fail_delete:
            raise OSError("temporary outage")
        self.objects.pop(path, None)

    def get_object(self, path):
        return BytesIO(self.objects[path])


@unittest.skipUnless(os.getenv("SJAGENT_RUN_CASE_MYSQL_TESTS") == "1", "requires disposable database")
class SqlTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from scripts.ops.deploy_database_schema import split_sql
        from tests.test_bag_import_mysql import disposable_database
        db = cls.db = disposable_database()
        cls.addClassCleanup(db._get_connection().close)
        schema = Path(__file__).resolve().parents[1] / "database/schema/007_design_cases.sql"
        for _ in range(2):
            for sql in split_sql(schema.read_text(encoding="utf-8")):
                db.execute(sql)

    def setUp(self):
        from src.channels import http_api
        self.user = dict(id=1111, role="admin")
        self.enterContext(patch.object(http_api, "_current_web_user", side_effect=lambda: self.user))
        self.enterContext(patch("src.channels.http_api.design_cases.get_native_db_client", return_value=self.db))
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.enterContext(patch.object(lib, "TEMP", Path(tmp.name)))
        self.store = Store()
        self.enterContext(patch.object(lib, "cipher", return_value=lib.AESGCM(os.urandom(32))))
        self.enterContext(patch.object(lib, "bucket", return_value=self.store))
        self.client = http_api.app.test_client()
        self.service = lib.DesignCases(self.db, 1111)
        self.category = self.service.category(dict(name=uuid.uuid4().hex))["id"]
        self.addCleanup(self.cleanup)

    def cleanup(self):
        self.db.execute("DELETE FROM design_case WHERE category_id=%s", (self.category,))
        self.db.execute("DELETE FROM design_case_category WHERE id=%s", (self.category,))
        self.db.execute("DELETE FROM design_case_asset WHERE owner_id=1111")

    def upload(self):
        res = self.client.post("/api/cases/drafts", data={"file": (png(), "水仙.png")})
        self.assertEqual(res.status_code, 200, res.json)
        return res.json["data"]

    def test_save_edit_download_replace_delete(self):
        draft = self.upload()
        self.user = dict(id=222, role="staff")
        self.assertEqual(self.client.get(draft["url"]).status_code, 404)
        body = dict(draft_id=draft["draft_id"], category_id=self.category, title="新年/水仙")
        self.assertEqual(self.client.post("/api/cases", json=body).status_code, 409)
        self.assertEqual(self.client.post("/api/cases/categories", json={"name":"x"}).status_code, 403)
        self.user = dict(id=1111, role="admin")
        for _ in range(2):
            saved = self.client.post("/api/cases", json=body).json["data"]
        self.client.delete("/api/cases/drafts/" + draft["draft_id"])
        self.assertEqual(len(self.store.objects), 2)
        self.assertEqual(self.client.get(saved["url"]).mimetype, "image/jpeg")
        self.assertEqual(self.client.get("/api/cases", query_string={"keyword": saved["code"]}).json["data"]["total"], 1)
        self.assertEqual(self.client.delete(f"/api/cases/categories/{self.category}").status_code, 409)
        archive = self.client.post("/api/cases/download", json={"ids":[saved["id"]]})
        with zipfile.ZipFile(BytesIO(archive.data)) as z:
            self.assertEqual(z.namelist(), [saved["code"]+"-新年_水仙.jpg"])
        archive.close()
        url = f"/api/cases/{saved['id']}"
        moved = self.client.patch(url, json={"category_id": self.category})
        self.assertEqual(moved.json["data"]["title"], body["title"])
        self.db.execute("UPDATE design_case_asset SET created_at=NOW()-INTERVAL 2 DAY WHERE id=%s",
                        (draft["draft_id"],))
        self.service.sweep()
        self.assertEqual(self.client.get(saved["url"]).status_code, 200)
        body["draft_id"] = self.upload()["draft_id"]
        self.assertEqual(self.client.patch(url, json=body).status_code, 200)
        self.assertEqual(self.client.get(saved["url"]).status_code, 404)
        self.assertEqual(len(self.store.objects), 2)
        self.assertEqual(self.client.delete(url).status_code, 200)
        self.assertFalse(self.store.objects)

    def test_expiry_failure_and_retry(self):
        first = self.upload()
        self.store.fail_delete = True
        with self.assertLogs(lib.log, level="ERROR"):
            self.client.delete("/api/cases/drafts/" + first["draft_id"])
        self.assertEqual(self.client.get(first["url"]).status_code, 404)
        self.store.fail_delete = False
        self.service.sweep()
        self.assertFalse(self.store.objects)
        self.store.fail_second = True
        with self.assertRaises(OSError):
            self.service.draft(FileStorage(png(), filename="test.png"))
        self.assertFalse(self.store.objects)
        self.store.fail_second = False
        second = self.upload()
        self.db.execute("UPDATE design_case_asset SET created_at=NOW()-INTERVAL 25 HOUR WHERE id=%s",
                        (second["draft_id"],))
        self.assertEqual(self.client.get(second["url"]).status_code, 404)
        self.service.sweep()
        self.assertFalse(self.store.objects)

    def test_no_web_auth_bypass(self):
        self.user = None
        self.assertEqual(self.client.get("/api/cases", headers={"X-SJ-Client":"miniapp"}).status_code, 401)
        self.user = dict(id=222, role="customer")
        self.assertEqual(self.client.get("/api/cases/categories").status_code, 403)

    def test_category_disabled_and_failed_save_keep_draft(self):
        route = "/api/cases/categories/" + str(self.category)
        draft = self.upload()
        body = dict(title="水仙", category_id=self.category, draft_id=draft["draft_id"])
        self.assertEqual(self.client.patch(route, json={"is_active": False}).status_code, 200)
        self.assertEqual(self.client.post("/api/cases", json=body).status_code, 400)
        self.assertEqual(self.client.get(draft["url"]).status_code, 200)
        self.assertEqual(self.client.patch(route, json={"is_active": True}).status_code, 200)
        self.assertEqual(self.client.post("/api/cases", json=body).status_code, 200)
        result = self.client.get("/api/cases/categories").json["data"]
        self.assertEqual(next(r["count"] for r in result["list"] if r["id"] == self.category), 1)

    def test_publication(self):
        draft = self.upload()
        item = self.service.save(dict(draft_id=draft["draft_id"], category_id=self.category, title="测试案例"))
        listing = "/api/mini/cases/list?keyword=" + item["code"]
        image = self.client.get(listing).json["data"]["list"][0]
        self.assertNotIn(draft["draft_id"], str(image))
        self.assertEqual(self.client.get(image["url"]).mimetype, "image/jpeg")
        self.assertEqual(self.client.get(image["thumbnail_url"]).mimetype, "image/jpeg")
        categories = "/api/mini/cases/categories"
        self.assertIn(self.category, [g["id"] for g in self.client.get(categories).json["data"]["list"]])
        self.service.category({"is_active": False}, self.category)
        self.assertEqual(self.client.get(image["url"]).status_code, 404)
        self.assertFalse(self.client.get(listing).json["data"]["list"])
        self.service.category({"is_active": True}, self.category)
        self.service.save(dict(draft_id=self.upload()["draft_id"], category_id=self.category, title="新图"), item["id"])
        self.assertEqual(self.client.get(image["url"]).status_code, 404)
        self.assertEqual(len(self.client.get(listing).json["data"]["list"]), 1)

    def test_public_pages(self):
        for n in range(21):
            item = self.service.save(dict(draft_id=self.upload()["draft_id"], category_id=self.category, title="测试案例"))

        args = dict(category_id=self.category, keyword="测试")
        page = self.service.public_list(args)
        self.assertEqual(len(page["list"]), 20)
        last = self.service.public_list(dict(args, before_id=page["next_cursor"]))
        self.assertEqual(len(last["list"]), 1)
        self.assertNotIn(last["list"][0], page["list"])
        self.assertFalse(last["next_cursor"])

    def test_wrong_object_and_tampering_rejected(self):
        from cryptography.exceptions import InvalidTag
        asset = self.upload()["draft_id"]
        content = self.store.objects[lib.key(asset)]
        self.store.objects[lib.key(asset, True)] = content
        self.store.objects[lib.key(asset)] = content[:-1] + bytes([content[-1] ^ 1])
        for small in (True, False):
            with self.assertRaises(InvalidTag):
                self.service.image(asset, small)
        self.service.discard(asset)
        self.assertFalse(self.store.objects)
