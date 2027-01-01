import hashlib
import io
import json

import pytest

from design_orders.sharing import suite_model
from src.channels.http_api.studio_publish import product_preview
from src.services.business import making_projects as mp, model_proof, product_models
from tests.test_mini_designs import ADMIN, BASE, RESOLVE, env
from tests.test_pouch_config import client, store
from tests.test_packaging_v3 import glb, package


def setup_assets(db):
    db.conn.executescript("""
        CREATE TABLE assets(id INTEGER PRIMARY KEY,sha256,byte_size,url,materials_json,deleted_at,
            origin_spu_id,created_at,updated_at,oss_key UNIQUE,file_name,animation_count,uploaded_by);
        INSERT INTO assets(id,sha256,byte_size,url,materials_json) SELECT id,sha256,byte_size,url,materials_json
            FROM product_model_asset;
        DROP TABLE product_model_asset;
        ALTER TABLE assets RENAME TO product_model_asset;
    """)


def sample_doc(spec, base="#971729"):
    doc = package("pouch")
    raw = doc["asset"]["extras"]
    w, d, h = spec.dimensions
    raw.update(specKey=spec.label,sealStyle=spec.seal, flat_mm=[w, h], gusset_mm=d, fin=dict(width_mm=5,back_layout_mm=[spec.back[0],5,spec.back[1]]),
               paperFinish=dict(skuMaterials=[0,1,2,3,4,5,7], base=base))
    slots = [0,1,2,3,7]
    raw["designAreas"] = [dict(id=k, widthMm=x, heightMm=h, materialIndex=i)
        for k, x, i in zip(["front","backLeft","backRight","left","right"], [w,*spec.back,d,d], slots)]
    doc["meshes"][0]["primitives"] = [dict(attributes=dict(POSITION=0,TEXCOORD_0=1),material=i)
                                         for i in [*slots,4,5]]
    return doc


def sample(spec, base="#971729"):
    return glb(sample_doc(spec, base))


@pytest.fixture
def mounted(store, monkeypatch):
    from scripts.ops import mount_making_pouches as ops
    from src.services.business import making_pouches as bags
    setup_assets(store)
    files = {style: sample(spec) for style, spec in bags.SPECS.items()}
    assert set(files) == set(ops.SOURCES) and len(files) == 6
    for style, data in files.items():
        monkeypatch.setitem(ops.SOURCES, style, (ops.SOURCES[style][0], hashlib.sha256(data).hexdigest()))
    monkeypatch.setattr(ops, "download", lambda url: next(files[s] for s, (path, _) in ops.SOURCES.items() if path in url))
    before = store.conn.total_changes
    assert ops.run(store, 42) == 6 and store.conn.total_changes == before
    assert ops.run(store, 42, apply=True) == 6
    count = store.conn.total_changes
    assert ops.run(store, 42, apply=True) == 0 and store.conn.total_changes == count
    assert store.conn.execute("SELECT COUNT(*) FROM product_model_asset").fetchone()[0] == 7
    for table in ("product_spu", "product_sku", "product_model_binding"):
        assert store.conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 1
    return bags


def test_six_templates_and_quotes(mounted, client, store):
    old = dict(bag_styles=["center_seal","side_seal"], safe_inset_mm=6, colors=[], allow_custom_color=True)
    store.conn.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES(?,?)",
                       (mp.PREFIX+"pouch_common", json.dumps(old)))
    data = model_proof.catalog(store, workspace=True)
    assert set(data) == {"items","profile","renderRevision","makingProjects"}
    assert data["makingProjects"] == client.get("/api/making/projects").json["data"]
    assert len(data["items"]) == 7 and len({item["templateId"] for item in data["items"]}) == 7
    project = data["makingProjects"][1]
    assert project["bag_styles"] == list(mounted.SPECS)
    for item in data["items"][1:]:
        code = item["styleCode"]
        spec = mounted.SPECS[code]
        model = project["models"][code]
        assert model["asset_id"] == item["assetId"] and model["spu_id"] == item["spuId"]
        assert model["dimensions_mm"] == list(spec.dimensions)
        assert item["pouchConfig"]["sealStyle"] == spec.seal
        assert item["config"]["material_indices"] == model["material_indices"] == [0, 1, 2, 3, 4, 5, 7]
        assert [a["materialIndex"] for a in item["designRegions"]] == [0,1,2,3,7]
        assert len(item["designFaces"]) == 5
        assert item["skus"][0]["id"] not in {s["id"] for s in project["skus"]}
        order = dict(project_code=mp.FACTORY, bag_style=code, sides=2, qty=5000)
        quote = client.post("/api/making/quote", json=order).json["data"]
        assert quote["total_price"] == 1150 and quote["sku_id"] == 0 and quote["bag_style"] == spec.label
        draft = dict(config=project["config"], bag_styles=old["bag_styles"] if code in mp.STYLES else [code])
        assert client.post("/api/making/quote", json=dict(order,draft=draft)).json["data"] == quote
        assert mp.sales_line(data["makingProjects"], dict(making=order,price=.23,buy_number=5000,making_total=1150)) == quote
        raw = dict(templateId=item["templateId"], base_color_hex="#AABBCC")
        product = product_preview(store, raw)
        model = suite_model(store, raw, product)
        assert model["glb_url"] == item["url"] and model["base_color_hex"] == "#AABBCC"
        assert model["designRegions"] == item["designRegions"] and model["material_indices"] == [0, 1, 2, 3, 4, 5, 7]
    assert client.post("/api/making/quote", json=dict(order, bag_style="fake")).status_code == 400


@pytest.mark.parametrize("spu", [831,841])
def test_archived_snapshot_fallback(store, spu):
    raw = dict(templateId=f"spu:{spu}")
    archived = dict(hasModel=True,glb_url="https://example.org/old.glb",material_indices=[0,1,2,3,4,5])
    assert suite_model(store,raw,archived)["glb_url"] == archived["glb_url"]
    assert not suite_model(store,raw,{})["glb_url"]


def test_atomic_replacement(mounted, client, store, monkeypatch):
    from scripts.ops import mount_making_pouches as ops
    monkeypatch.setattr(product_models, "upload_model_file", lambda *args: dict(url="https://example.org/new.glb",path="new.glb"))
    monkeypatch.setattr(product_models, "cleanup_model_object", lambda *args: True)
    style = "center_seal_11cm"
    def current():
        return next(i for i in model_proof.catalog(store,workspace=True)["items"] if i.get("styleCode") == style)
    old = current()
    def replace(code):
        return client.post("/api/making/pouches/"+style+"/model", data=dict(
            expected_asset_id=str(old["assetId"]), model=(io.BytesIO(sample(mounted.SPECS[code],"#112233")), "new.glb")))
    assert replace("center_seal").status_code == 400
    assert replace(style).status_code == 200
    assert replace(style).status_code == 400
    assert ops.run(store,42,apply=True) == 0
    new = current()
    assert new["templateId"] == old["templateId"] and new["assetId"] != old["assetId"]
    assert old["assetId"] in new["previousAssetIds"]
    assert new["designRevision"] != old["designRevision"]


def test_service_rejects_mixed_up_metadata(mounted, store):
    spec = mounted.SPECS["side_seal_11cm"]
    asset = product_models.validate_model_bytes(sample(spec))
    for invalid in [dict(sealStyle="center_seal"), dict(gusset_mm=25), dict(flat_mm=[52,150]),
                    dict(fin=dict(width_mm=5,back_layout_mm=[21,5,26]))]:
        with pytest.raises(ValueError):
            mounted.validate("side_seal_11cm", dict(asset, **invalid))


@pytest.mark.parametrize("merged", [False, True])
def test_service_sharing_preserves_unfolded_dimensions(mounted, store, env, merged):
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    for item in model_proof.catalog(store, workspace=True)["items"][1:]:
        body = dict(requestId=item["styleCode"], productCode=item["codes"][0], templateId=item["templateId"],
                    designRevision=item["designRevision"], faces={r["id"]:image for r in item["designRegions"]})
        if merged:
            body["pouchFlat"] = image
        receipt = env.store.publish_studio("a", "designer", body, dict(customerId=10,name="test"),
                                           product_preview=product_preview(store, body))
        link = env.client.post(f"{BASE}/{receipt['orderId']}/shares", headers=ADMIN, json={}).json["data"]
        model = env.client.post(RESOLVE, json={"token": link["token"]}).json["data"]["styles"][0]["items"][0]
        assert model["glb_url"] == item["url"] and not model["pouch_shared_side"]
        assert model["material_indices"] == [0, 1, 2, 3, 4, 5, 7] and model["designRegions"] == item["designRegions"]
        assert model["flat_mm"] == item["flat_mm"] and model["gusset_mm"] == item["gusset_mm"]
        assert model["fin"]["back_layout_mm"] == item["fin"]["back_layout_mm"]
        assert len(model["face_urls"]) == 5 and "sku_colors" not in model
        assert set(model["face_urls"]) == set(body["faces"])
        assert ("pouch_flat_url" in model) == merged


def test_studio_quote_uses_same_rules_and_style(mounted, store):
    from design_orders.archive import Rejected
    item = model_proof.catalog(store, workspace=True)["items"][-1]
    order = dict(project_code=mp.FACTORY,bag_style=item["styleCode"],qty=5000,sides=2)
    body = dict(templateId=item["templateId"],process=dict(making=order,making_total=1150))
    assert product_preview(store,body)["hasModel"]
    for patch in [dict(making_total=100),dict(making=dict(order,bag_style="side_seal")),
                  dict(making=dict(order,qty=100))]:
        with pytest.raises(Rejected):
            product_preview(store,dict(body,process=dict(body["process"],**patch)))


def test_slot_provenance_and_legacy_envelopes(mounted, store):
    spec = mounted.SPECS["side_seal_11cm"]
    doc = sample_doc(spec)
    doc["asset"]["extras"]["paperFinish"].update(skuMaterials=list(range(6)), fixedMaterials=[7])
    asset = product_models.validate_model_bytes(glb(doc))
    assert mounted.inspect(asset)["material_indices"] == list(range(6))
    for index in (7, -1, 8, True, 1):
        with pytest.raises(ValueError):
            mounted.inspect(dict(asset, paperFinish=dict(asset["paperFinish"], skuMaterials=[*range(6), index])))
    doc["meshes"].append(dict(primitives=[dict(attributes=dict(POSITION=0), material=6)]))
    doc["nodes"].append(dict(mesh=1, extras=dict(guideOnly=True)))
    doc["scenes"][0]["nodes"].append(1)
    doc["asset"]["extras"]["paperFinish"]["skuMaterials"].append(6)
    with pytest.raises(ValueError, match="辅助槽"):
        mounted.inspect(product_models.validate_model_bytes(glb(doc)))
    store.conn.execute("UPDATE product_model_asset SET materials_json=json_remove(materials_json,'$.mesh_slots') WHERE id>=4")
    with store.transaction() as cur:
        rows = mounted.load(cur)
    assert len(rows) == 6
    for row in rows.values():
        assert row["linkedMaterialIndices"] == row["material_indices"] == [0, 1, 2, 3, 4, 5, 7]


def test_only_unconfirmed_known_snapshot_is_repaired(mounted, env):
    style = "side_seal_11cm"
    stem, _ = mounted.STANDARD_ASSETS[style]
    product = dict(hasModel=True, glb_url=f"https://img.513sjbz.com/product_models/20261229/{stem}.glb",
                   schemaVersion=3, packageType="pouch", material_indices=list(range(6)))
    for patch in (dict(schemaVersion=2), dict(glb_url=product["glb_url"]+"?fake"), dict(material_indices=[0, 2])):
        other = dict(product, **patch)
        assert suite_model(None, {}, other)["material_indices"] == other["material_indices"]
    image = env.store.stage("actor", env.png, "image/png")["uploadId"]
    body = dict(requestId="old", productCode="P", templateId="pouch:"+style, designRevision="v1", faces={"front":image})
    receipt = env.store.publish_studio("actor", "designer", body, dict(customerId=1, name="A"), product_preview=product)
    path = BASE+"/"+receipt["orderId"]+"/shares"
    link = env.client.post(path, headers=ADMIN, json={}).json["data"]
    params = dict(token=link["token"], versionId=link["versionId"])

    def slots():
        return env.client.post(RESOLVE, json=params).json["data"]["styles"][0]["items"][0]["material_indices"]

    assert slots() == [0, 1, 2, 3, 4, 5, 7]
    assert env.client.post(RESOLVE.replace("resolve", "confirm"), json=params).status_code == 200
    assert slots() == list(range(6))
