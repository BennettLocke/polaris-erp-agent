"""Use real SQLite transactions and Studio auth. No external services are called."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import Mock

import pytest

from design_orders import storage
from design_orders.archive import Rejected, sha
from design_orders.studio_archive import StudioArchive
from tests import test_studio, test_studio_layers
from tests.test_studio_layers import image

# Reuse the real auth and HTTP fixtures without registering a suite-wide plugin.
client = test_studio.client
publishing = test_studio.publishing
upload = test_studio_layers.upload


def item(data, **kw):
    return {"sha256": sha(data), "bytes": len(data), "purpose": "design", **kw}


def test_prepare_endpoint_and_publish_timings(publishing, upload, caplog):
    caplog.set_level("INFO")
    data = image()
    batch = {
        "items": [
            item(data, key="private-key"),
            item(data, key="other", width=24),
            item(image((25, 20))),
        ]
    }
    path = "designs/prepare"
    assert publishing(path, headers={}, json=batch).status_code == 400
    assert (
        publishing(path, headers={"X-Studio-Device": "b" * 32}, json=batch).status_code
        == 401
    )
    assert all(r["needed"] for r in publishing(path, json=batch).json["data"]["items"])
    original = upload(data, session=None)
    prepared = publishing(path, json=batch)
    a, b, miss = prepared.json["data"]["items"]
    assert not a["needed"] and a["uploadId"] != original.json["data"]["uploadId"]
    assert a["uploadId"] == b["uploadId"] and b["duplicateOf"] == 0
    assert (a["width"], a["height"], a["key"]) == (24, 16, "private-key")
    assert miss["needed"] and "uploadId" not in miss
    assert prepared.json == publishing(path, json=batch).json
    body = {
        "customerId": 1,
        "templateId": "spu:9",
        "designRevision": "v",
        "requestId": "p",
        "productCode": "X",
        "faces": {"front": a["uploadId"], "bagFront": b["uploadId"]},
    }
    published = publishing("designs/publish", json=body)
    for response in (original, prepared, published):
        assert response.status_code == 200
        header = response.headers["X-SJ-Timing"]
        fields = dict(kv.split("=") for kv in header.split(","))
        assert set(fields) == {
            "auth",
            "read_body",
            "validate",
            "oss",
            "erp",
            "local",
            "lock_wait",
            "lock_hold",
        }
        assert all(value.isdecimal() for value in fields.values())
        assert header in caplog.text
    assert all(
        token not in caplog.text
        for token in ("private-key", sha(data), a["uploadId"], a["url"])
    )
    for invalid in [
        [],
        [item(data, bytes=True)],
        [item(data, sha256="x")],
        [item(data, filename="x.sj")],
        [item(data, purpose="source")],
        [item(data, mime="image/jpeg")],
        [item(data)] * 257,
    ]:
        assert publishing(path, json={"items": invalid}).status_code == 400


@pytest.fixture
def archive(tmp_path, monkeypatch):
    put = Mock(
        side_effect=lambda data, digest: (
            f"{storage.DOMAIN}/design_archive/{'a' * 32}/{digest}.png"
        )
    )
    monkeypatch.setattr(storage, "upload", put)
    return StudioArchive(tmp_path)


def test_only_verified_same_actor_purpose_and_object(archive):
    data = image()

    def lookup(actor="a", session="s", **kw):
        return archive.prepare(actor, {"items": [item(data, **kw)]}, session)["items"][
            0
        ]

    with archive.connection(True) as c:
        storage.register(
            c, item(data, mime=storage.PNG), storage.upload(data, sha(data))
        )
    # Neither a bare index row nor an old receipt constitutes proof.
    archive.receipt("a", item(data, mime=storage.PNG, width=24, height=16))
    assert lookup()["needed"]
    broken = bytearray(data)
    broken[-13] ^= 1
    with pytest.raises(Rejected):
        archive.stage("a", bytes(broken), storage.PNG)
    archive.stage("a", data, storage.PNG)
    assert not lookup()["needed"]
    assert lookup("b") == {"needed": True, "sha256": sha(data)}
    for wrong in [{"bytes": len(data) + 1}, {"width": 25}, {"height": 17}]:
        assert lookup(**wrong)["needed"]
    proof = {"purpose": "proof3d", "requestId": "p"}
    assert lookup(**proof)["needed"]
    archive.stage(
        "a", data, storage.PNG, proof_request="p", session_id="s", checksum=sha(data)
    )
    assert lookup(session="t", **proof)["needed"]
    assert lookup(**dict(proof, requestId="q"))["needed"]
    with pytest.raises(Rejected) as err:
        lookup(proofSession="t", **proof)
    assert err.value.status == 403
    hit = lookup(**proof)
    assert not hit["needed"] and "url" not in hit and "proof_session" not in hit
    old = lookup()["uploadId"]
    body = {
        "requestId": "p",
        "productCode": "X",
        "templateId": "id",
        "designRevision": "v",
        "faces": {"front": old},
        "proof3d": {
            "version": 1,
            "faces": {"front": {"mode": "rgba", "artUploadId": hit["uploadId"]}},
        },
    }
    with pytest.raises(Rejected) as err:
        archive.publish_studio("a", "甲", body, CUSTOMER, session_id="t")
    assert err.value.status == 403
    assert (
        archive.publish_studio("a", "甲", body, CUSTOMER, session_id="s")["versionNo"]
        == 1
    )
    with archive.connection(True) as c:
        c.execute("UPDATE studio_upload SET expires=0")
    assert lookup()["uploadId"] != old
    with archive.connection(True) as c:
        storage.register(
            c,
            item(data, mime=storage.PNG),
            f"{storage.DOMAIN}/design_archive/{'b' * 32}/{sha(data)}.png",
        )
    assert lookup()["needed"]


def test_concurrent_stage_and_prepare(archive):
    data = image()
    with ThreadPoolExecutor(6) as pool:
        uploads = list(
            pool.map(lambda _: archive.stage("a", data, storage.PNG), range(6))
        )
        batch = {"items": [item(data)] * 3}
        results = list(pool.map(lambda _: archive.prepare("a", batch, "s"), range(6)))
    storage.upload.assert_called_once_with(data, sha(data))
    assert len({r["url"] for r in uploads}) == 1
    assert len({i["uploadId"] for r in results for i in r["items"]}) == 1
    with archive.connection() as c:
        assert c.execute("SELECT COUNT(*) FROM studio_upload").fetchone()[0] == 7


def draft(archive):
    ids = [
        archive.stage("a", image((n, 16)), storage.PNG)["uploadId"] for n in (24, 25)
    ]
    return {
        "requestId": "one",
        "productCode": "X",
        "templateId": "id",
        "designRevision": "v",
        "faces": {"front": ids[0], "back": ids[1]},
        "render3d": ids[0],
    }


CUSTOMER = {"customerId": 1, "name": "客户"}


def test_erp_outside_lock_batch_lookup_and_rollback(archive, monkeypatch):
    body = draft(archive)

    def erp():
        with sqlite3.connect(archive.db, timeout=0) as other:
            other.execute("BEGIN IMMEDIATE")
        raise RuntimeError("ERP")

    with pytest.raises(RuntimeError, match="ERP"):
        archive.publish_studio("a", "甲", body, CUSTOMER, product_preview=erp)
    with archive.connection() as c:
        assert not c.execute("SELECT * FROM design_batch").fetchall()
    with monkeypatch.context() as patch:
        patch.setattr(
            archive, "append_version", Mock(side_effect=RuntimeError("write"))
        )
        with pytest.raises(RuntimeError, match="write"):
            archive.publish_studio("a", "甲", body, CUSTOMER)
    batches = []
    locations = storage.locations

    def trace(c, specs):
        batches.append((c.in_transaction, len(specs)))
        return locations(c, specs)

    monkeypatch.setattr(storage, "locations", trace)
    monkeypatch.setattr(archive, "object_url", Mock(side_effect=AssertionError))
    result = archive.publish_studio("a", "甲", body, CUSTOMER)
    assert batches == [(False, 2), (True, 2)]
    assert result == archive.publish_studio("a", "甲", body, erp, product_preview=erp)


def test_concurrent_publish_rechecks_base_and_receipt(archive):
    body = draft(archive)
    barrier = Barrier(2)

    def publish(payload):
        def preview():
            barrier.wait(timeout=5)

        try:
            return archive.publish_studio(
                "a", "甲", payload, CUSTOMER, product_preview=preview
            )
        except Rejected as exc:
            return exc.status

    with ThreadPoolExecutor(2) as pool:
        first, replay = pool.map(publish, [body, body])
        assert first == replay
        update = dict(body, orderId=first["orderId"], baseVersionId=first["versionId"])
        results = list(
            pool.map(publish, [dict(update, requestId=r) for r in ("two", "three")])
        )
    assert results.count(409) == 1
    with archive.connection() as c:
        assert c.execute("SELECT COUNT(*) FROM design_version").fetchone()[0] == 2


@pytest.mark.parametrize("change,status", [("expires=0", 410), ("actor='b'", 403)])
def test_local_checks_before_lock_and_ticket_recheck(
    archive, monkeypatch, change, status
):
    data = image()
    spec = archive.put(data, storage.PNG)
    uid = archive.receipt("a", spec)["uploadId"]
    body = {
        "requestId": "one",
        "productCode": "X",
        "templateId": "id",
        "designRevision": "v",
        "faces": {"front": uid},
    }
    local = archive.local_valid

    def check(spec):
        with sqlite3.connect(archive.db, timeout=0) as other:
            other.execute("BEGIN IMMEDIATE")
            other.execute("UPDATE studio_upload SET " + change)
        return local(spec)

    monkeypatch.setattr(archive, "local_valid", check)
    with pytest.raises(Rejected) as err:
        archive.publish_studio("a", "甲", body, CUSTOMER)
    assert err.value.status == status
