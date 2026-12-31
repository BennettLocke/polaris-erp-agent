"""Studio layered proofs and temporary gift boxes use the real publish and share paths."""
from io import BytesIO

import pytest
from PIL import Image

from design_orders import storage
from design_orders.archive import sha
from src.services.business.sales import SalesService
from tests.test_mini_designs import ADMIN, BASE, RESOLVE, env
from tests.test_studio import client, login, publishing


def image(size=(24, 16), fmt="PNG"):
    buf = BytesIO()
    Image.new("RGB", size, "#715432").save(buf, fmt)
    return buf.getvalue()


@pytest.fixture
def upload(publishing, monkeypatch):
    files = {}

    def save(data):
        url = storage.DOMAIN + "/design_archive/" + "b"*32 + "/" + sha(data) + ".png"
        files[url] = data
        return url

    monkeypatch.setattr(storage, "upload", save)
    monkeypatch.setattr(storage, "verified_bytes", lambda url, spec: files[url])

    def send(data=image(), session="layered", mime="image/png", checksum=None):
        query = "designs/upload?filename=" + "x"*60 + "-art.png"
        if session is not None:
            query += f"&purpose=proof3d&requestId={session}&sha256={checksum or sha(data)}"
        return publishing(query, data=data, content_type=mime)
    return send


def test_layered_publish(upload, publishing):
    assert upload(image(fmt="JPEG")).status_code == 422
    assert upload(mime="image/jpeg").status_code == 415
    assert upload(checksum="0"*64).status_code == 422
    assert upload(session="").status_code == 400
    art = upload().json["data"]
    assert "url" not in art and art["sha256"] == sha(image())
    flat = upload(session=None).json["data"]["uploadId"]
    layer = art["uploadId"]
    sheet = "board" + "x"*60 + "-art"
    dual = dict(mode="dual", artUploadId=layer, whiteUploadId=layer, grainUploadId=layer, uvUploadId=layer)
    proof = dict(version=1, faces={sheet: dual, "back": dict(mode="rgba", artUploadId=layer),
                                  "inner1": dict(mode="baked")}, faceSheets={"front": sheet})
    body = dict(customerId=1, requestId="layered", productCode="X", templateId="spu:9", designRevision="r1",
                faces=dict(front=flat, back=flat, inner1=flat), proof3d=proof)

    def publish(**changes):
        return publishing("designs/publish", json={**body, **changes})

    for key, bad in [("faces", dict(front=layer)), ("render3d", layer), ("requestId", "other"),
                     ("proof3d", dict(proof, version=True)), ("proof3d", dict(proof, faceSheets={"front": "bad"}))]:
        assert publish(**{key: bad}).status_code == 400
    for uid, expected in [(flat, 400), (None, 400), ("unknown", 403),
                          (upload(image((24, 17))).json["data"]["uploadId"], 422)]:
        bad = dict(dual, whiteUploadId=uid)
        assert publish(proof3d=dict(version=1, faces=dict(front=bad))).status_code == expected
    first = publish().json["data"]
    assert publish().json["data"] == first
    m = publishing("designs/versions/"+first["versionId"]).json["data"]["manifest"]
    assert set(m["faces"]) == {"front", "back", "inner1"}
    assert m["proof3d"]["faceSheets"] == {"front": sheet}
    assert m["proof3d"]["faces"]["inner1"] == {"mode": "baked"}
    for key in (sheet, "back"):
        for slot, rid in m["proof3d"]["faces"][key].items():
            if slot != "mode":
                spec = m["resources"][rid]
                assert spec["mime"] == "image/png" and "sig=" in spec["url"]
                assert publishing(spec["url"]).data == image()


def custom(front, **updates):
    return {**dict(customerId=1, requestId="custom", productCode="CUSTOM-BOX-01", templateId="custom:gift-box",
                   title="春茶礼盒", product_kind="gift_box", dimensions=[280, 205.5], designRevision="rev1",
                   publish_group_id="spring", faces=dict.fromkeys(["front", "back", "bagFront", "bagBack"], front)),
            **updates}


def test_proof_receipt_cannot_cross_login_sessions(upload, publishing, client):
    flat = upload(session=None).json["data"]["uploadId"]
    layer = upload().json["data"]["uploadId"]
    _, post = client
    access = login(post, device="b"*32).json["data"]["access"]
    proof = dict(version=1, faces=dict(front=dict(mode="rgba", artUploadId=layer)))
    body = dict(customerId=1, requestId="layered", productCode="X", templateId="spu:9", designRevision="r1",
                faces=dict(front=flat), proof3d=proof)
    response = publishing("designs/publish", json=body,
                          headers={"X-Studio-Device": "b"*32, "Authorization": "Bearer "+access})
    assert response.status_code == 403


def test_custom_validation_and_snapshot(upload, publishing, client):
    uid = upload(session=None).json["data"]["uploadId"]
    for key in ("sku_id", "skuId", "spuId", "spu_id", "sku", "model", "glb_url", "assetId", "render3d",
                "proof3d", "proof", "quote", "making", "price", "productPreview"):
        assert publishing("designs/publish", json=custom(uid, **{key: None})).status_code == 400
    for bad in [dict(dimensions=x) for x in [[1, 2], [20, 30, 40], [True, 30], ["20", 20], [20, 3001],
                                              [float("inf"), 30], [float("nan"), 30], None]] + [
        dict(product_kind="pouch"), dict(title=" "), dict(productCode="bad/code"), dict(faces={"back": uid}),
        dict(faces={"front": uid, "lid": uid}), dict(process={"making": {}}), dict(custom2d={"skuId": 8})]:
        assert publishing("designs/publish", json=custom(uid, **bad)).status_code == 400
    db, _ = client
    db.conn.execute("UPDATE product_sku SET sku_no='CUSTOM-BOX-01'")
    receipt = publishing("designs/publish", json=custom(uid)).json["data"]
    m = publishing("designs/versions/"+receipt["versionId"]).json["data"]["manifest"]
    product = m["productPreview"]
    assert not product["hasModel"] and product["isCustom2d"] and product["faces"] == m["faces"]
    assert product["dimensions"] == [280, 205.5] and product["names"]["bagBack"] == "提袋背面"
    assert m["bag_diff_sides"] and not m["sku"] and not m["process"] and "spuId" not in m
    assert m["publish_group_id"] == "spring" and m["designRevision"] == "rev1"


def test_no_implicit_sales_lookup():
    service = SalesService(db=object())  # No inventory or quote calls are possible.
    for extra in ({}, {"id": 8}, {"product_id": True}, {"product_id": -8}, {"making": {"project_code": "pouch"}}):
        with pytest.raises(ValueError, match="SKU"):
            service.create_order(customer_id=1, warehouse_id=1, products=[custom("upload", **extra)])


def test_custom_mixed_suite_signed_proofs_and_confirmation(env, monkeypatch):
    actor = "a"
    png = env.png
    customer = dict(customerId=10, name="C")
    flat = env.store.stage(actor, png, "image/png")["uploadId"]
    box = env.store.publish_studio(actor, "D", custom(flat, customerId=10), customer)
    monkeypatch.setattr(storage, "upload", lambda data: storage.DOMAIN+"/design_archive/"+"b"*32+"/"+sha(data)+".png")
    monkeypatch.setattr(storage, "verified_bytes", lambda url, spec: png)
    layer = env.store.stage(actor, png, "image/png", proof_request="model", checksum=sha(png))["uploadId"]
    proof = dict(version=1, faces=dict(front=dict(mode="dual", artUploadId=layer, whiteUploadId=layer)))
    other = env.store.publish_studio(actor, "D", dict(requestId="model", productCode="X", templateId="spu:9",
        publish_group_id="spring", designRevision="r", faces={"front": flat}, proof3d=proof), customer,
        product_preview=dict(hasModel=True, glb_url="https://example.org/model.glb"))
    pouch = env.store.publish_studio(actor, "D", dict(requestId="tea", productCode="P", templateId="pouch:tea",
        publish_group_id="spring", designRevision="v3", faces={"front": flat}, product_kind="pouch"), customer,
        product_preview=dict(hasModel=True, glb_url="https://example.org/pouch.glb", schemaVersion=3, packageType="pouch"))
    api = env.client
    card = next(o for o in api.get(BASE, headers=ADMIN).json["data"]["items"] if o.get("publishGroupId") == "spring")
    assert set(card["versionIds"]) == {box["versionId"], other["versionId"], pouch["versionId"]}
    assert next(o for o in card["members"] if o["orderId"] == box["orderId"])["dimensions"] == [280, 205.5]
    path = BASE+"/"+box["orderId"]
    assert api.post(path+"/preview-token", headers=ADMIN, json={}).status_code == 400
    share = api.post(path+"/shares", headers=ADMIN, json=dict(versionIds=[other["versionId"], pouch["versionId"]])).json["data"]
    token = dict(token=share["token"])
    data = api.post(RESOLVE, json=token).json["data"]
    item, model, tea = [s["items"][0] for s in data["styles"]]
    assert tea["has_3d_model"] and tea["packageType"] == "pouch" and "proof3d" not in tea
    assert item["productPreview"]["isCustom2d"] and not item["has_3d_model"] and not item["glb_url"]
    assert "proof3d" not in item and model["has_3d_model"] and list(model["face_urls"]) == ["front"]
    assert layer not in str(data) and "proof_request" not in str(data)
    rid = model["proof3d"]["faces"]["front"]["art"]
    spec = model["resources"][rid]
    assert "sig=" in spec["url"] and data["isPermanent"] is True and data["expiresAt"] is None
    assert isinstance(spec["expiresAt"], int) and spec["expiresAt"] > 0
    path3d = BASE+"/"+other["orderId"]+"/preview-token"
    admin_token = api.post(path3d, headers=ADMIN, json={}).json["data"]["token"]
    internal = api.post(RESOLVE, json=dict(previewToken=admin_token)).json["data"]["manifest"]
    internal_url = internal["resources"][rid]["url"]
    assert "/preview-file/" in internal_url and api.get(internal_url).data == png
    assert api.get(spec["url"]).data == png and api.get(spec["url"]+"x").status_code == 403
    confirm = "/api/mini/design-share/confirm"
    body = dict(token, versionId=box["versionId"])
    assert api.post(confirm, json=body).status_code == 400
    receipt = api.post(confirm, json=dict(body, termsVersion="v1")).json["data"]
    assert receipt["confirmedAt"] and receipt["termsVersion"] == "v1"
    assert api.post(RESOLVE, json=token).json["data"]["manifest"]["confirmedAt"] == receipt["confirmedAt"]
    api.post(path+"/shares/"+share["shareId"]+"/revoke", headers=ADMIN)
    assert api.get(spec["url"]).status_code == 410
