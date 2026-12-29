import io
import json
import sqlite3
from unittest.mock import patch

import pytest

from src.channels import http_api
from src.engine.native_db import NativeDBClient
from src.services.business import model_proof, product_models, pouch, series_calibration
from src.services.business.products import ProductService
from tests.test_native_product_models import ModelConnection, ModelCursor
from tests.test_product_models import document, glb


def package(kind="box"):
    doc = document()
    keys = ["front"] if kind == "box" else ["backRight", "front", "left", "right", "backLeft"]
    doc["materials"] = [{} for _ in range(8)]
    doc["accessors"].append(dict(componentType=5126, count=3, type="VEC2", bufferView=0))
    slots = [6, 2, 4, 0, 3][:len(keys)]
    doc["meshes"][0]["primitives"] = [dict(attributes=dict(POSITION=0, TEXCOORD_0=1), material=i) for i in slots]
    doc["asset"]["extras"] = dict(schemaVersion=3, packageType=kind, seriesKey="喜悦", frontAxis="-Z",
        sealStyle="side_seal", size_mm=[72, 176, 41],
        paperFinish=dict(skuMaterials=slots, liningMaterials=[1], fixedMaterials=[7],
                         base="#f5f5f5", albedoMean=[.8, .9, 1], finishOverrides=[]),
        designAreas=[dict(regionKey=key, width_mm=24.5+i, heightMm=176+i, materialIndex=slot,
                          uvChannel=0, sealMargins_mm=dict(top=8, backSeam=2))
                     for i, (key, slot) in enumerate(zip(keys, slots))])
    return doc


def test_dynamic_regions_and_legacy():
    meta = product_models.validate_model_bytes(glb(package("pouch")))
    regions = meta["designRegions"]
    assert [r["id"] for r in regions] == ["front", "backLeft", "backRight", "left", "right"]
    assert [r["materialIndex"] for r in regions] == [2, 3, 6, 4, 0]
    assert regions[0]["widthMm"] == 25.5 and regions[0]["height_mm"] == 177
    assert regions[0]["sealMarginsMm"]["backSeam"] == 2
    assert pouch.unpack(pouch.pack(meta["materials"], meta))[1]["designRegions"] == regions
    for version in [None, 1, 2]:
        doc = document()
        doc["asset"]["extras"] = dict(schemaVersion=version, designAreas=[])
        assert "auto_config" not in product_models.validate_model_bytes(glb(doc))


@pytest.mark.parametrize("bad", [dict(materialIndex=2), dict(materialIndex=12), dict(uvChannel=1),
                                  dict(widthMm=0), dict(regionKey="side"), dict(heightMm=False)])
def test_invalid_v3_does_not_fall_back(bad):
    doc = package("pouch")
    doc["asset"]["extras"]["designAreas"][0].update(bad)
    with pytest.raises(ValueError):
        product_models.validate_model_bytes(glb(doc))


def test_invalid_v3_uv_and_guide_defaults():
    doc = package("pouch")
    del doc["meshes"][0]["primitives"][1]["attributes"]["TEXCOORD_0"]
    with pytest.raises(ValueError, match="UV0"):
        product_models.validate_model_bytes(glb(doc))
    doc = package()
    area = doc["asset"]["extras"]["designAreas"][0]
    area.update(guideOnly=True, guideNode="设计区域_正面", normalLocal=[0, 0, -1], rightLocal=[1, 0, 0])
    region, = product_models.validate_model_bytes(glb(doc))["auto_design_regions"]
    assert region["guideNode"] == "设计区域_正面" and region["normalLocal"] == [0, 0, -1]


@pytest.mark.parametrize("kind", ["box", "pouch"])
def test_api_auto_bind_matches_staged(monkeypatch, tmp_path, kind):
    db = object.__new__(NativeDBClient)
    monkeypatch.setattr(http_api, "_current_web_user", lambda: {"id": 7})
    monkeypatch.setattr(http_api, "_has_permission", lambda p: True)
    monkeypatch.setattr(http_api, "UPLOAD_DIR", tmp_path)
    monkeypatch.setattr("src.channels.http_api.product_models.get_product_service", lambda: ProductService(db))
    monkeypatch.setattr(product_models, "upload_model_file", lambda *a: dict(url="https://a/m.glb", path="m.glb"))
    monkeypatch.setattr(product_models, "cleanup_model_object", lambda *a: True)
    execute = ModelCursor.execute

    def record(cur, sql, args=()):
        if "INSERT INTO system_setting" in sql:
            cur.connection.state[args[0]] = json.loads(args[1])
            return
        return execute(cur, sql, args)

    monkeypatch.setattr(ModelCursor, "execute", record)
    client = http_api.app.test_client()

    def post(**args):
        return client.post("/api/product/models/upload", data=dict(model=(io.BytesIO(glb(package(kind))), "v3.glb"), **args))

    assert post(auto_bind="true").status_code == 400
    states = []
    for auto in ["false", "true"]:
        conn = ModelConnection()
        with patch.object(db, "_get_connection", return_value=conn):
            asset = post(spu_id="10", auto_bind=auto).get_json()["data"]
            if auto == "false":
                assert not conn.state["bindings"]
                with db.transaction() as cur:
                    db._save_product_model_binding(cur, 10, asset["id"], 7)
            assert conn.state["bindings"] == {10: 1}
            config = json.loads(conn.state["configs"][10])
            assert config == asset["auto_config"]
            assert config["lining"]["indices"] == [1] and config["material_indices"] == asset["auto_material_indices"]
            proof = conn.state.get("proof_model_v1_1")
            if kind == "box":
                assert proof["boards"] == [[24.5, 176]] and proof["spuId"] == 10
                assert proof["layout"]["surfaces"][0]["cut"]["box"] == [11.75, 15, 1, 146]
                model_proof.validate_layout(proof["layout"], proof["boards"], proof["mode"])
            states.append((config, proof))
    assert states[0] == states[1]
    conn = ModelConnection()
    with patch.object(db, "_get_connection", return_value=conn):
        assert post(spu_id="404", auto_bind="true").status_code == 400
        assert not conn.state["assets"]


def test_series_isolation_borrow_order_and_confirm():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript("""
    CREATE TABLE product_spu(id,series,size_label,status DEFAULT 'active',deleted_at);
    CREATE TABLE product_sku(id,spu_id,color,main_image_url,detail_image_urls,status DEFAULT 'active',is_listed DEFAULT 1,deleted_at);
    CREATE TABLE product_media(id,spu_id,sku_id,url,media_type,is_active,sort_order);
    CREATE TABLE product_series_color_calibration(series_key,color_name,target_srgb,source_spu_id,source_size_label,
        source_image_url,sample_meta_json,updated_at,updated_by,PRIMARY KEY(series_key,color_name));
    INSERT INTO product_spu(id,series,size_label) VALUES (1,' 喜悦 ','一两'),(2,'喜悦','三两'),(3,'喜悦','半斤'),(4,'岩味','大盒');
    INSERT INTO product_sku(id,spu_id,color,main_image_url,detail_image_urls) VALUES
        (10,1,'红',NULL,NULL),(11,1,'黑','unlisted',NULL),(12,2,'黑','black',NULL),
        (13,2,'红','red',NULL),(14,3,'红','large','["detail"]'),(15,4,'红','wrong',NULL);
    UPDATE product_sku SET is_listed=0 WHERE id=11;
    INSERT INTO product_media VALUES(1,3,14,'media','color_image',1,1),(2,2,12,'black2','color_image',1,2);
    """)

    class Cursor:
        def execute(self, sql, args):
            self.c = conn.execute(sql.split("ON DUPLICATE")[0].replace("%s", "?"),
                                  tuple(str(v) if hasattr(v, "isoformat") else v for v in args))

        def fetchone(self):
            return dict(self.c.fetchone())

        def fetchall(self):
            return list(map(dict, self.c.fetchall()))

    cur = Cursor()
    red, = series_calibration.read(cur, 1)["colors"]
    assert [i["source_image_url"] for i in red["candidates"]] == ["large", "detail", "media", "red"]
    origin = dict(red["candidates"][0], pose="closed", kind="borrowed", color_name="红")
    sample = dict(state="review", source="photo", origin=origin, center=[500, 500], radius=70,
                  lighting="aa112233", target="#A22020", value="#CB3232")
    config = {"samples": {"10": {"closed": sample}}}
    series_calibration.sync(cur, 1, config, {}, 7)
    assert not series_calibration.read(cur, 1)["colors"][0]["calibration"]
    sample["state"] = "confirmed"
    series_calibration.sync(cur, 1, config, {}, 7)
    black, red = series_calibration.read(cur, 2)["colors"]
    assert black["calibration"] is None and not black["candidates"]
    assert red["calibration"]["target_srgb"] == sample["target"] and not red["candidates"]
    assert red["calibration"]["source_size_label"] == "半斤"


def test_pouch_config_survives_projection_and_share_snapshot():
    from design_orders.sharing import suite_model
    from src.engine.product_model_config import project_config, validate_config
    from src.services.business import packaging_v3, pouch_config

    asset = dict(product_models.validate_model_bytes(glb(package("pouch"))), id=3)
    config = dict(packaging_v3.defaults(asset), pouch_shared_side=False, sku_colors={"8": "#AB1122"})
    saved = validate_config(config, asset, {"8": "8"})
    assert project_config(saved, ["8"], include_samples=True)["pouch_shared_side"] is False
    with pytest.raises(ValueError, match="V3 材质"):
        validate_config(dict(config, material_indices=[0]), asset, {"8": "8"})
    row = dict(materials_json=json.dumps(pouch.pack(asset["materials"], asset)),
               model_config=json.dumps(saved), sku_id=8, url="https://example.org/film.glb")
    assert pouch_config.resolve(row, [], {}, seal_style="center_seal").seal_style == "side_seal"

    class Catalog:
        def query(self, *args):
            return [row]

    live = suite_model(Catalog(), dict(templateId="spu:9", sku=dict(id=8)), {})
    assert live["designRegions"] == asset["designRegions"]
    archived = suite_model(None, {}, dict(live, hasModel=True))
    assert archived == live


def test_series_route_checks_permissions_and_spu(monkeypatch):
    from contextlib import nullcontext
    from unittest.mock import Mock

    monkeypatch.setattr(http_api, "_current_web_user", lambda: {"id": 7})
    monkeypatch.setattr(http_api, "_has_permission", lambda p: False)
    client = http_api.app.test_client()
    path = "/api/product/models/series-calibration"
    assert client.get(path + "?spu_id=1").status_code == 403
    monkeypatch.setattr(http_api, "_has_permission", lambda p: True)
    assert client.get(path).status_code == 400
    db = Mock()
    db.transaction.return_value = nullcontext("cursor")
    monkeypatch.setattr("src.channels.http_api.product_models.get_product_service", lambda: ProductService(db))
    with patch.object(series_calibration, "read", return_value={"colors": []}) as read:
        response = client.get(path + "?spu_id=1")
        assert response.get_json()["data"] == {"colors": []}
        assert response.cache_control.no_store
        read.assert_called_once_with("cursor", 1)


def test_exported_v3_node_zero_and_mixed_lining_survive_storage():
    from src.engine.product_model_config import validate_config
    from src.services.business import packaging_v3

    doc = package()
    doc["nodes"] = [dict(name="正面设计区域", extras=dict(guideOnly=True), mesh=1),
                    dict(name="顶盖", mesh=0, children=[0])]
    doc["meshes"].append(dict(primitives=[dict(attributes=dict(POSITION=0), material=5)]))
    doc["scenes"][0]["nodes"] = [1]
    meta = doc["asset"]["extras"]
    meta.update(specKey="样品三两", designRegionVersion=3, insertCount=0, playOnce=True)
    meta["paperFinish"].update(name="纤维面纸", base="#684943", finishOverrides=[6])
    meta["designAreas"][0].update(node=0, name="正面设计区域", part="顶盖", guideOnly=True)
    doc["materials"][1]["pbrMetallicRoughness"] = dict(baseColorFactor=[1, .5, 0, 1])
    asset = dict(product_models.validate_model_bytes(glb(doc)), id=1)
    restored = pouch.unpack(pouch.pack(asset["materials"], asset))[1]
    assert restored["specKey"] == meta["specKey"] and restored["playOnce"] is True
    assert restored["paperFinish"] == meta["paperFinish"]
    assert restored["auto_design_regions"][0]["node"] == 0
    config = packaging_v3.defaults(asset)
    assert config["default_pose"] == "closed"
    assert config["lining"]["color"] == "#FFBC00"
    meta["paperFinish"]["liningMaterials"].append(3)
    mixed = dict(product_models.validate_model_bytes(glb(doc)), id=1)
    assert mixed["auto_lining_indices"] == [1, 3]
    assert "lining" not in validate_config(packaging_v3.defaults(mixed), mixed, {})
    meta["designAreas"][0]["materialIndex"] = 2
    with pytest.raises(ValueError, match="实体材质"):
        product_models.validate_model_bytes(glb(doc))
    meta["designAreas"][0]["node"] = 12
    with pytest.raises(ValueError, match="定位节点"):
        product_models.validate_model_bytes(glb(doc))


def test_exported_pouch_fin_excluded_from_flat_panels():
    doc = package("pouch")
    meta = doc["asset"]["extras"]
    meta.update(flat_mm=[52, 110], size_mm=[52, 19.5297, 104.65], gusset_mm=20,
                fin={"width_mm": 5, "back_layout_mm": [36, 5, 11]})
    for area, width in zip(meta["designAreas"], [11, 52, 20, 20, 36]):
        area.update(width_mm=width, heightMm=110, sealMargins_mm=dict(top=8.5, bottom=8, left=0, right=0))
    asset = product_models.validate_model_bytes(glb(doc))
    _, restored = pouch.unpack(pouch.pack(asset["materials"], asset))
    assert restored["flat_mm"] == [52, 110] and restored["gusset_mm"] == 20
    assert restored["fin"]["width_mm"] == 5
    assert [r["widthMm"] for r in restored["designRegions"]] == [52, 36, 11, 20, 20]
    meta["paperFinish"]["finishOverrides"] = [7]
    with pytest.raises(ValueError, match="finishOverrides"):
        product_models.validate_model_bytes(glb(doc))
