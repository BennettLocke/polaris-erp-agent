"""Exercise V2 scoring, FastAPI and catalog SQL without models, MySQL or OSS."""
import io
import json
import sqlite3
import threading
import time
from contextlib import contextmanager, nullcontext
from types import SimpleNamespace

import numpy as np
import pymysql
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from src.services.pouch_vision import app, catalog, engine, snapshot
from src.services.pouch_vision.snapshot import Snapshot


class Database:
    def __init__(self, db):
        self.db = db

    @contextmanager
    def cursor(self):
        class Cursor:
            def execute(inner, query, args=()):
                sql = query.replace("%s", "?").replace("JSON_ARRAYAGG", "json_group_array")
                inner.rows = self.db.execute(sql, args)

            def fetchall(inner):
                return [dict(row) for row in inner.rows]

        yield Cursor()

    def close(self):
        pass


@pytest.fixture
def db(monkeypatch):
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.create_function("JSON_UNQUOTE", 1, lambda value: value)
    conn.executescript("""
        CREATE TABLE product_spu(id PRIMARY KEY, title, product_type, status DEFAULT 'active',
                                 deleted_at, default_category_id);
        CREATE TABLE product_sku(id PRIMARY KEY, spu_id, sku_no, color, is_listed DEFAULT 1,
            is_sellable DEFAULT 1, status DEFAULT 'active', deleted_at, retail_price DEFAULT '8.00',
            primary_category_id, main_image_url DEFAULT 'https://img/sku', detail_image_urls);
        CREATE TABLE product_category(id, name);
        CREATE TABLE product_model_binding(spu_id, model_asset_id);
        CREATE TABLE product_model_asset(id, deleted_at, materials_json);
        CREATE TABLE product_media(id, spu_id, sku_id, url, media_type, sort_order, is_active);
        INSERT INTO product_spu(id,title,product_type) VALUES
            (1,'纯色泡袋-朱红','bag'), (2,'岩茶泡袋','bubble_bag'), (3,'带空白泡袋的礼盒','gift_box'),
            (4,'空白泡袋','bag'), (5,'定制袋','bag'), (6,'旧模型','bag');
        INSERT INTO product_sku(id,spu_id,sku_no,color) VALUES
            (11,1,'SJ11','红'), (12,1,'SJ12','绿'), (21,2,'SJ21','紫'), (31,3,'SJ31','灰'),
            (41,4,'SJ41','蓝'), (51,5,'SJ51','黑'), (61,6,'SJ61','白');
        INSERT INTO product_model_binding VALUES(5,5),(6,6);
        INSERT INTO product_model_asset VALUES
            (5,NULL,'{"packaging":{"packageType":"pouch"}}'), (6,NULL,'{"model_family":"pouch"}');
    """)
    monkeypatch.setattr(catalog, "_connect", lambda: Database(conn))
    yield conn
    conn.close()


def photo():
    buffer = io.BytesIO()
    Image.new("RGB", (80, 160), "red").save(buffer, format="PNG")
    return buffer.getvalue()


def vector(size, score=1):
    values = np.zeros(size, dtype=np.float32)
    values[0] = score
    return values


def generation():
    # Include an obsolete gift, duplicate photo and stale listing flags.
    skus = [31, 11, 11, 12, 21, 41, 51, 61]
    items = [{"spu_id": sku // 10, "sku_id": sku, "is_listed": int(sku != 11),
              "main_image_url": f"https://img/{sku}"} for sku in skus]
    matrices = [np.vstack([vector(size, 1 - i / 10) for i in range(len(items))]) for size in (1536, 768, 376)]
    return Snapshot(*matrices, items, "original")


@pytest.fixture
def vision(monkeypatch, tmp_path, db):
    monkeypatch.setattr(snapshot, "DATA_DIR", tmp_path)
    monkeypatch.setattr(snapshot, "INDEX_PATH", tmp_path / "pouch_snapshot.npz")
    obj = object.__new__(engine.PouchVisionEngine)
    obj._snapshot = generation()
    obj._exec_mode = "parallel"
    obj._run_ocr = lambda *_args, **_kwargs: []
    obj._extract_dual_visual = lambda _img: (vector(1536), vector(768))
    obj._append_search_log = lambda _entry: None
    monkeypatch.setattr(engine, "extract_lab_color_feature", lambda _img: vector(376))
    monkeypatch.setattr(app, "create_engine", lambda: obj)
    monkeypatch.setattr(app, "ACCESS_TOKEN", "test-key")
    monkeypatch.setenv("POUCH_REINDEX_DEBOUNCE_SECONDS", "0.08")
    return obj


def search(client, query="top_k=2", **kwargs):
    return client.post("/api/search?" + query, files={"file": ("x.png", photo())}, **kwargs)


def test_search_contract_and_grouping(vision):
    with TestClient(app.app) as client:
        assert client.get("/").status_code == 403
        assert "api/search" in client.get("/?k=test-key").text
        assert client.get("/health").json()["indexed_count"] == 7
        assert search(client).status_code == 403
        assert search(client, "k=wrong").status_code == 403
        response = search(client, headers={"X-Scan-Token": "test-key"})
        assert response.headers["cache-control"] == "no-store"
        data = response.json()
        assert data["fusion_mode"] == "dinov2+siglip+lab"
        assert [r["sku_id"] for r in data["results"]] == [11, 12]
        first, second = data["spu_results"]
        assert (first["sku_id"], first["score"], first["rank"]) == (11, 0.9, 1)
        assert [r["color"] for r in first["matched_colors"]] == ["红", "绿"]
        assert (second["spu_id"], second["rank"]) == (2, 2)
        assert first["is_blank_pouch"] is True and second["is_blank_pouch"] is False
        assert set(data["results"][0]) == {
            "rank", "score", "score_pct", "text_pct", "pattern_pct", "color_pct", "dino_pct",
            "siglip_pct", "spu_id", "sku_id", "sku_no", "title", "color", "category_name",
            "retail_price", "is_listed", "image_url", "is_blank_pouch",
        }
        all_hits = search(client, "top_k=10&k=test-key").json()["results"]
        assert [r["sku_id"] for r in all_hits if r["is_blank_pouch"]] == [11, 12, 41, 51, 61]


def test_search_rechecks_state_and_fails_closed(vision, db, monkeypatch):
    with TestClient(app.app) as client:
        db.executescript("""
            UPDATE product_sku SET is_listed=0 WHERE id=11;
            UPDATE product_sku SET deleted_at=1 WHERE id=12;
            UPDATE product_spu SET deleted_at=1 WHERE id=2;
            UPDATE product_spu SET status='inactive' WHERE id=4;
            UPDATE product_sku SET status='disabled' WHERE id=51;
            UPDATE product_model_asset SET deleted_at=1 WHERE id=6;
        """)
        rows = search(client, "k=test-key").json()["results"]
        assert [r["sku_id"] for r in rows] == [61]
        assert rows[0]["is_blank_pouch"] is False
        rows = search(client, "k=test-key&include_unlisted=true").json()["results"]
        assert [(r["sku_id"], r["is_listed"]) for r in rows] == [(11, 0), (61, 1)]
        db.execute("UPDATE product_sku SET is_listed=0")
        assert search(client, "k=test-key").json()["results"] == []

        def offline():
            raise pymysql.OperationalError("private details")

        monkeypatch.setattr(catalog, "_connect", offline)
        response = search(client, "k=test-key")
        assert response.status_code == 503 and "private" not in response.text


def test_catalog_and_candidate_backfill(db):
    db.execute("UPDATE product_sku SET main_image_url='' WHERE id=21")
    db.execute("INSERT INTO product_media VALUES(1,2,NULL,'https://img/spu','main_image',0,1)")
    rows = catalog.fetch_pouch_rows_readonly()
    assert [r["sku_id"] for r in rows] == [11, 12, 21, 41, 51, 61]
    assert rows[2]["main_image_url"] == "https://img/spu"
    entries = [{"sku_id": i, "spu_id": i} for i in range(100, 170)]
    entries.extend([{"sku_id": 11, "spu_id": 2}, {"sku_id": 11, "spu_id": 1}])
    hits = catalog.verified_hits(entries, range(len(entries)), 1, False)
    assert [idx for idx, _ in hits] == [71]


def test_loopback_only_exemption(vision):
    with TestClient(app.app, client=("127.0.0.1", 1001)) as client:
        assert search(client).status_code == 403
        assert client.post("/api/reindex", headers={"X-Forwarded-For": "192.0.2.1"}).status_code == 403
        assert client.post("/api/reindex").json()["pending"] is True


def test_debounce_single_flight_dirty_and_live_search(vision):
    started = threading.Event()
    release = threading.Event()
    done = threading.Event()
    calls = []

    def build():
        calls.append(len(calls))
        if len(calls) == 1:
            started.set()
            assert release.wait(5)
            raise RuntimeError("first generation failed")
        done.set()
        return {"ok": True}

    vision.build_index = build
    with TestClient(app.app) as client:
        assert client.post("/api/reindex").status_code == 403
        for _ in range(10):
            assert client.post("/api/reindex?k=test-key").json()["pending"]
        assert not started.is_set()
        assert started.wait(3)
        for _ in range(5):
            assert client.post("/api/reindex", headers={"X-Scan-Token": "test-key"}).json()["dirty"]
        assert search(client, "k=test-key").json()["results"][0]["sku_id"] == 11
        assert client.get("/health").json()["reindex"]["running"]
        time.sleep(0.12)
        assert calls == [0]
        release.set()
        assert done.wait(3)
    assert calls == [0, 1]


def test_legacy_load_and_atomic_publish(vision, db, tmp_path, monkeypatch):
    old = vision._snapshot
    np.savez(tmp_path / "index_v2_dual.npz", dino=old.dino, siglip=old.siglip, color=old.color)
    (tmp_path / "catalog.json").write_text(json.dumps({"items": old.items, "built_at": "original"}))
    assert Snapshot.load().stats() == old.stats()
    old.publish()
    db.execute("UPDATE product_sku SET is_listed=0")
    monkeypatch.setattr(engine.requests, "get", lambda *_a, **_kw: nullcontext(
        SimpleNamespace(status_code=200, content=photo())))
    replace = snapshot.os.replace

    def fail_replace(_src, _dst):
        assert vision._snapshot is old
        assert Snapshot.load().stats() == old.stats()
        raise OSError("disk full")

    monkeypatch.setattr(snapshot.os, "replace", fail_replace)
    with pytest.raises(OSError, match="disk full"):
        vision.build_index()
    assert vision._snapshot is old
    assert Snapshot.load().stats() == old.stats()
    assert len(list(tmp_path.iterdir())) == 3
    monkeypatch.setattr(snapshot.os, "replace", replace)
    assert vision.build_index()["sku_count"] == 6
    assert vision._snapshot is not old
    assert Snapshot.load().stats() == vision.stats()
    assert vision.stats()["listed_count"] == 0
    assert old.stats()["listed_count"] > 0
    assert not vision._snapshot.dino.flags.writeable


def test_ocr_fusion_and_empty_snapshot(vision):
    vision._run_ocr = lambda *_args, **_kwargs: [
        {"text": "岩茶", "cjk": "岩茶", "box": [20, 30, 60, 110], "score": 1,
         "area": 3200, "cx": 40, "cy": 70},
    ]
    vision._snapshot.items[4]["core_name"] = "岩茶"
    result = vision.search(photo(), top_k=1)
    assert result["ocr_keywords"] == ["岩茶"]
    assert result["fusion_mode"] == "ocr+dinov2+siglip+lab"
    assert result["results"][0]["sku_id"] == 21
    assert result["results"][0]["score"] == pytest.approx(0.4 + 0.42 * 0.6 + 0.18 * 0.6)
    vision._snapshot = Snapshot.load()
    empty = vision.search(photo())
    assert empty["results"] == empty["spu_results"] == []


def test_bad_download_keeps_snapshot(vision, monkeypatch):
    old = vision._snapshot
    old.publish()
    monkeypatch.setattr(engine.requests, "get", lambda *_a, **_kw: nullcontext(SimpleNamespace(status_code=503)))
    with pytest.raises(RuntimeError, match="No usable"):
        vision.build_index()
    assert vision._snapshot is old
    assert Snapshot.load().stats() == old.stats()
