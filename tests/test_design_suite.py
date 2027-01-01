import pytest

from design_orders.sharing import display_title
from tests.test_mini_designs import ADMIN, BASE, RESOLVE, env
from src.channels.http_api import mini_designs


def test_suite_is_pinned_scoped_and_revocable(env):
    client = env.client
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    source = env.store.stage("a", b"vectorcraft", "application/octet-stream")["uploadId"]

    def publish(key, customer):
        body = dict(requestId=key, productCode="tea", title="配套泡袋", templateId="spu:1",
                    designRevision="r", styleGroupName="马头岩", pouchSharedSide=True, productKind="pouch",
                    pouch_color=dict(name="金色" if key == "a" else "银色"), planned_quantity=500, planned_unit="个",
                    faces=dict(front=image, backLeft=image, backRight=image, left=image), source=source)
        return env.store.publish_studio("a", "private", body, dict(customerId=customer, name="private"),
            product_preview=dict(title="泡袋", hasModel=True, glb_url="https://example.org/m.glb", colorHex="#ff0000"))

    other = publish("other", 12)
    path = env.path+"/shares"
    assert client.post(path, headers=ADMIN, json=dict(versionIds=[other["versionId"]])).status_code == 400
    ids = [publish(key, 10)["versionId"] for key in ("a", "b")]
    link = client.post(path, headers=ADMIN, json=dict(versionIds=ids)).json["data"]
    body = dict(token=link["token"])
    data = client.post(RESOLVE, json=body).json["data"]
    assert len(data["styles"]) == 2
    assert data["styles"][0]["displayTitle"] == data["manifest"]["displayTitle"] == "Second"
    assert data["styles"][1]["displayTitle"] == "泡袋 · 金色 · 马头岩 · 500 个"
    items = data["styles"][1]["items"]
    assert [m["versionId"] for m in items] == ids
    assert [m["displayTitle"] for m in items] == ["泡袋 · 金色 · 马头岩 · 500 个", "泡袋 · 银色 · 马头岩 · 500 个"]
    assert all(m["title"] == "配套泡袋" for m in items)
    assert items[0]["style_group_name"] == "马头岩" and items[0]["has_3d_model"]
    assert not items[0]["bag_diff_sides"] and items[0]["pouch_shared_side"]
    assert data["customerName"] == "privateCustomer"
    assert items[0]["base_color_hex"] == "#ff0000"
    assert "private" not in str({k: v for k, v in data.items() if k != "customerName"})
    url = items[0]["face_urls"]["backLeft"]
    assert client.get(url).data == env.png
    confirm = "/api/mini/design-share/confirm"
    assert client.post(confirm, json=dict(body, versionId=ids[0])).status_code == 409
    assert client.post(confirm, json=dict(body, versionId=link["versionId"])).status_code == 200
    client.post(path+"/"+link["shareId"]+"/revoke", headers=ADMIN)
    assert client.get(url).json["error"] == "SHARE_REVOKED"


def test_admin_detail_returns_v3_styles_and_keeps_legacy_fallback(env):
    client = env.client
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    source = env.store.stage("a", b"vectorcraft", "application/octet-stream")["uploadId"]
    v1_body = dict(
        requestId="admin-v3-1",
        productCode="tea-box",
        title="茶礼盒 V1",
        templateId="spu:10",
        designRevision="r1",
        styleGroupName="大红袍套装",
        productKind="box",
        bagDiffSides=True,
        pouchSharedSide=False,
        baseColorHex="#223344",
        note="privateNote",
        faces=dict(front=image, bagFront=image, bagBack=image),
        source=source,
    )
    v1 = env.store.publish_studio(
        "a", "privateDesigner", v1_body, dict(customerId=10, name="privateCustomer"),
        product_preview=dict(hasModel=True, glb_url="https://example.org/box.glb", colorHex="#abcdef"),
    )
    v2 = env.store.publish_studio(
        "a", "privateDesigner",
        dict(v1_body, requestId="admin-v3-2", title="茶礼盒 V2", orderId=v1["orderId"], baseVersionId=v1["versionId"]),
        dict(customerId=10, name="privateCustomer"),
        product_preview=dict(hasModel=True, glb_url="https://example.org/box-v2.glb"),
    )

    detail = client.get(f"{BASE}/{v1['orderId']}", headers=ADMIN).json["data"]
    assert len(detail["history"]) == 2
    assert len(detail["styles"]) == 1
    style = detail["styles"][0]
    assert style["name"] == "大红袍套装"
    assert style["displayTitle"] == detail["manifest"]["displayTitle"] == "茶礼盒 V2"
    item = style["items"][0]
    assert item["versionId"] == v2["versionId"]
    assert item["product_kind"] == "box"
    assert item["bag_diff_sides"] is True
    assert item["pouch_shared_side"] is False
    assert item["base_color_hex"] == "#223344"
    assert item["has_3d_model"] is True
    assert item["glb_url"] == "https://example.org/box-v2.glb"
    assert set(item["face_urls"]) == {"front", "bagFront", "bagBack"}
    assert "privateNote" not in str(style) and "source" not in item["resources"]
    face_url = item["face_urls"]["front"]
    assert client.get(face_url).status_code == 401
    assert client.get(face_url, headers=ADMIN).data == env.png

    # Querying a historical version returns that exact version in styles.
    hist = client.get(f"{BASE}/{v1['orderId']}?version_id={v1['versionId']}", headers=ADMIN).json["data"]
    assert hist["styles"][0]["items"][0]["versionId"] == v1["versionId"]
    assert hist["styles"][0]["items"][0]["glb_url"] == "https://example.org/box.glb"

    # Legacy non-studio-v1 order keeps styles empty for backward-compatible fallback.
    legacy = client.get(f"{BASE}/{env.old['orderId']}", headers=ADMIN).json["data"]
    assert legacy["manifest"]["schemaVersion"] == 1
    assert legacy["styles"] == []
    assert legacy["manifest"]["displayTitle"] == legacy["manifest"]["title"]


def test_admin_3d_preview_token_auth_scoping_and_expiry(env):
    client = env.client
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    source = env.store.stage("a", b"vectorcraft", "application/octet-stream")["uploadId"]
    rec = env.store.publish_studio(
        "a", "privateDesigner",
        dict(requestId="admin-3d", productCode="tea", title="3D 预览单", templateId="spu:2",
             designRevision="r1", styleGroupName="肉桂礼盒", productKind="pouch",
             pouchSharedSide=True, note="privateNote", pouch_color={"name": "金色"},
             faces=dict(front=image, backLeft=image, backRight=image, left=image), source=source),
        dict(customerId=10, name="privateCustomer"),
        product_preview=dict(title="泡袋", hasModel=True, glb_url="https://example.org/pouch.glb", colorHex="#123456"),
    )
    token_path = f"{BASE}/{rec['orderId']}/preview-token"

    # Strict admin auth check on minting preview token.
    assert client.post(token_path, json={}).status_code == 401
    for role in ("staff", "customer", "guest"):
        assert client.post(token_path, headers={"Authorization": "Bearer " + role}, json={}).status_code == 403
    # Legacy order cannot mint V3 preview token; mismatched version is 404.
    assert client.post(f"{BASE}/{env.old['orderId']}/preview-token", headers=ADMIN, json={}).status_code == 400
    assert client.post(token_path, headers=ADMIN, json=dict(versionId=env.first["versionId"])).status_code == 404

    issued = client.post(token_path, headers=ADMIN, json=dict(versionId=rec["versionId"])).json["data"]
    token = issued["token"]
    assert token.startswith("adm1.") and issued["versionId"] == rec["versionId"]

    # Resolve with previewToken returns safe V3 styles with short-lived preview-file URLs.
    resolved = client.post(RESOLVE, json=dict(previewToken=token)).json["data"]
    assert resolved["internalPreview"] is True
    assert resolved["expiresAt"] == issued["expiresAt"]
    assert resolved["customerName"] == "privateCustomer"
    assert "private" not in str({k: v for k, v in resolved.items() if k != "customerName"})
    assert "source" not in resolved["manifest"] and "source" not in resolved["manifest"]["resources"]
    item = resolved["styles"][0]["items"][0]
    assert "source" not in item["resources"]
    assert item["displayTitle"] == resolved["manifest"]["displayTitle"] == "泡袋 · 金色 · 肉桂礼盒"
    assert item["glb_url"] == "https://example.org/pouch.glb" and item["has_3d_model"] is True
    face_url = item["face_urls"]["front"]
    assert "/api/mini/design-share/preview-file/" in face_url
    assert client.get(face_url).data == env.png

    # Tampered preview-file requests are rejected; source is never exposed.
    assert client.get(face_url.replace("face_front", "source")).status_code == 403
    assert client.get(face_url.replace(rec["versionId"], env.first["versionId"])).status_code == 403
    assert client.get(face_url + "0").status_code == 403

    # Preview token cannot confirm customer finalization.
    confirm = client.post("/api/mini/design-share/confirm", json=dict(token=token, versionId=rec["versionId"]))
    assert confirm.status_code == 404 and confirm.json["error"] == "SHARE_NOT_FOUND"

    # Tampered or expired preview tokens are rejected.
    bad = client.post(RESOLVE, json=dict(previewToken=token[:-1] + ("0" if token[-1] != "0" else "1")))
    assert bad.status_code == 403 and bad.json["error"] == "RESOURCE_INVALID"
    with env.client.application.app_context():
        expired_token = mini_designs.issue_preview_token(rec["orderId"], rec["versionId"], 1)
    expired = client.post(RESOLVE, json=dict(previewToken=expired_token))
    assert expired.status_code == 410 and expired.json["error"] == "RESOURCE_EXPIRED"


def test_resolve_bag_is_whitelisted_and_legacy_sizes_follow_closed_box(env):
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    source = env.store.stage("a", b"vectorcraft", "application/octet-stream")["uploadId"]
    bag = dict(dimensions=dict(width=322, height=251, depth=68),
               extra=dict(width=22, height=31, depth=8),
               strap=dict(type="cord", width=23, length=500, color="#112233", metal="#778899"),
               finish=dict(mode="custom", roughness=.48, metalness=.15), body="#654321")

    def resolve(key, faces, **product):
        receipt = env.store.publish_studio("a", "private", dict(
            requestId=key, productCode="tea", title="茶礼", templateId="spu:9", designRevision="r",
            faces=dict.fromkeys(faces, image), source=source), dict(customerId=10, name="private"),
            product_preview=dict(hasModel=True, glb_url="https://example.org/box.glb", **product))
        path = f"{BASE}/{receipt['orderId']}/shares"
        token = env.client.post(path, headers=ADMIN, json={}).json["data"]["token"]
        data = env.client.post(RESOLVE, json=dict(token=token)).json["data"]
        assert data["customerName"] == "private"
        assert "private" not in str({k: v for k, v in data.items() if k != "customerName"})
        return data["styles"][0]["items"][0]

    unsafe = dict(bag, internal="private", strap=dict(bag["strap"], note="private"),
                  dimensions=dict(bag["dimensions"], note="private"))
    assert resolve("saved", ["front", "bagFront"], bag=unsafe)["bag"] == bag
    legacy = resolve("legacy", ["front", "bagBack"], dimensions=[280, 205, 46])["bag"]
    assert legacy["dimensions"] == dict(width=295, height=235, depth=56)
    assert legacy["strap"]["type"] == "inside" and legacy["finish"]["mode"] == "cover"
    assert "bag" not in resolve("none", ["front"], bag=unsafe, dimensions=[280, 205, 46])
    assert "bag" not in resolve("measure-glb", ["front", "bagFront"], dimensions=None)


def test_resolve_uses_frozen_then_current_lighting(env):
    from copy import deepcopy
    from src.services.business import model_render
    profile = deepcopy(model_render.DEFAULT)
    profile["settings"]["exposure"] = 1.2
    mini_designs.get_settings_service().db.row = dict(setting_value=dict(revision=1, current=profile))
    link = env.client.post(env.path+"/shares", headers=ADMIN, json={}).json["data"]

    def item():
        data = env.client.post(RESOLVE, json=dict(token=link["token"])).json["data"]
        return data["styles"][0]["items"][0]

    assert item()["lighting"] == model_render.normalize(profile)
    assert not item()["lighting"]["settings"]["shadows"]["enabled"]
    legacy = deepcopy(model_render.DEFAULT)
    del legacy["settings"]["shadows"]
    receipt = env.store.publish_studio("a", "private", dict(
        requestId="frozen", proof=dict(lighting=legacy), productCode="tea", templateId="spu:9", designRevision="r",
        faces=dict(front=env.store.stage("a", env.png, "image/png")["uploadId"]),
        source=env.store.stage("a", b"vectorcraft", "application/octet-stream")["uploadId"]),
        dict(customerId=10, name="private"),
        product_preview=dict(material_indices=[2, 3]))
    link = env.client.post(f"{BASE}/{receipt['orderId']}/shares", headers=ADMIN, json={}).json["data"]
    assert item()["lighting"] == model_render.normalize(legacy)
    assert not item()["lighting"]["settings"]["shadows"]["enabled"]
    assert item()["material_indices"] == [2, 3]


@pytest.mark.parametrize("change, expected", [
    ({}, "【发财】半斤 · 黄色 · 款式 1 · 6 套"),
    (dict(sku={}), "【发财】半斤 · 白色 · 款式 1 · 6 套"),
    (dict(sku={}, productPreview=dict(title="礼盒")), "礼盒 · 红色 · 款式 1 · 6 套"),
    (dict(planned_quantity=None), "【发财】半斤 · 黄色 · 款式 1"),
    (dict(planned_quantity=0), "【发财】半斤 · 黄色 · 款式 1"),
    (dict(planned_unit=None), "【发财】半斤 · 黄色 · 款式 1 · 6"),
    (dict(style_group_name=""), "【发财】半斤 · 黄色 · 6 套"),
    (dict(templateId="custom:gift-box"), "原题 · 6 套"),
    (dict(alias="别名", title="手写黄色 款式1 6套"), "手写黄色 款式1 6套"),
    (dict(alias="别名", planned_unit=None), "原题"),
    (dict(productPreview=dict(title="礼盒 款式 10")), "礼盒 款式 10 · 黄色 · 款式 1 · 6 套"),
    (dict(alias="别名"), "原题 · 6 套"),
    (dict(productPreview=dict(title="黄色礼盒 款式1 6套")), "黄色礼盒 款式1 6套"),
    (dict(schemaVersion=1, schema=None), "原题 · 6 套"),
    (dict(product_kind="pouch", productPreview=dict(title="泡袋")), "泡袋 · 款式 1 · 6 套"),
    (dict(templateId="pouch:tea", productPreview=dict(title="泡袋"), pouch_color=dict(name="金色"),
          planned_quantity=500, planned_unit="个"), "泡袋 · 金色 · 款式 1 · 500 个"),
])
def test_display_title(change, expected):
    raw = dict(schema="studio-v1", title="原题", productPreview=dict(title="【发财】半斤", color="白色"),
               color=dict(label="红色"), sku=dict(label="黄色"), style_group_name="款式 1",
               planned_quantity=6, planned_unit="套")
    assert display_title({**raw, **change}) == expected


def test_combined_box_and_pouch_returns_clean_customer_name_and_per_item_display_titles(env):
    client = env.client
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    source = env.store.stage("a", b"vectorcraft", "application/octet-stream")["uploadId"]
    box = env.store.publish_studio(
        "a", "privateDesigner",
        dict(requestId="combo-box", productCode="SJ-BOX", title="发财礼盒", templateId="spu:10",
             designRevision="r1", styleGroupName="款式 1", productKind="gift_box",
             sku={"label": "黄色"}, planned_quantity=6, planned_unit="套",
             faces=dict(front=image, back=image, bagFront=image), source=source),
        dict(customerId=33, name="武夷山茗茶"),
        product_preview=dict(title="【发财】半斤", dimensions=[370, 250, 75], hasModel=True, glb_url="https://example.org/box.glb"),
    )
    pouch = env.store.publish_studio(
        "a", "privateDesigner",
        dict(requestId="combo-pouch", productCode="SJ-POUCH", title="配套泡袋", templateId="pouch:15cm",
             designRevision="r1", styleGroupName="款式 1", productKind="pouch",
             pouch_color={"name": "红色"}, planned_quantity=500, planned_unit="个",
             faces=dict(front=image, backLeft=image, backRight=image, left=image), source=source),
        dict(customerId=33, name="武夷山茗茶"),
        product_preview=dict(title="15CM中封泡袋", packageType="pouch", hasModel=True, glb_url="https://example.org/pouch.glb"),
    )
    share = client.post(
        f"{BASE}/{box['orderId']}/shares",
        headers=ADMIN,
        json=dict(versionId=box["versionId"], versionIds=[pouch["versionId"]]),
    ).json["data"]
    assert share["isPermanent"] is True and share["expiresAt"] is None
    resolved = client.post(RESOLVE, json=dict(token=share["token"])).json["data"]
    assert resolved["customerName"] == "武夷山茗茶"
    assert "33" not in resolved["customerName"]
    assert len(resolved["styles"]) == 1
    items = resolved["styles"][0]["items"]
    assert [m["displayTitle"] for m in items] == [
        "【发财】半斤 · 黄色 · 款式 1 · 6 套",
        "15CM中封泡袋 · 红色 · 款式 1 · 500 个",
    ]


def test_batch_rank_matches_share_validation_and_does_not_repin_old_links(env):
    upload = env.store.stage("a", env.png, "image/png")["uploadId"]

    def publish(key, kind):
        return env.store.publish_studio("a", "designer", dict(
            requestId=key, title=key, productCode=key, templateId="spu:1", designRevision="r",
            productKind=kind, styleGroupName="同款", publishGroupId="batch", faces=dict(front=upload)),
            dict(customerId=33, name="茶庄"))

    box = publish("box", "gift_box")
    bag = publish("bag", "bag")
    pouch = publish("pouch", "pouch")
    ids = [order["versionId"] for order in (box, bag, pouch)]
    client = env.client
    card, = client.get(BASE, headers=ADMIN, query_string=dict(keyword="同款")).json["data"]["items"]
    assert [m["versionId"] for m in card["members"]] == card["versionIds"] == ids
    assert card["orderId"] == box["orderId"]
    for order, versions, whole in ((box, ids, True), (pouch, ids[::-1], False)):
        link = client.post(f"{BASE}/{order['orderId']}/shares", headers=ADMIN, json=dict(
            versionId=versions[0], versionIds=versions[1:], wholeBatch=whole)).json["data"]
        data = client.post(RESOLVE, json=dict(token=link["token"])).json["data"]
        assert data["manifest"]["versionId"] == versions[0]
        assert [m["versionId"] for m in data["styles"][0]["items"]] == ids


def test_cover_prefers_any_box_front_over_back_or_bags(monkeypatch):
    from design_orders import sharing

    monkeypatch.setattr(sharing.storage, "location", lambda c, spec: spec["sha256"])

    def snapshot(kind, key):
        rid = "face_" + key
        return dict(schema="studio-v1", product_kind=kind, faces={key: rid},
                    resources={rid: dict(bytes=123, sha256=kind + key)})

    pouch, bag = snapshot("pouch", "front"), snapshot("bag", "front")
    pouch["pouchFlat"] = "pouch_flat"
    pouch["resources"]["pouch_flat"] = dict(bytes=123, sha256="merged")
    back, front = snapshot("gift_box", "back"), snapshot("gift_box", "front")
    for group, expected in [([pouch], "pouchfront"), ([pouch, bag], "bagfront"),
                            ([pouch, bag, back, front], "gift_boxfront"), ([pouch, back], "gift_boxback")]:
        assert sharing.cover_url(None, iter(group)).startswith(expected + "?")


def test_customer_history_sorts_before_pagination(env, monkeypatch):
    monkeypatch.setattr(mini_designs, "_require_bound_customer_id", lambda: 33)
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    for i, kind in enumerate(("gift_box", "bag", "pouch")):
        env.store.publish_studio("a", "designer", dict(
            requestId=f"history-{i}", title=kind, productCode=kind, templateId="spu:9",
            productKind=kind, designRevision="r", faces=dict(front=image)),
            dict(customerId=33, name="茶庄"))
    for page, title in enumerate(("gift_box", "bag", "pouch"), 1):
        response = env.client.get("/api/mini/customer/designs", headers=ADMIN,
                                  query_string=dict(page=page, page_size=1))
        row, = response.json["data"]["items"]
        assert row["title"] == title
        assert "customerId" not in row and "note" not in row


def test_legacy_cover_skips_blank_front(monkeypatch):
    from design_orders import sharing
    monkeypatch.setattr(sharing.storage, "location", lambda c, spec: spec["sha256"])
    legacy = dict(faceToBoard=dict(front="a", back="b"),
                  boards=dict(a=dict(flat="f", blank=True), b=dict(flat="b")),
                  resources=dict(f=dict(bytes=123, sha256="blank"), b=dict(bytes=123, sha256="printed")))
    assert sharing.cover_url(None, [legacy]).startswith("printed?")


def test_pouch_flat_is_independent_signed_and_optional(env):
    from design_orders.archive import Rejected
    from design_orders.sharing import preview

    def upload(actor):
        return env.store.stage(actor, env.png, "image/png")["uploadId"]

    image = upload("a")
    faces = dict.fromkeys(["front", "backLeft", "backRight"], image)

    def publish(key, **fields):
        body = dict(requestId=key, productCode="tea", templateId="pouch", designRevision="r",
                    productKind="pouch", faces=faces, **fields)
        return env.store.publish_studio("a", "designer", body, dict(customerId=10, name="C"))

    for bad in (False, {}, "invalid", "0"*32, upload("other"),
                env.store.stage("a", b"source", "application/octet-stream")["uploadId"]):
        with pytest.raises(Rejected, match="pouchFlat"):
            publish("bad", pouchFlat=bad)
    for i, fields in enumerate(({}, {"pouchFlat": ""}, {"pouchFlat": None})):
        old = preview(env.store.snapshot(publish(f"old{i}", **fields)["versionId"])["manifest"])
        assert "pouchFlat" not in old and "pouch_flat" not in old["resources"]

    receipt = publish("merged", pouchFlat=upload("a"))
    raw = env.store.snapshot(receipt["versionId"])["manifest"]
    assert raw["pouchFlat"] == "pouch_flat" and raw["faces"] == old["faces"]
    assert "url" not in raw["resources"]["pouch_flat"]
    assert "pouchFlat" not in preview(dict(raw, pouchFlat="face_front"))
    path = BASE+"/"+receipt["orderId"]
    detail = env.client.get(path, headers=ADMIN).json["data"]
    link = env.client.post(path+"/shares", headers=ADMIN, json={}).json["data"]
    shared = env.client.post(RESOLVE, json={"token": link["token"]}).json["data"]
    for data, headers in ((detail, ADMIN), (shared, {})):
        item = data["styles"][0]["items"][0]
        flat = item["resources"]["pouch_flat"]
        assert flat["url"] == item["pouch_flat_url"] == flat["thumbnailUrl"] == item["pouch_flat_thumb_url"]
        assert "sig=" in flat["url"] and env.client.get(flat["url"], headers=headers).data == env.png
        assert data["manifest"]["resources"]["pouch_flat"]["url"] == flat["url"]
        assert item["faces"] == old["faces"] and set(item["face_urls"]) == set(faces)
