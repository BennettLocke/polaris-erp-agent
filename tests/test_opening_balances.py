"""Opening entries, real ERP queries and HTTP authorization on isolated SQLite."""

import json
import re
from datetime import date
from uuid import uuid4

import pytest

from src.channels import http_api as http
from src.channels.http_api import supplier_accounts
from src.engine.native_db import NativeDBClient
from src.services.business import auth, base, design_checkout, gift_purchases
from src.services.business.cockpit import Cockpit
from tests.test_my_designs_checkout import SCHEMA, Database

CUSTOMER = "/api/customers/1/opening"
BOOKS = "/api/supplier-accounts/balances"
RECORD = "/api/supplier-accounts/record"
TODAY = date.today().isoformat()
MONTH = TODAY[:7]


class OpeningDB(Database):
    _sales_delete_columns_ready = True
    customer_list = NativeDBClient.customer_list

    def __init__(self, path):
        super().__init__(path)
        self.conn.create_function("GREATEST", 2, max)
        design_checkout.ensure_schema(self)
        for prefix in ("016", "017"):
            sql = next(SCHEMA.glob(prefix + "_*.sql")).read_text()
            sql = re.sub(r"\) ENGINE=.*?;", ");", sql)
            sql = re.sub(r"UNIQUE KEY \w+ ", "UNIQUE ", sql)
            sql = re.sub(r"^ +KEY idx.*\n", "", sql, flags=re.MULTILINE).replace(",\n)", "\n)")
            sql = re.sub(r" COMMENT '[^']*'| COLLATE utf8mb4_bin| UNSIGNED", "", sql)
            sql = sql.replace("BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "INTEGER PRIMARY KEY")
            self.conn.executescript(sql.replace("INSERT IGNORE", "INSERT OR IGNORE"))
        self.conn.executescript("""
            ALTER TABLE stock_document ADD COLUMN gift_request_id;
            ALTER TABLE stock_document ADD COLUMN gift_request_hash;
            ALTER TABLE stock_document ADD COLUMN total_amount;
            CREATE TABLE tea_packing_order(status);
            UPDATE product_sku SET cost_price=8,inventory_policy='none' WHERE id=6;
            INSERT INTO party(id,name,kind) VALUES(7,'山岚包装','supplier'),(8,'云和纸品','supplier');
            UPDATE party SET is_monthly_customer=1 WHERE id=1;
            INSERT INTO sales_order(id,sales_no,customer_id,customer_name_snapshot,status,pay_status,
                pay_type,receivable_amount,sales_at) VALUES
                (1,'A',1,'清岚茶业','confirmed','monthly','monthly',520,NOW() || ' 12:00:00'),
                (2,'B',1,'清岚茶业','confirmed','paid','wechat',260,NOW() || ' 13:00:00');
            INSERT INTO sales_order_item(sales_order_id,line_no,sku_id,title_snapshot,amount,quantity,
                cost_price_snapshot) VALUES(1,1,6,'山岚',520,20,8),(2,1,6,'山岚',260,10,8);
        """)

    def execute(self, sql, args=()):
        sql = re.sub(r"DATE_SUB\(NOW\(\), INTERVAL (\d+) (YEAR|MONTH)\)", r"date(NOW(), '-\1 \2')", sql)
        return super().execute(sql, args)


@pytest.fixture
def db(tmp_path, monkeypatch):
    db = OpeningDB(tmp_path / "opening.db")
    monkeypatch.setattr(base, "get_native_db_client", lambda: db)
    monkeypatch.setattr(supplier_accounts, "get_native_db_client", lambda: db)
    monkeypatch.setattr(auth, "_AUTH_READY", True)
    monkeypatch.setattr(http.app, "secret_key", "local-test")
    monkeypatch.delenv("SJAGENT_STUDIO_ARCHIVE", raising=False)
    yield db
    db.conn.close()


@pytest.fixture
def client(db):
    client = http.app.test_client()
    with client.session_transaction() as session:
        session["auth_user_id"] = 43
    return client


def post(client, path, **body):
    response = client.post(path, json=body)
    assert response.status_code == 200, response.json
    return response.json["data"]


def test_customer_opening_and_separate_monthly_settlement(db, client):
    cockpit = Cockpit(db)
    before = cockpit.overview(TODAY, TODAY)
    first = post(client, CUSTOMER, amount="200.25", version=0, date="2024-01-01", note="核实")
    report = cockpit.overview(TODAY, TODAY)
    assert report["kpi"] == before["kpi"]
    assert report["debt"] == report["customers"][0]["debt"] == 720.25
    assert report["kpi"]["cash"] == 260
    second = post(client, CUSTOMER, amount="180.15", version=first["version"], note="更正")
    assert client.get(CUSTOMER).json["data"] == second
    event = second["history"][0]
    assert (event["before"], event["after"], event["delta"]) == ("200.25", "180.15", "-20.10")
    assert event["actor_id"] == 43 and event["actor_name"] == "admin" and event["created_at"]
    assert event["note"] == "更正" and second["history"][1]["date"] == "2024-01-01"
    receipt = {"action": "receipt", "amount": "60.15", "version": second["version"], "pay_type": "wechat"}
    paid = post(client, CUSTOMER, **receipt)
    assert paid["remaining"] == "120.00" and paid["amount"] == "180.15"
    assert client.post(CUSTOMER, json=receipt).status_code == 400
    assert client.post(CUSTOMER, json={"amount": 60, "version": paid["version"]}).status_code == 400
    data = client.get("/api/customers?page=1&filter=debt").json["data"]
    assert data["summary"]["debt_amount"] == data["list"][0]["debt_amount"] == "640.00"
    rows, _, summary = db.customer_balance_ledger(1)
    assert rows[0]["entry_type"] == "opening_receipt" and rows[0]["applied_amount"] == "60.15"
    assert summary["wallet_amount"] == "0.00" and summary["balance_amount"] == "-640.00"
    assert db.customer_sales(1)[2]["unpaid_amount"] == "520.00"
    assert cockpit.overview(TODAY, TODAY)["kpi"]["cash"] == 320.15
    db.customer_month_settlement(1, month=MONTH, amount=520, operator_user_id=43)
    report = cockpit.overview(TODAY, TODAY)
    assert report["debt"] == report["customers"][0]["debt"] == 120
    assert report["kpi"]["cash"] == 840.15
    assert post(client, CUSTOMER, amount="70.15", version=paid["version"])["remaining"] == "10.00"


def test_opening_only(db, client):
    url = "/api/customers/2/opening"
    opened = post(client, url, amount=50, version=0)
    assert Cockpit(db).overview(TODAY, TODAY)["debt"] == 570
    body = {"action": "receipt", "pay_type": "cash", "version": opened["version"]}
    assert client.post(url, json=dict(**body, amount=51)).status_code == 400
    assert post(client, url, amount=50, **body)["remaining"] == "0.00"
    assert db.customer_sales(2)[1] == 0
    assert Cockpit(db).overview(TODAY, TODAY)["debt"] == 520


def supplier_body(client, event, amount, **extra):
    account = client.post(BOOKS, json={"month": MONTH}).json["data"]["accounts"]
    token = next(a["token"] for a in account if a["id"] == 7)
    return dict(
        month=MONTH, request_id=uuid4().hex, supplier=7, event=event, amount=amount, token=token, **extra
    )


def test_supplier_opening_revision_receipt_and_payment(db, client):
    def report():
        result = Cockpit(db).overview(TODAY, TODAY)
        return result["due"], result["kpi"]["net"], result["kpi"]["purchases"]

    assert report() == (None, None, 0)
    post(client, RECORD, **supplier_body(client, "opening", "300.25"))
    assert report() == (300.25, 260, 0)
    post(client, RECORD, **supplier_body(client, "payment", "50", date=TODAY, method="现金", note="已付"))
    body = supplier_body(client, "opening_revision", "260.12", note="核对")
    post(client, RECORD, **body)
    result = post(client, RECORD, **body)
    account = next(a for a in result["accounts"] if a["id"] == 7)
    event = account["events"][0]
    assert (event["opening_before"], event["opening_after"], event["delta"]) == ("300.25", "260.12", "-40.13")
    assert event["actor_id"] == 43 and event["created_at"] and event["note"] == "核对"
    assert report() == (210.12, 210, 0)
    gift_purchases.create(
        db,
        43,
        {
            "request_id": uuid4().hex,
            "items": [{"sku_id": 6, "supplier_id": 7, "quantity": 10, "unit_cost": "8"}],
        },
        False,
    )
    assert report() == (290.12, 210, 80)


def test_invalid_opening(db, client):
    body = supplier_body(client, "opening", 0)
    for amount in ("NaN", "-1", "1.001", "1e3", "abc", True, None, "Infinity"):
        assert client.post(CUSTOMER, json={"amount": amount, "version": 0}).status_code == 400
        assert client.post(RECORD, json={**body, "amount": amount}).status_code == 400
    for sid in (99, 1):
        assert client.post(RECORD, json={**body, "supplier": sid}).status_code == 400
    for status in ("status='disabled'", "deleted_at=NOW()"):
        db.execute(f"UPDATE party SET {status} WHERE id=7")
        db.conn.commit()
        assert client.post(RECORD, json=body).status_code == 400
    db.execute("UPDATE party SET deleted_at=NOW() WHERE id=1")
    db.conn.commit()
    for cid in (1, 7, 99):
        url = f"/api/customers/{cid}/opening"
        assert client.get(url).status_code == 400
        assert client.post(url, json={"amount": 0, "version": 0}).status_code == 400


def test_fresh_authorization_and_projection(db, client):
    post(client, CUSTOMER, amount=70, version=0)
    token = uuid4().hex
    db.execute(
        "INSERT INTO auth_session(user_id,token_hash,expires_at,created_at) VALUES(43,%s,'2099-01-01',NOW())",
        (auth.token_hash(token),),
    )
    assert auth.AuthService(db).verify_token(token)["is_admin"]
    anonymous = http.app.test_client()
    headers = {"Authorization": "Bearer " + token}
    assert anonymous.get(CUSTOMER, headers=headers).status_code == 200
    assert anonymous.post(BOOKS, json={"month": MONTH}, headers=headers).status_code == 200
    assert client.get("/api/customer/list?keyword=清岚").json["data"][0]["opening_remaining"] == "70.00"
    endpoints = [("GET", CUSTOMER), ("POST", CUSTOMER), ("POST", BOOKS), ("POST", RECORD)]
    for method, path in endpoints:
        assert anonymous.open(path, method=method).status_code == 401
    for role in ("staff", "designer", "screen_staff"):
        db.execute("UPDATE auth_user SET role=%s,is_admin=0 WHERE id=43", (role,))
        for method, path in endpoints:
            for headers in ({}, {"Authorization": "Bearer " + token}):
                assert client.open(path, method=method, headers=headers).status_code == 403
        assert client.get("/api/customers/1/balance-ledger").status_code == 403
        if role != "screen_staff":
            for path in ("/api/customers?page=1", "/api/customer/list?keyword=清岚"):
                result = client.get(path)
                assert result.status_code == 200 and "清岚" in str(result.json)
                assert not any(k in str(result.json) for k in ("opening", "debt", "balance_amount"))
    db.execute("UPDATE auth_user SET is_active=0 WHERE id=43")
    assert client.get(CUSTOMER, headers={"Authorization": "Bearer " + token}).status_code == 401


def test_raw_decimal_precision_and_zero_opening(db, client):
    # Parsing JSON as float first would silently convert these to 10.0.
    for path, body in [(CUSTOMER, {"version": 0}), (RECORD, supplier_body(client, "opening", 0))]:
        data = json.dumps({**body, "amount": "amount_here"}).replace('"amount_here"', "10.0000000000000001")
        assert client.post(path, data=data, content_type="application/json").status_code == 400
        post(client, path, **{**body, "amount": 0})
    assert Cockpit(db).overview(TODAY, TODAY)["due"] == 0


def test_staff_can_still_search_sell_and_read_work_orders(db, client, monkeypatch):
    from src.channels.http_api import bag_print

    monkeypatch.setattr(bag_print, "get_native_db_client", lambda: db)
    post(client, CUSTOMER, amount="120", version=0)
    with client.session_transaction() as session:
        session["auth_user_id"] = 44
    customer = client.get("/api/customer/list?keyword=清岚").json["data"][0]
    assert customer["id"] == 1 and "opening_remaining" not in customer
    order = post(
        client,
        "/api/sales/add",
        customer_id=1,
        pay_type="cash",
        pay_status="paid",
        products=[{"product_id": 6, "unit_id": 1, "buy_number": 1, "price": 26}],
    )
    assert order["sales_id"] > 2 and db.customer_balance_ledger(1)[2]["debt_amount"] == "640.00"
    assert client.get("/api/bag-print-orders").status_code == 200
