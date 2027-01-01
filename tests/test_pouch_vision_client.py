"""Post-commit behavior through the native ERP and bag publication paths."""
import json
import threading
import time
from contextlib import contextmanager, nullcontext
from unittest.mock import MagicMock, Mock

import pytest
import requests

from src.core import pouch_vision_client as client
from src.engine.native_db import NativeDBClient
from src.services.business.bag_import import BagImportService
from src.services.business.products import ProductService
from tests.test_bag_import_native import BagConnection
from tests.test_native_product_categories import ShelfUpdateCursor


def wait_idle():
    deadline = time.monotonic() + 4
    while client._running and time.monotonic() < deadline:
        time.sleep(0.01)
    assert not client._running


@pytest.fixture(autouse=True)
def isolate_sender():
    wait_idle()
    yield
    wait_idle()


@pytest.fixture
def products():
    db = object.__new__(NativeDBClient)
    conn = BagConnection()
    db._get_connection = lambda: conn
    db._ensure_number_sequence_tables = lambda: None
    db.resolve_sku_id = lambda sku, **_kwargs: sku
    db._default_is_stock_item_for_product = lambda *_args: 0
    db._replace_product_media = Mock()
    return ProductService(db), conn


def save(service, *, edit=False):
    payload = {"title": "岩茶泡袋", "product_type": "bubble_bag", "base": {
        "20" if edit else "new_0": {"spec": "红", "coding": "SJ1000" if edit else "SJ1001",
                                    "images": "https://img/replaced.png", "unit_id": 1},
    }}
    if edit:
        payload["id"] = 20
    return service.save(payload)


def test_client_url_auth_upload_and_normalization(monkeypatch):
    monkeypatch.setenv("POUCH_VISION_URL", "http://localhost:8877/")
    monkeypatch.setenv("POUCH_SCAN_TOKEN", "secret")
    response = Mock(status_code=200)
    response.json.return_value = {"ok": True, "results": [{"sku_id": 1}]}
    post = Mock(return_value=response)
    monkeypatch.setattr(requests.Session, "post", post)
    health = Mock()
    health.json.return_value = {"ok": True, "reindex": {}}
    monkeypatch.setattr(requests.Session, "get", Mock(return_value=health))
    data = client.search_pouch_by_image(b"picture", top_k=3, include_unlisted=True)
    assert data["results"] == [{"sku_id": 1}] and data["spu_results"] == []
    assert post.call_args.args == ("http://localhost:8877/api/search",)
    options = post.call_args.kwargs
    assert options["files"]["file"][1] == b"picture"
    assert options["params"] == {"top_k": 3, "include_unlisted": "true"}
    assert options["headers"] == {"X-Scan-Token": "secret"}
    client.notify_pouch_index_changed()
    wait_idle()
    assert post.call_args.args == ("http://localhost:8877/api/reindex",)
    assert post.call_args.kwargs["timeout"] == (0.3, 1)
    health.json.return_value = {"ok": True}
    client.notify_pouch_index_changed()
    wait_idle()
    assert post.call_count == 2  # rollback to standalone must never start a synchronous build


def test_native_writes_only_notify_after_commit(products, monkeypatch):
    service, conn = products
    events = []
    monkeypatch.setattr(client, "notify_pouch_index_changed",
                        lambda reason: events.append((reason, conn.commits, conn.get_autocommit())))
    assert save(service)["code"] == 0
    assert save(service, edit=True)["code"] == 0
    service.db._product_spu_ids_from_inputs = lambda *_args: ([10], [20])
    assert service.delete([20])["code"] == 0
    assert events == [("save_product", 1, True), ("save_product", 2, True), ("delete_product", 3, True)]
    conn.fail_commit = True
    with pytest.raises(RuntimeError, match="commit failed"):
        save(service, edit=True)
    assert service.save({"title": ""})["code"] == 400
    assert len(events) == 3


def prepare_import(tmp_path, *, rollback=False):
    db = MagicMock()
    committed = []

    @contextmanager
    def transaction():
        yield MagicMock()
        if rollback:
            raise RuntimeError("commit failed")
        committed.append(True)

    db.transaction = transaction
    db.cursor.return_value.__enter__.return_value.fetchone.return_value = {"acquired": 1}
    db.save_product_in_cursor.return_value = {"code": 0, "data": {"id": 15, "spu_id": 12}}
    service = BagImportService(db=db, root=tmp_path, workflow=MagicMock())
    service.upload_asset = Mock(return_value={"url": "https://img/picture.png"})
    service.workflow._save_product_to_core.return_value = {}
    row = {
        "id": "job", "batch_id": "batch", "owner_id": 1, "worker_token": "worker", "status": "committing",
        "code": "SJ1010", "generated_revision": 1, "revision": 1,
        "data_json": json.dumps({
            "commit_revision": 1, "title": "岩茶", "bag_type": "岩茶", "price": "18", "category_id": 3,
            "is_listed": True, "main_path": "main.png", "detail_path": "detail.png",
        }),
    }
    service._row = Mock(return_value=row)
    return service, row, committed


@pytest.mark.parametrize("rollback", [False, True])
def test_bag_import_outer_commit(monkeypatch, tmp_path, rollback):
    service, row, committed = prepare_import(tmp_path, rollback=rollback)
    events = []
    monkeypatch.setattr(client, "notify_pouch_index_changed", lambda reason: events.append((reason, bool(committed))))
    if rollback:
        with pytest.raises(RuntimeError, match="commit failed"):
            service._commit(row)
        assert events == []
    else:
        service._commit(row)
        assert events == [("bag_import", True)]


@pytest.mark.parametrize("error", [requests.Timeout, requests.ConnectionError])
def test_outage_does_not_block_writes(products, tmp_path, monkeypatch, error, caplog):
    service, _ = products
    started, release = threading.Event(), threading.Event()
    calls = []

    def offline(path, **_kwargs):
        calls.append(path)
        started.set()
        assert release.wait(5)
        raise error("unreachable")

    monkeypatch.setattr(client, "_post", offline)
    try:
        assert save(service)["code"] == 0
        assert started.wait(2)
        assert save(service, edit=True)["code"] == 0
        service.db.transaction = lambda: nullcontext(ShelfUpdateCursor())
        for state in (0, 1):
            result = service.update_shelves(10, state, spu_id=500)
            assert result["code"] == 0 and result["data"]["all_sku_matched"]
        importer, row, committed = prepare_import(tmp_path)
        importer._commit(row)
        assert committed == [True] and calls == ["/api/reindex"]
    finally:
        release.set()
    wait_idle()
    assert calls == ["/api/reindex"] * 2
    assert error.__name__ in caplog.text


@pytest.mark.parametrize("state", [0, 1])
def test_update_shelves_notification_after_transaction(products, monkeypatch, state):
    service, _ = products
    events = []

    @contextmanager
    def transaction():
        yield ShelfUpdateCursor()
        events.append("committed")

    service.db.transaction = transaction
    monkeypatch.setattr(client, "notify_pouch_index_changed", lambda reason: events.append(reason))
    assert service.update_shelves(10, state, spu_id=500)["code"] == 0
    assert events == ["committed", "update_product_shelves"]
