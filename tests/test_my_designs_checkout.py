"""Real archive, web and Studio sessions, pricing, inventory and work order transactions."""

import json
import re
import sqlite3
from contextlib import contextmanager
from datetime import date
from decimal import Decimal
from pathlib import Path
from threading import local
from uuid import uuid4

import pytest
from werkzeug.security import generate_password_hash

from design_orders import storage
from design_orders.archive import sha
from design_orders.studio_archive import StudioArchive
from src.channels import http_api as http
from src.channels.http_api import studio
from src.engine.native_db import NativeDBClient
from src.services.business import making_projects as mp
from src.services.business.auth import AuthService
from src.services.business.sales import SalesService

BASE = "/api/my-designs"
APPROVE = "/api/studio/designs/approve-order"
SCHEMA = Path(__file__).parents[1] / "database/schema"


class Database(NativeDBClient):
    """SQLite SQL dialect adapter for the native ERP client."""

    def __new__(cls, path):
        return object.__new__(cls)

    def __init__(self, path):
        # Concurrent Flask requests must not consume each other’s auth query results.
        self._cursor = local()
        self.conn = sqlite3.connect(path, check_same_thread=False, cached_statements=0)
        self.conn.create_function("JSON_UNQUOTE", 1, lambda v: v)
        self.conn.create_function("JSON_LENGTH", 2, lambda v, k: len(json.loads(v).get(k[2:], [])))
        self.conn.row_factory = lambda c, r: dict(zip([d[0] for d in c.description], r))
        self.conn.create_function("CONCAT", -1, lambda *args: "".join(map(str, args)))
        self.conn.create_function("NOW", 0, lambda: str(date.today()))
        self.conn.create_function("CURDATE", 0, lambda: str(date.today()))
        self.conn.create_function("DATEDIFF", 2, lambda a, b: (date.fromisoformat(a) - date.fromisoformat(b)).days)
        for number in ("001", "002", "003", "005", "023", "024"):
            sql = next(SCHEMA.glob(number + "*")).read_text()
            for ddl in re.findall(r"CREATE TABLE IF NOT EXISTS .*?\) ENGINE", sql, re.S):
                ddl = re.sub(r",\s*(?:KEY|INDEX) [^,(]+\([^)]*\)", "", ddl[:-7])
                ddl = re.sub(r"UNIQUE KEY \w+", "UNIQUE", ddl)
                ddl = ddl.replace("BIGINT UNSIGNED", "INTEGER").replace(" AUTO_INCREMENT", "")
                ddl = ddl.replace("NOT NULL", "").replace(" ON UPDATE CURRENT_TIMESTAMP", "")
                self.conn.execute(ddl)
        self.conn.executescript("""
          PRAGMA foreign_keys=ON;
          ALTER TABLE product_spu ADD COLUMN length_mm;
          ALTER TABLE product_spu ADD COLUMN width_mm;
          ALTER TABLE product_spu ADD COLUMN height_mm;
          ALTER TABLE bag_print_workorders ADD COLUMN source_workflow_order_id INTEGER;
          CREATE UNIQUE INDEX bag_source ON bag_print_workorders(source_workflow_order_id);
          ALTER TABLE sales_order_item ADD COLUMN remember_price DEFAULT 1;
          ALTER TABLE sales_order_item ADD COLUMN price_reference_item_id;
          CREATE TABLE customer_price_memory(id INTEGER PRIMARY KEY, customer_id, spu_id, unit_id,
            unit_price, last_quantity, source_sku_id, source_sales_order_id, source_sales_item_id,
            price_source, updated_by_user_id, created_at, updated_at, deleted_at, deleted_by_user_id,
            note, UNIQUE(customer_id,spu_id,unit_id));
          INSERT INTO party(id,name) VALUES(1,'清岚茶业'),(2,'松间茶室');
          INSERT INTO warehouse(id,name,is_default_sales) VALUES(2,'门店仓',1);
          INSERT INTO product_unit(id,name) VALUES(1,'个');
          INSERT INTO product_spu(id,title,product_type) VALUES(9,'山岚 · 双罐礼盒','gift_box'),(10,'15CM 纯色泡袋','bag');
          INSERT INTO product_sku(id,spu_id,sku_no,color,unit_id,retail_price,is_listed)
            VALUES(6,9,'SJ-006','墨绿',1,26,1),(7,10,'PD-007','朱红',1,1,1);
          INSERT INTO inventory_balance(id,sku_id,warehouse_id,unit_id,quantity,available_qty)
            VALUES(1,6,2,1,100,100),(2,7,2,1,1000,1000);
          INSERT INTO customer_price_memory(customer_id,spu_id,unit_id,unit_price,updated_at) VALUES(1,9,1,22,NOW());
          INSERT INTO system_setting(setting_key,setting_value) VALUES('price_rules','{"default_policy":"auto"}');
        """)
        self.execute(
            "INSERT INTO system_setting(setting_key,setting_value) VALUES(%s,%s)",
            (
                mp.PREFIX + mp.SMALL,
                json.dumps(
                    dict(
                        bag_styles=["center_seal"],
                        config=dict(enabled=True, colors=[dict(name="朱红", hex="#BD3031", sku_id=7)]),
                    )
                ),
            ),
        )
        password = generate_password_hash("test-only")
        for uid, name, role in [(42, "design", "designer"), (43, "admin", "admin"), (44, "staff", "staff")]:
            self.execute(
                """INSERT INTO auth_user(id,username,password_hash,display_name,role,approval_status,is_admin)
                         VALUES(%s,%s,%s,%s,%s,'approved',%s)""",
                (uid, name, password, name, role, role == "admin"),
            )
        self.conn.commit()

    @contextmanager
    def transaction(self):
        with self.conn:
            yield self

    cursor = transaction

    def execute(self, sql, args=()):
        sql = sql.replace("%s", "?").replace(" FOR UPDATE", "")
        if "ON DUPLICATE KEY" in sql:
            sql = sql.split("ON DUPLICATE KEY")[0].replace("INSERT INTO", "INSERT OR REPLACE INTO")
        self._cursor.result = self.conn.execute(sql, [str(v) if isinstance(v, Decimal) else v for v in args])
        return self.rowcount

    @property
    def lastrowid(self):
        return self._cursor.result.lastrowid

    @property
    def rowcount(self):
        return self._cursor.result.rowcount

    def fetchone(self):
        return self._cursor.result.fetchone()

    def fetchall(self):
        return self._cursor.result.fetchall()

    def query(self, sql, args=()):
        self.execute(sql, args)
        return self.fetchall()

    # SQLite projections for the MySQL-specific customer and grouped catalog lookups.
    def customer_list(self, keyword="", limit=100):
        return self.query(
            "SELECT id,name,is_monthly_customer FROM party WHERE kind='customer' AND name LIKE ? LIMIT ?",
            (f"%{keyword}%", limit),
        )

    def product_list(self, keyword="", **filters):
        rows = self.query(
            """SELECT s.id,s.spu_id,s.sku_no,s.color AS spec,s.unit_id,s.retail_price AS price,
                      s.is_stock_item,sp.title FROM product_sku s JOIN product_spu sp ON sp.id=s.spu_id
               WHERE sp.title LIKE ?""",
            (f"%{keyword}%",),
        )
        return rows, len(rows)

    def _sync_inventory_policy_categories(self, cursor=None):
        return {}

    def resolve_sku_id(self, pid, cursor=None):
        return super().resolve_sku_id(pid, cursor or self)

    def _ensure_operator_columns(self):
        pass

    _ensure_sales_delete_columns = _ensure_operator_columns
    _ensure_sales_price_columns = _ensure_party_columns = _ensure_system_settings_tables = _ensure_operator_columns


def design(
    store,
    owner="studio:42",
    cid=1,
    title="云间",
    previous=None,
    faces=("front", "bagFront"),
    permanent=True,
    images=None,
    **patch,
):
    m = dict(
        schema="studio-v1",
        title=title,
        boxLabel="礼盒",
        color={"label": "墨绿"},
        templateId="spu:9",
        sku={"id": 6},
        productCode="SJ-006",
        planned_quantity=60,
        customerId=cid,
        publish_group_id="春茶系列",
        process={},
        resources={},
        faces={},
    )
    m.update(patch)
    with store.connection(True) as c:
        for face in faces:
            data = images[face] if images else (title + face).encode()
            key = sha(data)
            if images:
                (store.files / key).write_bytes(data)
            spec = dict(sha256=key, bytes=len(data) if images else 100, mime="image/png")
            if permanent:
                storage.register(c, spec, storage.DOMAIN + "/design_archive/" + "a" * 32 + "/" + key + ".png")
            m["resources"]["face_" + face] = spec
            m["faces"][face] = "face_" + face
        current = store.order(c, previous["order_id"]) if previous else None
        receipt = store.append_version(
            c,
            owner,
            "设计师",
            current,
            dict(customer="清岚茶业" if cid == 1 else "松间茶室"),
            m,
            title,
            m["productCode"],
            None,
            "batch",
            cid,
        )
        return dict(order_id=receipt["orderId"], version_id=receipt["versionId"])


def confirm(store, first, *others):
    sid = uuid4().hex
    with store.connection(True) as c:
        c.execute(
            """INSERT INTO design_share(id,order_id,issued_version,token_digest,scope,created_by,
                     request_id,created_at,expires_at) VALUES(?,?,?,randomblob(32),'link','a',?,1,2)""",
            (sid, first["order_id"], first["version_id"], sid),
        )
        for index, ref in enumerate(others):
            c.execute("INSERT INTO design_share_member VALUES(?,?,?)", (sid, index, ref["version_id"]))
        c.execute("INSERT INTO design_share_confirmation(share_id,confirmed_at) VALUES(?,1)", (sid,))
    return sid


def signin(client, uid):
    with client.session_transaction() as session:
        session["auth_user_id"] = uid


@pytest.fixture
def env(tmp_path, monkeypatch):
    db, store = Database(tmp_path / "erp.db"), StudioArchive(tmp_path / "archive")
    monkeypatch.setenv("SJAGENT_STUDIO_ARCHIVE", str(store.root))
    auth = AuthService(db)
    for module in (http, studio):
        monkeypatch.setattr(module, "get_auth_service", lambda: auth)
    monkeypatch.setattr(http, "get_sales_service", lambda: SalesService(db))
    client = http.app.test_client()
    signin(client, 42)
    yield client, db, store
    db.conn.close()


def test_approval(env):
    client, db, store = env
    ref = design(store)
    body = dict(request_id="approval-1", customer_id=1, items=[ref], reason="核准生产")
    headers = {"X-Studio-Device": "a" * 32}
    assert client.post(APPROVE, headers=headers, json=body).status_code == 401
    token = client.post(
        "/api/studio/auth/login",
        headers=headers,
        json=dict(username="design", password="test-only", device_name="PC"),
    ).json["data"]["access"]
    headers["Authorization"] = "Bearer " + token

    def post(**patch):
        return client.post(APPROVE, headers=headers, json={**body, **patch})

    assert post(items=[design(store, "studio:43")]).status_code == 403
    assert post(customer_id=2).status_code == 400
    result = post()
    assert result.status_code == 200, result.json
    assert post().json == result.json
    assert post(reason="修改").status_code == 409
    with store.connection() as c:
        assert not c.execute("SELECT * FROM design_share_confirmation").fetchall()
        assert c.execute("SELECT actor_user_id FROM design_internal_approval").fetchone()[0] == 42
    assert client.get(BASE).json["data"]["items"][0]["confirmations"] == ["internal"]
    design(store, previous=ref)
    assert post(request_id="stale").status_code == 409
    assert post().json == result.json


def sale(*refs, request_id="checkout-1"):
    return dict(
        customer_id=1,
        request_id=request_id,
        warehouse_id=2,
        products=[dict(design=r, product_id=6, unit_id=1, buy_number=60, price=22) for r in refs],
    )


def test_permissions(env):
    client, db, store = env
    ref = design(store, "studio:43")
    own = design(store, "web:42")
    assert [row["order_id"] for row in client.get(BASE).json["data"]["items"]] == [own["order_id"]]
    url = BASE + "/" + ref["order_id"]
    assert client.get(url).status_code == 403
    assert client.get(url + "/" + ref["version_id"] + "/faces/front").status_code == 403
    assert client.post(BASE + "/prefill", json=dict(items=[ref])).status_code == 403
    assert client.post(BASE + "/checkout", json=sale(ref)).status_code == 403
    assert client.post(BASE + "/prefill", json=dict(items=[own])).status_code == 409
    signin(client, 43)
    assert len(client.get(BASE).json["data"]["items"]) == 2
    signin(client, 44)
    assert client.get(BASE).status_code == 403


def test_prefill(env):
    client, db, store = env
    custom = design(store, templateId="custom:gift-box", sku={}, planned_quantity=None)
    unknown = design(store, title="旧图", productCode="bad", sku={}, productPreview={"skuId": 6}, permanent=False)
    pouch = design(
        store,
        templateId="pouch:center_seal",
        process=dict(making=dict(project_code=mp.SMALL, qty=60, bag_style="center_seal", sides=1, color_name="")),
    )
    confirm(store, custom, unknown, pouch)
    response = client.post(BASE + "/prefill", json=dict(items=[custom, unknown, pouch]))
    assert response.status_code == 200, response.json
    a, b, c = response.json["data"]["items"]
    assert a["requires_manual_sku"] and "planned_quantity" in a["missing"]
    assert not b["product"] and not b["artwork_urls"] and "sig=" not in response.text
    assert c["missing"] == {"color_name": "请选烫金业务色"}
    assert client.post(BASE + "/checkout", json=sale(unknown)).status_code == 409


@pytest.mark.parametrize("mixed", [False, True])
def test_cross_customer_checkout_rejected_before_writes(env, mixed):
    client, db, store = env
    refs = [design(store)]
    if mixed:
        refs.insert(0, design(store, cid=2))
    for ref in refs:
        confirm(store, ref)
    response = client.post(BASE + "/checkout", json=dict(sale(*refs), customer_id=2))
    assert response.status_code == 400
    assert response.json["msg"] == "客户与设计稿不一致"
    for table in ("sales_order", "sales_order_item", "design_checkout", "design_order_claim",
                  "order_design_snapshot", "workflow_order", "bag_print_workorders"):
        assert not db.query(f"SELECT * FROM {table}")
    assert db.query("SELECT quantity FROM inventory_balance ORDER BY id") == [{"quantity": 100}, {"quantity": 1000}]


def martin_green(db, store, legacy=True, stock=1, policy="strict"):
    db.execute("INSERT INTO product_sku(id,spu_id,sku_no,color,unit_id,retail_price,is_listed) VALUES(841,10,'PD-841','马丁绿',1,1,1)")
    db.execute("UPDATE product_sku SET is_stock_item=%s,inventory_policy=%s WHERE id=841", (stock, policy))
    if stock:
        db.execute("INSERT INTO inventory_balance(id,sku_id,warehouse_id,unit_id,quantity,available_qty) VALUES(3,841,2,1,1000,1000)")
    colors = [{"name": "朱红", "hex": "#BD3031", "sku_id": 7}, {"name": "马丁绿", "hex": "#005530", "sku_id": 841}]
    db.execute("UPDATE system_setting SET setting_value=%s WHERE setting_key=%s",
               (json.dumps({"bag_styles": ["center_seal"], "config": {"enabled": True, "colors": colors}}), mp.PREFIX + mp.SMALL))
    db.conn.commit()
    selection = {} if legacy else {"color_name": "朱红", "sku_id": 7}
    previous = None
    for _ in range(3):
        previous = design(
            store, previous=previous, templateId="pouch:center_seal",
            title="满庭芳_15CM 中封泡袋_马丁绿", pouch_color={"name": "马丁绿"}, sku={"id": 841},
            faces=("front",),
            process=dict(
                making=dict(project_code=mp.SMALL, qty=60, bag_style="center_seal", sides=1, **selection)
            ),
        )
    return previous


@pytest.mark.parametrize("stock,policy", [(0, "none"), (0, "strict"), (1, "strict")])
def test_blank_pouch_checkout_and_cancel(env, stock, policy):
    client, db, store = env
    pouch = martin_green(db, store, stock=stock, policy=policy)
    confirm(store, pouch)
    (bag,) = client.post(BASE + "/prefill", json=dict(items=[pouch])).json["data"]["items"]
    assert bag["missing"] == {}
    line = bag["line"]
    assert line["product_id"] == 841 and line["is_stock_item"] == stock
    assert line["making"]["color_name"] == "马丁绿"
    body = sale(pouch)
    body["products"][0].update(line)
    response = client.post(BASE + "/checkout", json=body)
    assert response.status_code == 200, response.json
    (order,) = db.query("SELECT * FROM sales_order")
    assert order["total_quantity"] == 60
    assert order["receivable_amount"] == order["goods_amount"] == line["making_total"]
    assert db.query("SELECT sku_id,quantity,project_code FROM sales_order_item") == [
        dict(sku_id=841, quantity=60, project_code=mp.SMALL)
    ]
    preview = db._sales_print_order_payload(order["id"])["data"]
    (printed,) = preview["detail"]
    assert printed["product_id"] == 841 and printed["quantity"] == "60"
    assert float(printed["total_price"]) == line["making_total"]
    assert db.update_sales_order_prices(order["id"], items=[], note="已核对")["code"] == 0
    balance = "SELECT quantity FROM inventory_balance WHERE sku_id=841"
    ledger = "SELECT change_qty FROM inventory_ledger WHERE sku_id=841 ORDER BY id"
    assert db.query(balance) == ([dict(quantity=940)] if stock else [])
    assert db.query(ledger) == ([dict(change_qty=-60)] if stock else [])
    assert db.cancel_sales_order(order["id"])["code"] == 0
    assert db.query(balance) == ([dict(quantity=1000)] if stock else [])
    assert db.query(ledger) == ([dict(change_qty=-60), dict(change_qty=60)] if stock else [])


@pytest.mark.parametrize("legacy", [True, False])
def test_checkout(env, legacy):
    client, db, store = env
    ref = design(store)
    pouch = martin_green(db, store, legacy)
    sid = confirm(store, ref, pouch)
    url = BASE + "/checkout"
    body = sale(ref, pouch)
    result = client.post(BASE + "/prefill", json=dict(items=[ref, pouch]))
    assert result.status_code == 200, result.json
    gift, bag = result.json["data"]["items"]
    assert bag["line"]["product_id"] == (841 if legacy else 7)
    assert bag["line"]["making"]["color_name"] == ("马丁绿" if legacy else "朱红")
    body["products"][1].update(bag["line"])
    response = client.post(url, json=body)
    assert response.status_code == 200, response.json
    assert client.post(url, json=body).json == response.json
    assert client.post(url, json=dict(body, note="different")).status_code == 409
    signin(client, 43)
    assert client.post(url, json=sale(ref, request_id="other")).status_code == 409
    (workflow,) = db.query("SELECT * FROM workflow_order")
    (silk,) = db.query("SELECT * FROM bag_print_workorders")
    assert json.loads(workflow["order_image_urls"]) == [gift["artwork_urls"]["front"]]
    assert silk["source_workflow_order_id"] == workflow["id"]
    assert silk["artwork_url"] == gift["artwork_urls"]["bagFront"] != gift["artwork_urls"]["front"]
    assert [s["confirmation_ref_id"] for s in db.query("SELECT * FROM order_design_snapshot")] == [sid, sid]
    assert db.query("SELECT project_code FROM sales_order_item ORDER BY line_no")[1]["project_code"] == mp.SMALL
    assert db.query("SELECT quantity FROM inventory_balance ORDER BY id") == [{"quantity": 40}, {"quantity": 1000 if legacy else 940}, {"quantity": 940 if legacy else 1000}]
    new = design(store, previous=ref)
    confirm(store, new)
    newer = sale(new, request_id="new")
    newer["products"][0]["buy_number"] = 20
    assert client.post(url, json=newer).status_code == 409
    newer["confirm_new_version"] = True
    signin(client, 42)
    assert client.post(url, json=newer).status_code == 403
    signin(client, 43)
    assert client.post(url, json=newer).status_code == 200


def test_aggregate_and_rollback(env):
    client, db, store = env
    refs = design(store), design(store, title="另一款")
    confirm(store, *refs)
    body = sale(*refs)
    result = client.post(BASE + "/checkout", json=body)
    assert result.status_code == 409 and "120" in result.json["msg"], result.json
    assert not db.query("SELECT * FROM sales_order")
    assert not db.query("SELECT * FROM design_order_claim")
    for line in body["products"]:
        line["buy_number"] = 40
    response = client.post(BASE + "/checkout", json=body)
    assert response.status_code == 200, response.json
    assert (
        len(db.query("SELECT * FROM sales_order_item"))
        == len(db.query("SELECT * FROM order_design_snapshot"))
        == 2
    )
    assert db.query("SELECT quantity FROM inventory_balance WHERE id=1")[0]["quantity"] == 20


def test_concurrent_claim_and_bag_resync(env):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from src.services.business import bag_print

    _, db, store = env
    ref = design(store, faces=("front", "bagBack"))
    confirm(store, ref)
    gate = Barrier(2)

    def buy(uid):
        browser = http.app.test_client()
        signin(browser, uid)
        gate.wait()
        return browser.post(BASE + "/checkout", json=sale(ref, request_id=f"req-{uid}")).status_code

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(buy, [42, 43])) == [200, 409]
    assert len(db.query("SELECT * FROM inventory_ledger")) == 1
    (old,) = db.query("SELECT * FROM bag_print_workorders")
    db.execute("UPDATE workflow_order SET quantity=40")
    bag_print.sync_from_workflow_order(db, old["source_workflow_order_id"], 42)
    (new,) = db.query("SELECT * FROM bag_print_workorders")
    assert new["qty"] == 40 and new["artwork_url"] == old["artwork_url"]
    assert sha("云间bagBack".encode()) in new["artwork_url"]


def test_late_failure_rolls_back_erp(env):
    client, db, store = env
    ref = design(store)
    confirm(store, ref)
    body = sale(ref)
    body["products"][0]["buy_number"] = 1_000_000_000
    db.execute("UPDATE inventory_balance SET quantity=2000000000,available_qty=2000000000")
    db.conn.commit()
    result = client.post(BASE + "/checkout", json=body)
    assert result.status_code == 400 and "丝印" in result.json["msg"]
    for table in ("design_checkout", "sales_order", "workflow_order", "inventory_ledger", "design_order_claim"):
        assert not db.query("SELECT * FROM " + table)
    assert db.query("SELECT quantity FROM inventory_balance WHERE id=1")[0]["quantity"] == 2000000000


def test_history_and_recheck(env):
    client, db, store = env
    ref = design(store)
    confirm(store, ref)
    db.execute("INSERT INTO product_category(id,name) VALUES(1,'半斤礼盒')")
    db.execute("UPDATE product_sku SET primary_category_id=1")
    result = client.get("/api/sales/price-preview?customer_id=1&product_id=6&unit_id=1")
    assert result.json["data"]["price"] == 22 and result.json["data"]["source"] == "customer_history"
    db.execute("UPDATE product_unit SET is_enabled=0")
    assert client.post(BASE + "/prefill", json=dict(items=[ref])).json["data"]["items"][0]["requires_manual_sku"]
    assert client.post(BASE + "/checkout", json=sale(ref)).status_code == 400
    db.execute("UPDATE product_unit SET is_enabled=1")
    db.execute("UPDATE product_sku SET is_listed=0")
    assert client.post(BASE + "/checkout", json=sale(ref)).status_code == 400


def test_sheet_is_read_only_scoped_to_current_version_and_owner(env):
    client, db, store = env
    ref = design(store, templateId="pouch:center_seal", product_kind="pouch",
                 faces=("front", "backLeft", "backRight"), note="内部备注",
                 productPreview=dict(hasModel=True, glb_url="https://img.513sjbz.com/pouch.glb"))
    url = BASE + "/" + ref["order_id"] + "/" + ref["version_id"] + "/preview"
    data = client.get(url).json["data"]
    item = data["styles"][0]["items"][0]
    assert item["has_3d_model"] and item["face_urls"]["front"].endswith(".png")
    assert "source" not in item and "customerId" not in item
    assert data["note"] == "内部备注"
    assert not client.get(BASE).json["data"]["items"][0]["confirmations"]
    other = design(store, owner="studio:43")
    assert client.get(BASE + "/" + other["order_id"] + "/" + other["version_id"] + "/preview").status_code == 403
    design(store, previous=ref)
    assert client.get(url).status_code == 404


def test_local_preview_and_latest_access(env):
    client, db, store = env
    ref = design(store, permanent=False)
    item = client.get(BASE).json["data"]["items"][0]
    url = item["previews"]["front"]
    assert url.startswith(BASE + "/")
    assert client.get(url).status_code == 404
    design(store, previous=ref)
    assert client.get(url).status_code == 404


def test_complete_pouch_faces_and_no_implicit_approval(env):
    client, db, store = env
    faces = ("front", "backLeft", "backRight", "left", "right")
    first = design(store, faces=faces, templateId="pouch:center_seal")
    second = design(store, cid=2)
    confirm(store, first)
    confirm(store, second)
    result = client.post(BASE + "/prefill", json=dict(items=[first, second]))
    assert result.status_code == 400
    result = client.post(BASE + "/prefill", json=dict(items=[first]))
    item = result.json["data"]["items"][0]
    assert "making" in item["missing"] and set(item["artwork_urls"]) == set(faces)
    assert client.post("/api/sales/add", json=sale(first)).status_code == 400
    assert not db.query("SELECT * FROM sales_order")


def test_stock_binding_and_missing_quantity(env):
    client, db, store = env
    ref = design(store, sku=dict(id=6), planned_quantity=None)
    confirm(store, ref)
    item = client.post(BASE + "/prefill", json=dict(items=[ref])).json["data"]["items"][0]
    assert item["missing"] == {"planned_quantity": "请填写计划数量"} and item["product"]["id"] == 6
    body = sale(ref)
    body["products"][0]["product_id"] = 7
    assert client.post(BASE + "/checkout", json=body).status_code == 400
    invalid = sale(ref)
    invalid["products"][0]["unit_id"] = 2
    assert client.post(BASE + "/checkout", json=invalid).status_code == 400
    assert not db.query("SELECT * FROM sales_order")


def test_request_reuse_after_publication(env):
    client, db, store = env
    ref = design(store)
    confirm(store, ref)
    body = sale(ref)
    response = client.post(BASE + "/checkout", json=body)
    assert response.status_code == 200
    next_version = design(store, previous=ref)
    assert client.post(BASE + "/checkout", json=body).json == response.json
    assert client.post(BASE + "/checkout", json=sale(next_version, request_id="second")).status_code == 409
    assert not client.get(BASE).json["data"]["items"][0]["confirmations"]


def test_signed_fallback_never_enters_bag(env):
    from src.services.business import bag_print

    assert not bag_print._first_artwork(["https://img.513sjbz.com/box?until=999&sig=temporary"])
    assert not bag_print._first_artwork(["https://img.513sjbz.com/box?Expires=900&Signature=temp"])
    assert bag_print._first_artwork(["https://img.513sjbz.com/old.png"]) == "https://img.513sjbz.com/old.png"


def test_custom_manual_and_tea(env):
    client, db, store = env
    ref = design(store, faces=("front", "back", "inner1"), templateId="custom:gift-box", sku={})
    confirm(store, ref)
    body = sale(ref)
    line = body["products"][0]
    line.update(screen_print=True, tea_packing=True, product_id=0)
    assert client.post(BASE + "/checkout", json=body).status_code == 400
    line["product_id"] = 6
    result = client.post(BASE + "/checkout", json=body)
    assert result.status_code == 200, result.json
    (snap,) = db.query("SELECT * FROM order_design_snapshot")
    assert json.loads(snap["specs_json"])["tea_packing"]
    images = json.loads(db.query("SELECT order_image_urls FROM workflow_order")[0]["order_image_urls"])
    assert len(images) == 3 and sha("云间front".encode()) in images[0]
    assert db.query("SELECT artwork_url FROM bag_print_workorders") == [{"artwork_url": images[0]}]


def test_web_approval(env):
    client, db, store = env
    own = design(store, "web:42")
    other = design(store, "studio:43")
    stale = design(store)
    latest = design(store, previous=stale)
    different = design(store, cid=2)
    url = BASE + "/approve-order"

    def post(*items, key="web-1"):
        return client.post(url, json=dict(request_id=key, customer_id=1, items=items))

    assert http.app.test_client().post(url, json={}).status_code == 401
    signin(client, 44)
    assert post(own).status_code == 403
    signin(client, 42)
    assert post(own, other).status_code == 403
    assert post(own, different).json["error"] == "CUSTOMER_MISMATCH"
    old = post(stale)
    assert old.status_code == 409 and old.json["error"] == "STALE_VERSION"
    result = post(own)
    assert result.status_code == 200 and result.json["data"]["confirmation_source"] == "internal"
    assert result.json["data"]["actor_name"] == "design"
    assert post(own).json == result.json
    conflict = post(latest)
    assert conflict.status_code == 409 and conflict.json["error"] == "REQUEST_CONFLICT"
    item = client.get(BASE + "/" + own["order_id"]).json["data"]
    assert item["confirmations"] == ["internal"]
    assert {f["name"] for f in item["faces"]} == {"礼盒正面", "提袋正面"}
    assert all(f["url"] == item["previews"][f["key"]] for f in item["faces"])
    assert client.post(BASE + "/prefill", json=dict(items=[own])).status_code == 200
    assert client.post(BASE + "/checkout", json=sale(own)).status_code == 200
    (snapshot,) = db.query("SELECT confirmation_ref_id FROM order_design_snapshot")
    assert snapshot["confirmation_ref_id"] == result.json["data"]["approval_id"]
    signin(client, 43)
    assert post(other, latest, key="admin-1").status_code == 200
    assert client.post(BASE + "/prefill", json=dict(items=[other, latest])).status_code == 200
    with store.connection() as c:
        assert not c.execute("SELECT * FROM design_share_confirmation").fetchall()
        assert c.execute("SELECT COUNT(*) FROM design_internal_approval_item").fetchone()[0] == 3


@pytest.fixture
def gallery_page(env, monkeypatch):
    """Run after building admin with Playwright Chromium installed. All requests use Flask."""
    import io
    import os
    import threading

    from PIL import Image
    from werkzeug.serving import make_server

    from src.engine import native_db
    from src.services.business import base

    playwright = pytest.importorskip("playwright.sync_api")
    if not (Path(http.__file__).parent / "admin_dist/index.html").exists():
        pytest.skip("Build apps/admin first")
    client, db, store = env
    monkeypatch.setattr(base, "get_native_db_client", lambda: db)
    monkeypatch.setattr(native_db, "get_native_db_client", lambda: db)
    images = {}
    for face, color in [("front", "ivory"), ("bagFront", "green")]:
        buffer = io.BytesIO()
        Image.new("RGB", (60, 40), color).save(buffer, format="PNG")
        images[face] = buffer.getvalue()
    cookie = http.app.config["SESSION_COOKIE_NAME"]
    errors = []
    with playwright.sync_playwright() as driver, make_server("127.0.0.1", 0, http.app) as server:
        executable = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH")
        if not executable and not Path(driver.chromium.executable_path).exists():
            pytest.skip("Install Chromium or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH")
        browser = driver.chromium.launch(executable_path=executable)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{server.server_port}"
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.context.add_cookies([dict(name=cookie, value=client.get_cookie(cookie).value, url=url)])
            # Keep this test offline while exercising OSS thumbnail and original URLs.
            def artwork(route):
                key = route.request.url.split("?")[0].split("/")[-1].split(".")[0]
                route.fulfill(content_type="image/png", body=(store.files / key).read_bytes())

            page.route("https://img.513sjbz.com/design_archive/**", artwork)
            page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on("response", lambda r: errors.append(r.url) if r.status >= 400 else None)
            yield page, url, images
            assert not errors
        finally:
            browser.close()
            server.shutdown()
            thread.join()


def test_gallery_browser(env, gallery_page):
    client, db, store = env
    page, url, images = gallery_page
    design(store, cid=2, title="云雾", images=images, publish_group_id="")
    design(store, cid=2, title="白露", images=images, publish_group_id="")
    confirmed = design(store, title="春茶", images=images)
    confirm(store, confirmed)
    summer = design(store, title="夏茶", images=images)
    confirm(store, summer)
    pending = design(store, title="秋茶", images=images)
    page.goto(url + "/admin/my-designs")
    page.locator(".design-grid").wait_for()
    cards = page.locator(".design-grid > .design-card")
    assert cards.count() == 5
    assert page.locator(".design-grid").count() == 1
    tops = cards.evaluate_all("cards => cards.map(c => c.offsetTop)")
    assert tops.count(tops[0]) in (3, 4)
    page.set_viewport_size({"width": 390, "height": 844})
    assert cards.evaluate_all("cards => new Set(cards.map(c => c.offsetLeft)).size") == 1
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.set_viewport_size({"width": 1440, "height": 900})
    tabs = page.locator(".design-tabs button")
    assert tabs.locator("span").all_text_contents() == ["5", "2", "3", "0"]
    tabs.nth(2).click()
    assert page.locator(".design-card").count() == 3
    tabs.first.click()
    page.get_by_role("button", name="精简列表").click()
    assert page.locator(".design-list article").count() == 5
    page.get_by_role("button", name="画廊卡片").click()
    page.get_by_role("button", name="预览 秋茶").click()
    lightbox = page.locator(".design-lightbox")
    lightbox.locator(".sheet-heading h1").wait_for()
    assert "定制设计稿确认单" not in lightbox.inner_text()
    lightbox.get_by_role("button", name="核准并开单", exact=True).wait_for()
    bag = lightbox.get_by_role("button", name="手提袋正面")
    original = storage.DOMAIN + "/design_archive/" + "a" * 32 + "/" + sha(images["bagFront"]) + ".png"
    assert bag.locator("img").get_attribute("src") == original + "?x-oss-process=image/resize,w_800/format,webp"
    bag.click()
    assert lightbox.locator("dialog img").get_attribute("src") == original
    lightbox.get_by_role("button", name="放大核对").click()
    assert lightbox.locator(".sheet-pan").get_attribute("data-large") == "true"
    lightbox.get_by_role("button", name="关闭大图").click()
    lightbox.get_by_role("button", name="核准并合并开单（3 款）").click()
    review = page.get_by_role("alertdialog")
    assert "内部核准" in review.inner_text()
    page.keyboard.press("Escape")
    batch = page.get_by_role("button", name="同批 3 款")
    assert batch.count() == 3
    batch.first.click()
    assert page.locator(".design-batch[aria-pressed=true]").count() == 3
    batch.last.click()
    assert page.locator(".design-selection").count() == 0
    batch.first.click()
    page.get_by_role("checkbox", name="选择 云雾").click()
    assert page.locator(".design-card[data-selected=true]").count() == 1
    page.get_by_role("checkbox", name="选择 白露").click()
    assert page.locator(".design-card[data-selected=true]").count() == 2
    batch.first.click()
    assert page.locator(".design-card[data-selected=true]").count() == 3
    selection = page.locator(".design-selection")
    assert "已选 3 款" in selection.inner_text()
    selection.get_by_role("button", name="核准并合并开单").click()
    assert "内部核准" in page.get_by_role("alertdialog").inner_text()
    with page.expect_response("**/my-designs/prefill") as prefill:
        page.get_by_role("button", name="确认核准并开单").click()
    assert len(prefill.value.json()["data"]["items"]) == 3
    page.wait_for_url("**/admin/sales-new")
    with store.connection() as c:
        rows = c.execute("SELECT version_id FROM design_internal_approval_item").fetchall()
        assert [row[0] for row in rows] == [pending["version_id"]]


def test_switch_design_customer(env, gallery_page):
    import os

    client, db, store = env
    page, url, images = gallery_page
    db.execute("INSERT INTO party(id,name) VALUES(3,'松间商行')")
    db.conn.commit()
    ref = design(store, images=images)
    confirm(store, ref)
    exit_import = page.get_by_role("button", name="取消导入 / 改开其他客户")
    customer = page.get_by_placeholder("搜索客户名称或电话")
    submit = page.get_by_role("button", name="确认提交开单")

    def capture(name):
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if directory := os.environ.get("SALES_DESIGN_SCREENSHOTS"):
            page.screenshot(path=Path(directory) / (name + ".png"))

    for step in range(3):
        page.goto(url + "/admin/my-designs")
        page.get_by_role("button", name="已确认 · 待开单").click()
        page.get_by_role("button", name="一键开单", exact=True).click()
        page.wait_for_url("**/admin/sales-new")
        exit_import.wait_for()
        assert customer.is_editable() and customer.input_value() == "清岚茶业"
        page.locator(".sales-create-line-title").first.wait_for()
        if step == 2:
            break
        if step == 0:
            capture("01-sales-new-design-banner-exit")
            exit_import.click()
            page.reload()
            customer.wait_for()
            assert not customer.input_value() and not exit_import.count()
        customer.fill("松间" if step else "松间茶室")
        customer.press("Enter")
        if step:
            assert not submit.is_enabled()
            page.get_by_role("option", name=re.compile("松间茶室")).click()
        else:
            page.get_by_text("普通客户", exact=True).first.wait_for()
        assert customer.input_value() == "松间茶室"
        assert not exit_import.count() and not page.locator(".sales-create-line-title").count()
        saved = page.evaluate("JSON.stringify(sessionStorage)")
        assert not any(key in saved for key in ("designRequestId", "pendingDesigns", "confirmNewVersion",
                                                 ref["order_id"], ref["version_id"], "春茶系列"))
        if step == 1:
            capture("02-switched-to-customer-b-normal")
        product = page.get_by_placeholder("搜索礼盒、现货或加工服务")
        product.fill("山岚")
        product.press("Enter")
        page.locator(".sales-create-variant-list button").first.click()
        with page.expect_response("**/api/sales/add") as response:
            submit.click()
        assert response.value.status == 200, response.value.text()
        assert "design" not in response.value.request.post_data
        page.get_by_text("开单成功", exact=False).first.wait_for()
        assert not db.query("SELECT * FROM order_design_snapshot")
        assert not db.query("SELECT * FROM design_order_claim")
    assert db.query("SELECT customer_id FROM sales_order") == [{"customer_id": 2}] * 2
    with page.expect_response("**/api/my-designs/checkout") as checkout:
        submit.click()
    assert checkout.value.status == 200, checkout.value.text()
    assert db.query("SELECT customer_id FROM sales_order ORDER BY id") == [{"customer_id": 2}] * 2 + [{"customer_id": 1}]
    for table in ("order_design_snapshot", "design_order_claim", "workflow_order", "bag_print_workorders"):
        assert len(db.query(f"SELECT * FROM {table}")) == 1


def test_pouch_flat_lightbox(env, gallery_page):
    _, _, store = env
    page, url, images = gallery_page
    flat = images["bagFront"]
    original = storage.DOMAIN + "/design_archive/" + "a" * 32 + "/" + sha(flat) + ".png"
    spec = dict(sha256=sha(flat), bytes=len(flat), mime="image/png", width=60, height=40)
    with store.connection(True) as c:
        (store.files / sha(flat)).write_bytes(flat)
        storage.register(c, spec, original)
    images.update(backLeft=images["front"], backRight=images["front"])
    design(store, title="山间云", product_kind="pouch", faces=("front", "backLeft", "backRight"),
           images=images, pouchFlat="pouch_flat", resources={"pouch_flat": spec})
    page.goto(url + "/admin/my-designs")
    page.get_by_role("button", name="预览 山间云").click()
    sheet = page.locator(".design-lightbox")
    button = sheet.get_by_role("button", name="泡袋正背设计图")
    button.wait_for()
    assert sheet.locator(".sheet-pouches img").count() == 1
    assert button.locator("img").get_attribute("src") == original + "?x-oss-process=image/resize,w_800/format,webp"
    button.click()
    assert sheet.locator("dialog img").count() == 1
    assert sheet.locator("dialog img").get_attribute("src") == original


@pytest.mark.parametrize("code", [mp.UV, mp.BATCH, mp.FACTORY, mp.SMALL])
def test_studio_pouch_project_isolation(env, monkeypatch, code):
    from src.channels.http_api import studio_publish
    from src.services.business import design_checkout, making_pouches

    _, db, store = env
    projects = mp.projects(db)
    project = next(p for p in projects if p["code"] == code)
    project["config"]["enabled"] = True
    for tier in project["config"]["tiers"]:
        for key in tier:
            if key.endswith("price"):
                tier[key] = 1
    row = {"spu_id": 10, "title": "泡袋", "template": {"dimensions_mm": {}}, "url": "model",
           "designRegions": [], "model_config": {"material_indices": [], "sku_colors": {"10": "#ABCDEF"}}}
    monkeypatch.setattr(making_pouches, "load", lambda cur: {"center_seal": row})
    monkeypatch.setattr(mp, "projects", lambda *args, **kwargs: projects)
    raw = {"project_code": code, "bag_style": "center_seal", "qty": 1000, "sides": 1}
    body = {"templateId": "pouch:center_seal", "sku": {"id": 7}, "process": {"making": raw}}
    item = {"kind": "pouch", "planned_quantity": 1000, "artwork_urls": {"front": "url"},
            "previews": {"front": "url"}, "bag_style": "center_seal"}
    (store.files / sha(b"front")).write_bytes(b"front")
    uid = store.receipt("a", {"sha256": sha(b"front"), "bytes": 5, "mime": "image/png"})["uploadId"]
    body.update(productCode="P", designRevision="v3", faces={"front": uid}, pouch_color={"name": "朱红"})

    def publish():
        preview = studio_publish.product_preview(db, body)
        assert preview["bag_style"] == "center_seal"
        body["requestId"] = uuid4().hex
        receipt = store.publish_studio("a", "D", body, {"customerId": 1, "name": "C"}, product_preview=preview)
        with store.connection() as conn:
            saved = json.loads(conn.execute("SELECT manifest FROM design_version WHERE id=?",
                                            (receipt["versionId"],)).fetchone()[0])
        for field in ("process", "sku", "pouch_color"):
            assert saved[field] == body[field]
        return saved

    saved = publish()
    assert "color_name" not in raw
    design_checkout.prepare(db, db, item, saved, projects)
    assert not item["missing"]
    assert item["line"]["making"]["project_code"] == code
    assert item["line"]["product_id"] == (7 if code == mp.SMALL else 0)
    if code == mp.SMALL:
        raw.update(color_name="朱红", sku_id=7)
        publish()
        raw.update(sku_id=841)
        with pytest.raises(ValueError, match="SKU"):
            studio_publish.product_preview(db, body)


def test_pouch_fallback_requires_active_unique_binding(env):
    from src.services.business import design_checkout

    _, db, _ = env
    projects = mp.projects(db)
    project = next(p for p in projects if p["code"] == mp.SMALL)
    config = project["config"]
    raw = {"project_code": mp.SMALL, "qty": 60, "sides": 1, "bag_style": "center_seal", "color_name": " "}
    item = {"kind": "pouch", "planned_quantity": 60, "artwork_urls": {"front": "url"},
            "previews": {"front": "url"}, "bag_style": "center_seal"}

    def prepare(**metadata):
        design_checkout.prepare(db, db, item, {"process": {"making": raw}, **metadata}, projects)
        assert bool(item["missing"]) == (item["line"] is None)
        return item["missing"]

    assert not prepare(sku={"label": " 朱红 "})
    assert not prepare(sku={"id": "7"})
    assert prepare(pouch_color={"name": "不存在"}) == {"color_name": "请选烫金业务色"}
    config["enabled"] = False
    assert "making" in prepare(sku={"id": 7})
    config["enabled"] = True
    config["colors"].append({"name": "红", "hex": "#FF0000", "sku_id": 7})
    assert prepare(sku={"id": 7}) == {"color_name": "请选烫金业务色"}
    config["colors"][0]["sku_id"] = None
    assert prepare(pouch_color={"name": "朱红"}) == {"blank_sku": "请为业务色关联空白袋 SKU"}
    db.execute("UPDATE product_sku SET is_sellable=0 WHERE id=7")
    assert prepare(sku={"id": 7}) == {"blank_sku": "请选择在售的空白袋 SKU"}
    db.execute("UPDATE product_sku SET is_sellable=1, is_listed=0 WHERE id=7")
    projects = mp.projects(db)
    assert prepare(sku={"id": 7}) == {"blank_sku": "请选择在售的空白袋 SKU"}
