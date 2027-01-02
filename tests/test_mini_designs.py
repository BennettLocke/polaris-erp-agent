import hashlib
import json
import re
from types import SimpleNamespace

import pytest

from design_orders.test_archive import setup
from design_orders.archive import Rejected
from design_orders.sharing import preview
from design_orders.studio_archive import StudioArchive
from src.channels import http_api as api
from src.services.business import auth

BASE = "/api/mini/designs"
RESOLVE = "/api/mini/design-share/resolve"
ADMIN = {"Authorization": "Bearer official", "X-SJ-Client": "miniapp"}


@pytest.fixture
def env(monkeypatch, tmp_path):
    sessions = {auth.token_hash(role): dict(id=i, role=role, is_active=1, approval_status="approved",
                                           session_created="2026-01-01", session_now="2026-01-01",
                                           session_expires="2026-01-31")
                for i, role in enumerate(("admin", "staff", "customer", "guest"), 1)}
    sessions[auth.token_hash("official")] = dict(sessions[auth.token_hash("admin")], id=5)
    db = SimpleNamespace(query=lambda sql, args: [sessions[args[0]]] if args[0] in sessions else [])
    from tests.test_global_render import DB
    render_db = DB()
    render_db.query = lambda sql, args: []
    monkeypatch.setattr(api.mini_designs, "get_settings_service", lambda: SimpleNamespace(db=render_db))
    service = auth.AuthService(db=db)
    monkeypatch.setattr(auth, "_TOKEN_CACHE", {})
    monkeypatch.setattr(service, "ensure_session_table", lambda: None)
    monkeypatch.setattr(api, "get_auth_service", lambda: service)
    monkeypatch.setenv("SJAGENT_STUDIO_ARCHIVE", str(tmp_path))
    legacy, draft, png = setup(tmp_path)
    catalog = legacy.catalog()
    catalog["files"].update(profile=legacy.put(b"{}", "application/json"),
                            environment=legacy.put(b"lighting", "application/octet-stream"))
    (tmp_path/"catalog.json").write_text(json.dumps(catalog), encoding="utf8")
    batch = legacy.start("a", draft)
    legacy.upload("a", batch["batchId"], "frontArt", png)
    old = legacy.publish("a", "privateDesigner", batch)
    store = StudioArchive(tmp_path)
    # Exercise historical signed URLs using the local PNG from legacy.upload.
    from design_orders import storage
    monkeypatch.setattr(storage, "upload", lambda data, digest: None)
    image = store.stage("a", png, "image/png")["uploadId"]
    source = store.stage("a", b"private.vectorcraft", "application/octet-stream")["uploadId"]
    data = dict(requestId="1", productCode="P", title="First", templateId="box", designRevision="rev",
                note="privateNote", sku={"secret": "privateSku"}, process={"secret": "privateProcess"},
                faces={"front": image}, render3d=image, source=source)
    customer = dict(customerId=10, name="privateCustomer")
    first = store.publish_studio("a", "privateDesigner", data, customer)
    latest = store.publish_studio("a", "privateDesigner", dict(data, requestId="2", title="Second",
        orderId=first["orderId"], baseVersionId=first["versionId"]), customer)
    return SimpleNamespace(client=api.app.test_client(), sessions=sessions, store=store, png=png,
                           old=old, first=first, latest=latest, path=BASE+"/"+first["orderId"])


@pytest.mark.parametrize("render", [True, False])
def test_legacy_plates_are_private_without_rewriting_the_version(env, render, monkeypatch):
    keys = [f"{face}-{plate}" for face in ("front", "back", "bagFront")
            for plate in ("art", "grain", "uv")]
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    source = env.store.stage("a", b"source", "application/octet-stream")["uploadId"]
    data = dict(requestId="old", productCode="P", templateId="box", designRevision="rev",
                faces=dict.fromkeys(keys, image), render3d=image if render else None, source=source)
    # Simulate the previous publisher only while creating this immutable fixture.
    with monkeypatch.context() as patch:
        patch.setattr("design_orders.studio_archive.PLATE", re.compile(r"(?!)"))
        receipt = env.store.publish_studio("a", "designer", data, dict(customerId=10, name="C"),
                                           product_preview={"names": dict.fromkeys(keys, "plate")})
    vid, path = receipt["versionId"], BASE+"/"+receipt["orderId"]
    m = env.store.snapshot(vid)["manifest"]
    assert len(m["faces"]) == 9
    client = env.client
    detail = client.get(path+"?version_id="+vid, headers=ADMIN).json["data"]["manifest"]
    token = client.post(path+"/shares", headers=ADMIN, json={"versionId": vid}).json["data"]["token"]
    shared = client.post(RESOLVE, json={"token": token}).json["data"]["manifest"]
    for result in (detail, shared):
        assert result["faces"] == result["productPreview"]["names"] == {}
        assert set(result["resources"]) == ({"render3d"} if render else set())
    assert client.post("/api/mini/design-share/confirm", json=dict(token=token, versionId=vid)).status_code == 400
    assert env.store.snapshot(vid)["manifest"] == m


def test_new_studio_requires_finished_faces(env):
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    source = env.store.stage("a", b"source", "application/octet-stream")["uploadId"]
    customer = dict(customerId=10, name="Customer")
    faces = dict.fromkeys(["front", "back", "bagFront"], image)
    data = dict(requestId="new", productCode="P", templateId="box", designRevision="rev",
                faces=faces, render3d=image, source=source)
    for key in ("back-art", "front-grain", "bagFront-uv", "back-GOLD", "front_artwork"):
        with pytest.raises(Rejected, match="工艺分版"):
            env.store.publish_studio("a", "designer", dict(data, faces={**faces, key: image}), customer)
    receipt = env.store.publish_studio("a", "designer", data, customer)
    m = preview(env.store.snapshot(receipt["versionId"])["manifest"])
    assert m["faces"] == {k: "face_"+k for k in faces}
    assert set(m["resources"]) == {"face_front", "face_back", "face_bagFront", "render3d"}


def test_resolve_preserves_face_order_on_the_wire(env):
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    faces = dict.fromkeys(["back", "bagSide", "bagBack", "top", "bagFront", "front"], image)
    data = dict(requestId="ordered", productCode="P", templateId="box", designRevision="rev",
                faces=faces, source=env.store.stage("a", b"source", "application/octet-stream")["uploadId"])
    receipt = env.store.publish_studio("a", "designer", data, dict(customerId=10, name="Customer"))
    link = env.client.post(BASE+"/"+receipt["orderId"]+"/shares", headers=ADMIN,
                           json={"versionId": receipt["versionId"]}).json["data"]
    response = env.client.post(RESOLVE, json={"token": link["token"]})
    raw = response.get_data(as_text=True)
    assert raw.index('"front"') < raw.index('"back"')
    urls = raw.split('"face_urls"', 1)[1].split("}", 1)[0]
    assert urls.index('"front"') < urls.index('"back"')
    item = response.json["data"]["styles"][0]["items"][0]
    expected = ["front", "back", "top", "bagFront", "bagBack", "bagSide"]
    assert list(item["faces"]) == list(item["face_urls"]) == expected


def test_live_auth_and_filters(env):
    c = env.client
    for path in [BASE, env.path, env.path+"/shares"]:
        assert c.get(path).status_code == 401
        assert c.get(path, headers={"X-SJ-Client": "miniapp"}).status_code == 401
        for role in ("staff", "customer", "guest"):
            assert c.get(path, headers={"Authorization": "Bearer "+role}).status_code == 403
    assert c.post(env.path+"/shares", json={}).status_code == 401
    assert c.post(env.path+"/shares/xx/revoke", headers={"X-SJ-Token":"staff"}).status_code == 403
    result = c.get(BASE+"?customer_id=10&status=published", headers=ADMIN).json["data"]
    assert result["total"] == 1 and result["items"][0]["customerId"] == 10
    assert c.get(BASE+"?customer=客户甲", headers=ADMIN).json["data"]["total"] == 1
    assert c.get(BASE+"?status=disabled", headers=ADMIN).json["data"]["total"] == 0
    assert c.get(BASE+"?status=bad", headers=ADMIN).status_code == 400
    d = c.get(env.path+"?version_id="+env.first["versionId"], headers=ADMIN).json["data"]
    assert [v["versionNo"] for v in d["history"]] == [2, 1]
    assert d["manifest"]["note"] == "privateNote" and "source" not in d["manifest"]
    url = d["manifest"]["resources"]["face_front"]["url"]
    assert c.get(url).status_code == 401
    assert c.get(url, headers=ADMIN).data == env.png
    assert c.get(url, headers={"X-SJ-Token":"admin"}).status_code == 403
    env.sessions[auth.token_hash("official")]["role"] = "staff"
    assert c.get(env.path, headers=ADMIN).status_code == 403
    del env.sessions[auth.token_hash("official")]
    assert c.get(env.path, headers=ADMIN).status_code == 401


def test_keyword_matches_style_group_and_customer_id_with_legacy_filters(env):
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    data = dict(requestId="search", productCode="P", templateId="box", designRevision="rev",
                faces={"front": image}, style_group_name="云涧岩茶系列", title="限定款")
    order = env.store.publish_studio("a", "designer", data, dict(customerId=7, name="茶舍"))

    def matches(keyword, **filters):
        result = env.client.get(BASE, headers=ADMIN, query_string=dict(keyword=keyword, **filters))
        return {item["orderId"] for item in result.json["data"]["items"]}

    target = {order["orderId"]}
    assert matches("涧岩") == target
    assert order["orderId"] in matches(" 7 ")
    assert matches("  " + "7".zfill(18) + "  ") == target
    for invalid in ("7".zfill(19), "+7", "７", "7茶"):
        assert not matches(invalid)
    assert matches("涧岩", customer="茶舍", customer_id=7) == target
    assert not matches("涧岩", customer="茶")
    assert not matches("涧岩", customer_id=10)
    assert not matches("7", status="disabled")


def test_link_isolation_and_revocation(env):
    c, path = env.client, env.path+"/shares"
    assert c.post(path, headers=ADMIN, json={"versionId":env.old["versionId"]}).status_code == 404
    for ttl in (True, 0, 2592001):
        assert c.post(path, headers=ADMIN, json={"ttlSeconds":ttl}).status_code == 400
    result = c.post(path, headers=ADMIN, json={"versionId":env.first["versionId"]})
    assert "no-store" in result.headers["Cache-Control"]
    link = result.json["data"]
    token, sid = link["token"], link["shareId"]
    with env.store.connection() as db:
        row = db.execute("SELECT * FROM design_share").fetchone()
        assert row["token_digest"] == hashlib.sha256(token.encode()).digest()
        assert token not in str(dict(row))
    listing = c.get(path, headers=ADMIN).json["data"]["items"]
    assert listing[0]["status"] == "active" and "token" not in str(listing)
    body = dict(token=token, versionId=env.old["versionId"])
    response = c.post(RESOLVE, json=body, headers={"X-SJ-Client":"miniapp"})
    m = response.json["data"]["manifest"]
    assert set(m) == set("schema title displayTitle versionId versionNo publishedAt templateId designRevision render3d faces resources face_shas".split())
    assert m["title"] == "First" and "private" not in str(m) and token not in str(m)
    assert set(m["resources"]) == {"render3d", "face_front"}
    url = m["resources"]["face_front"]["url"]
    assert c.get(url).data == env.png
    for before, after in [("face_front","source"), ("face_front","render3d"), (sid,"other"),
                          (m["versionId"],env.old["versionId"])]:
        assert c.get(url.replace(before, after)).status_code == 403
    assert c.get("/api/studio/designs/file/"+m["versionId"]+"/source",
                 headers={"X-Studio-Device": "a"*32}).status_code == 401
    assert c.post(BASE+"/"+env.old["orderId"]+"/shares/"+sid+"/revoke", headers=ADMIN).status_code == 404
    revoke = path+"/"+sid+"/revoke"
    assert c.post(revoke, headers=ADMIN).json == c.post(revoke, headers=ADMIN).json
    assert c.get(path, headers=ADMIN).json["data"]["items"][0]["status"] == "revoked"
    for r in [c.post(RESOLVE, json=body), c.get(url)]:
        assert r.status_code == 410 and r.json["error"] == "SHARE_REVOKED"


def test_inactive_links(env):
    c = env.client
    for value in [None, "wrong", "x"*43]:
        assert c.post(RESOLVE, json=dict(token=value)).json["error"] == "SHARE_NOT_FOUND"
    path = env.path+"/shares"
    link = c.post(path, headers=ADMIN, json={}).json["data"]
    assert link["versionId"] == env.latest["versionId"]
    assert link["isPermanent"] is True and link["expiresAt"] is None
    body = {"token":link["token"]}
    resolved = c.post(RESOLVE, json=body).json["data"]
    assert resolved["isPermanent"] is True and resolved["expiresAt"] is None
    assert resolved["customerName"] == "privateCustomer"
    url = resolved["manifest"]["resources"]["render3d"]["url"]
    # Legacy timed share still enforces expiresAt
    timed = c.post(path, headers=ADMIN, json={"ttlSeconds": 60}).json["data"]
    assert timed["isPermanent"] is False and isinstance(timed["expiresAt"], int)
    timed_url = c.post(RESOLVE, json={"token": timed["token"]}).json["data"]["manifest"]["resources"]["render3d"]["url"]
    with env.store.connection(True) as db:
        db.execute("UPDATE design_order SET status='disabled'")
    assert c.post(path, headers=ADMIN, json={}).status_code == 409
    assert c.get(url).json["error"] == "SHARE_DISABLED"
    with env.store.connection(True) as db:
        db.execute("UPDATE design_share SET created_at=1,expires_at=2 WHERE id=?", (timed["shareId"],))
    assert c.post(RESOLVE, json={"token": timed["token"]}).json["error"] == c.get(timed_url).json["error"] == "SHARE_EXPIRED"
    # Active-only listing hides disabled/revoked/expired shares while full listing keeps audit history
    assert c.get(path + "?active_only=1", headers=ADMIN).json["data"]["items"] == []
    assert len(c.get(path, headers=ADMIN).json["data"]["items"]) == 2


def test_legacy_scene(env):
    c = env.client
    path = BASE+"/"+env.old["orderId"]
    assert c.get(path, headers=ADMIN).json["data"]["manifest"]["schemaVersion"] == 1
    link = c.post(path+"/shares", headers=ADMIN, json={}).json["data"]
    m = c.post(RESOLVE, json={"token":link["token"]}).json["data"]["manifest"]
    assert "private" not in str(m) and "export" not in m and "internalName" not in m
    for key, expected in [("model", b"glb"), ("profile", b"{}"), ("environment", b"lighting"),
                          ("frontFlat", env.png), ("backMask", env.png)]:
        assert c.get(m["resources"][key]["url"]).data == expected


def test_projection_rejects_source_aliases_and_drops_unlisted_fields(env):
    m = env.store.snapshot(env.first["versionId"])["manifest"]
    m["source"] = dict(sha256=hashlib.sha256(b"legacy").hexdigest(), bytes=6, mime="application/octet-stream")
    m["resources"]["source"] = m["source"]
    m["resources"]["render3d"]["note"] = "privateNote"
    safe = preview(m)
    assert "privateNote" not in str(safe) and "source" not in safe["resources"]
    m["resources"]["render3d"] = dict(m["source"], mime="image/png")
    with pytest.raises(Rejected):
        preview(m)
    m["faces"]["front"] = "source"
    with pytest.raises(Rejected):
        preview(m)


@pytest.mark.parametrize("terms", [None, "v1"])
def test_flat_share_and_version_confirmation(env, terms):
    store, c = env.store, env.client
    image = store.stage("actor", env.png, "image/png")["uploadId"]
    source = store.stage("actor", b"source", "application/octet-stream")["uploadId"]
    data = dict(requestId="flat", planned_quantity=200, planned_unit="套", product_kind="box", productCode="A", templateId="spu:9", designRevision="v1",
                faces={"front":image}, source=source)
    product = dict(title="礼盒", dimensions=[280,205,46], image="https://img.513sjbz.com/box.jpg", secret="private")
    receipt = store.publish_studio("actor", "designer", data, dict(customerId=1, name="A"), product_preview=product)
    path = BASE+"/"+receipt["orderId"]+"/shares"
    link = c.post(path, headers=ADMIN, json={}).json["data"]
    body = dict(token=link["token"], versionId=link["versionId"])
    manifest = c.post(RESOLVE, json=body).json["data"]["manifest"]
    assert "render3d" not in manifest and set(manifest["resources"]) == {"face_front"}
    assert "private" not in str(manifest) and manifest["productPreview"]["dimensions"] == [280,205,46]
    assert c.get(manifest["resources"]["face_front"]["url"]).data == env.png
    confirm = RESOLVE.replace("resolve", "confirm")
    assert c.post(confirm, json=dict(body, versionId="wrong")).status_code == 409
    item = c.post(RESOLVE, json=body).json["data"]["styles"][0]["items"][0]
    for snapshot in (manifest, item):
        assert snapshot["displayTitle"] == "礼盒 · 200 套" and snapshot["title"] == "A"
        assert snapshot["planned_quantity"] == 200 and snapshot["planned_unit"] == "套"
        assert snapshot["dimensions"] == [280,205,46] and snapshot["product_kind"] == "box"
    assert c.post(confirm, json=dict(body, termsVersion="invalid")).status_code == 400
    if terms:
        body["termsVersion"] = terms
    result = c.post(confirm, json=body).json["data"]
    assert result["termsVersion"] == terms
    assert c.post(confirm, json=dict(body, termsVersion=None if terms else "v1")).json["data"] == result
    assert c.post(RESOLVE, json=body).json["data"]["manifest"]["termsVersion"] == terms
    with store.connection() as db:
        row = db.execute("SELECT terms_version, terms_accepted FROM design_share_confirmation").fetchone()
        assert tuple(row) == (terms, int(bool(terms)))
        if not terms:
            db.execute("ALTER TABLE design_share_confirmation DROP COLUMN terms_accepted")
            db.execute("ALTER TABLE design_share_confirmation DROP COLUMN terms_version")
    if not terms:
        for _ in range(2):
            with StudioArchive(store.root).connection() as db:
                row = db.execute("SELECT confirmed_at, terms_version, terms_accepted FROM design_share_confirmation").fetchone()
                assert tuple(row) == (result["confirmedAt"], None, 0)
    assert c.post(confirm, json=body).json["data"] == result
    assert c.get(path, headers=ADMIN).json["data"]["items"][0]["confirmedAt"] == result["confirmedAt"]
    assert c.post(RESOLVE, json=body).json["data"]["manifest"]["confirmedAt"] == result["confirmedAt"]
    c.post(path+"/"+link["shareId"]+"/revoke", headers=ADMIN)
    assert c.post(confirm, json=body).status_code == 410


def test_oss_projection_for_share_and_admin(env):
    from design_orders import storage
    digest = hashlib.sha256(env.png).hexdigest()
    key = "design_archive/"+"a"*32+"/"+digest+".png"
    url = storage.DOMAIN+"/"+key
    with env.store.connection(True) as c:
        c.execute("INSERT INTO object_storage(sha256,object_key,url,size,mime) VALUES(?,?,?,?,?)",
                  (digest, key, url, len(env.png), storage.PNG))
    link = env.client.post(env.path+"/shares", headers=ADMIN, json={}).json["data"]
    for data in (env.client.get(env.path, headers=ADMIN).json["data"],
                 env.client.post(RESOLVE, json=dict(token=link["token"])).json["data"]):
        assert data["manifest"]["resources"]["face_front"]["url"] == url
        assert data["styles"][0]["items"][0]["face_urls"]["front"] == url


def test_publish_batch_migration_search_and_pinned_share(env):
    store = env.store
    with store.connection(True) as c:
        c.execute("DROP INDEX design_publish_group")
        c.execute("ALTER TABLE design_order DROP COLUMN publish_group_id")
    for _ in range(2):
        store = StudioArchive(store.root)
    with store.connection() as c:
        assert c.execute("SELECT count(*) FROM design_order WHERE publish_group_id IS NULL").fetchone()[0] == 2
        assert c.execute("PRAGMA index_info(design_publish_group)").fetchall()
    image = store.stage("a", env.png, "image/png")["uploadId"]

    def publish(n, customer, **kwargs):
        body = dict(requestId=f"batch{n}", title=f"款式{n}", productCode=f"货号{n}", templateId="box",
                    designRevision="rev", faces=dict(front=image, inner1=image, inner2=image, inner3=image),
                    style_group_name=f"系列{n}", **kwargs)
        return store.publish_studio("a", "designer", body, dict(customerId=customer, name=f"茶庄{customer}"))

    a = publish(1, 7, publish_group_id="  first ")
    b = publish(2, 7, publishGroupId="first")
    publish(3, 8, publishGroupId="first")
    publish(4, 7, publishGroupId="  ")

    def page(keyword, **params):
        return env.client.get(BASE, headers=ADMIN, query_string=dict(keyword=keyword, page_size=1, **params)).json["data"]

    assert page("")["total"] == 5
    assert page("茶庄7")["total"] == 2
    for keyword in ("款式1", "系列2", "货号1", a["orderNo"], b["orderNo"]):
        result = page(keyword)
        assert result["total"] == 1
        card, = result["items"]
        assert card["publishGroupId"] == "first"
        assert card["versionIds"] == [b["versionId"], a["versionId"]]
        assert [m["orderId"] for m in card["members"]] == [b["orderId"], a["orderId"]]
    url = BASE + "/" + b["orderId"]
    detail = env.client.get(url, headers=ADMIN).json["data"]
    hashes = detail["manifest"]["face_shas"]
    assert hashes == detail["styles"][0]["items"][0]["face_shas"]
    assert len(hashes) == 4 and set(hashes.values()) == {hashlib.sha256(env.png).hexdigest()}
    assert env.client.post(url+"/shares", headers=ADMIN, json=dict(wholeBatch=True)).status_code == 409
    share = env.client.post(url+"/shares", headers=ADMIN, json=dict(wholeBatch=True,
        versionId=card["versionIds"][0], versionIds=card["versionIds"][1:])).json["data"]
    styles = env.client.post(RESOLVE, json=dict(token=share["token"])).json["data"]["styles"]
    assert [s["items"][0]["versionId"] for s in styles] == card["versionIds"]
    assert styles[0]["items"][0]["face_shas"] == hashes


def test_large_batch_share_requires_exact_membership(env):
    image = env.store.stage("a", env.png, "image/png")["uploadId"]
    for n in range(21):
        env.store.publish_studio("a", "designer", dict(
            requestId=f"bulk-{n}", productCode=f"sku-{n}", templateId="box", designRevision="rev",
            faces=dict(front=image), publishGroupId="bulk"), dict(customerId=22, name="茶庄"))
    card, = env.client.get(BASE+"?customer_id=22", headers=ADMIN).json["data"]["items"]
    url = BASE+"/"+card["orderId"]+"/shares"
    body = dict(versionId=card["versionId"], versionIds=card["versionIds"][1:])
    assert env.client.post(url, headers=ADMIN, json=body).status_code == 400
    link = env.client.post(url, headers=ADMIN, json=dict(body, wholeBatch=True)).json["data"]
    result = env.client.post(RESOLVE, json=dict(token=link["token"])).json["data"]
    assert [s["items"][0]["versionId"] for s in result["styles"]] == card["versionIds"]


def test_share_ignores_unrelated_employee_cookie(env, monkeypatch):
    link = env.client.post(env.path + "/shares", headers=ADMIN, json={}).json["data"]
    monkeypatch.setattr(api, "_current_web_user", lambda: {"id": 9, "role": "tea_staff"})
    response = env.client.post(RESOLVE, json={"token": link["token"]})
    assert response.status_code == 200
    assert env.client.get(response.json["data"]["manifest"]["resources"]["face_front"]["url"]).status_code == 200
    assert env.client.get(BASE).status_code == 401


def test_cover_uses_only_public_faces_and_pinned_grants(env):
    from design_orders import storage
    client = env.client
    path = env.path + "/shares"
    first = client.post(path, headers=ADMIN, json={}).json["data"]
    assert not first["coverUrl"]  # Signed local files must never be shared as a permanent cover.
    spec = env.store.snapshot(first["versionId"])["manifest"]["resources"]["face_front"]
    url = storage.DOMAIN + "/design_archive/" + "a"*32 + "/" + spec["sha256"] + ".png"
    with env.store.connection(True) as c:
        storage.register(c, spec, url)
    link = client.post(path, headers=ADMIN, json={}).json["data"]
    cover = link["coverUrl"]
    assert cover.startswith(url + "?x-oss-process=image/resize,m_pad,w_500,h_400,")
    assert cover.endswith("/format,jpg")
    assert client.get(path, headers=ADMIN).json["data"]["items"][0]["coverUrl"] == cover
    assert client.post(RESOLVE, json={"token": link["token"]}).json["data"]["coverUrl"] == cover
    rows = client.get(BASE, headers=ADMIN).json["data"]["items"]
    assert next(row for row in rows if row["versionId"] == link["versionId"])["coverUrl"] == cover


def test_anonymous_share_shell(env, monkeypatch, tmp_path):
    monkeypatch.setattr(api, "ADMIN_DIST_DIR", tmp_path)
    (tmp_path / "design-share.html").write_text("public preview")
    response = env.client.get("/design-share")
    assert response.data == b"public preview"
    assert response.headers["Referrer-Policy"] == "no-referrer"
    assert response.cache_control.no_store


def test_cover_skips_plates_and_falls_through_to_next_member(env):
    from design_orders import storage
    from design_orders.sharing import cover_url
    spec = env.store.snapshot(env.first["versionId"])["manifest"]["resources"]["face_front"]
    url = storage.DOMAIN + "/design_archive/" + "b"*32 + "/" + spec["sha256"] + ".png"
    plate = dict(schema="studio-v1", faces={"front-art": "face_front-art"}, resources={"face_front-art": spec})
    valid = dict(schema="studio-v1", faces={"front": "face_front"}, resources={"face_front": spec})
    with env.store.connection(True) as c:
        storage.register(c, spec, url)
        assert cover_url(c, [plate]) == ""
        assert cover_url(c, [dict(valid, source=spec)]) == ""
        assert cover_url(c, [plate, valid]).startswith(url + "?")
