from tests.test_mini_designs import ADMIN, RESOLVE, env


def test_suite_is_pinned_scoped_and_revocable(env):
    client = env.client
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    source = env.store.stage("a", b"vectorcraft", "application/octet-stream")["uploadId"]

    def publish(key, customer):
        body = dict(requestId=key, productCode="tea", title="配套泡袋", templateId="spu:1",
                    designRevision="r", styleGroupName="马头岩", pouchSharedSide=True,
                    faces=dict(front=image, backLeft=image, backRight=image, left=image), source=source)
        return env.store.publish_studio("a", "private", body, dict(customerId=customer, name="private"),
            product_preview=dict(hasModel=True, glb_url="https://example.org/m.glb", colorHex="#ff0000"))

    other = publish("other", 12)
    path = env.path+"/shares"
    assert client.post(path, headers=ADMIN, json=dict(versionIds=[other["versionId"]])).status_code == 400
    ids = [publish(key, 10)["versionId"] for key in ("a", "b")]
    link = client.post(path, headers=ADMIN, json=dict(versionIds=ids)).json["data"]
    body = dict(token=link["token"])
    data = client.post(RESOLVE, json=body).json["data"]
    assert len(data["styles"]) == 2
    items = data["styles"][1]["items"]
    assert [m["versionId"] for m in items] == ids
    assert items[0]["style_group_name"] == "马头岩" and items[0]["has_3d_model"]
    assert not items[0]["bag_diff_sides"] and items[0]["pouch_shared_side"]
    assert items[0]["base_color_hex"] == "#ff0000" and "private" not in str(data)
    url = items[0]["face_urls"]["backLeft"]
    assert client.get(url).data == env.png
    confirm = "/api/mini/design-share/confirm"
    assert client.post(confirm, json=dict(body, versionId=ids[0])).status_code == 409
    assert client.post(confirm, json=dict(body, versionId=link["versionId"])).status_code == 200
    client.post(path+"/"+link["shareId"]+"/revoke", headers=ADMIN)
    assert client.get(url).json["error"] == "SHARE_REVOKED"
