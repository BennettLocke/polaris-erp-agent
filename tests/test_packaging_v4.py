"""Executable contract examples. Every upload contains real glTF vertex and animation data."""
from copy import deepcopy
from io import BytesIO
import json
from pathlib import Path
import re
import struct
from unittest.mock import patch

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
    new = asset(example())
    manual = dict(id="panel1", target=dict(label="自定义", binding=dict(mesh=8, triangle=10, turn=2), pose="closed"))
    saved = dict(layout=dict(surfaces=[manual], placements=[dict(face="panel1", sheet="panel1")]))
    result = layouts.merge(dict(sha256="old"), saved, new, 9)
    assert result["migration"]["reviews"]
    target = result["layout"]["surfaces"][1]["target"]
    assert target == dict(label="自定义", binding=dict(auto="frontLip"), pose="closed")
    saved["layout"]["surfaces"].append(dict(manual, id="frontLip"))
    with pytest.raises(layouts.MigrationConflict):
        layouts.merge(dict(sha256="old"), saved, new, 9)


def test_upload_bind_and_replace(monkeypatch, tmp_path):
    db, conn = object.__new__(NativeDBClient), ModelConnection()
    monkeypatch.setattr(http_api, "_current_web_user", lambda: {"id": 7})
    monkeypatch.setattr(http_api, "_has_permission", lambda p: True)
    monkeypatch.setattr(http_api, "UPLOAD_DIR", tmp_path)
    monkeypatch.setattr("src.channels.http_api.product_models.get_product_service", lambda: ProductService(db))
    monkeypatch.setattr(product_models, "upload_model_file", lambda *a: dict(url="https://a/m.glb", path="m.glb"))
    monkeypatch.setattr(product_models, "cleanup_model_object", lambda *a: True)
    execute = ModelCursor.execute

    def record(cur, sql, args=()):
        if "INSERT INTO system_setting_log" in sql:
            cur.connection.state.setdefault("setting_log", []).append(args)
        elif "INSERT INTO system_setting" in sql:
            cur.connection.state[args[0]] = json.loads(args[1])
        elif "SELECT setting_value FROM system_setting" in sql:
            cur.rows = [dict(setting_value=cur.connection.state.get(args[0]))]
        else:
            return execute(cur, sql, args)

    monkeypatch.setattr(ModelCursor, "execute", record)

    def post(raw):
        with patch.object(db, "_get_connection", return_value=conn):
            return http_api.app.test_client().post("/api/product/models/upload", data=dict(
                model=(BytesIO(model(raw)), "欢喜.glb"), spu_id="10", auto_bind="true"))

    raw = example()
    first = post(raw).json["data"]
    assert first["auto_config"]["default_pose"] == "closed"
    assert first["auto_config"]["lining"]["indices"] == [1]
    current = conn.state["proof_model_v1_1"]
    faces = current["layout"]["surfaces"]
    assert len(faces) == 8 and sum(f["enabled"] for f in faces) == 4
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


@pytest.mark.parametrize("raw", [example(), example(1), many(64)], ids=["box", "pouch", "64"])
def test_studio_snapshot(raw, publishing, client, upload, monkeypatch):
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
    uid = upload(session=None).json["data"]["uploadId"]
    faces = {s["id"]: uid for s in layout["surfaces"] if s["enabled"]}
    body = dict(requestId="test", customerId=1, templateId="spu:9", designRevision=item["designRevision"],
                productCode="X", faces=faces)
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
    assert len(next_proof["boards"]) == 7


def test_declared_insert_count_and_ambiguous_uv():
    raw = example()
    raw.update(insertCount=1)
    with pytest.raises(ValueError, match="insertCount"):
        asset(raw)
    raw["designAreas"][4].update(regionKey="inner1_side", id="inner1_side")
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
