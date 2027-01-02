"""Service-owned pouch templates, through the admin, Studio and archive HTTP routes."""
import io
import json

import pytest
from PIL import Image

from design_orders import storage
from design_orders.archive import sha
from design_orders.sharing import suite_model
from src.services.business import making_projects as mp, model_proof, product_models
from tests.test_making_pouches import mounted, sample_doc
from tests.test_making_projects import sales_db
from tests.test_mini_designs import ADMIN, BASE, RESOLVE, env
from tests.test_packaging_v3 import glb
from tests.test_pouch_config import client as admin, store
from tests.test_studio import client, publishing

URL = "/api/making/pouches"


@pytest.fixture
def upload(monkeypatch, mounted):
    files = []

    def send(data, name):
        files.append(name)
        return dict(url=f"https://example.org/{len(files)}.glb", path=f"new/{len(files)}.glb")

    monkeypatch.setattr(product_models, "upload_model_file", send)
    monkeypatch.setattr(product_models, "cleanup_model_object", lambda *args: True)
    return files


def form(bags, **patch):
    spec = bags.Spec(0, "16CM 四边封", "quad_seal", (60, 25, 160), (25, 30))
    doc = sample_doc(spec)
    for area in doc["asset"]["extras"]["designAreas"]:
        area["sealMarginsMm"] = dict(top=9, bottom=7, left=2, right=1)
    fields = dict(label=spec.label, dimensions_mm=list(spec.dimensions), seal_style=spec.seal,
                  default_color="#112233", enabled=True)
    fields.update(patch)
    return dict(template=json.dumps(fields), model=(io.BytesIO(glb(doc)), "quad.glb"))


def test_manage_and_immutable_identity(mounted, store, admin, upload):
    old = admin.get(URL)
    assert old.status_code == 200
    records = old.json["data"]
    assert [(r["bag_style"], r["spu_id"], r["model_asset_id"]) for r in records] == [
        (key, 2000000001+i, 4+i) for i, key in enumerate(mounted.SPECS)]
    parsed = admin.post(URL+"/inspect", data=form(mounted)).json["data"]
    assert parsed["dimensions_mm"] == [60, 25, 160] and parsed["material_indices"] == [0, 1, 2, 3, 4, 5, 7]
    assert len(parsed["designRegions"]) == 5 and not upload
    bad = admin.post(URL+"/inspect", data=dict(model=(io.BytesIO(b"bad"), "x.glb")))
    assert bad.status_code == 400 and bad.json["msg"]
    assert admin.post(URL, data=form(mounted, dimensions_mm=[60, 25, 159])).status_code == 400
    assert admin.post(URL, data=form(mounted, spu_id=123)).status_code == 400
    for n in (7, 8):
        row = admin.post(URL, data=form(mounted, label=f"自定义 {n}")).json["data"]
        assert row["spu_id"] == 2000000000+n
    rows = admin.get(URL).json["data"]
    keys = [r["bag_style"] for r in rows]
    assert len(set(keys)) == 8
    assert admin.post(URL+"/sort", json=dict(styles=keys[:-1])).status_code == 400
    assert admin.post(URL+"/sort", json=dict(styles=keys[::-1])).status_code == 200
    assert admin.get("/api/making/projects").json["data"][0]["bag_styles"] == keys[::-1]
    for key in keys:
        assert admin.post(URL+"/"+key, json=dict(label="改名"+key, enabled=False)).status_code == 200
        assert admin.post(URL+"/"+key, json=dict(bag_style="other")).status_code == 400
    assert not admin.get("/api/making/projects").json["data"][0]["bag_styles"]
    new = admin.get(URL).json["data"]
    for a, b in zip(rows, reversed(new)):
        assert not b["enabled"] and b["label"] == "改名"+a["bag_style"]
        assert all(a[k] == b[k] for k in ("spu_id", "bag_style", "model_asset_id"))
    assert admin.post(URL, data=form(mounted)).json["data"]["spu_id"] == 2000000009


def test_studio_order_publish_disable_and_replay(mounted, store, admin, upload, client, publishing, monkeypatch,
                                                 sales_db, env):
    # Join the real session/party fixture to the product fixture for catalog and publication.
    db, _ = client
    monkeypatch.setattr(db, "transaction", store.transaction)
    catalog = model_proof.catalog
    monkeypatch.setattr(model_proof, "catalog", lambda db, **kw: catalog(store, **kw))
    monkeypatch.setattr(storage, "upload", lambda data, digest: storage.DOMAIN+"/design_archive/"+"a"*32+"/"+sha(data)+".png")
    response = admin.post(URL, data=form(mounted))
    assert response.status_code == 200, response.json
    row = response.json["data"]
    key = row["bag_style"]
    data = publishing("products", json={}).json["data"]
    item = data["items"][-1]
    project = data["makingProjects"][1]
    model = project["models"][key]
    assert item["templateId"] == "pouch:"+key and item["spuId"] == model["spu_id"] == 2000000007
    assert item["url"] == model["url"] == row["url"]
    assert item["pouchConfig"]["sealStyle"] == model["seal_style"] == "quad_seal"
    assert item["skuColors"]["2000000007"] == "#112233"
    assert item["config"]["material_indices"] == model["material_indices"] == [0, 1, 2, 3, 4, 5, 7]
    assert item["designRegions"] == model["designRegions"] == row["designRegions"]
    assert [a["id"] for a in item["designRegions"]] == ["front", "backLeft", "backRight", "left", "right"]
    assert all(a["sealMarginsMm"] == dict(top=9, bottom=7, left=2, right=1) for a in item["designRegions"])
    order = dict(project_code=mp.FACTORY, bag_style=key, sides=2, qty=5000)
    quote = admin.post("/api/making/quote", json=order).json["data"]
    line = dict(making=order, price=.23, buy_number=5000, making_total=1150)
    assert mp.sales_line(data["makingProjects"], line) == quote

    def submit():
        return sales_db.create_sales_order(customer_id=1, warehouse_id=2, products=[dict(line, product_id=0)])

    assert submit()["code"] == 0
    image = io.BytesIO()
    Image.new("RGB", (8, 8)).save(image, format="PNG")
    png = publishing("designs/upload?filename=a.png", data=image.getvalue(), content_type="image/png").json["data"]
    body = dict(customerId=1, templateId=item["templateId"], spuId=item["spuId"], requestId="quad", pouchFlat=png["uploadId"],
                designRevision=item["designRevision"], productCode=item["codes"][0], sku=item["skus"][0],
                process=dict(making=order, making_total=1150), faces={a["id"]:png["uploadId"] for a in item["designRegions"]})
    assert publishing("designs/publish", json=dict(body, spuId=2000000001)).status_code == 400
    receipt = publishing("designs/publish", json=body).json["data"]
    link = env.client.post(f"{BASE}/{receipt['orderId']}/shares", headers=ADMIN, json={}).json["data"]
    assert admin.post(URL+"/"+key, json=dict(enabled=False)).status_code == 200
    now = publishing("products", json={}).json["data"]
    assert all(i.get("styleCode") != key for i in now["items"])
    assert key not in now["makingProjects"][1]["bag_styles"]
    assert admin.post("/api/making/quote", json=order).status_code == 400
    with pytest.raises(ValueError):
        mp.sales_line(now["makingProjects"], line)
    with pytest.raises(ValueError):
        submit()
    snapshot = store.conn.execute("SELECT color_snapshot,amount FROM sales_order_item").fetchall()
    assert [tuple(r) for r in snapshot] == [(row["label"], 1150)]
    shared = env.client.post(RESOLVE, json={"token":link["token"]}).json["data"]["styles"][0]["items"][0]
    assert shared["pouchFlat"] == "pouch_flat" and set(shared["face_urls"]) == set(body["faces"])
    assert shared["pouch_flat_url"] == png["url"]
    assert shared["pouch_flat_thumb_url"] == png["url"] + "?x-oss-process=image/resize,w_800/format,webp"
    assert shared["glb_url"] == item["url"] and len(shared["face_urls"]) == 5
    assert shared["designRegions"] == item["designRegions"] and shared["material_indices"] == [0, 1, 2, 3, 4, 5, 7]
    manifest = publishing("designs/versions/"+receipt["versionId"]).json["data"]["manifest"]
    assert manifest["spuId"] == item["spuId"] and manifest["process"]["making"] == order
    archived = suite_model(store, manifest, manifest["productPreview"])
    assert archived["glb_url"] == item["url"] and archived["designRegions"] == item["designRegions"]
    assert archived["base_color_hex"] == "#112233"
    assert admin.post(URL+"/"+key, json=dict(enabled=True)).status_code == 200
    assert admin.post("/api/making/quote", json=order).json["data"] == quote


def test_seed_retains_opt_out_and_no_draft_bypass(mounted, store, admin):
    setting = dict(bag_styles=["side_seal"], disabled_styles=["center_seal_11cm"],
                   safe_inset_mm=6, colors=[], allow_custom_color=True)
    store.conn.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES(?,?)",
                       (mp.PREFIX+"pouch_common", json.dumps(setting)))
    rows = admin.get(URL).json["data"]
    assert [r["enabled"] for r in rows] == [False, True, False, True, True, True]
    cfg = admin.get("/api/making/projects").json["data"][1]["config"]
    order = dict(project_code=mp.FACTORY, bag_style="center_seal", sides=2, qty=5000,
                 draft=dict(config=cfg, bag_styles=list(mounted.SPECS)))
    assert admin.post("/api/making/quote", json=order).status_code == 400


def test_inspect_requires_real_film_and_rejects_stale_edit(mounted, store, admin, upload):
    doc = sample_doc(mounted.SPECS["center_seal"])
    doc["meshes"][0]["primitives"].pop()
    result = admin.post(URL+"/inspect", data=dict(model=(io.BytesIO(glb(doc)), "invalid.glb")))
    assert result.status_code == 400 and "0–5" in result.json["msg"] and not upload
    row = admin.post(URL, data=form(mounted)).json["data"]
    path = URL+"/"+row["bag_style"]
    assert admin.post(path, json=dict(expected_asset_id=1234, label="过期变更")).status_code == 400
    assert admin.post(path, json=dict(enabled="false")).status_code == 400
    assert admin.post(path, json=dict(default_color="red")).status_code == 400
    assert admin.post(path, json=dict(seal_style="wrong")).status_code == 400
    assert admin.get(URL).json["data"][-1] == row


def test_replace_dynamic_asset_retains_history(mounted, admin, store, upload):
    original = admin.post(URL, data=form(mounted)).json["data"]
    key = original["bag_style"]
    doc = sample_doc(mounted.Spec(0, "18CM", "new_seal", (65, 22, 180), (30, 30)))
    fields = form(mounted, expected_asset_id=original["asset_id"], label="18CM",
                  seal_style="new_seal", dimensions_mm=[65, 22, 180])
    fields["model"] = (io.BytesIO(glb(doc)), "18.glb")
    updated = admin.post(URL+"/"+key, data=fields).json["data"]
    assert updated["spu_id"] == original["spu_id"] and updated["bag_style"] == key
    assert updated["model_asset_id"] != original["model_asset_id"]
    item = model_proof.catalog(store, workspace=True)["items"][-1]
    assert item["previousAssetIds"] == [original["asset_id"]]
    assert item["sealStyle"] == "new_seal" and item["designRegions"][0]["heightMm"] == 180
    assert admin.post(URL+"/"+key, data=form(mounted, expected_asset_id=original["asset_id"])).status_code == 400
    assert admin.get(URL).json["data"][-1] == updated


def test_inspection_and_invalid_form_leave_no_uploaded_objects(mounted, admin, upload):
    fields = form(mounted, dimensions_mm=[99, 22, 170])
    assert admin.post(URL, data=fields).status_code == 400
    assert not upload


def thumbnail(size=512):
    buf = io.BytesIO()
    Image.new("RGB", (size, size), "red").save(buf, format="PNG")
    return io.BytesIO(buf.getvalue() + b"untrusted metadata"), "unsafe.png"


def test_thumbnail_binding_and_studio(mounted, admin, store, upload, client, publishing, monkeypatch):
    import re
    objects = {}

    def put(self, data, remote_path, content_type):
        assert content_type == "image/webp"
        objects[remote_path] = data
        return dict(path=remote_path, url="https://untrusted.test/x")

    monkeypatch.setattr(product_models.OSSUploader, "upload_bytes", put)
    row = admin.get(URL).json["data"][0]
    path = URL+"/"+row["bag_style"]
    fields = dict(expected_asset_id=row["id"], sha256=row["sha256"], default_color=row["default_color"])

    def send(file=None, **patch):
        return admin.post(path+"/thumbnail", data=dict(fields, thumbnail=file or thumbnail(), **patch))

    for patch in (dict(expected_asset_id=0), dict(sha256="0"*64), dict(default_color="#000000")):
        assert send(**patch).status_code == 400
    assert admin.post(path, json=dict(thumbnail="https://untrusted.test/x")).status_code == 400
    for bad in (thumbnail(2048), (io.BytesIO(b"abc"), "im.webp"), (io.BytesIO(bytes(524289)), "big.jpg")):
        assert send(bad).status_code == 400
    assert not objects
    saved = send().json["data"]
    assert saved["id"] == row["id"] and not upload
    key, = objects
    assert re.fullmatch(r"pouch_thumbnails/[0-9]{8}/[a-f0-9]{32}\.webp", key)
    assert saved["thumbnail"] == "https://img.513sjbz.com/"+key
    assert Image.open(io.BytesIO(objects[key])).format == "WEBP"
    assert len(objects[key]) <= 150*1024 and b"untrusted" not in objects[key]
    catalog = model_proof.catalog
    monkeypatch.setattr(model_proof, "catalog", lambda db, **kw: catalog(store, **kw))
    data = publishing("products", json={}).json["data"]
    item = next(i for i in data["items"] if i.get("styleCode") == row["bag_style"])
    assert item["image"] == item["thumbnail"] == saved["thumbnail"]
    assert data["makingProjects"][0]["models"][row["bag_style"]]["thumbnail"] == item["thumbnail"]
    assert data["items"][-1]["thumbnail"] is data["items"][-1]["image"] is None
    assert admin.post(path, json=dict(label="新名称")).json["data"]["thumbnail"] == saved["thumbnail"]
    assert admin.post(path, json=dict(default_color="#010101")).json["data"]["thumbnail"] is None
    assert send().status_code == 400

    def concurrent_change(*args, **kwargs):
        assert admin.post(path, json=dict(default_color="#112233")).status_code == 200
        return dict(path=kwargs["remote_path"])

    monkeypatch.setattr(product_models.OSSUploader, "upload_bytes", concurrent_change)
    assert send(default_color="#010101").status_code == 400
    assert admin.get(URL).json["data"][0]["thumbnail"] is None


def test_multipart_thumbnail_and_optional_failure(mounted, admin, upload, monkeypatch):
    def put(self, data, remote_path, content_type):
        return dict(path=remote_path)

    monkeypatch.setattr(product_models.OSSUploader, "upload_bytes", put)
    fields = form(mounted)
    fields.update(thumbnail=thumbnail(), sha256=sha(fields["model"][0].getvalue()), default_color="#112233")
    row = admin.post(URL, data=fields).json["data"]
    assert row["thumbnail"].startswith("https://img.513sjbz.com/pouch_thumbnails/")
    path = URL+"/"+row["bag_style"]
    spec = mounted.Spec(0, "16CM 四边封", "quad_seal", (60, 25, 160), (25, 30))
    data = glb(sample_doc(spec))
    replacement = admin.post(path, data=dict(template=json.dumps(dict(expected_asset_id=row["id"], label="替换")),
                                             model=(io.BytesIO(data), "new.glb"))).json["data"]
    assert replacement["thumbnail"] is None and replacement["id"] != row["id"]
    monkeypatch.setattr(product_models.OSSUploader, "upload_bytes", lambda *a, **kw: {"error":"offline"})
    fields = form(mounted)
    fields.update(thumbnail=thumbnail(), sha256=sha(fields["model"][0].getvalue()), default_color="#112233")
    saved = admin.post(URL, data=fields).json["data"]
    assert saved["id"] and saved["thumbnail"] is None and saved["thumbnail_warning"]
