"""Exercise the real report queries on isolated ERP and design archives."""

from datetime import datetime
from unittest.mock import Mock

import pytest

from design_orders.studio_archive import StudioArchive
from src.channels import http_api as http
from src.services.business import base, design_checkout
from src.services.business.cockpit import SHANGHAI, Cockpit
from tests.test_my_designs_checkout import Database, confirm, design


def local_db(path):
    db = Database(path)
    design_checkout.ensure_schema(db)
    db.conn.executescript("""
        CREATE TABLE supplier_receipt(item_id, state, amount);
        CREATE TABLE supplier_balance_entry(id, supplier_id, event_type, business_date, delta,
                                            balance_after, reversed_entry_id);
        CREATE TABLE tea_packing_order(status);
        UPDATE product_sku SET cost_price=8 WHERE id=6;
        UPDATE product_sku SET cost_price=2 WHERE id=7;
    """)
    return db


@pytest.fixture
def db(tmp_path, monkeypatch):
    db = local_db(tmp_path / "erp.db")
    monkeypatch.setattr(base, "get_native_db_client", lambda: db)
    monkeypatch.delenv("SJAGENT_STUDIO_ARCHIVE", raising=False)
    yield db
    db.conn.close()


def test_period_and_current_metrics(db):
    db.conn.executescript("""
        INSERT INTO sales_order(id,sales_no,customer_id,status,pay_status,pay_type,receivable_amount,
                                sales_at,settlement_ledger_id) VALUES
          (1,'A',1,'confirmed','paid','cash',155,'2025-04-01',NULL),
          (2,'B',1,'completed','monthly','monthly',40,'2025-04-01',NULL),
          (3,'C',2,'deleted','paid','cash',500,'2025-04-01',NULL),
          (4,'D',2,'returned','paid','cash',500,'2025-04-01',NULL),
          (5,'E',2,'canceled','paid','cash',500,'2025-04-01',NULL),
          (6,'F',2,'completed','paid','balance',10,'2025-04-01',NULL),
          (7,'G',2,'completed','paid','wechat',20,'2025-04-01',9),
          (8,'H',2,'completed','paid','wechat',30,'2025-04-01',9),
          (9,'I',2,'completed','paid','cash',35,'2025-03-31',NULL);
        INSERT INTO sales_order_item(sales_order_id,line_no,sku_id,amount,quantity,cost_price_snapshot,
                                      project_code) VALUES
          (1,1,6,100,4,10,NULL),(1,2,6,50,5,0,NULL),(2,1,6,40,2,NULL,NULL),
          (3,1,6,500,1,1,NULL),(6,1,6,10,1,5,'bag_uv'),(7,1,6,20,1,NULL,'label_print'),
          (8,1,6,30,1,0,'pouch_uv');
        INSERT INTO customer_balance_ledger(id,entry_type,amount,balance_delta,created_at) VALUES
          (9,'settlement',48,0,'2025-04-01'),(10,'receipt',7,7,'2025-04-01'),
          (11,'recharge',2,2,'2025-04-01'),(12,'adjustment',7,-7,'2025-04-01');
        INSERT INTO stock_document(id,doc_type,direction,status,confirmed_at) VALUES
          (1,'other_enter','in','confirmed','2025-04-01'),(2,'purchase_in','in','canceled','2025-04-01');
        INSERT INTO stock_document_item(id,stock_document_id,sku_id,quantity) VALUES (1,1,6,5),(2,1,6,3),(3,2,6,3);
        INSERT INTO supplier_receipt VALUES(1,'posted',40),(2,'pending',NULL),(3,'posted',24);
        INSERT INTO workflow_order(status,is_delivered) VALUES ('pending',0),('completed',1);
        INSERT INTO bag_print_workorders(status) VALUES ('waiting'),('printing'),('canceled');
        INSERT INTO tea_packing_order VALUES ('received'),('done');
    """)
    service = Cockpit(db)
    r = service.overview("2025-04-01", "2025-04-01")
    k = r["kpi"]
    assert (k["orders"], k["revenue"], k["difference"], r["previous"]["revenue"]) == (5, 255, 5, 35)
    assert (k["profit"], k["margin"], k["coverage"], k["estimate"], k["service"]) == (60, 60, 52.63, 34, 60)
    assert k["missingOrders"] == 2 and r["missing"][0]["orders"] == ["A", "B"]
    assert k["cash"] == 203 and r["debt"] == 40
    assert r["flows"] == dict(receipt=7, recharge=2, adjustment=-7, settlement=48)
    assert (k["purchases"], k["pending"], k["paid"], k["net"], r["due"]) == (40, 1, None, None, None)
    assert r["trend"][0]["profit"] == r["customers"][0]["profit"] == r["styles"][0]["profit"] == 60
    assert r["stock"][0]["occupied"] == 2000 and r["funnel"] is None
    assert r["backlog"] == dict(uv=1, bag=2, tea=1)
    db.conn.executescript("""
        INSERT INTO supplier_balance_entry VALUES
          (1,1,'opening','2025-03-30',100,100,NULL),(2,1,'payment','2025-04-01',-20,80,NULL),
          (3,1,'payment','2025-04-01',-10,70,NULL),(4,1,'undo_payment','2025-04-01',10,80,3),
          (5,2,'opening','2025-04-01',-10,-10,NULL);
    """)
    r = service.overview("2025-04-01", "2025-04-01")
    assert (r["due"], r["kpi"]["paid"], r["kpi"]["net"]) == (80, 20, 183)


def test_archive_current_confirmation_and_valid_claim(db, tmp_path, monkeypatch):
    store = StudioArchive(tmp_path / "designs")
    monkeypatch.setenv("SJAGENT_STUDIO_ARCHIVE", str(store.root))
    one, two, _ = [design(store, title=name) for name in ("山", "月", "云")]
    confirm(store, one, two)
    day = datetime.now(SHANGHAI).date().isoformat()
    service = Cockpit(db)
    assert service.overview(day, day)["funnel"] == [3, 2, 0, 2]
    db.conn.executescript("""
        INSERT INTO sales_order(id,status) VALUES (1,'confirmed'),(2,'deleted');
        INSERT INTO design_checkout VALUES (1,'a','a','ok',1,43,NOW()),(2,'b','b','ok',2,43,NOW());
    """)
    for i, ref in enumerate([one, two], 1):
        db.execute(
            "INSERT INTO design_order_claim VALUES (%s,%s,%s,%s,NOW())",
            (ref["order_id"], ref["version_id"], i, i),
        )
    assert service.overview(day, day)["funnel"] == [3, 2, 1, 1]


REPORTS = [
    "/api/analytics/cockpit",
    "/api/analytics/hot-products",
    "/api/analytics/sales-overview",
    "/api/dashboard/summary",
    "/api/mini/analytics/hot-products",
    *["/api/customers/1/" + tail for tail in ("sales", "statement", "statement.pdf", "balance-ledger")],
]


def test_web_and_native_access(db, monkeypatch):
    client = http.app.test_client()
    for factory in (
        "get_dashboard_service",
        "get_customer_service",
        "get_customer_balance_service",
        "get_analytics_service",
    ):
        service = Mock()
        service.sales.return_value = service.ledger.return_value = ([], 0, {})
        service.summary.return_value = service.statement.return_value = {}
        service.hot_products.return_value = service.sales_overview.return_value = {}
        monkeypatch.setattr(http, factory, lambda s=service: s)
    monkeypatch.setattr(http, "build_customer_statement_pdf", lambda _: b"pdf")
    for role, expected in [
        (None, 401),
        ("staff", 403),
        ("designer", 403),
        ("screen_staff", 403),
        ("admin", 200),
    ]:
        user = dict(id=1, role=role) if role else None
        monkeypatch.setattr(http, "_current_web_user", lambda: user)
        for url in REPORTS:
            assert client.get(url).status_code == expected, url
        assert client.post("/api/mini/analytics/hot-products").status_code == expected
    # A stale native token must not borrow an admin cookie or cached role.
    verify = Mock(return_value=dict(id=1, role="staff"))
    monkeypatch.setattr(http, "_verify_native_token", verify)
    for url in REPORTS:
        headers = {"Authorization": "Bearer fixture", "X-SJ-Client": "miniapp"}
        assert client.get(url, headers=headers).status_code == 403
        verify.assert_called_with("fixture", force=True)
    verify.return_value = dict(id=1, role="admin")
    for url in REPORTS:
        assert client.get(url, headers=headers).status_code == 200


def test_operational_roles(db, monkeypatch):
    client = http.app.test_client()
    service = Mock()
    service.search.return_value = [{"retail_price": 20, "variants": [{"cost_price": 11}]}]
    service.create_order.return_value = dict(code=0, data={"id": 3})
    service.list.return_value = [dict(id=1, debt_amount=99, year_amount=250)]
    service.cards.return_value = ([], 0)
    service.recent_orders.return_value = {"sales": [{"total_price": 32}], "workflows": []}
    for factory in (
        "get_product_service",
        "get_customer_service",
        "get_sales_service",
        "get_dashboard_service",
    ):
        monkeypatch.setattr(http, factory, lambda: service)
    for role in ("staff", "designer"):
        user = dict(id=2, role=role)
        monkeypatch.setattr(http, "_current_web_user", lambda: user)
        assert client.get("/api/product/search?keyword=tea").json["data"] == [
            {"retail_price": 20, "variants": [{}]}
        ]
        assert client.get("/api/customers").json["data"]["list"] == [{"id": 1}]
        assert client.get("/api/orders/recent").json["data"]["sales"] == []
        assert client.get("/api/sales/cards").status_code == 200
        assert service.cards.call_args.kwargs["operator_id"] == 2
        assert (
            client.post("/api/sales/add", json=dict(customer_id=1, products=[dict(product_id=6)])).status_code
            == 200
        )
    from src.channels.http_api import bag_print

    monkeypatch.setattr(bag_print, "get_native_db_client", lambda: db)
    user = dict(id=3, role="screen_staff")
    assert client.get("/api/bag-print-orders").status_code == 200
    assert client.get("/api/sales/cards").status_code == 403


def test_ownership_and_debt_filters(db, monkeypatch):
    client = http.app.test_client()
    monkeypatch.setattr(http, "_current_web_user", lambda: dict(id=44, role="staff"))
    db.conn.executescript("""
        INSERT INTO sales_order(id,customer_id,created_by_user_id,sales_no,status,sales_at) VALUES
            (1,1,44,'mine','confirmed','2025-05-01'),
            (2,1,43,'other','confirmed','2025-05-01');
    """)
    for path in ("detail", "print-html", "merge-candidates"):
        assert client.get("/api/sales/2/" + path).status_code == 403
    assert client.get("/api/customers?filter=%20debt").status_code == 403
    result = client.get("/api/sales/1/merge-candidates")
    assert [r["sales_no"] for r in result.json["data"]["orders"]] == ["mine"]


def test_demoted_native_admin_cannot_use_cached_authorization(db, monkeypatch):
    from secrets import token_hex

    from src.services.business import auth

    monkeypatch.setattr(auth, "_AUTH_READY", True)
    token = token_hex()
    db.execute(
        "INSERT INTO auth_session(user_id,token_hash,expires_at,created_at) VALUES(43,%s,'2099-01-01',NOW())",
        (auth.token_hash(token),),
    )
    service = auth.AuthService(db)
    assert service.verify_token(token)["is_admin"]
    db.execute("UPDATE auth_user SET role='staff', is_admin=0 WHERE id=43")
    try:
        response = http.app.test_client().get(
            "/api/analytics/cockpit", headers={"Authorization": "Bearer " + token}
        )
        assert response.status_code == 403
    finally:
        auth._TOKEN_CACHE.pop(token, None)
