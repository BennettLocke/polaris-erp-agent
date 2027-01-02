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
    obj._extract_dual_visual = lambda _img, local=True: (vector(1536), vector(768), np.stack([vector(1536)] * 3) if local else None)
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
            "rank", "score", "score_pct", "text_pct", "pattern_pct", "color_pct", "dino_pct", "local_pct",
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
    assert Snapshot.load().local is None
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
    restored = Snapshot.load()
    assert restored.stats() == vision.stats()
    assert restored.local.shape == (len(restored.items), 3, 1536)
    assert np.all(restored.local[:, :, 0] == 1)
    assert not restored.local.flags.writeable
    with np.load(snapshot.INDEX_PATH) as archive:
        assert archive["local"].dtype == np.float16
    assert vision.stats()["listed_count"] == 0
    assert old.stats()["listed_count"] > 0
    assert not vision._snapshot.dino.flags.writeable


def test_ocr_fusion_and_empty_snapshot(vision):
    vision._run_ocr = lambda *_args, **_kwargs: [
        {"text": "桂气", "cjk": "桂气", "box": [20, 30, 60, 110], "score": 1,
         "area": 3200, "cx": 40, "cy": 70},
    ]
    old = vision._snapshot
    old.items[4]["core_name"] = "桂气"
    vision._snapshot = Snapshot(old.dino, old.siglip, old.color, old.items, old.built_at)
    result = vision.search(photo(), top_k=1)
    assert result["ocr_keywords"] == ["桂气"]
    assert result["fusion_mode"] == "idf+dinov2+siglip+lab"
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


def ocr_box(text, x, y, w, h):
    return {"text": text, "cjk": engine._norm_cjk(text), "box": [x, y, x+w, y+h],
                "cx": x+w/2, "cy": y+h/2, "area": w*h, "score": 0.95}


def test_vertical_ocr_columns_and_spacing():
    glyphs = [ocr_box("桂", 30, 20, 20, 20), ocr_box("气", 35, 45, 20, 20),
              ocr_box("肉", 60, 20, 20, 20), ocr_box("桂", 60, 45, 20, 20),
              ocr_box("茶", 35, 68, 10, 10), ocr_box("叶", 35, 110, 20, 20)]
    assert [b["cjk"] for b in engine._merge_vertical(glyphs)] == ["桂气", "肉桂"]
    assert not engine._merge_vertical([glyphs[0], ocr_box("气", 40, 45, 20, 20)])


@pytest.mark.parametrize("height,angle", [(240, 12), (125, -8), (250, 0)])
def test_foreground_isolates_similar_neighbors_and_deskews(height, angle):
    from PIL import ImageDraw

    img = Image.new("RGB", (360, 360), "gray")
    draw = ImageDraw.Draw(img)
    for x in (70, 180, 290):
        draw.rectangle((x-50, 180-height//2, x+50, 180+height//2), fill="red")
    img = img.rotate(angle, fillcolor="gray")
    region = engine._foreground_region(img, ocr_box("桂气", 160, 140, 40, 80))
    crop = engine._crop_region(img, region)
    assert crop.width == pytest.approx(100, abs=5)
    assert crop.height == pytest.approx(height, abs=5)
    assert np.asarray(crop)[:, :, 0].mean() > 245


@pytest.mark.parametrize("dynamic,reject,expected", [
    (True, False, [4]), (False, False, [1]*4), (True, True, [4]+[1]*4),
])
def test_local_embeddings_batch_and_fixed(dynamic, reject, expected):
    obj = object.__new__(engine.PouchVisionEngine)
    obj._vis_pool = None
    obj._dino_lock = threading.Lock()
    obj._batch_dino = dynamic
    obj._dino_in = "pixels"
    calls = []

    def run(_, inputs):
        batch = inputs["pixels"]
        calls.append(len(batch))
        assert batch.shape[1:] == (3, 224, 224)
        if reject and len(batch) > 1:
            raise ValueError("static reshape")
        return [np.ones((len(batch), 257, 768), np.float32)]

    obj._dino_sess = SimpleNamespace(run=run)
    obj._siglip_embed = lambda frame: vector(768)
    image = Image.new("RGB", (242, 625), "red")
    assert [v.size for v in engine._local_views(image)] == [(242, 275)]*3
    _, _, local = obj._extract_dual_visual(image)
    assert calls == expected
    assert local.shape == (3, 1536)
    np.testing.assert_allclose(np.linalg.norm(local, axis=1), 1, atol=1e-6)
    for size in [(100, 135), (200, 100)]:
        assert obj._extract_dual_visual(Image.new("RGB", size))[2] is None
    assert obj._extract_dual_visual(image, local=False)[2] is None


def test_local_alignment_penalizes_shift_and_weights_middle():
    q = np.eye(3, dtype=np.float32)
    scores = engine._local_scores(np.stack([q, q[[1, 0, 2]], q[[2, 1, 0]], q*[1, 0, 1]]), q)
    np.testing.assert_allclose(scores, [1, 0.475, 0.5, 0.5])


@pytest.mark.parametrize("terms", [
    ["桂气", "坑洞肉桂", "武夷若茶"], ["桂笔", "刚涮肉桂"],
    ["肉楼", "武夷岩茶", "核/心/产/区"], [],
])
def test_sj1082_search_regression(vision, monkeypatch, terms):
    # Recorded OCR, synthetic embeddings. Give ordinary products a whole-image lead
    # on ambiguous reads, with only a small local advantage for the correct lettering.
    items = []
    for i, code in enumerate(["SJ9517", "SJ000315", "SJ0902", "SJ1082"]):
        items.append({"spu_id": 72+i, "sku_id": 246+i, "sku_no": code, "title": "肉桂" if i < 3 else "坑涧肉桂",
                          "ocr_text": "肉桂 武夷岩茶 核心产区" if i < 3 else
                          "编号：SJ01082 坑涧肉桂 烫金工艺，尽显格调规格：55MMx150MM 岩茶泡袋 桂纪 桂气 坑润肉桂",
                          "main_image_url": "test", "is_listed": 1, "color": "金", "retail_price": "16",
                          "category_name": "泡袋", "is_blank_pouch": False})
    whole = [0.811, 0.806, 0.80, 0.848 if "桂气" in terms else 0.794]
    local = [0.80, 0.80, 0.80, 0.85]
    vision._snapshot = Snapshot(
        np.stack([vector(1536, v) for v in whole]), np.stack([vector(768, v) for v in whole]),
        np.stack([vector(376)]*4), items, "test", np.stack([[vector(1536, v)]*3 for v in local]))
    vision._run_ocr = lambda *a, **kw: [ocr_box(t, 22, 40+i*22, 36, 20) for i, t in enumerate(terms)]
    monkeypatch.setattr(engine, "verified_hits", lambda rows, order, *_: [(i, rows[i]) for i in order])
    logs = []
    vision._append_search_log = logs.append
    result = vision.search(photo())
    first, second = result["results"][:2]
    assert first["sku_no"] == "SJ1082"
    assert logs[0]["top5"][0]["local_pct"] == 85
    assert "local3" in logs[0]["fusion_mode"]
    if "桂气" in terms:
        assert first["text_pct"] > second["text_pct"] + 35
    if "桂笔" in terms:
        assert first["text_pct"] > second["text_pct"]


def test_text_index_counts_styles_and_removes_templates():
    from src.services.pouch_vision.text_match import TextIndex

    rows = [{"spu_id": i, "core_name": "肉桂", "ocr_text": "印刷工艺 尽显格调 岩茶泡袋 15cm"} for i in range(30)]
    rows[0]["ocr_text"] = "三羊开泰"
    idx = TextIndex(rows + rows[:1]*50)
    assert idx.idf["三羊"] > idx.idf["肉桂"]
    assert not {"印刷", "工艺", "格调", "岩茶", "泡袋"} & idx.idf.keys()
    assert idx.idf == TextIndex(rows).idf


def test_price_tag_does_not_expand_ocr_box(vision):
    boxes = [ocr_box("新款特价", 20, 5, 260, 45), ocr_box("桂", 130, 165, 40, 40),
             ocr_box("气", 133, 215, 40, 40), ocr_box("水仙", 210, 180, 40, 80)]
    selected, crop = vision._select_foreground_ocr(boxes, 300, 420)
    assert [b["text"] for b in selected] == ["桂气"]
    assert crop[1] > 50


def test_old_snapshot_skips_local_inference_and_still_uses_clean_ocr(vision):
    old = vision._snapshot
    old.items[4]["ocr_text"] = "编号：SJ01082 桂气 烫金工艺，尽显格调"
    old.publish()
    vision._snapshot = Snapshot.load()
    vision._run_ocr = lambda *a, **kw: [ocr_box("桂气", 20, 30, 40, 80)]

    def whole_only(_, *, local):
        assert not local
        return vector(1536), vector(768), None

    vision._extract_dual_visual = whole_only
    hit = vision.search(photo())["results"][0]
    assert hit["sku_id"] == 21
    assert hit["local_pct"] is None
