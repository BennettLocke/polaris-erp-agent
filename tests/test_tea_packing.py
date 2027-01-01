"""Exercise the service and Flask routes without touching the configured ERP database."""

import json
import re
import sqlite3
import uuid
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path

import pytest
from flask import Flask
from PIL import Image

from src.channels import http_api as http
from src.channels.http_api import tea_packing as routes
from src.services.business import tea_packing as tea


class Cursor(sqlite3.Cursor):
    def execute(self, sql, args=()):
        return super().execute(sql.replace(" FOR UPDATE", "").replace("%s", "?"), args)


class Store:
    def __init__(self):
        db = self.conn = sqlite3.connect(":memory:")
        db.row_factory = lambda c, r: dict(zip([d[0] for d in c.description], r))
        db.create_function(
            "CONCAT_WS",
            -1,
            lambda sep, *parts: sep.join(v for v in parts if v is not None),
        )
        db.create_function("CONCAT", -1, lambda *parts: "".join(parts))
        db.executescript("""
            PRAGMA foreign_keys=ON;
            CREATE TABLE party(id INTEGER PRIMARY KEY,name,phone,kind,contact_name,status,deleted_at);
            INSERT INTO party VALUES(1,'林茶庄','13900000000','customer','小林','active',NULL),
                                    (2,'厂家',NULL,'supplier',NULL,'active',NULL);
            CREATE TABLE product_spu(id INTEGER PRIMARY KEY,title,product_type,tea_type,default_category_id,size_label,status,deleted_at);
            CREATE TABLE product_category(id INTEGER PRIMARY KEY,name);
            CREATE TABLE product_media(id,url,spu_id,sku_id,media_type,is_active,sort_order);
            CREATE TABLE product_sku(id INTEGER PRIMARY KEY,sku_no,spu_id,primary_category_id,color,bag_type,tea_type,
                                     main_image_url,is_listed,status,deleted_at);
            INSERT INTO product_category VALUES(4,'肉桂泡袋'),(5,'公版泡袋');
            INSERT INTO product_spu VALUES (1,'山场15cm泡袋','bubble_bag',NULL,4,NULL,'active',NULL),
                (2,'【喜悦】三小盒','gift_box',NULL,NULL,'三小盒','active',NULL),
                (3,'公版短泡袋','bag','水仙',5,NULL,'active',NULL),
                (4,'大红袍泡袋','bag',NULL,5,NULL,'active',NULL);
            INSERT INTO product_sku VALUES
                (10,'SJ1801',1,NULL,NULL,'长袋',NULL,NULL,1,'active',NULL),
                (11,'SJ1802',2,NULL,'红色',NULL,NULL,NULL,1,'active',NULL),
                (12,'SJ1803',2,NULL,'黄色',NULL,NULL,NULL,0,'active',NULL),
                (13,'SJ1804',3,NULL,NULL,'短袋',NULL,NULL,1,'active',NULL),
                (14,'SJ1805',4,NULL,NULL,'长袋',NULL,NULL,1,'active',NULL),
                (15,'SJ1806',2,NULL,'蓝色',NULL,NULL,NULL,1,'inactive',NULL);
            INSERT INTO product_media VALUES(1,'/sample.png',1,NULL,'main_image',1,0);
        """)
        # Run the actual migration twice with only MySQL dialect details adapted to SQLite.
        sql = (
            Path(__file__).parents[1] / "database/schema/019_tea_packing.sql"
        ).read_text(encoding="utf8")
        sql = sql.replace(
            "BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY",
            "INTEGER PRIMARY KEY AUTOINCREMENT",
        )
        sql = re.sub(r"(?m)^  KEY .*?\n", "", sql)
        sql = re.sub(r"UNIQUE KEY \w+", "UNIQUE", sql)
        sql = re.sub(r",?\n\) ENGINE=.*?;", "\n);", sql)
        db.executescript(sql + sql)

    @contextmanager
    def transaction(self):
        with self.conn:
            yield self.conn.cursor(factory=Cursor)


@pytest.fixture
def store():
    db = Store()
    yield db
    db.conn.close()


actor = {"id": 3, "name": "小叶"}


def draft(**overrides):
    return dict(
        {
            "request_id": uuid.uuid4().hex,
            "customer_id": 1,
            "bag": {"source": "company", "sku_id": 10},
            "boxed": False,
            "tea": "肉桂",
            "tea_source": "auto",
            "grams": "8.3",
            "total": "1.25",
            "total_unit": "斤",
        },
        **overrides,
    )


def step(store, row, action, reason=""):
    return tea.advance(
        store,
        row["id"],
        {"action": action, "reason": reason, "revision": row["revision"]},
        actor,
    )


def test_lookup(store):
    def results(kind, q):
        return tea.lookup(store, {"kind": kind, "q": q})["items"]

    assert [r["name"] for r in results("customer", "小林")] == ["林茶庄"]
    assert len(results("customer", "139")) == 1
    assert len(results("customer", "")) == 1
    assert not results("bag", "%")
    assert not results("bag", "【")
    assert results("bag", "肉桂")[0]["image"] == "/sample.png"
    assert results("bag", "SJ1804")[0]["tea"] == "水仙"
    assert results("bag", "SJ1805")[0]["hints"] == ["大红袍"]
    assert results("box", "喜悦3小盒红色")[0]["id"] == 11
    assert [r["id"] for r in results("box", "")] == [11, 12]
    assert not results("bag", "喜悦")
    assert not results("box", "肉桂")


@pytest.mark.parametrize(
    "row,expected",
    [
        ({"sku_tea": "正山小种"}, ("正山小种", [])),
        ({"sku_tea": "品种茶", "category": "水仙泡袋"}, ("水仙", [])),
        ({"category": "肉桂泡袋", "product_tea": "水仙"}, ("", ["水仙", "肉桂"])),
        ({"category": "公版泡袋", "sku_tea": "宽版"}, ("", [])),
        ({"name": "水仙肉桂"}, ("", ["肉桂", "水仙"])),
        ({"name": "岩韵", "sku_tea": "红茶", "category": "红茶泡袋"}, ("红茶", [])),
        (
            {
                "name": "正山小种",
                "sku_tea": "正山小种",
                "product_tea": "红茶",
                "category": "红茶泡袋",
            },
            ("正山小种", []),
        ),
        ({"name": "水金龟长袋", "category": "品种茶泡袋"}, ("", ["水金龟"])),
        (
            {"name": "老枞水仙", "sku_tea": "老枞水仙", "category": "水仙泡袋"},
            ("老枞水仙", []),
        ),
    ],
)
def test_tea_suggestions(row, expected):
    assert tea.tea_suggestion(dict({"name": "茶袋"}, **row)) == expected


@pytest.mark.parametrize("bag", ["company", "own"])
@pytest.mark.parametrize("box", ["company", "own", "none"])
def test_packaging(store, bag, box):
    data = draft(
        bag={
            "source": bag,
            "sku_id": 10 if bag == "company" else None,
            "note": "自带长袋",
        },
        tea_source="manual" if bag == "own" else "auto",
        boxed=box != "none",
        box={
            "source": box,
            "sku_id": 11 if box == "company" else None,
            "note": "红色翻盖",
        },
    )
    row = tea.save(store, data, actor, {})
    assert row["status"] == "received" and row["total_g"] == "625.00"
    assert bool(row["bag"]["sku"]) == (bag == "company")
    if box == "none":
        assert row["box"] is None
    elif box == "company":
        assert row["box"]["sku"]["color"] == "红色"
    else:
        assert row["box"]["note"] == "红色翻盖"
    assert (
        tea.list_orders(store, {"bag": bag, "box": box, "q": "林茶庄 肉桂"})["total"]
        == 1
    )
    assert tea.list_orders(store, {"box": "yes"})["total"] == int(box != "none")


def test_edit_and_transitions(store):
    data = draft()
    o = tea.save(store, data, actor, {})
    assert tea.save(store, data, actor, {}) == o
    assert tea.list_orders(store, {})["total"] == 1
    with pytest.raises(tea.Conflict):
        step(store, o, "complete")
    edited = dict(
        data,
        id=o["id"],
        revision=1,
        boxed=True,
        box={"source": "company", "sku_id": 11},
        grams="8.5",
    )
    v2 = tea.save(store, edited, actor, {})
    assert v2["order_no"] == o["order_no"] and v2["revision"] == 2
    assert tea.list_orders(store, {"q": "SJ1801 喜悦3小盒红色"})["total"] == 1
    with pytest.raises(tea.Conflict):
        tea.save(store, edited, actor, {})
    with pytest.raises(tea.Conflict):
        step(store, o, "queue")
    waiting = step(store, v2, "queue")
    completed = step(store, waiting, "complete")
    assert completed["completed_at"] and completed["status"] == "done"
    assert tea.list_orders(store, {"status": "all"})["total"] == 1
    assert tea.list_orders(store, {})["total"] == 0
    with pytest.raises(ValueError):
        tea.save(store, dict(edited, revision=completed["revision"]), actor, {})
    with pytest.raises(ValueError):
        step(store, completed, "reopen")
    again = step(store, completed, "reopen", "误点")
    assert again["status"] == "waiting" and not again["completed_at"]
    v6 = tea.save(
        store, dict(edited, revision=again["revision"], boxed=False), actor, {}
    )
    assert v6["box"] is None and v6["status"] == "waiting"
    canceled = step(store, v6, "cancel", "客户取消")
    with pytest.raises(tea.Conflict):
        step(store, canceled, "complete")
    assert tea.list_orders(store, {"status": "all"})["total"] == 0
    assert tea.list_orders(store, {"status": "canceled"})["total"] == 1
    events = tea.get_order(store, o["id"])["events"]
    assert [e["action"] for e in reversed(events)] == [
        "create",
        "edit",
        "queue",
        "complete",
        "reopen",
        "edit",
        "cancel",
    ]
    assert events[0]["reason"] == "客户取消" and events[0]["operator_name"] == "小叶"
    assert (
        events[-1]["snapshot"]["grams"] == "8.3"
        and events[-2]["snapshot"]["grams"] == "8.5"
    )


def test_reversible_steps(store):
    initial = tea.save(store, draft(), actor, {})
    queued = step(store, initial, "queue")
    done = step(store, queued, "complete")
    reopened = step(store, done, "reopen", "取消完成")
    assert reopened["queued_at"] == queued["queued_at"] and not reopened["completed_at"]
    with pytest.raises(tea.Conflict):
        step(store, queued, "unqueue")
    reset = step(store, reopened, "unqueue")
    assert reset["status"] == "received" and not reset["queued_at"]
    assert step(store, step(store, reset, "queue"), "complete")["status"] == "done"


def test_queue_and_snapshot(store, monkeypatch):
    first, second = [tea.save(store, draft(), actor, {}) for _ in range(2)]
    times = iter(["2026-12-19 10:00:00", "2026-12-19 11:00:00"])
    monkeypatch.setattr(tea, "_now", lambda: next(times))
    step(store, second, "queue")
    step(store, first, "queue")
    assert [
        r["id"] for r in tea.list_orders(store, {"status": "waiting"})["items"]
    ] == [
        second["id"],
        first["id"],
    ]
    store.conn.execute("UPDATE product_spu SET status='inactive',title='改名'")
    assert tea.get_order(store, first["id"])["bag"]["sku"]["name"] == "山场15cm泡袋"
    with pytest.raises(ValueError, match="停用"):
        tea.save(store, draft(), actor, {})


@pytest.mark.parametrize(
    "change",
    [
        {"grams": "0"},
        {"grams": "-1"},
        {"grams": "8.333"},
        {"grams": ""},
        {"total": "0"},
        {"total_unit": "两"},
        {"tea": "水仙"},
        {"tea": ""},
        {"customer_id": 2},
        {"bag": {"source": "company", "sku_id": 11}},
        {"boxed": True},
        {"boxed": True, "box": {"source": "company", "sku_id": 15}},
        {"bag": {"source": "own", "photo": "forged"}},
        {"bag": {"source": "own", "sku_id": 10}},
    ],
)
def test_validation(store, change):
    with pytest.raises(ValueError):
        tea.save(store, draft(**change), actor, {})
    assert not tea.list_orders(store, {})["total"]


def test_transaction_rolls_back_with_photo(store, monkeypatch):
    def broken_log(*args):
        raise RuntimeError("interrupted")

    monkeypatch.setattr(tea, "log", broken_log)
    with pytest.raises(RuntimeError):
        tea.save(
            store, draft(bag={"source": "own", "sku_id": 10}), actor, {"bag": b"photo"}
        )
    for table in ("tea_packing_order", "tea_packing_photo", "tea_packing_event"):
        assert not store.conn.execute("SELECT * FROM " + table).fetchall()


def test_app(store, monkeypatch):
    app = Flask(__name__)
    routes.register_tea_packing(app)
    monkeypatch.setattr(routes, "get_native_db_client", lambda: store)
    monkeypatch.setattr(
        http,
        "_current_web_user",
        lambda: {"id": 3, "username": "小叶", "role": "staff"},
    )
    permissions = set()
    monkeypatch.setattr(
        http, "_has_permission", lambda permission, user: permission in permissions
    )
    client = app.test_client()
    path = "/api/tea-orders"
    assert client.get(path).status_code == 403
    permissions.add("查看")
    assert not client.get(path).json["data"]["permissions"]["edit"]
    assert client.post(path, json=draft()).status_code == 403
    permissions.add("开单")
    data = draft(
        bag={"source": "own", "sku_id": 10},
        boxed=True,
        box={"source": "own", "note": "实物"},
    )

    def upload(raw):
        return client.post(
            path, data={"data": json.dumps(data), "bag": (BytesIO(raw), "photo.png")}
        )

    assert upload(b"bad").status_code == 403
    permissions.add("图片上传")
    assert upload(b"bad").status_code == 400
    file = BytesIO()
    Image.new("RGB", (1800, 900)).save(file, "PNG")
    order = upload(file.getvalue()).json["data"]
    photo = path + "/photos/" + order["bag"]["photo"]
    assert Image.open(BytesIO(client.get(photo).data)).size == (1600, 800)
    assert order["bag"]["source"] == "own" and order["bag"]["sku"]["id"] == 10
    url = path + "/" + str(order["id"]) + "/action"
    assert (
        client.post(
            url, json={"action": "cancel", "revision": 1, "reason": "误接"}
        ).status_code
        == 403
    )
    assert client.post(url, json={"action": "queue", "revision": 1}).status_code == 200
    assert client.post(url, json={"action": "queue", "revision": 1}).status_code == 409
    monkeypatch.setattr(
        http, "_current_web_user", lambda: {"id": 7, "role": "customer"}
    )
    assert client.get(photo).status_code == 403
    assert client.get(path).status_code == 403


def test_order_search_does_not_match_everything_when_normalized_to_empty(store):
    tea.save(store, draft(), actor, {})
    for term in ("【", "】", "%", "_", "=", "'", "\\"):
        assert tea.list_orders(store, {"q": term})["total"] == 0
