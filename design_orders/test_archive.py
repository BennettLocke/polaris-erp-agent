import sqlite3
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO

import pytest
from PIL import Image

from .accounts import provision
from .archive import Archive, Rejected, encode, sha
from .site import create


def draft(key="one", **kwargs):
    return dict(action="new", requestId=key, customer="客户甲",internalName="山",title="岚",
                rev="1797759829415",skuKey="10",color=dict(skuKey="10",hex="#C11515",label="红",indices=[0,2],
                overrides={"2":"#AA0011"}),binding=dict(spuId=3,assetId=15,mode="shared",boards=[[40,30]]*2,
                revision=1,sha256=sha(b"glb"),renderRevision=0,catalogVersion="test"),
                boards={s:dict(sizeMm=[40,30],blank=False,art=s+"Art",mask=s+"Mask",flat=s+"Flat",multiply=None)
                        for s in ("front","back")},
                finish=dict(uvHeightMm=0,uvGlossPct=0,manualGrainPct=0,autoOpacityPct=[],manualStrengthBaked=True,
                            multiplyOpacityBaked=True,grainContrast=0),**kwargs)


def setup(root):
    archive=Archive(root)
    meta=draft()
    item=dict(meta["binding"],enabled=True,title="喜悦",codes=["SJ1045"],skus=[dict(id=10,color="红")],
              config=dict(version=2,asset_id=15,sku_colors={"10":"#C11515"},material_indices=[0,2],
                          material_colors={"10":{"2":"#aa0011"}}),materials=[dict(index=0),dict(index=2)])
    catalog=dict(items=[item],layout={},faceToBoard=dict(front="front",back="back"),renderRevision=0,profile={},
                 files=dict(model=archive.put(b"glb","model/gltf-binary")),durationSec=2.5,catalogVersion="test",environmentMeta={})
    (root/"catalog.json").write_text(encode(catalog),encoding="utf8")
    f=BytesIO()
    Image.new("RGBA",(40,30),"red").save(f,"PNG")
    buf=f.getvalue()
    meta["resources"]={side+kind:dict(width=40,height=30,bytes=len(buf),mime="image/png",sha256=sha(buf))
                       for side in ("front","back") for kind in ("Art","Mask","Flat")}
    return archive,meta,buf


def test_atomic_restore_clone_and_collision(tmp_path):
    a,b,png=setup(tmp_path)
    start=a.start("a",b)
    batch=start["batchId"]
    assert a.start("a",b)==start
    with pytest.raises(Rejected):a.publish("a","甲",start)
    with pytest.raises(Rejected):a.upload("x",batch,"frontArt",png)
    with pytest.raises(Rejected):a.upload("a",batch,"frontArt",b"invalid")
    with pytest.raises(Rejected):a.start("a",dict(b,title="other"))
    a.upload("a",batch,"frontArt",png)
    first=a.publish("a","甲",start)
    assert a.publish("a","甲",start)==a.start("a",b)["receipt"]==first
    update=dict(b,action="update",orderId=first["orderId"],baseVersionId=first["versionId"],title="第二版")
    with pytest.raises(Rejected):a.start("a",dict(update,requestId="bad",customer="客户乙"))
    jobs=[a.start("a",dict(update,requestId=str(i))) for i in range(2)]
    def save(x):
        try:return a.publish("a","甲",x)
        except Rejected as err:return err.code
    with ThreadPoolExecutor(2) as pool:
        results=list(pool.map(save,jobs))
    assert "VERSION_CONFLICT" in results
    current=a.detail({"orderId":first["orderId"]})
    assert current["manifest"]["versionNo"]==2
    body=dict(first,requestId="restore",baseVersionId=current["order"]["versionId"])
    v3=a.publish("a","甲",body,True)
    assert v3==a.publish("a","甲",body,True) and v3["versionNo"]==3
    assert a.detail(v3)["manifest"]["title"]=="岚"
    assert a.detail(current["order"])["manifest"]["title"]=="第二版"
    clone=a.publish("a","甲",a.start("a",dict(b,requestId="copy",action="clone",customer="客户乙")))
    assert clone["versionNo"]==1 and clone["orderId"]!=first["orderId"]
    assert a.listing(dict(keyword="乙",designer="甲"))["total"]==1
    with a.connection(True) as c:
        with pytest.raises(sqlite3.IntegrityError):c.execute("UPDATE design_version SET title='invalid'")
        with pytest.raises(sqlite3.IntegrityError):
            c.execute("""INSERT INTO design_share
                       (id,order_id,issued_version,token_digest,scope,created_by,request_id,
                        created_at,expires_at,revoked_at,revoked_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                      ("s",clone["orderId"],first["versionId"],b"0"*32,"link","a","1",1,2,None,None))


def test_archive_revalidates_and_freezes(tmp_path):
    a,b,png=setup(tmp_path)
    for invalid in ({"binding":dict(b["binding"],revision=3)},{"color":dict(b["color"],indices=[1])},
                    {"resources":dict(b["resources"],extra={})},{"finish":dict(b["finish"],uvHeightMm=1)}):
        with pytest.raises(Rejected):a.start("a",dict(b,**invalid))
    start=a.start("a",b)
    a.upload("a",start["batchId"],"frontMask",png)
    first=a.publish("a","甲",start)
    x=a.start("a",dict(b,requestId="stale"))
    (tmp_path/"catalog.json").write_text(encode(dict(a.catalog(),renderRevision=2)),encoding="utf8")
    with pytest.raises(Rejected):a.publish("a","甲",x)
    assert a.detail(first)["manifest"]["render"]["renderRevision"]==0
    assert a.listing({})["total"]==1


def test_status_applies_before_paging_and_is_not_share_status(tmp_path):
    archive, body, png = setup(tmp_path)
    batch = archive.start("staff", body)
    archive.upload("staff", batch["batchId"], "frontArt", png)
    first = archive.publish("staff", "甲", batch)
    second = archive.publish("staff", "乙", archive.start("staff", dict(body, requestId="two")))
    assert archive.listing({"status": "disabled"})["total"] == 0
    with archive.connection(True) as db:
        db.execute("UPDATE design_order SET status='disabled' WHERE id=?", (second["orderId"],))
    for status in ("all", None, ""):
        assert archive.listing(dict(status=status))["total"] == 2
    published = archive.listing(dict(status="published", pageSize=1))
    assert published["total"] == 1 and published["items"][0]["orderId"] == first["orderId"]
    assert published["items"][0]["status"] == "published"
    assert published["items"][0]["shareStatus"] == "disabled"
    assert archive.listing(dict(status="published", pageSize=1, page=2))["items"] == []
    assert archive.listing(dict(status="disabled", designer="甲"))["total"] == 0
    assert archive.listing(dict(status="disabled", keyword=second["orderNo"]))["total"] == 1
    assert archive.detail(second)["order"]["status"] == "disabled"
    with pytest.raises(Rejected):
        archive.listing(dict(status="deleted"))


def test_status_upgrade_preserves_existing_order_and_history(tmp_path):
    archive, body, png = setup(tmp_path)
    batch = archive.start("staff", body)
    archive.upload("staff", batch["batchId"], "frontArt", png)
    first = archive.publish("staff", "甲", batch)
    before = archive.detail(first)
    with archive.connection(True) as db:
        db.execute("ALTER TABLE design_order DROP COLUMN status")
        db.execute("PRAGMA user_version=2")
    for _ in range(2):
        reopened = Archive(tmp_path)
        assert reopened.detail(first) == before
        assert reopened.listing({"status": "published"})["total"] == 1


def test_three_box_bag_snapshots_and_legacy(tmp_path):
    a,b,png=setup(tmp_path)
    old=a.start("a",b)
    a.upload("a",old["batchId"],"frontMask",png)
    original=a.publish("a","甲",old)
    catalog=a.catalog()
    item=catalog["items"][0]
    second=dict(item,assetId=18,codes=["SJ1337"],config=dict(item["config"],asset_id=18),boards=[[40,30]]*5)
    catalog["items"].append(second)
    bag=dict(version=1,dimensions=dict(width=40,height=30,depth=10),finish=dict(mode="cover"),
             generator="sj-paper-bag@1",source=dict(material=2),board=[40,30],margins=[3]*4)
    catalog["templates"]={"18":dict(layout=dict(sheets=[dict(id=k,size=[40,30]) for k in ["front","back","inner1"]]),
        faceToBoard=dict(front="front",back="back",inner1="inner1",inner2="inner1",inner3="inner1"),
        durationSec=3,files=catalog["files"],bag=bag)}
    (tmp_path/"catalog.json").write_text(encode(catalog),encoding="utf8")
    b.update(requestId="three",binding=dict(b["binding"],assetId=18,boards=second["boards"]),
             bagMode="individual",bagHex="#AA0011")
    for side in ["inner1","bagFront"]:
        b["boards"][side]=dict(sizeMm=[40,30],blank=False,multiply=None,
            art=side+"Art",mask=side+"Mask",flat=side+"Flat")
        for kind in ("Art","Mask","Flat"):
            b["resources"][side+kind]=b["resources"]["front"+kind]
    b["boards"]["bagBack"]=dict(sizeMm=[40,30],blank=True)
    with pytest.raises(Rejected):a.start("a",dict(b,bagHex="#000000"))
    with pytest.raises(Rejected):a.start("a",dict(b,bagMode="shared"))
    with pytest.raises(Rejected):a.start("a",dict(b,bagMode="none"))
    first=a.publish("a","甲",a.start("a",b))
    snap=a.detail(first)["manifest"]
    assert snap["carryBag"]["boards"]["bagBack"]["blank"]
    assert snap["carryBag"]["body"]=="#AA0011" and "bagFront" not in snap["boards"]
    assert a.detail(first)["order"]["productCode"]=="SJ1337"
    assert not a.detail(original)["manifest"].get("carryBag")
    b.update(action="update",orderId=first["orderId"],baseVersionId=first["versionId"],
             requestId="plain",bagMode="shared")
    del b["boards"]["bagBack"]
    b["boards"]["bagFront"]=dict(sizeMm=[40,30],blank=True)
    b["resources"]={k:v for k,v in b["resources"].items() if not k.startswith("bag")}
    plain=a.publish("a","甲",a.start("a",b))
    assert a.detail(plain)["manifest"]["carryBag"]["printed"] is False
    assert a.detail(plain)["manifest"]["carryBag"]["faceToBoard"] == dict(bagFront="bagFront",bagBack="bagFront")
    b.update(requestId="no-bag",baseVersionId=plain["versionId"],bagMode="none")
    del b["boards"]["bagFront"]
    no_bag=a.publish("a","甲",a.start("a",b))
    assert a.detail(no_bag)["manifest"]["carryBag"] == dict(enabled=False,version=1)
    assert a.detail(first)["manifest"]==snap


def test_employee_only(tmp_path, monkeypatch):
    a,b,png=setup(tmp_path)
    provision(tmp_path,"proof-admin:测试设计师:"+sha(b"test")+":"+sha(b"employee"))
    app=create(tmp_path,tmp_path,"http://localhost")
    client=app.test_client()
    assert client.post("/api/design/list",json={}).status_code==401
    assert client.post("/api/web-auth/login",json=dict(username="proof-admin",password="test"),
                       headers={"Origin":"https://evil.invalid"}).status_code==403
    assert client.post("/api/web-auth/login",json=dict(username="proof-admin",password="test")).status_code==401
    with client.session_transaction() as old:
        old.update(uid="proof-admin", generation=sha(b"test")[:12])
    assert client.post("/api/design/list",json={}).status_code==401
    def verify(ticket):
        assert ticket=="fixture"
        return "web:42","网站管理员"
    monkeypatch.setattr("design_orders.site.verify_admin", verify)
    assert client.post("/api/web-auth/login",json=dict(ticket="fixture")).status_code==200
    url = "/api/product/models/proof-library"
    headers = {"If-None-Match": client.get(url).headers["ETag"]}
    assert client.get(url,headers=headers).status_code == 304
    assert app.test_client().get(url,headers=headers).status_code == 401
    model_url = "/api/product/models/proof-library/" + sha(b"glb")
    assert client.get(model_url).data == b"glb"
    assert client.get("/api/product/models/proof-library/" + sha(b"missing")).status_code == 404
    base="/api/design/publish/"
    x=client.post(base+"start",json=b).json["data"]
    assert client.post(base+"upload/"+x["batchId"]+"/frontMask",data=png,content_type="image/png").status_code==200
    receipt=client.post(base+"commit",json=x).json["data"]
    assert client.post("/api/design/list",json={}).json["data"]["items"][0]["designer"]=="网站管理员"
    url=client.post("/api/design/detail",json=receipt).json["data"]["manifest"]["resources"]["frontArt"]["url"]
    assert client.get(url).data==png
    assert client.get(url+"0").status_code==410
    other=app.test_client()
    assert other.get(url).status_code==401
    headers={"X-SJ-Client":"miniapp","X-SJ-Token":"employee"}
    assert other.get(model_url,headers=headers).status_code == 401
    assert other.get(url,headers=headers).data==png
    assert other.post("/api/mini/design/list",json={},headers=headers).json["data"]["total"]==1
    for status, total in [("disabled", 0), ("published", 1), ("all", 1)]:
        data = other.post("/api/mini/design/list", json={"status": status}, headers=headers).json["data"]
        assert data["total"] == total == len(data["items"])
        if total:
            assert data["items"][0]["status"] == "published"
    assert other.post("/api/mini/design/restore",json={},headers=headers).status_code==404
    assert other.post(base+"commit",json=x,headers=headers).status_code==401
    assert other.post("/api/mini/design/share",json={},headers=headers).status_code==404
    assert other.get("/api/product/models/proof-library").status_code==401


def test_customer_upgrade_preserves_legacy_immutable_versions(tmp_path):
    archive, body, png = setup(tmp_path)
    batch = archive.start("staff", body)
    archive.upload("staff", batch["batchId"], "frontArt", png)
    first = archive.publish("staff", "甲", batch)
    before = archive.detail(first)
    with archive.connection(True) as db:
        db.executescript("""
            DROP INDEX design_customer;
            DROP INDEX design_publish_group;
            ALTER TABLE design_order DROP COLUMN publish_group_id;
            DROP INDEX design_product;
            ALTER TABLE design_order DROP COLUMN customer_id;
            PRAGMA user_version=3;
        """)
    for _ in range(2):
        reopened = Archive(tmp_path)
        assert reopened.detail(first) == before
        with reopened.connection(True) as db:
            assert db.execute("SELECT customer_id FROM design_order").fetchone()[0] is None
            assert db.execute("PRAGMA user_version").fetchone()[0] == 5
            for index in ("design_customer", "design_product"):
                assert db.execute(f"PRAGMA index_info({index})").fetchall()
            for sql in ("UPDATE design_version SET title='changed'", "DELETE FROM design_version"):
                with pytest.raises(sqlite3.IntegrityError, match="immutable"):
                    db.execute(sql)
