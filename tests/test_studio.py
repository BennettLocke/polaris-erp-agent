"""Test with a private SQLite store and the real ERP credential/role checks."""
from contextlib import contextmanager
import json
import re
import sqlite3
import threading
from pathlib import Path

import pytest
from werkzeug.security import generate_password_hash

from src.channels import http_api as erp
from src.channels.http_api import studio
from src.services.business.auth import AuthService
from src.engine.native_db import NativeDBClient


class Store:
    customer_create = NativeDBClient.customer_create
    _find_party_id = NativeDBClient._find_party_id

    def _ensure_party_columns(self):
        pass

    def __init__(self, password):
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.conn.create_function("NOW", 0, lambda: "2026-12-22")
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.RLock()
        ddl = (Path(__file__).parents[1]/"database/schema/023_studio.sql").read_text(encoding="utf-8")
        ddl = re.sub(r",\s*INDEX [^,\n(]+\([^)]*\)", "", ddl)
        ddl = re.sub(r" ENGINE=[^;]+;", ";", ddl)
        self.conn.executescript(ddl + """
          CREATE TABLE party(id INTEGER PRIMARY KEY, name TEXT);
          CREATE TABLE product_sku(id INTEGER, spu_id INTEGER, primary_category_id INTEGER, main_image_url TEXT, category_ids TEXT);
          CREATE TABLE product_media(id INTEGER, spu_id INTEGER, sku_id INTEGER, media_type TEXT,
                                     is_active INTEGER, sort_order INTEGER, url TEXT);
          CREATE TABLE product_spu(id INTEGER, default_category_id INTEGER);
          CREATE TABLE product_category(id INTEGER, name TEXT, parent_id INTEGER, product_type TEXT,
                                        sort_order INTEGER DEFAULT 0, is_enabled INTEGER DEFAULT 1);
          CREATE TABLE auth_identity(user_id INTEGER, is_enabled INTEGER, external_user_id TEXT);
          CREATE TABLE auth_user (id INTEGER PRIMARY KEY, username TEXT, phone TEXT, display_name TEXT,
            approval_status TEXT, role TEXT, is_admin INTEGER, is_active INTEGER, linked_party_id INTEGER,
            password_hash TEXT, last_login_at TEXT, updated_at TEXT);
        """)
        self.conn.execute("""INSERT INTO auth_user VALUES
          (42,'designer','','测试设计师','approved','staff',0,1,NULL,?,NULL,NULL)""",
                          (generate_password_hash(password),))
        self.conn.commit()

    @contextmanager
    def transaction(self):
        with self.lock, self.conn:
            yield self

    def execute(self, sql, args=()):
        with self.lock:
            cursor = self.conn.execute(sql.replace("%s","?"), args)
            self.rowcount, self.lastrowid = cursor.rowcount, cursor.lastrowid
            return self.rowcount

    def query(self, sql, args=()):
        with self.lock:
            return [dict(r) for r in self.conn.execute(sql.replace("%s","?"), args)]


@pytest.fixture
def client(monkeypatch):
    db = Store("test-only")
    auth = AuthService(db=db)
    monkeypatch.setattr(studio, "get_auth_service", lambda:auth)
    http = erp.app.test_client()

    def post(route, token="", device="a"*32, **body):
        return http.post("/api/studio/"+route, json=body,
                         headers={"X-Studio-Device":device,"Authorization":"Bearer "+token})
    return db, post


def login(post, **extra):
    return post("auth/login", username="designer", password="test-only", device_name="PC", **extra)


def test_products(client, monkeypatch):
    from src.services.business import model_proof
    db, post = client
    db.execute("INSERT INTO product_sku VALUES(10,3,5,'https://img.513sjbz.com/box.jpg','[5, 9, 7]')")
    db.execute("INSERT INTO product_spu VALUES(3,NULL)")
    db.execute("INSERT INTO product_sku VALUES(11,3,8,NULL,'[5, \"6\", 7, null, true]')")
    db.execute("""INSERT INTO product_category VALUES
        (5,'半斤礼盒',NULL,NULL,10,1), (6,'子类',5,' Box ',10,1), (7,'停用盒',NULL,'box',99,0),
        (8,'盒装',NULL,'gift_box',2,1), (9,'内衬盒',NULL,'',1,1), (12,'空分类',NULL,'gift_box',30,1),
        (13,'泡袋盒',NULL,NULL,11,1), (14,'礼盒',NULL,'carton',9,1)""")
    entry = dict(title="喜悦", skus=[{"id": 10}, {"id": 11}], layout={"version": 3})
    calls = []

    def catalog(store, *, workspace=False):
        assert workspace
        calls.append(store)
        return dict(items=[entry, dict(entry, layout={"version": 4})], profile={}, renderRevision=7,
                    makingProjects=[dict(code="pouch_uv", models={})], internalOnly=True)

    monkeypatch.setattr(model_proof, "catalog", catalog)
    session = login(post).json["data"]
    key = session["access"]
    assert post("products").status_code == 401
    assert post("products", key, device="b"*32).status_code == 401
    assert post("products", session["refresh"]).status_code == 401
    response = post("products", key).json["data"]
    assert [f["code"] for f in response.pop("foilSwatches")] == [
        "matte_gold", "gloss_gold", "red_gold", "silver", "holo_silver", "black_gold"]
    assert response == dict(
        giftBoxCategories=[dict(id=12,parentId=0,name="空分类",sortOrder=30),
                           dict(id=5,parentId=0,name="半斤礼盒",sortOrder=10),
                           dict(id=6,parentId=5,name="子类",sortOrder=10),
                           dict(id=8,parentId=0,name="盒装",sortOrder=2)],
        items=[dict(entry, category="半斤礼盒", categoryId=5, categoryIds=[5,6,8,9], thumbnail="https://img.513sjbz.com/box.jpg?x-oss-process=image/resize,m_lfit,w_112,h_112/format,jpg")], profile={}, renderRevision=7,
        makingProjects=[dict(code="pouch_uv", models={})])
    db.execute("UPDATE product_spu SET default_category_id=7")
    db.execute("UPDATE product_sku SET category_ids='malformed', primary_category_id=7")
    result = post("products", key).json["data"]["items"][0]
    assert result["category"] == "停用盒" and result["categoryId"] is None and result["categoryIds"] == []
    assert post("auth/logout", key).status_code == 200
    assert post("products", key).status_code == 401
    assert calls == [db, db]


def test_persistence(client):
    db, post = client
    d = login(post,remember=True).json["data"]
    assert d["user"] == {"id":42,"name":"测试设计师","role":"staff"}
    assert post("auth/me",d["access"],device="b"*32).status_code == 401
    assert post("auth/me",d["refresh"]).status_code == 401
    assert not any(d["refresh"] in str(v) for v in db.query("select * from studio_session"))
    renewed = post("auth/refresh",d["refresh"]).json["data"]
    assert post("auth/refresh",d["refresh"]).status_code == 401
    assert post("auth/me",d["access"]).status_code == 401
    key = renewed["access"]
    assert post("devices",key).json["data"]["devices"][0]["id"] == d["session"]
    assert post("version",key).json["data"]["version"] == "0.1.0"
    assert post("activity",key,filename="a/b.eps",action="save").status_code == 400
    assert post("activity",key,filename="喜悦半斤.eps",action="save",user_id=3).status_code == 200
    assert db.query("select user_id from studio_activity where action='save'") == [{"user_id":42}]
    assert post("auth/logout",key).status_code == 200
    assert post("auth/refresh",renewed["refresh"]).status_code == 401


@pytest.mark.parametrize("change",["role='customer'","is_active=0","approval_status='pending'","password_hash='new'"])
def test_revoke(client,change):
    db,post=client
    d=login(post).json["data"]
    db.execute("UPDATE auth_user SET "+change)
    assert post("auth/refresh",d["refresh"]).status_code == 403
    assert post("auth/me",d["access"]).status_code == 401


def test_wrong_and_expired(client):
    db,post=client
    assert post("auth/login",username="designer",password="bad",device_name="pc").status_code == 401
    assert post("auth/login",device="bad").status_code == 400
    d=login(post,remember=True).json["data"]
    db.execute("UPDATE studio_session SET last_seen=last_seen-950")
    assert post("auth/me",d["access"]).status_code == 401
    db.execute("UPDATE studio_session SET expires_at=0")
    assert post("auth/refresh",d["refresh"]).status_code == 401


def test_devices(client):
    _,post=client
    a=login(post).json["data"]
    b=login(post,device="b"*32).json["data"]
    assert post("devices/revoke",a["access"],session=b["session"]).status_code==200
    assert post("auth/me",b["access"],device="b"*32).status_code==401
    assert post("auth/me",a["access"]).status_code==200


def test_throttle_and_reject_foreign_authority(client):
    _, post = client
    for _ in range(10):
        assert post("auth/login", username="missing", password="bad", device_name="test").status_code == 401
    assert post("auth/login", username="missing", password="bad", device_name="test").status_code == 429
    assert post("activity", action="save", user_id=42, filename="demo.eps").status_code == 401
    assert post("auth/me", token="x"*43).status_code == 401
    assert post("devices").status_code == 401


@pytest.fixture
def publishing(client, tmp_path, monkeypatch):
    db, post = client
    db.conn.create_function("CONCAT", 2, lambda x,y:x+str(y))
    monkeypatch.setenv("SJAGENT_STUDIO_ARCHIVE", str(tmp_path))
    db.conn.executescript("""
        CREATE TABLE product_model_binding(spu_id,model_asset_id,model_config);
        CREATE TABLE product_model_asset(id,deleted_at,url,sha256,materials_json);
        CREATE TABLE system_setting(setting_key,setting_value);
        ALTER TABLE product_spu ADD COLUMN title DEFAULT '礼盒';
        ALTER TABLE product_spu ADD COLUMN size_label TEXT;
        ALTER TABLE product_spu ADD COLUMN product_type DEFAULT 'gift_box';
        ALTER TABLE product_spu ADD COLUMN length_mm DEFAULT 280;
        ALTER TABLE product_spu ADD COLUMN width_mm DEFAULT 205;
        ALTER TABLE product_spu ADD COLUMN height_mm DEFAULT 46;
        ALTER TABLE product_spu ADD COLUMN deleted_at;
        ALTER TABLE product_spu ADD COLUMN status DEFAULT 'active';
        ALTER TABLE product_sku ADD COLUMN color TEXT;
        ALTER TABLE product_sku ADD COLUMN sku_no DEFAULT 'X';
        ALTER TABLE product_sku ADD COLUMN status DEFAULT 'active';
        ALTER TABLE product_sku ADD COLUMN is_listed DEFAULT 1;
        ALTER TABLE product_sku ADD COLUMN deleted_at;
        INSERT INTO product_spu(id) VALUES(9);
        INSERT INTO system_setting VALUES('flat_design_v1_9','{"sku_colors":{"8":"#871D36"}}');
        INSERT INTO product_sku(id,spu_id,color,main_image_url) VALUES(8,9,'红色','https://img.513sjbz.com/tea.jpg?private');
        ALTER TABLE party ADD COLUMN kind TEXT;
        ALTER TABLE party ADD COLUMN deleted_at TEXT;
        ALTER TABLE party ADD COLUMN contact_name TEXT;
        ALTER TABLE party ADD COLUMN phone TEXT;
        ALTER TABLE party ADD COLUMN phone_normalized TEXT;
        INSERT INTO party VALUES
        (1,'A','customer',NULL,'Tom','13812345678','13812345678'),
        (2,'A','customer',NULL,'Bob',NULL,NULL),
        (3,'A','customer','2026','Bob',NULL,NULL),
        (4,'A','supplier',NULL,'Bob',NULL,NULL);
    """)
    access = login(post).json["data"]["access"]
    headers = {"X-Studio-Device":"a"*32, "Authorization":"Bearer "+access}
    http = erp.app.test_client()

    def call(path, **kw):
        path = path if path.startswith("/") else "/api/studio/"+path
        return http.open(path, method="POST" if "data" in kw or "json" in kw else "GET",
                         headers=kw.pop("headers", headers), **kw)
    return call


def test_create_customer(publishing, client):
    call, (db, post) = publishing, client
    db.conn.executescript("""
        ALTER TABLE party ADD COLUMN is_monthly_customer;
        ALTER TABLE party ADD COLUMN source;
        ALTER TABLE party ADD COLUMN status;
        ALTER TABLE party ADD COLUMN created_at;
        ALTER TABLE party ADD COLUMN updated_at;
    """)
    assert post("customers", name="新客").status_code == 401
    for body in ({}, {"name": "  "}):
        error = call("customers", json=body)
        assert error.status_code == 400 and "名称" in error.json["msg"]
    body = dict(name="  星  海 ", contactName=" 李 ", phone=" 139-1234-5678 ")
    created = call("customers", json=body)
    expected = dict(customerId=5, khCode="KH000005", name="星 海", contactName="李", phoneMasked="****5678")
    assert created.status_code == 200
    assert created.json == dict(code=0, msg="ok", data=dict(expected, existed=False))
    assert call("customers/5").json["data"] == expected
    for match in (dict(name="星 海"), dict(name="另一名", phone="13912345678")):
        assert call("customers", json=match).json["data"] == dict(expected, existed=True)
    db.execute("UPDATE party SET deleted_at='2026' WHERE id=5")
    replacement = call("customers", json=body).json["data"]
    assert replacement == dict(expected, customerId=6, khCode="KH000006", existed=False)
    db.execute("UPDATE auth_user SET role='uv_staff'")
    error = call("customers", json=body)
    assert error.status_code == 403 and "开单" in error.json["msg"]


def test_customer_lookup(publishing):
    call = publishing
    assert call("customers", headers={}).status_code == 400
    assert call("customers", headers={"X-Studio-Device":"a"*32}).status_code == 401
    assert call("customers?limit=1&page=2").json["data"] == dict(
        page=2, pageSize=1, total=2, items=[dict(customerId=2,khCode="KH000002",name="A",contactName="Bob",phoneMasked="")])
    row = call("customers/1").json["data"]
    assert row == dict(customerId=1,khCode="KH000001",name="A",contactName="Tom",phoneMasked="****5678")
    for keyword in ("Tom","138-1234"):
        assert call("customers?keyword="+keyword+"&page_size=1").json["data"]["items"] == [row]
    for cid in ("3","4","5"):
        assert call("customers/"+cid).json == dict(code=404,msg="客户不存在",data={})
    for path in ("customers/0","customers?page_size=101","customers?page=x","designs/history?customer_id=-1"):
        assert call(path).status_code == 400


def test_customer_kh_code(publishing, client):
    from src.channels.http_api.studio_publish import kh_code, kh_id
    call, (db, _) = publishing, client
    db.conn.execute("INSERT INTO party VALUES (7654321,'Z','customer',NULL,'Zed',NULL,NULL)")
    db.conn.commit()
    assert [kh_code(5), kh_code("5"), kh_code(1234567)] == ["KH000005", "KH000005", "KH1234567"]
    for keyword in ("kh000005","KH000005","KH5","Kh-000005","KH_5","KH 5","KH  -_0005"):
        assert kh_id(keyword) == 5
    assert kh_id("KH-1") == 1  # '-' is a separator, never a sign
    assert kh_id("KH"+str(2**63-1)) == 2**63-1
    for keyword in ("KH0","KH000000","KHabc","KH--","KH5a","5","XKH5","KH5\n","KH"+str(2**63),"KH"+"9"*19,"KH"+"1"*20):
        assert kh_id(keyword) is None
    row = call("customers/2").json["data"]
    assert row["khCode"] == "KH000002"
    for keyword in ("kh000002","KH000002","KH-000002","KH_000002","KH 000002"):
        assert call("customers", query_string=dict(keyword=keyword)).json["data"] == dict(
            page=1, pageSize=20, total=1, items=[row])
    for keyword in ("KH2","KH-2","KH_2","KH 2"," kh2 "):  # legacy phone-digit LIKE still also matches 1388..
        assert row in call("customers", query_string=dict(keyword=keyword)).json["data"]["items"]
    big = dict(customerId=7654321,khCode="KH7654321",name="Z",contactName="Zed",phoneMasked="")
    assert call("customers/7654321").json["data"] == big
    for keyword in ("KH7654321","kh-07654321"):
        assert call("customers", query_string=dict(keyword=keyword)).json["data"]["items"] == [big]
    for keyword in ("KH0","KH000000","KHabc","KH9a","KH9","KH000009","KH"+"9"*19,"KH"+str(2**63)):
        assert call("customers", query_string=dict(keyword=keyword)).json["data"]["total"] == 0


def test_studio_publish(publishing, tmp_path, monkeypatch):
    from design_orders import storage
    from design_orders.archive import sha
    monkeypatch.setattr(storage, "upload", lambda data, digest: storage.DOMAIN+"/design_archive/"+"a"*32+"/"+sha(data)+".png")
    from io import BytesIO
    from PIL import Image
    call = publishing
    upload = "designs/upload?filename="
    source = b"v"*30000
    image = BytesIO()
    Image.new("RGB", (20,30)).save(image, format="PNG")
    assert call(upload+"x.png", data=source, content_type="image/png").status_code == 422
    for filename in ("a.exe","a.png"):
        assert call(upload+filename, data=source, content_type="application/octet-stream").status_code == 415
    assert call(upload+"x.png", data=b"x", content_type="image/png",
                environ_overrides={"CONTENT_LENGTH":str(65*1024*1024)}).status_code == 413
    sj = call(upload+"a.sj", data=source, content_type="application/octet-stream").json["data"]
    assert sj["discarded"] and sj["sha256"] == sha(source) and sj["bytes"] == len(source)
    src = call(upload+"a.vectorcraft", data=source, content_type="application/octet-stream").json["data"]
    png = call(upload+"a.png", data=image.getvalue(), content_type="image/png").json["data"]
    body = dict(customerId=1, templateId="spu:9", designRevision="d"*64, requestId="one",
                productCode="X", source=src["uploadId"], render3d=png["uploadId"],
                faces={"front":png["uploadId"], "back":png["uploadId"]},
                sku={"id":8}, process={"foil":True,"layout":"x"*9000}, note="印金")

    def publish(**changes):
        return call("designs/publish", json={**body, **changes})

    assert publish(customerId=3).status_code == 404
    assert publish(customerId=True).status_code == 400
    assert publish(source=png["uploadId"]).status_code == 422
    assert publish(source="unknown").status_code == 403
    assert publish(faces={}).status_code == 400
    assert publish(note="x"*262144).status_code == 413
    with sqlite3.connect(tmp_path/"archive.sqlite3") as c:
        c.execute("UPDATE studio_upload SET actor='studio:99'")
    assert publish().status_code == 403
    with sqlite3.connect(tmp_path/"archive.sqlite3") as c:
        c.execute("UPDATE studio_upload SET actor='studio:42'")
    for value in (0, -5, 1.5, "abc", "1", True, 10_000_001):
        error = publish(planned_quantity=value)
        assert error.status_code == 400 and "planned_quantity" in error.json["msg"]
    error = publish(planned_unit="箱")
    assert error.status_code == 400 and "planned_unit" in error.json["msg"]
    body.update(planned_quantity=120, planned_unit="套")
    first = publish().json["data"]
    assert first["versionNo"] == 1 and publish().json["data"] == first
    assert publish(note="changed").status_code == 409
    body.update(requestId="two", orderId=first["orderId"], baseVersionId=first["versionId"], productCode="Y")
    assert publish(customerId=2).status_code == 409
    body.update(planned_quantity=None, planned_unit=None)
    second = publish().json["data"]
    assert second["versionNo"] == 2
    del body["planned_quantity"], body["planned_unit"]
    assert publish(requestId="three").status_code == 409
    assert call("designs/history?customer_id=2").json["data"]["total"] == 0
    assert call("designs/history?page_size=1").json["data"]["total"] == 2
    rows = call("designs/history?customer_id=1&product_code=X").json["data"]["items"]
    assert [r["versionId"] for r in rows] == [first["versionId"]]
    assert call("designs/versions/missing").status_code == 404
    manifest = call("designs/versions/"+first["versionId"]).json["data"]["manifest"]
    for key in ("customerId","sku","process","templateId","designRevision","note"):
        assert manifest[key] == body[key]
    assert manifest["productPreview"] == dict(title="礼盒", dimensions=[280,205,46],
        image="https://img.513sjbz.com/tea.jpg", color="红色", colorHex="#871D36", hasModel=False, names={"front": "主盒正面", "back": "主盒背面"})
    assert "source" not in manifest and src["discarded"]
    assert not list((tmp_path/"objects").iterdir())
    assert call("designs/file/"+first["versionId"]+"/source").status_code == 404
    assert "source" not in manifest["resources"]
    for key in [manifest["render3d"], *manifest["faces"].values()]:
        assert manifest["resources"][key]["url"] == png["url"]
    flat = publish(requestId="flat", baseVersionId=rows[0]["currentVersionId"], render3d=None,
                   faces={key: png["uploadId"] for key in ("front", "back", "bagFront", "bagBack", "bagSide")}).json["data"]
    manifest = call("designs/versions/"+flat["versionId"]).json["data"]["manifest"]

    def check_plan(vid, quantity, unit):
        history = call("designs/history").json["data"]["items"]
        row = next(item for item in history if item["versionId"] == vid)
        detail = call("designs/versions/"+vid).json["data"]
        for record in (row, detail, detail["manifest"]):
            assert (record["planned_quantity"], record["planned_unit"]) == (quantity, unit)

    check_plan(first["versionId"], 120, "套")
    check_plan(second["versionId"], None, None)
    # Omitted fields produce the same manifest shape as pre-planning archives.
    with sqlite3.connect(tmp_path/"archive.sqlite3") as c:
        raw = c.execute("SELECT manifest FROM design_version WHERE id=?", (flat["versionId"],)).fetchone()
    assert {"planned_quantity", "planned_unit"}.isdisjoint(json.loads(raw[0]))
    check_plan(flat["versionId"], None, None)

    # A legacy upload may include a side, but defaults must not label it as a design face.
    assert "render3d" not in manifest
    assert set(manifest["resources"]) == {"face_front", "face_back", "face_bagFront", "face_bagBack", "face_bagSide"}
    assert set(manifest["productPreview"]["names"]) == {"front", "back", "bagFront", "bagBack"}
    assert manifest["productPreview"]["dimensions"] == [280,205,46]
    with sqlite3.connect(tmp_path/"archive.sqlite3") as c:
        c.execute("UPDATE studio_upload SET expires=0")
    assert publish(requestId="four", baseVersionId=flat["versionId"]).status_code == 410


def test_product_preview_pins_only_the_bound_proof_bag(client, publishing):
    import json
    from src.channels.http_api.studio_publish import product_preview
    from src.services.business.studio_design import default_bag
    db, _ = client
    db.conn.execute("INSERT INTO product_model_binding VALUES(9, 3, NULL)")
    db.conn.execute("INSERT INTO product_model_asset(id,deleted_at,url,sha256) VALUES(3, NULL, 'https://example.org/a.glb', 'abc')")
    bag = default_bag([301, 210, 62])
    from src.services.business import model_render
    saved = dict(assetId=3, spuId=9, sha256="abc", bag=bag, _studio=dict(secret="private"),
                 lighting=model_render.DEFAULT)
    db.conn.execute("INSERT INTO system_setting VALUES('proof_model_v1_3', ?)", (json.dumps(saved),))
    body = dict(templateId="spu:9", faces=dict(bagFront="upload"))
    product = product_preview(db, body)
    assert product["proof"]["lighting"] == model_render.normalize(model_render.DEFAULT)
    assert product["bag"]["dimensions"] == bag["dimensions"]
    assert "private" not in str(product) and "margins" not in product["bag"]
    db.conn.execute("UPDATE product_model_asset SET sha256='changed'")
    assert "bag" not in product_preview(db, body)


def test_suite_refreshes_only_matching_sku_and_asset(client, publishing):
    import json
    from design_orders.sharing import suite_model
    db, _ = client
    raw = dict(templateId="spu:9", productCode="X", base_color_hex="#CA2229")
    product = dict(hasModel=True, glb_url="https://example.org/old.glb", material_indices=[7])
    archived = dict(glb_url=product["glb_url"],base_color_hex="#CA2229",material_indices=[7],material_colors={})
    assert suite_model(db, raw, product) == archived
    config = dict(sku_colors={"8": "#B7090E"}, material_indices=[2, 3])
    db.conn.execute("INSERT INTO product_model_binding VALUES(9, 3, ?)", (json.dumps(config),))
    db.conn.execute("INSERT INTO product_model_asset(id,deleted_at,url,sha256) VALUES(3, NULL, 'https://example.org/new.glb', 'abc')")
    assert suite_model(db, raw, product) == dict(glb_url="https://example.org/new.glb",base_color_hex="#B7090E",material_indices=[2, 3],material_colors={})
    assert suite_model(db, dict(raw, productCode="unknown"), product) == archived
    renamed = dict(raw, sku=dict(id=8), productCode="previous")
    assert suite_model(db, renamed, product) == dict(glb_url="https://example.org/new.glb",base_color_hex="#B7090E",material_indices=[2, 3],material_colors={})
    db.conn.execute("UPDATE product_model_binding SET model_config='{}'")
    assert suite_model(db, raw, product) == archived


def test_suite_matches_live_sku_archive_and_explicit_empty_selection(client, publishing):
    from design_orders.sharing import suite_model
    from src.channels.http_api.studio_publish import product_preview
    import json
    db, _ = client
    config = dict(sku_colors={"8": "#AB1234", "7": "#AA1111"}, material_indices=[0, 1],
                  material_colors={"8": {"1": "#00CC00"}, "7": {"0": "#AABBCC"}},
                  lining=dict(indices=[2], color="#111111"))
    db.conn.execute("INSERT INTO product_model_binding VALUES(9, 3, ?)", (json.dumps(config),))
    url = "https://example.org/live.glb"
    db.conn.execute("INSERT INTO product_model_asset(id,deleted_at,url,sha256) VALUES(3, NULL, ?, 'abc')", (url,))
    raw = dict(templateId="spu:9", productCode="X", base_color_hex="#CA2229", material_indices=[9])
    expected = dict(glb_url=url, base_color_hex="#AB1234", material_indices=[0, 1],
                    material_colors={"1": "#00CC00"}, lining=dict(indices=[2], color="#111111"))
    assert suite_model(db, raw, {}) == expected
    snapshot = product_preview(db, dict(raw, sku=dict(id=8)))
    assert suite_model(None, raw, snapshot) == expected
    assert suite_model(None, raw, dict(snapshot, material_indices=[]))["material_indices"] == []
    assert suite_model(None, {}, {})["material_indices"] is None
    db.conn.execute("UPDATE product_model_binding SET model_config=?", (json.dumps(dict(config, material_indices=[])),))
    assert product_preview(db, raw)["material_indices"] == []


@pytest.mark.parametrize("tool", ["ocr", "upscale"])
def test_studio_media(client, monkeypatch, tool, caplog):
    from io import BytesIO
    from src.channels.http_api import design_ocr as route
    db, post = client
    http = erp.app.test_client()
    url = "/api/studio/design/" + tool
    headers = {"X-Studio-Device": "a"*32, "X-SJ-"+tool: "confirm", "X-SJ-Multiple": "2.5"}
    calls = []
    data = dict(width=512, height=256, lines=[dict(text="茶", raw="茶", box=[1, 2, 30, 40])])

    def process(store, png, user, *multiple, timing, direct=False):
        assert not direct
        calls.append((store, png, user, multiple))
        if len(calls) == 2:
            raise route.design_ocr.RecognitionError("未自动重试")
        if len(calls) == 3:
            raise RuntimeError("private")
        return data if tool == "ocr" else BytesIO(b"result")

    monkeypatch.setattr(route, "get_native_db_client", lambda: db)
    monkeypatch.setattr(route.design_ocr, "recognize", process)
    monkeypatch.setattr(route.design_upscale, "enlarge", process)

    def send(png=b"selection", **changes):
        return http.post(url, data=png, content_type="image/png", headers={**headers, **changes})

    assert http.post(url).status_code == send().status_code == 401
    headers["Authorization"] = "Bearer " + login(post).json["data"]["access"]
    assert send().status_code == 403
    db.execute("UPDATE auth_user SET role='designer'")
    assert send(**{"X-Studio-Device": "b"*32}).status_code == 401
    assert send(**{"X-SJ-"+tool: ""}).status_code == 400
    assert send(b"").status_code == 413
    assert not calls
    caplog.set_level("INFO")
    response = send()
    assert response.status_code == 200
    if tool == "ocr":
        assert response.json == dict(code=0, msg="", data=data)
    else:
        assert response.mimetype == "image/png" and response.data == b"result"
    assert calls == [(db, b"selection", 42, () if tool == "ocr" else (2.5,))]
    db.execute("UPDATE auth_user SET role='admin'")
    assert send().status_code == 502 and len(calls) == 2
    assert send().status_code == 500 and len(calls) == 3
    assert "private" not in caplog.text and headers["Authorization"] not in caplog.text
    db.execute("UPDATE studio_session SET last_seen=0")
    assert send().status_code == 401


@pytest.mark.parametrize("tool", ["ocr", "upscale"])
def test_cached_studio_media_auth_and_timing(client, monkeypatch, caplog, tool):
    from contextlib import nullcontext
    from io import BytesIO
    from unittest.mock import Mock

    from PIL import Image

    from src.channels.http_api import design_ocr as route

    db, post = client
    http = erp.app.test_client()
    headers = {"X-Studio-Device": "a" * 32, "X-SJ-" + tool: "confirm", "X-SJ-Multiple": "2",
               "Authorization": "Bearer " + login(post).json["data"]["access"]}
    db.execute("UPDATE auth_user SET role='designer'")
    svc = route.design_ocr
    module = svc if tool == "ocr" else route.design_upscale
    monkeypatch.setattr(module, "_cache", svc.ResultCache(2, 10000))
    monkeypatch.setattr(route, "get_native_db_client", lambda: db)
    buf = BytesIO()
    Image.new("L", (1440, 80)).save(buf, "PNG")
    data = buf.getvalue()
    upload = Mock(return_value="mediakit://private")
    infer = Mock(return_value={"ocr_result": []})
    monkeypatch.setattr(svc, "media_key", lambda *_: nullcontext("secret"))
    monkeypatch.setattr(svc, "_upload", upload)
    monkeypatch.setattr(svc, "_post", infer)
    monkeypatch.setattr(route.design_upscale, "result_url", lambda _: "test")
    monkeypatch.setattr(route.design_upscale, "_download", lambda *_: BytesIO(b"result"))
    validate = Mock(wraps=svc.validate_png)
    monkeypatch.setattr(svc, "validate_png", validate)

    def send(**changes):
        return http.post("/api/studio/design/" + tool, data=data, content_type="image/png",
                         headers={**headers, **changes})

    caplog.set_level("INFO")
    for hit in (0, 1):
        response = send()
        assert response.status_code == 200
        timing = response.headers["X-SJ-Timing"]
        assert re.fullmatch(r"auth=\d+,decode=\d+,upload=\d+,infer=\d+,download=\d+,cache_hit=" + str(hit)
                            + r",read_body=\d+,validate=\d+,req_url=\d+,put=\d+,queue=\d+", timing)
        assert timing in caplog.text
    assert "user=" not in caplog.text and "private" not in caplog.text
    assert headers["Authorization"] not in caplog.text and "secret" not in caplog.text
    assert send(Authorization="").status_code == 401
    assert send(**{"X-Studio-Device": "b" * 32}).status_code == 401
    assert send(**{"X-SJ-" + tool: ""}).status_code == 400
    assert validate.call_count == 2
    validate.side_effect = ValueError("invalid")
    assert send().status_code == 400
    db.execute("UPDATE auth_user SET role='staff'")
    assert send().status_code == 403
    assert upload.call_count == infer.call_count == 1
