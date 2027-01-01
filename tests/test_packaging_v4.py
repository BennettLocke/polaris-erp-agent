"""Executable contract examples. Every upload contains real glTF vertex and animation data."""
from copy import deepcopy
from io import BytesIO
import json
from pathlib import Path
import re
import struct

import numpy as np
import pytest

from design_orders import sharing
from src.channels import http_api
from src.engine.native_db import NativeDBClient
from src.engine.product_model_config import validate_config
from src.services.business import model_proof, packaging_layout as layouts, pouch, product_models
from src.services.business.products import ProductService
from tests.test_native_product_models import ModelConnection, ModelCursor
from tests.test_product_models import glb
from tests.test_studio import client, publishing
from tests.test_studio_layers import upload


def example(index=0):
    spec = (Path(__file__).parents[1]/"docs/3d-packaging-contract-v4.md").read_text()
    return json.loads(re.findall(r"```json\n(.*?)\n```", spec.split("### 8.1")[1], re.S)[index])


def model(raw, *, invalid_uv=False, deviation=0, mutate=None):
    bag = raw["packageType"] == "pouch"
    doc = dict(asset=dict(version="2.0", extras=raw), accessors=[], bufferViews=[], nodes=[], meshes=[],
               materials=[dict(name=a["materialName"]) for a in raw["designAreas"]] if bag else
               [dict(name=k) for k in ("纸", "内", "固定", "定位")], scenes=[dict(nodes=[])])
    data = bytearray()

    def accessor(kind, values):
        flat = np.asarray(values).ravel()
        doc["bufferViews"].append(dict(buffer=0, byteLength=4*len(flat), byteOffset=len(data)))
        data.extend(struct.pack("<"+"f"*len(flat), *flat))
        entry = dict(bufferView=len(doc["bufferViews"])-1, componentType=5126, type=kind, count=len(values))
        if kind == "SCALAR":
            entry.update(min=[min(values)], max=[max(values)])
        elif kind == "VEC3":
            entry.update(min=np.min(values, axis=0).tolist(), max=np.max(values, axis=0).tolist())
        doc["accessors"].append(entry)
        return len(doc["accessors"])-1

    uv = np.array([[0, 0], [0, 1], [1, 0], [1, 0], [0, 1], [1, 1]])
    tex = accessor("VEC2", uv*0 if invalid_uv else uv)
    bodies = {}
    for i, area in enumerate(raw["designAreas"]):
        n = area.get("normalLocal", [0, 0, 1])
        r = area.get("rightLocal", [1, 0, 0])
        axes = np.array([r, np.cross(r, n)])
        w, h = area["widthMm"], area["heightMm"]
        # The hinged lid is expressed about its back edge. The fixed lip starts
        # 2 mm past the lid, even though both faces share a normal and paper.
        origins = dict(front=[180, 0, 0], frontLip=[180, 72, -98], back=[180, 0, -122.5],
                       innerLid=[177, -2, -216.5], sideFront=[180, 72, -122.5], sideBack=[-180, 65.6, 122.5],
                       sideLeft=[180, 68.8, 122.5], sideRight=[-180, 68.8, -122.5])
        start = np.array(origins.get(area["regionKey"], [(i % 8)*365, 0, (i // 8)*225]))/1000
        pos = start + uv*[w, h] @ axes / 1000
        attrs = dict(POSITION=accessor("VEC3", pos), TEXCOORD_0=tex, NORMAL=accessor("VEC3", [n]*6))
        part = area.get("part", "袋")
        if part not in bodies:
            bodies[part] = len(doc["nodes"])
            doc["scenes"][0]["nodes"].append(bodies[part])
            doc["nodes"].append(dict(mesh=len(doc["meshes"]), name=part, children=[]))
            doc["meshes"].append(dict(primitives=[]))
        parent = doc["nodes"][bodies[part]]
        doc["meshes"][parent["mesh"]]["primitives"].append(dict(attributes=attrs, material=area["materialIndex"]))
        if not bag:
            if part == "顶盖":
                parent["translation"] = [0, .072, .1225]
            parent["children"].append(len(doc["nodes"]))
            doc["nodes"].append(dict(name=area["guideNodeName"], mesh=len(doc["meshes"]), extras=dict(guideOnly=True)))
            if deviation:
                attrs = dict(attrs, POSITION=accessor("VEC3", pos + deviation*np.array(n)/1000))
            doc["meshes"].append(dict(primitives=[dict(attributes=attrs, material=3)]))
    if not bag:
        angle = np.deg2rad(95)/2
        doc["animations"] = [dict(name="LidClose", samplers=[dict(input=accessor("SCALAR", [0, 1]),
            output=accessor("VEC4", [[np.sin(angle), 0, 0, np.cos(angle)], [0, 0, 0, 1]]))],
            channels=[dict(sampler=0, target=dict(node=0, path="rotation"))])]
    doc["buffers"] = [dict(byteLength=len(data))]
    if mutate:
        mutate(doc)
    return glb(doc, bytes(data))


def many(count):
    raw = example()
    raw["designAreas"] = [dict(raw["designAreas"][0], regionKey=f"s_{i}", id=f"s_{i}", label=f"面{i}",
        guideNode=f"G{i}", guideNodeName=f"G{i}", bleedMm=3) for i in range(count)]
    return raw


def asset(raw, i=3):
    data = product_models.validate_model_bytes(model(raw))
    return NativeDBClient._product_model_asset_dict(dict(id=i, sha256=data["sha256"], animation_count=data["animation_count"],
        materials_json=pouch.pack(data["materials"], data)))


@pytest.mark.parametrize("field,value", [
    ("regionKey", "lip_white"), ("regionKey", "lip_art"), ("regionKey", "lip-UV"), ("regionKey", "Lip"),
    ("aliases", ["panel2"]), ("aliases", ["front"]), ("aliases", ["a", "a"]), ("order", True),
    ("label", "内盖面"), ("normalLocal", [0, .1, 0]), ("rightLocal", [0, 1, 0]), ("clipToGuide", False),
    ("pose", 96), ("defaultEnabled", False), ("sealMarginsMm", {"backSeam": 1}), ("uvChannel", 1),
    ("node", 0), ("materialIndex", 2), ("guideNodeName", "G_back"), ("holes", [[[0, 0], [3, 5], [5, 0]]])])
def test_invalid_area(field, value):
    raw = example()
    raw["designAreas"][3]["aliases"] = ["panel2"]
    data = model(raw, mutate=lambda d: d["asset"]["extras"]["designAreas"][0].update({field: value},
        **({"id": value} if field == "regionKey" else {})))
    with pytest.raises(ValueError, match="designAreas"):
        product_models.validate_model_bytes(data)


@pytest.mark.parametrize("bad", [
    dict(invalid_uv=True), dict(deviation=.051), dict(mutate=lambda d: d["nodes"][1].pop("extras")),
    dict(mutate=lambda d: d["nodes"].append(dict(name="G_front"))),
    dict(mutate=lambda d: d["animations"][0].update(name="Unknown")),
    dict(mutate=lambda d: d["asset"]["extras"]["paperFinish"].update(skuMaterials=[3]))])
def test_bad_geometry(bad):
    with pytest.raises(ValueError):
        product_models.validate_model_bytes(model(example(), **bad))


def test_limits_and_holes():
    a = asset(many(64))
    settings = a["auto_proof"]
    assert len(json.dumps(settings["layout"])) > 56000
    layouts.validate_layout(settings["layout"], settings["boards"], a)
    with pytest.raises(ValueError, match="designAreas"):
        asset(many(65))
    with pytest.raises(ValueError):
        validate_config(dict(a["auto_config"], material_indices=[1]), a, {})
    one = settings["layout"]["surfaces"][0]
    one["holes"] = [[[10, 10], [11, 20], [20, 10]]]
    one["cut"]["holeRings"] = one["holes"]
    layouts.validate_layout(settings["layout"], settings["boards"], a)
    one["cut"]["holeRings"] = []
    with pytest.raises(ValueError, match="holeRings"):
        layouts.validate_layout(settings["layout"], settings["boards"], a)


def test_alias_manual_and_conflict():
    raw = example()
    raw["designAreas"][1]["aliases"] = ["panel1"]
    new = asset(raw)
    manual = dict(id="panel1", target=dict(label="自定义", binding=dict(mesh=8, triangle=10, turn=2), pose="closed"))
    saved = dict(layout=dict(surfaces=[manual], placements=[dict(face="panel1", sheet="panel1")]))
    result = layouts.merge(dict(sha256="old"), saved, new, 9)
    assert result["migration"]["reviews"]
    target = result["layout"]["surfaces"][1]["target"]
    assert target == dict(label="自定义", binding=dict(auto="frontLip"), pose="closed")
    saved["layout"]["surfaces"].append(dict(manual, id="frontLip"))
    with pytest.raises(layouts.MigrationConflict):
        layouts.merge(dict(sha256="old"), saved, new, 9)


def assert_standard(faces):
    assert [(s["id"], s["defaultEnabled"], s["enabled"], s["pose"]) for s in faces] == [
        ("front", True, True, "closed"), ("frontLip", True, True, "closed"),
        ("back", True, True, "closed"), ("innerLid", False, False, "open")]


@pytest.fixture
def model_upload(monkeypatch, tmp_path):
    db, conn = object.__new__(NativeDBClient), ModelConnection()
    db._get_connection = lambda: conn
    db._ensure_number_sequence_tables = lambda: None
    db.resolve_sku_id = lambda sku_id, **kw: sku_id
    db._default_is_stock_item_for_product = lambda *a: 1
    db._replace_product_media = lambda *a, **kw: None
    monkeypatch.setattr(http_api, "_current_web_user", lambda: {"id": 7})
    monkeypatch.setattr(http_api, "_has_permission", lambda p: True)
    monkeypatch.setattr(http_api, "UPLOAD_DIR", tmp_path)
    monkeypatch.setattr("src.channels.http_api.product_models.get_product_service", lambda: ProductService(db))
    monkeypatch.setattr(product_models, "upload_model_file", lambda *a: dict(url="https://a/m.glb", path="m.glb"))
    monkeypatch.setattr(product_models, "cleanup_model_object", lambda *a: True)
    execute = ModelCursor.execute

    def record(cur, sql, args=()):
        if sql.startswith(model_proof.BOUND):
            row = cur.connection.state["assets"][args[0]]
            cur.rows = [dict(row, spu_id=row["origin_spu_id"])]
        elif "INSERT INTO system_setting_log" in sql:
            cur.connection.state.setdefault("setting_log", []).append(args)
        elif "INSERT INTO system_setting" in sql:
            cur.connection.state[args[0]] = json.loads(args[1])
        elif "SELECT setting_value FROM system_setting" in sql:
            cur.rows = [dict(setting_value=cur.connection.state.get(args[0]))]
        else:
            return execute(cur, sql, args)

    monkeypatch.setattr(ModelCursor, "execute", record)

    def upload_bytes(data, spu_id=10, auto=True):
        return http_api.app.test_client().post("/api/product/models/upload", data=dict(
            model=(BytesIO(data), "欢喜.glb"), spu_id=str(spu_id), auto_bind=str(auto)))
    return db, conn, upload_bytes


def test_upload_bind_and_replace(model_upload):
    _, conn, upload_bytes = model_upload

    def post(raw):
        return upload_bytes(model(raw))

    raw = example()
    first = post(raw).json["data"]
    assert first["auto_config"]["default_pose"] == "closed"
    assert first["auto_config"]["lining"]["indices"] == [1]
    current = conn.state["proof_model_v1_1"]
    faces = current["layout"]["surfaces"]
    assert_standard(faces)
    faces[1].update(enabled=False, label="改名", bleedMm=2)
    faces[1]["target"]["label"] = "改名"
    conn.state["configs"][10] = json.dumps(dict(first["auto_config"], sku_colors={"20": "#112233"}))
    raw["contractRevision"] = 2
    raw["designAreas"][1].update(regionKey="lip_A", id="lip_A", aliases=["frontLip", "panel1"])
    second = post(raw).json["data"]
    assert second["auto_config"]["sku_colors"] == {"20": "#112233"}
    face = second["auto_proof"]["layout"]["surfaces"][1]
    assert (face["id"], face["enabled"], face["label"], face["bleedMm"]) == ("lip_A", False, "改名", 2)
    assert face["target"]["binding"] == {"auto": "lip_A"}
    raw["designAreas"].pop()
    assert post(raw).status_code == 409
    assert conn.state["bindings"][10] == 2
    assert len(conn.state["setting_log"]) == 2


@pytest.mark.parametrize("raw, composite", [(example(), False), (example(), True), (example(1), False), (many(64), False)], ids=["box", "split", "pouch", "64"])
def test_studio_snapshot(raw, composite, publishing, client, upload, monkeypatch):
    db, _ = client
    a = asset(raw)
    bag = a["packageType"] == "pouch"
    db.conn.create_function("JSON_ARRAYAGG", 1, lambda _: None)
    db.conn.executescript("""
        ALTER TABLE product_model_asset ADD COLUMN byte_size DEFAULT 128;
        ALTER TABLE product_model_asset ADD COLUMN origin_spu_id DEFAULT 9;
        ALTER TABLE product_model_asset ADD COLUMN created_at DEFAULT '2026-01-01';
        ALTER TABLE product_spu ADD COLUMN updated_at DEFAULT '2026-01-01';
        ALTER TABLE system_setting ADD COLUMN updated_at DEFAULT '2026-01-01';
    """)
    db.execute("INSERT INTO product_model_asset(id,url,sha256,materials_json) VALUES(3,'https://a/m.glb',%s,%s)",
               (a["sha256"], json.dumps(pouch.pack(a["materials"], a))))
    db.execute("INSERT INTO product_model_binding VALUES(9,3,%s)", (json.dumps(a["auto_config"]),))
    query = db.query
    db.query = lambda sql, args=(): query(sql.replace("JSON_ARRAYAGG", "json_group_array"), args)
    monkeypatch.setattr(model_proof.model_render, "read", lambda db: dict(current={}, revision=1))
    from src.services.business import making_projects, making_pouches
    monkeypatch.setattr(making_projects, "projects", lambda *a, **kw: [])
    monkeypatch.setattr(making_pouches, "load", lambda cur: {})
    item, = publishing("products", json={}).json["data"]["items"]
    assert item["schemaVersion"] == 4 and item["modelSha256"] == a["sha256"]
    layout = item["modelLayout"]
    assert layout["version"] == 3 and len(layout["surfaces"]) == len(raw["designAreas"])
    assert len(layout["sheets"]) == (4 if bag else len(raw["designAreas"]))
    if not bag and len(raw["designAreas"]) == 4:
        assert_standard(layout["surfaces"])
    uid = upload(session=None).json["data"]["uploadId"]
    faces = {s["id"]: uid for s in layout["surfaces"] if s["enabled"]}
    body = dict(requestId="test", customerId=1, templateId="spu:9", designRevision=item["designRevision"],
                productCode="X", faces=faces)
    if composite:
        assert layout["compositeCanvases"][0]["heightMm"] == 245
        del faces["frontLip"]
        art = upload(session="test").json["data"]["uploadId"]
        body["proof3d"] = dict(version=1, faces={k: dict(mode="rgba", artUploadId=art)
                                                for k in ("front", "frontLip", "back")})
    elif bag or len(raw["designAreas"]) == 64:
        assert "compositeCanvases" not in layout

    def publish(**kw):
        return publishing("designs/publish", json={**body, **kw})
    assert publish(designRevision="old").status_code == 409
    assert publish(faces={"a_white": uid}).status_code == 400
    if not bag:
        assert publish(faces=dict(list(faces.items())[1:])).status_code == 400
    else:
        assert publish(faces=dict(faces, right="other")).status_code == 400
    receipt = publish().json["data"]
    db.execute("UPDATE product_model_asset SET sha256='changed'")
    assert publish().json["data"] == receipt
    m = publishing("designs/versions/"+receipt["versionId"]).json["data"]["manifest"]
    assert set(m["faces"]) == set(faces)
    if bag:
        assert m["proof3d"]["faceSheets"]["right"] == "left"
    snapshot = sharing.suite_model(db, m, m["productPreview"])
    if not bag and len(raw["designAreas"]) == 4:
        assert set(snapshot["printedFaces"]) == set(faces) | ({"frontLip"} if composite else set())
        if composite:
            view = sharing.preview(m)
            assert set(view["faces"]) == {"front", "back"}
            assert set(view["proof3d"]["faces"]) == {"front", "frontLip", "back"}
            assert snapshot["compositePreviews"] == ["front"]
        assert "innerLid" not in m["faces"]
    assert snapshot["modelSha256"] == a["sha256"] and snapshot["modelLayout"] == layout


def test_workbench_real_save_reorder_and_reload():
    from tests.test_model_workbench import ModelStore
    a = asset(example())
    initial = layouts.proof(a, 9)
    store = ModelStore(initial, a["auto_config"], pouch.pack(a["materials"], a), [8])
    try:
        current = model_proof.workbench(store, 3)["proof"]
        body = deepcopy(current)
        s = body["layout"]["surfaces"][1]
        s.update(label="改名称", enabled=False, defaultEnabled=False, bleedMm=1.25, pose=47.5)
        s["target"].update(label=s["label"], pose=s["pose"])
        body.pop("visible")
        saved = model_proof.workbench(store, 3, body, 7)["proof"]
        assert saved["revision"] == 1 and saved["layout"]["surfaces"][1] == s
        with pytest.raises(model_proof.model_render.Conflict):
            model_proof.workbench(store, 3, body, 7)
        stored = json.loads(store.conn.execute("SELECT setting_value FROM system_setting").fetchone()[0])
        upgraded = example()
        upgraded["designAreas"][1].update(label="新默认", order=500)
        upgraded["designAreas"][0]["label"] = "新主盖"
        merged = layouts.merge(a, stored, asset(upgraded, 4), 9)
        faces = merged["layout"]["surfaces"]
        assert faces[0]["label"] == "新主盖"
        assert faces[-2]["label"] == "改名称" and faces[-2]["order"] == 500
        assert faces[-2]["bleedMm"] == 1.25 and not faces[-2]["enabled"]
    finally:
        store.conn.close()


def test_split_and_removed_survive_model_revision():
    a = asset(example(1))
    split = layouts.proof(a, 9, split=True)
    assert len(layouts.merge(a, split, a, 9)["layout"]["sheets"]) == 5
    a = asset(example())
    saved = layouts.proof(a, 9)
    del saved["layout"]["surfaces"][1]
    del saved["layout"]["placements"][1]
    del saved["layout"]["sheets"][1]
    next_proof = layouts.merge(a, saved, a, 9)
    assert next_proof["_studio"]["cleared"] == ["frontLip"]
    assert len(next_proof["boards"]) == 3


def test_declared_insert_count_and_ambiguous_uv():
    raw = example()
    raw.update(insertCount=1)
    with pytest.raises(ValueError, match="insertCount"):
        asset(raw)
    raw["designAreas"][3].update(regionKey="inner1_side", id="inner1_side")
    assert asset(raw)["insertCount"] == 1
    raw = example(1)
    with pytest.raises(ValueError, match="materialName"):
        product_models.validate_model_bytes(model(raw, mutate=lambda d: d["materials"].append(dict(name="Film_left"))))
    data = product_models.validate_model_bytes(model(raw, mutate=lambda d: d["asset"]["extras"]["designAreas"][0].pop("materialIndex")))
    assert data["designAreas"][0]["materialIndex"] == 0


def test_real_geometry_overlap_and_material_reordering():
    raw = many(2)

    def overlap(doc):
        for mesh in doc["meshes"]:
            for p in mesh["primitives"]:
                p["attributes"]["POSITION"] = 1
    with pytest.raises(ValueError, match="重叠"):
        product_models.validate_model_bytes(model(raw, mutate=overlap))
    old = asset(example())
    new = deepcopy(old)
    new["materials"][0]["index"], new["materials"][2]["index"] = 2, 0
    new["auto_config"]["material_indices"] = [2]
    config = dict(old["auto_config"], sku_colors={"8": "#333333"}, material_colors={"8": {"0": "#123456"}})
    assert layouts.palette(old, config, new)["material_colors"] == {"8": {"2": "#123456"}}


def test_archive_open_keys_and_no_front_back(tmp_path):
    from design_orders.archive import validate, Rejected
    from design_orders.test_archive import setup
    _, body, _ = setup(tmp_path)
    catalog = json.loads((tmp_path/"catalog.json").read_text())
    item, = catalog["items"]
    item.update(mode="mapped", schemaVersion=4, modelLayout=dict(
        surfaces=[dict(id="side_A", defaultEnabled=True, required=True),
                  dict(id="innerLid", defaultEnabled=False, required=False)],
        placements=[dict(face=k, sheet=k) for k in ("side_A", "innerLid")],
        sheets=[dict(id=k, size=[40, 30]) for k in ("side_A", "innerLid")]))
    body["binding"]["mode"] = "mapped"
    body["boards"] = {"side_A": dict(body["boards"]["front"], art="side_AArt", mask="side_AMask", flat="side_AFlat")}
    body["resources"] = {k.replace("front", "side_A"): v for k, v in body["resources"].items() if k.startswith("front")}
    result = validate(body, catalog)
    assert result["cover"] == "side_AFlat" and result["faceToBoard"] == {"side_A": "side_A"}
    item["modelLayout"]["surfaces"][1].update(enabled=True)
    for blank in (None, dict(blank=True, sizeMm=[40, 30])):
        if blank:
            body["boards"]["innerLid"] = blank
        result = validate(body, catalog)
        assert result["faceToBoard"] == {"side_A": "side_A"}
        assert [s["id"] for s in result["layout"]["surfaces"]] == ["side_A"]
    body["boards"].clear()
    with pytest.raises(Rejected):
        validate(body, catalog)


def test_explicit_split_and_incompatible_sheets():
    from design_orders.studio_archive import v4_faces, Rejected
    layout = layouts.proof(asset(example(1)), 9)["layout"]
    product = dict(packageType="pouch", modelLayout=layout)
    faces = {"left": "one", "right": "two"}
    proof = dict(faces={k: dict(mode="baked") for k in faces})
    v4_faces(product, dict(pouch_shared_side=False), faces, proof)
    assert product["faceSheets"] == {"left": "left", "right": "right"}
    with pytest.raises(Rejected):
        v4_faces(product, dict(pouch_shared_side=True), faces, proof)
    with pytest.raises(Rejected):
        v4_faces(product, dict(pouch_shared_side=False), dict(left="one", right="one"),
                 dict(proof, faceSheets={"right": "left"}))


def test_unmatched_proof_revision_and_unknown_legacy_source():
    a = asset(example())
    row = dict(a, spu_id=9, materials_json=pouch.pack(a["materials"], a),
               setting_value=dict(revision=42, sha256="stale"))
    assert model_proof.state(row)["revision"] == 42
    with pytest.raises(layouts.MigrationConflict):
        layouts.merge(dict(sha256="old"), dict(boards=[[100, 120]]), a, 9)


def test_staged_recolor_keeps_unmodified_skus_after_key_mapping():
    old = dict(sku_colors={"1": "#101010", "2": "#202020"}, default_sku_key="1",
               material_colors={"1": {"0": "#FFFFFF"}}, pouch_shared_side=False)
    updated = layouts.staged_palette(old, dict(sku_colors={"2": "#002244"}, default_sku_key=None))
    assert updated == dict(old, sku_colors={"1": "#101010", "2": "#002244"})


def test_uv_discontinuity_across_primitive_boundary():
    from src.services.business.packaging_geometry import continuous_edges
    points = np.array([[[0, 0, 0], [0, 1, 0], [1, 0, 0]], [[1, 0, 0], [0, 1, 0], [1, 1, 0]]])
    uv = points[:, :, :2].astype(float)
    continuous_edges([points[:1], points[1:]], [uv[:1], uv[1:]], "front")
    uv[1, 0, 0] -= .00001
    with pytest.raises(ValueError, match="断缝"):
        continuous_edges([points[:1], points[1:]], [uv[:1], uv[1:]], "front")


def huanxi_v3():
    raw = example()
    raw.update(schemaVersion=3, designRegionVersion=3)
    raw["designAreas"] = [raw["designAreas"][i] for i in (0, 2)]
    raw["designAreas"][0].update(heightMm=245, name="正面")
    raw["designAreas"][1].update(name="背面")
    raw["paperFinish"]["liningMaterials"] = [2]
    return model(raw, mutate=lambda doc: doc["materials"][2].update(name="旧内托"))


COLORS = dict(zip(map(str, range(20, 25)), ["#B11415", "#684A43", "#FF8400", "#A08268", "#69696D"]))


def upgrade_huanxi(model_upload, binary, *, staged=False):
    db, conn, upload_bytes = model_upload
    conn.state["spus"][631] = "欢喜半斤"
    conn.state["skus"] = {int(k): 631 for k in COLORS}
    old = upload_bytes(huanxi_v3(), 631).json["data"]
    original = conn.state["proof_model_v1_1"]
    assert [s["id"] for s in original["layout"]["surfaces"]] == ["front", "back"]
    original.update(enabled=True)
    conn.state["configs"][631] = json.dumps(dict(old["auto_config"], sku_colors=COLORS,
        default_sku_key="22", lining=dict(indices=[2], color="#584236")))
    response = upload_bytes(binary, 631, not staged)
    assert response.status_code == 200, response.json
    asset = response.json["data"]
    if staged:
        incoming = dict(asset["auto_config"], sku_colors={"22": COLORS["22"]})
        result = db.save_product(dict(id=20, title="欢喜半斤", base={k: dict(spec=k) for k in COLORS},
            model_asset_id=asset["id"], model_config=incoming, model_proof=asset["auto_proof"]), operator_user_id=7)
        assert result["code"] == 0 and result["data"]["spu_id"] == 631
    assert conn.state["bindings"] == {631: 2}
    config = json.loads(conn.state["configs"][631])
    assert config["sku_colors"] == COLORS and config["default_sku_key"] == "22"
    assert config["lining"] == dict(indices=[1], color="#584236")
    saved = conn.state["proof_model_v1_2"]
    assert saved["enabled"] and saved["spuId"] == 631
    assert saved["layout"] == layouts.proof(asset, 631)["layout"]
    assert_standard(saved["layout"]["surfaces"])
    assert asset["animations"]["openClose"]["openAngleDeg"] == 95
    public = http_api._mini_product_payload(dict(id=20, model=db.product_model_for_spu(631)))["model"]
    assert_standard(public["modelLayout"]["surfaces"])
    from src.engine.product_model_config import render_config
    rendered = render_config(config)
    assert rendered["material_colors"] == {k: {"1": "#584236"} for k in COLORS}
    if not staged:
        assert asset["auto_config"] == config
        assert asset["auto_proof"]["layout"] == saved["layout"]
    return asset, saved, config


@pytest.mark.parametrize("staged", [False, True])
def test_huanxi_v3_to_v4(model_upload, staged):
    upgrade_huanxi(model_upload, model(example()), staged=staged)


def test_huanxi_manual_switch_preserves_model_default_and_binding_state():
    from tests.test_model_workbench import ModelStore
    a = asset(example())
    initial = layouts.proof(a, 9)
    assert_standard(initial["layout"]["surfaces"])
    store = ModelStore(initial, a["auto_config"], pouch.pack(a["materials"], a), [8])
    try:
        for enabled in (True, False):
            body = deepcopy(model_proof.workbench(store, 3)["proof"])
            body["layout"]["surfaces"][3]["enabled"] = enabled
            model_proof.workbench(store, 3, body, 7)
            saved = model_proof.workbench(store, 3)["proof"]
            lid = saved["layout"]["surfaces"][3]
            assert lid["enabled"] is enabled and lid["defaultEnabled"] is False
            assert lid["pose"] == lid["target"]["pose"] == "open"
    finally:
        store.conn.close()


def test_huanxi_staged_switch_keeps_migrated_settings_and_rejects_concurrent_edits():
    a = asset(example())
    current = dict(layouts.proof(a, 631), enabled=True, visible=False)
    incoming = layouts.proof(a, 0)
    incoming["layout"]["surfaces"][3]["enabled"] = True
    body = layouts.staged_proof(current, incoming, a)
    assert body["enabled"] and not body["visible"]
    assert body["layout"]["surfaces"][3]["enabled"]
    current["layout"]["surfaces"][3]["label"] = "校对内盖"
    with pytest.raises(layouts.MigrationConflict):
        layouts.staged_proof(current, incoming, a)


def test_v3_changed_crop_and_ambiguous_lining_still_require_review():
    data = product_models.validate_model_bytes(huanxi_v3())
    old = NativeDBClient._product_model_asset_dict(dict(id=1, sha256=data["sha256"],
        materials_json=pouch.pack(data["materials"], data)))
    new = asset(example())
    saved = deepcopy(old["auto_proof"])
    saved["layout"]["surfaces"][0]["cut"]["radius"] = 2
    with pytest.raises(layouts.MigrationConflict, match="outline"):
        layouts.merge(old, saved, new, 631)
    new["auto_lining_indices"] = [1, 2]
    with pytest.raises(layouts.MigrationConflict, match="内衬"):
        layouts.palette(old, old["auto_config"], new)


def test_composite_layouts():
    from src.services.business.composite_canvas import canvases
    raw = example()
    a, b = raw["designAreas"][:2]
    canvas, = canvases([a, b], raw["size_mm"])
    assert canvas == dict(canvasKey="frontComposite", label="正面", orientation="vertical",
        widthMm=360, heightMm=245, flatPreviewKey="front",
        members=[dict(regionKey="front", xMm=0, yMm=0, widthMm=360, heightMm=218.5),
                 dict(regionKey="frontLip", xMm=0, yMm=220.5, widthMm=360, heightMm=24.5)],
        noPrintZones=[dict(xMm=0, yMm=218.5, widthMm=360, heightMm=2, label="合盖缝 · 禁止设计区")])
    left = dict(a, regionKey="lidLeft", widthMm=170, heightMm=245)
    right = dict(b, regionKey="lidRight", widthMm=187, heightMm=245)
    horizontal, = canvases([right, left], raw["size_mm"])
    assert horizontal["orientation"] == "horizontal"
    assert horizontal["members"][1]["xMm"] == 173
    assert horizontal["noPrintZones"] == [dict(xMm=170, yMm=0, widthMm=3, heightMm=245, label="合盖缝 · 禁止设计区")]
    assert not canvases([a], raw["size_mm"])
    assert not canvases([a, b], [360, 200, 70])
    raw["compositeCanvases"] = [dict(regionKeys=["front", "frontLip"], orientation="vertical",
                                     gapMm=3, label="上下盖", canvasKey="covers")]
    group, = asset(raw)["compositeCanvases"]
    assert group["heightMm"] == 246 and group["label"] == "上下盖" and group["canvasKey"] == "covers"
    raw["compositeCanvases"][0]["gapMm"] = -1
    with pytest.raises(ValueError, match="gapMm"):
        asset(raw)


def test_horizontal_proof_keeps_virtual_front_out_of_printed_faces():
    from design_orders.archive import Rejected
    from design_orders.studio_archive import v4_faces
    keys = ["lidLeft", "lidRight"]
    canvas = dict(flatPreviewKey="front", label="正面", members=[dict(regionKey=k) for k in keys])
    layout = dict(surfaces=[dict(id=k, required=True) for k in keys], compositeCanvases=[canvas],
                  placements=[dict(face=k, sheet=k) for k in keys])
    product = dict(modelLayout=layout, packageType="box")
    proof = dict(version=1, faces={k: dict(mode="rgba", artUploadId=k) for k in keys})
    flat = dict(front="whole")
    v4_faces(product, {}, flat, proof)
    assert product["printedFaces"] == keys and flat == {"front": "whole"}
    assert product["names"] == {"front": "正面"}
    with pytest.raises(Rejected):
        v4_faces(product, {}, flat, dict(proof, faceSheets=dict(lidLeft="lidRight", lidRight="lidLeft")))
    proof["faces"]["lidLeft"] = dict(mode="baked")
    with pytest.raises(Rejected):
        v4_faces(product, {}, flat, proof)
