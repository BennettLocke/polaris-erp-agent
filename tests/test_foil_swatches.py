"""Real SQLite migration, permissions and Studio catalog paths."""
import copy
import json
from contextlib import contextmanager

import pytest

from src.channels import http_api
from src.channels.http_api import product_models
from src.services.business import AuthService, ProductService, foil_swatches, model_render
from tests.test_studio import client, publishing

READ = "/api/foil-swatches"
ADMIN = "/api/making/foil-swatches"


@pytest.fixture
def web(client, monkeypatch):
    db, _ = client
    auth = AuthService(db=db)
    monkeypatch.setattr(http_api, "get_auth_service", lambda: auth)
    monkeypatch.setattr(product_models, "get_product_service", lambda: ProductService(db=db))
    return http_api.app.test_client()


def test_migration_and_permissions(client, web):
    db, _ = client
    assert web.get(READ).status_code == web.get(ADMIN).status_code == 401
    with web.session_transaction() as session:
        session["auth_user_id"] = 42
    items = web.get(READ).json["data"]
    expected = [
        ("matte_gold", "哑金", "#D4AF5A", .88, .34, .15, 0, 10),
        ("gloss_gold", "亮金", "#E8C358", .96, .14, .45, 0, 20),
        ("red_gold", "红金", "#C9473A", .92, .20, .35, 0, 30),
        ("silver", "烫银", "#DCE2E8", .95, .18, .35, 0, 40),
        ("holo_silver", "镭射银", "#E2E8F0", .96, .14, .5, .85, 50),
        ("black_gold", "烫黑金", "#24272E", .9, .22, .4, 0, 60),
    ]
    assert items == [dict(code=code, name=name, baseHex=color, metalness=m, roughness=r, clearcoat=c,
                          holoIntensity=h, enabled=True, sortOrder=order)
                     for code, name, color, m, r, c, h, order in expected]
    assert web.get(ADMIN).status_code == web.post(ADMIN, json=items[0]).status_code == 403
    db.execute("UPDATE auth_user SET is_admin=1")
    gold = ADMIN + "/matte_gold"
    assert web.put(gold, json=dict(items[0], name="新哑金", metalness=.7)).status_code == 200
    assert web.put(gold, json={"enabled": False}).status_code == 200
    foil_swatches.initialize(db)
    assert len(web.get(READ).json["data"]) == 5
    assert web.get(ADMIN).json["data"][0] == dict(items[0], name="新哑金", metalness=.7, enabled=False)
    assert web.put(gold, json={"enabled": True}).status_code == 200
    new = dict(items[0], code="amber")
    assert web.post(ADMIN, json=new).status_code == 200
    assert web.post(ADMIN, json=new).status_code == 400
    assert web.put(gold, json=new).status_code == 400
    assert web.delete(gold).status_code == 405
    assert web.get(READ).json["data"][:2] == [new, dict(items[0], name="新哑金", metalness=.7)]
    for bad in [dict(code="1a"), dict(code="X"), dict(name=" "), dict(baseHex="#abc"), dict(enabled=1),
                dict(sortOrder=2.3), dict(unknown=3), dict(roughness=-.01), dict(clearcoat=True),
                dict(holoIntensity=1.2), dict(metalness="0.5"), dict(metalness=float("nan"))]:
        assert web.post(ADMIN, json=dict(new, **{"code": "fresh", **bad})).status_code == 400


class CatalogCursor:
    def __init__(self, conn):
        self.conn = conn

    def execute(self, statement, params=()):
        self.result = self.conn.execute(statement.replace("%s", "?"), params)

    def fetchone(self):
        row = self.result.fetchone()
        return dict(row) if row else None

    def fetchall(self):
        return list(map(dict, self.result.fetchall()))


def catalog_schema(db):
    @contextmanager
    def cursor():
        with db.lock, db.conn:
            yield CatalogCursor(db.conn)

    query = db.query
    db.query = lambda sql, args=(): query(sql.replace("JSON_ARRAYAGG", "json_group_array"), args)
    db.cursor = db.transaction = cursor
    db.conn.executescript("""
        ALTER TABLE product_spu ADD COLUMN updated_at;
        ALTER TABLE product_model_asset ADD COLUMN created_at;
        ALTER TABLE product_model_asset ADD COLUMN byte_size DEFAULT 400;
        ALTER TABLE product_model_asset ADD COLUMN origin_spu_id;
        ALTER TABLE system_setting ADD COLUMN updated_at;
        ALTER TABLE product_sku ADD COLUMN inventory_policy;
        ALTER TABLE product_sku ADD COLUMN is_stock_item;
        ALTER TABLE product_sku ADD COLUMN is_sellable DEFAULT 1;
        INSERT INTO product_model_asset(id,url,sha256,materials_json) VALUES (3,'https://example.org/box.glb','abc','[]');
        INSERT INTO product_model_binding VALUES(9,3,NULL);
    """)
    from src.services.business import making_pouches
    with db.transaction() as cur:
        registry = making_pouches._seed(cur)
        cur.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES(?,?)",
                    (making_pouches.REGISTRY, json.dumps(registry)))
    profile = copy.deepcopy(model_render.DEFAULT)
    profile["settings"]["lights"][1]["enabled"] = False
    db.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES(?,?)",
               (model_render.KEY, json.dumps(dict(revision=2, current=profile))))
    profile["settings"]["lights"][0]["enabled"] = False
    bound = dict(assetId=3, spuId=9, sha256="abc", lighting=profile, enabled=True, revision=1,
                 mode="shared", margins=[0]*4, boards=[[280,205]]*2)
    db.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES(?,?)",
               ("proof_model_v1_3", json.dumps(bound)))


def test_studio_catalog(publishing, client):
    db, _ = client
    catalog_schema(db)
    foil_swatches.save(db, {"enabled": False}, "silver")
    data = publishing("products", json={}).json["data"]
    assert data == publishing("products").json["data"]
    assert len(data["foilSwatches"]) == 5
    assert data["foilSwatches"] == foil_swatches.swatches(db)
    settings = data["profile"]["settings"]
    assert [lamp["enabled"] for lamp in settings["lights"]] == [True, False, True]
    assert settings["environment"]["type"] == "SoftStudio"
    item, = data["items"]
    assert [lamp["enabled"] for lamp in item["renderSettings"]["lights"]] == [False, False, True]
    v3 = dict(schemaVersion=3, packageType="box", designAreas=[],
              paperFinish=dict(skuMaterials=[], liningMaterials=[]))
    db.execute("UPDATE product_model_asset SET materials_json=?", (json.dumps(dict(materials=[], packaging=v3)),))
    assert "renderSettings" not in publishing("products", json={}).json["data"]["items"][0]
    db.execute("UPDATE product_model_asset SET materials_json='[]',sha256='changed'")
    assert "renderSettings" not in publishing("products", json={}).json["data"]["items"][0]
