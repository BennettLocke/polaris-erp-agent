import json
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import pytest

from design_orders import storage
from design_orders.archive import sha
from design_orders.studio_archive import StudioArchive
from design_orders.test_archive import setup
from scripts.ops import migrate_studio_archive_to_oss as migration
from scripts.ops.oss_uploader import OSSUploader


@pytest.fixture
def oss(monkeypatch):
    objects = {}

    def put(data, remote_path, content_type):
        directory, random_id, filename = remote_path.split("/")
        assert directory == "design_archive" and UUID(random_id).version == 4
        assert filename == sha(data)+".png" and content_type == storage.PNG
        url = storage.DOMAIN+"/"+remote_path
        objects[url] = data
        return {"url": url}

    monkeypatch.setattr("src.core.config.get_config", lambda: SimpleNamespace(
        oss_config=dict(bucket="sjscw", domain=storage.DOMAIN)))
    monkeypatch.setattr(OSSUploader, "upload_bytes", Mock(side_effect=put))
    monkeypatch.setattr("requests.get", Mock(side_effect=lambda url, **kw:
        SimpleNamespace(status_code=200, content=objects[url])))
    return objects


@pytest.fixture
def history(tmp_path):
    archive, draft, png = setup(tmp_path)
    batch = archive.start("a", draft)
    archive.upload("a", batch["batchId"], "frontArt", png)
    archive.publish("a", "甲", batch)
    source = archive.put(b"project", "application/octet-stream")
    with archive.connection(True) as c:
        c.execute("INSERT INTO studio_upload VALUES('old','a',0,?)", (json.dumps(source),))
    (archive.files/"old.vectorcraft").write_bytes(b"old")
    return archive, png


def test_dry_run_retry_and_cleanup(history, oss):
    archive, png = history
    args = ["--archive-dir", str(archive.root)]
    original = set(archive.files.iterdir())
    with archive.connection() as c:
        before = c.execute("SELECT manifest FROM design_version").fetchone()[0]
    migration.main(args+["--dry-run"])
    assert not oss and original == set(archive.files.iterdir())
    migration.main(args)
    migration.main(args)
    assert list(oss.values()) == [png] and original == set(archive.files.iterdir())
    migration.main(args+["--cleanup-local"])
    migration.main(args+["--cleanup-local"])
    assert list(archive.files.iterdir()) == [archive.files/sha(b"glb")]
    with archive.connection() as c:
        assert c.execute("SELECT manifest FROM design_version").fetchone()[0] == before
    spec = json.loads(before)["resources"]["frontFlat"]
    assert archive.valid(spec) and archive.download_target(spec).read() == png


@pytest.mark.parametrize("failure", ["status", "size", "sha", "rerun"])
def test_failed_get_never_deletes(history, oss, monkeypatch, failure):
    archive, png = history
    files = set(archive.files.iterdir())
    if failure == "rerun":
        migration.migrate(archive.root)
    response = SimpleNamespace(status_code=403 if failure == "status" else 200,
        content=png if failure == "status" else png[:-1] if failure == "size" else bytes(len(png)))
    monkeypatch.setattr("requests.get", Mock(return_value=response))
    with pytest.raises(ValueError, match="verification"):
        migration.migrate(archive.root, cleanup_local=True)
    assert files == set(archive.files.iterdir())
    with archive.connection() as c:
        assert c.execute("SELECT COUNT(*) FROM object_storage").fetchone()[0] == int(failure == "rerun")


def test_optional_source_and_immutable_snapshot(tmp_path, oss):
    _, _, png = setup(tmp_path)
    store = StudioArchive(tmp_path)
    upload = store.stage("a", png, storage.PNG)
    assert store.stage("a", png, storage.PNG)["url"] == upload["url"]
    assert list(oss.values()) == [png] and not (store.files/sha(png)).exists()
    body = dict(requestId="x", productCode="SKU", templateId="id", designRevision="v",
                faces=dict(front=upload["uploadId"]))
    receipt = store.publish_studio("a", "甲", body, dict(customerId=1, name="客户"))
    manifest = store.snapshot(receipt["versionId"])["manifest"]
    assert "source" not in manifest and "url" not in manifest["resources"]["face_front"]
