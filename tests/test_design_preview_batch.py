from io import BytesIO

from PIL import Image

from src.channels import http_api
from src.channels.http_api import mini_designs
from tests import test_mini_designs
from tests.test_mini_designs import ADMIN, BASE, RESOLVE

env = test_mini_designs.env


def _publish(context, key, customer=10, group="batch", image=None):
    store = context.store
    if image:
        store.put(image, "image/png")
    upload = store.stage("a", image or context.png, "image/png")["uploadId"]
    source = store.stage("a", b"vectorcraft", "application/octet-stream")["uploadId"]
    return store.publish_studio(
        "a", "designer",
        {"requestId": "model-" + key, "title": key, "productCode": "tea", "designRevision": "r", "templateId": "spu:1",
         "publishGroupId": group, "styleGroupName": key, "productKind": "pouch", "source": source,
         "faces": {"front": upload, "back": upload}},
        {"customerId": customer, "name": "customer"},
        product_preview={"hasModel": True, "glb_url": "https://example.org/side.glb"},
    )


def test_preview_token_pins_authorized_group_across_styles(env):
    versions = [_publish(env, key) for key in ("one", "two", "three")]
    foreign = _publish(env, "other", customer=11)
    _publish(env, "another", group="different")
    client = env.client
    cards = client.get(BASE, headers=ADMIN).json["data"]["items"]
    ids = next(card["versionIds"] for card in cards if len(card.get("versionIds", [])) == 3)
    assert set(ids) == {version["versionId"] for version in versions}
    root = next(v for v in versions if v["versionId"] == ids[0])
    path = f"{BASE}/{root['orderId']}"
    body = {"versionId": ids[0], "versionIds": ids}
    for invalid in (ids[:-1], [*ids, foreign["versionId"]], ids[::-1]):
        response = client.post(path + "/preview-token", headers=ADMIN, json={**body, "versionIds": invalid})
        assert response.status_code == 409
    grant = client.post(path + "/preview-token", headers=ADMIN, json=body).json["data"]
    assert len(grant["token"].split(".")[1]) <= 256
    request = {"previewToken": grant["token"]}
    share = client.post(path + "/shares", headers=ADMIN, json={"versionIds": ids[1:], "wholeBatch": True}).json["data"]
    for credentials in (request, {"token": share["token"]}):
        styles = client.post(RESOLVE, json=credentials).json["data"]["styles"]
        assert len(styles) == 3
        assert [s["items"][0]["versionId"] for s in styles] == ids
        for style in styles:
            item = style["items"][0]
            assert item["has_3d_model"] and "source" not in item["resources"]
            assert client.get(item["resources"]["face_front"]["textureUrl"]).mimetype == "image/webp"
    _publish(env, "new")
    assert client.post(RESOLVE, json=request).status_code == 409
    assert len(client.post(RESOLVE, json={"token": share["token"]}).json["data"]["styles"]) == 3


def test_private_webp_derivation_cache_and_revocation(env, monkeypatch):
    png = BytesIO()
    Image.new("RGBA", (1000, 3000), (120, 42, 15, 190)).save(png, "PNG")
    rec = _publish(env, "large", image=png.getvalue())
    client = env.client
    path = f"{BASE}/{rec['orderId']}/shares"
    link = client.post(path, headers=ADMIN, json={}).json["data"]
    style = client.post(RESOLVE, json={"token": link["token"]}).json["data"]["styles"][0]
    spec = style["items"][0]["resources"]["face_front"]
    url = spec["textureUrl"]
    assert spec["sha256"] in url
    assert client.get(spec["url"]).data == png.getvalue()
    result = client.get(url)
    assert result.mimetype == "image/webp"
    assert result.cache_control.private and result.cache_control.immutable
    assert 0 < result.cache_control.max_age <= mini_designs.PREVIEW_TOKEN_TTL
    with Image.open(BytesIO(result.data)) as decoded:
        assert decoded.size == (427, 1280) and decoded.mode == "RGBA"

    def raise_on_read(*args):
        raise AssertionError("cached texture must not read the original")

    monkeypatch.setattr(type(env.store), "download_target", raise_on_read)
    assert client.get(url).data == result.data
    assert client.get(url.replace("face_front", "source")).status_code == 403
    assert client.get(url.replace("sig=", "sig=0")).status_code == 403
    assert client.get(url + "0").status_code >= 400
    client.post(path + "/" + link["shareId"] + "/revoke", headers=ADMIN)
    assert client.get(url).status_code == 410


def test_no_webp_encoder_keeps_historical_original(env, monkeypatch):
    rec = _publish(env, "legacy")
    path = f"{BASE}/{rec['orderId']}/preview-token"
    grant = env.client.post(path, headers=ADMIN, json={}).json["data"]
    data = env.client.post(RESOLVE, json={"previewToken": grant["token"]}).json["data"]
    url = data["styles"][0]["items"][0]["resources"]["face_front"]["textureUrl"]

    def unsupported(*args, **kwargs):
        raise OSError("no encoder")

    monkeypatch.setattr(Image.Image, "save", unsupported)
    response = env.client.get(url)
    assert response.status_code == 200 and response.data == env.png
    assert response.mimetype == "image/png"


def test_only_hashed_scripts_are_immutable(env, tmp_path, monkeypatch):
    monkeypatch.setattr(http_api, "ADMIN_DIST_DIR", tmp_path)
    assets = tmp_path / "assets"
    assets.mkdir()
    for name in ("three-core-D_Z1gjS1.js", "suite-ab_cd-12.js", "viewer.js"):
        (assets / name).write_text("// script")
        result = env.client.get("/admin/assets/" + name)
        assert result.status_code == 200
        assert bool(result.cache_control.immutable) == (name != "viewer.js")
