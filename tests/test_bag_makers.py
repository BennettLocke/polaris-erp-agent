"""Isolated inventory, receipt and HTTP regression fixtures."""

from pathlib import Path
from unittest.mock import Mock
import sqlite3

import pytest

from src.channels import http_api as web
from src.core.tools import erp_tools
from src.services.business import bag_makers as bags
from tests.test_supplier_accounts import Store


def make_store():
    db = Store()
    db.conn.executescript("""
    ALTER TABLE product_spu ADD default_category_id;
    ALTER TABLE product_sku ADD primary_category_id DEFAULT 10;
    ALTER TABLE product_sku ADD is_listed DEFAULT 1;
    ALTER TABLE product_sku ADD sku_no DEFAULT 'SJ0506';
    ALTER TABLE product_sku ADD main_image_url;
    ALTER TABLE product_sku ADD detail_image_urls;
    CREATE TABLE product_media(id,spu_id,sku_id,media_type,url,is_active,sort_order);
    CREATE TABLE product_category(id,parent_id,code,name,product_type,is_enabled,sort_order);
    INSERT INTO product_category VALUES (10,NULL,'bag_plain_color','纯色泡袋','bag',1,1),
        (11,12,'bag_blank','空白泡袋','bag',1,0),(12,NULL,'bag','泡袋','bag',1,2);
    INSERT INTO product_spu(id,title,product_type) VALUES (4,'空白泡袋','bubble_bag'),(5,'已下架','bag');
    INSERT INTO product_sku(id,spu_id,sku_no,primary_category_id,is_listed,unit_id,cost_price)
        VALUES (5,4,'SJ0507',11,1,2,3),(6,5,'SJ0508',11,0,2,2);
    """)
    sql = (
        Path(__file__).parents[1] / "database/schema/029_bag_maker_tag_staging.sql"
    ).read_text()
    db.conn.executescript((sql.split(" ENGINE=")[0] + ";") * 2)
    db.receive(2, sku=4, qty=3)
    db.receive(3, sku=4, qty=2, cost=5)
    return db


@pytest.fixture
def store():
    db = make_store()
    yield db
    db.conn.close()


def test_cards_undo_and_validation(store):
    with store.transaction() as cur:
        data = bags.cards(cur)
        assert [c["id"] for c in data["items"]] == [3, 4, 5]
        assert [c["listed"] for c in data["items"]] == [True, True, False]
        assert not data["items"][1]["images"]
        assert len(data["categories"]) == 2
        for invalid in (999, 292, 288, True):
            with pytest.raises(ValueError):
                bags.edit(cur, 1, dict(id=3, supplier_id=invalid))
        first = bags.edit(cur, 1, dict(id=3, supplier_id=None))
        assert first["status"] == "pending" and bags.batch(cur, 1)["count"] == 0
        second = bags.edit(cur, 1, dict(id=3, supplier_id=7, **first))
        with pytest.raises(ValueError):
            bags.edit(cur, 1, dict(id=3, **first), True)
        assert bags.edit(cur, 1, dict(id=3, **second), True) == first
        assert bags.edit(cur, 1, dict(id=3, **first), True)["status"] is None


def test_maker_order_and_summary(store):
    with store.transaction() as cur:
        expected = [
            (292, "天龙"), (6, "岩色"), (293, "士豪"), (7, "鑫创艺"),
            (285, "神画"), (286, "金山"), (288, "顶点"), (8, "武洋"),
        ]
        assert bags.cards(cur)["makers"] == [
            dict(id=sid, label=label) for sid, label in expected
        ]
        cur.execute("INSERT INTO party VALUES(288,'顶点','active','supplier',NULL)")
        for spu, supplier in [(3, 288), (4, 8), (5, None)]:
            bags.edit(cur, 1, dict(id=spu, supplier_id=supplier))
        assert [c["supplier_label"] for c in bags.cards(cur)["items"]] == [
            "顶点", "武洋", "待定"
        ]
        preview = bags.batch(cur, 1)
        assert preview["count"] == 2
        assert not preview["conflicts"]
        cur.execute("UPDATE party SET status='disabled' WHERE id IN (288,8)")
        preview = bags.batch(cur, 1)
        assert preview["count"] == 0
        assert {c["id"] for c in preview["conflicts"]} == {3, 4}


def test_conflict_preview_and_apply(store):
    with store.transaction() as cur:
        for spu in (3, 4):
            bags.edit(cur, 1, dict(id=spu, supplier_id=7))
        preview = bags.batch(cur, 1)
        assert preview["count"] == 2
        assert [l["amount"] for l in preview["lines"]] == ["24.00", "10.00"]
        cur.execute("UPDATE product_spu SET default_supplier_id=8 WHERE id=4")
        result = bags.batch(cur, 2, preview)
        assert result["count"] == 1 and result["conflicts"][0]["id"] == 4
        cur.execute(
            "SELECT status,applied_by FROM bag_maker_tag_staging WHERE spu_id=3"
        )
        assert cur.fetchone() == dict(status="applied", applied_by=2)
        cur.execute(
            "SELECT default_supplier_id FROM product_spu WHERE id IN (3,4) ORDER BY id"
        )
        assert [r["default_supplier_id"] for r in cur.fetchall()] == [7, 8]
        cur.execute("SELECT * FROM supplier_receipt")
        assert not cur.fetchall()


def test_rollback_and_stale_preview(store):
    with store.transaction() as cur:
        tag = bags.edit(cur, 1, dict(id=3, supplier_id=7))
        preview = bags.batch(cur, 1)
        bags.edit(cur, 1, dict(id=3, supplier_id=7, **tag))
        with pytest.raises(ValueError):
            bags.batch(cur, 1, preview)
        cur.execute("""CREATE TRIGGER fail BEFORE UPDATE ON bag_maker_tag_staging
            BEGIN SELECT RAISE(ABORT,'stop'); END""")
    with pytest.raises(sqlite3.IntegrityError), store.transaction() as cur:
        bags.batch(cur, 1, bags.batch(cur, 1))
    assert (
        store.conn.execute(
            "SELECT default_supplier_id FROM product_spu WHERE id=3"
        ).fetchone()[0]
        is None
    )


@pytest.mark.parametrize("user,code", [(None, 401), ({"id": 2, "role": "sales"}, 403)])
def test_admin_only(monkeypatch, user, code):
    monkeypatch.setattr(web, "_current_web_user", lambda: user)
    for action in ("cards", "save", "undo", "preview", "apply"):
        assert (
            web.app.test_client()
            .post("/api/admin/bag-makers/" + action, json={})
            .status_code
            == code
        )


def test_public_and_agent_projections(monkeypatch):
    secret = dict(
        default_supplier_id=7,
        default_supplier_name="厂",
        default_supplier_status="active",
        manufacturer_id=7,
        manufacturer_name="厂",
        supplier_id=7,
        supplier_name="厂",
    )
    row = dict(
        id=3,
        title="泡袋",
        variants=[dict(skus=[secret])],
        manufacturer_list=[secret],
        **secret,
    )
    service = Mock()
    service.info.return_value = service.options.return_value = row
    service.search.return_value = [row]
    monkeypatch.setattr(web, "get_product_service", lambda: service)
    monkeypatch.setattr(web, "_mini_home_design_payload", lambda: {})
    monkeypatch.setattr(web, "_db_product_list", lambda *a, **kw: ([row], 1))
    monkeypatch.setattr(erp_tools, "_product_service", lambda: service)
    client = web.app.test_client()

    def clean(value):
        assert "supplier" not in str(value) and "manufacturer" not in str(value)

    for admin in (0, 1):
        monkeypatch.setattr(
            web, "_current_web_user", lambda: dict(id=1, is_admin=admin)
        )
        for path in (
            "/api/mini/home",
            "/api/mini/search/datalist",
            "/api/mini/goods/detail?id=3",
            "/api/product/3",
            "/api/product/options",
            "/api/product/list",
        ):
            response = client.get(path)
            assert response.status_code == 200 and response.json["code"] == 0, (
                path,
                response.json,
            )
            if admin and path.startswith("/api/product/"):
                assert "manufacturer_list" in str(response.json)
            else:
                clean(response.json)
    service.product_inventory.return_value = [row]
    monkeypatch.setattr(erp_tools, "_inventory_service", lambda: service)
    clean(erp_tools.inventory_query_by_id(3))
    clean(erp_tools.product_info(3))
    clean(erp_tools.product_search("泡袋"))


def test_party_and_receipt_exclusions(store):
    with store.transaction() as cur:
        for field in ("kind='both'", "status='disabled'", "deleted_at='2026-01-01'"):
            cur.execute("UPDATE party SET " + field + " WHERE id=7")
            with pytest.raises(ValueError):
                bags.edit(cur, 1, dict(id=3, supplier_id=7))
            cur.execute(
                "UPDATE party SET kind='supplier',status='active',deleted_at=NULL WHERE id=7"
            )
        bags.edit(cur, 1, dict(id=3, supplier_id=7))
        cur.execute("UPDATE stock_document SET related_party_id=8 WHERE id=2")
        cur.execute("UPDATE stock_document SET doc_no='MANUAL' WHERE id=3")
        assert bags.batch(cur, 1)["lines"] == []
        cur.execute("UPDATE stock_document SET related_party_id=NULL WHERE id=2")
        preview = bags.batch(cur, 1)
        cur.execute("UPDATE stock_document SET canceled_at='2026-01-01' WHERE id=2")
        with pytest.raises(ValueError):
            bags.batch(cur, 1, preview)


def test_preview_required_and_bound_to_admin(store, monkeypatch):
    from importlib import import_module

    route = import_module("src.channels.http_api.bag_makers")
    monkeypatch.setattr(route, "get_native_db_client", lambda: store)
    monkeypatch.setattr(web.app, "secret_key", "isolated-test")
    actor = dict(id=1, is_admin=1)
    monkeypatch.setattr(web, "_current_web_user", lambda: actor)
    client = web.app.test_client()

    def post(action, **body):
        return client.post("/api/admin/bag-makers/" + action, json=body)

    assert post("save", id=3, supplier_id=7).status_code == 200
    assert post("apply").status_code == 400
    token = post("preview").json["data"]["token"]
    actor["id"] = 2
    assert post("apply", token=token).status_code == 400
    actor["id"] = 1
    assert post("apply", token=token).json["data"]["count"] == 1
    assert post("apply", token=token).status_code == 400


def test_card_gallery_uses_catalog_cover_and_identifies_fallbacks(store):
    with store.transaction() as cur:
        cur.execute("""UPDATE product_sku SET main_image_url='https://img.513sjbz.com/sku.jpg',
            detail_image_urls='["https://513sjbz.oss-cn-beijing.aliyuncs.com/sku.jpg","detail.jpg"]'
            WHERE spu_id=4""")
        cur.execute("""INSERT INTO product_media VALUES
            (1,4,NULL,'main_image','old.jpg',1,0),
            (2,4,NULL,'main_image','cover.jpg',1,0),
            (3,4,NULL,'main_image','inactive.jpg',0,0),
            (4,4,5,'main_image','variant.jpg',1,0),
            (5,4,NULL,'main_image','later.jpg',1,1)""")
        card = bags.cards(cur)["items"][1]
        assert card["images"] == ["cover.jpg", "https://img.513sjbz.com/sku.jpg", "detail.jpg"]
        assert card["image_kinds"] == ["main", "sku", "detail"]
        cur.execute("DELETE FROM product_media WHERE spu_id=4")
        card = bags.cards(cur)["items"][1]
        assert card["images"] == ["https://img.513sjbz.com/sku.jpg", "detail.jpg"]
        assert card["image_kinds"] == ["main", "detail"]
        cur.execute("UPDATE product_sku SET main_image_url=NULL WHERE spu_id=4")
        assert bags.cards(cur)["items"][1]["image_kinds"] == ["detail", "detail"]
