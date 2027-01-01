"""Studio contract through the actual SQL projection and workbench saves."""
from datetime import datetime
from unittest.mock import patch

import pytest

from src.services.business import model_proof, studio_design
from tests.test_model_workbench import ModelStore


@pytest.fixture
def store(monkeypatch):
    state = model_proof.state(dict(id=3, sha256="a"*64, spu_id=9))
    db = ModelStore(state, None, [], [6])
    db.conn.create_function("CONCAT", 2, lambda a, b: a+str(b))
    db.conn.executescript("""
        ALTER TABLE product_model_asset ADD COLUMN origin_spu_id DEFAULT 9;
        ALTER TABLE product_model_asset ADD COLUMN created_at DEFAULT '2026-01-01 00:00:00';
        ALTER TABLE product_spu ADD COLUMN size_label TEXT;
        ALTER TABLE product_spu ADD COLUMN product_type DEFAULT 'gift_box';
        ALTER TABLE product_spu ADD COLUMN length_mm DEFAULT 280;
        ALTER TABLE product_spu ADD COLUMN width_mm DEFAULT 205;
        ALTER TABLE product_spu ADD COLUMN height_mm DEFAULT 46;
        ALTER TABLE product_spu ADD COLUMN updated_at DEFAULT '2026-01-01 00:00:00';
        ALTER TABLE product_sku ADD COLUMN retail_price;
        ALTER TABLE product_sku ADD COLUMN inventory_policy DEFAULT 'strict';
        ALTER TABLE product_sku ADD COLUMN is_stock_item DEFAULT 1;
        ALTER TABLE product_sku ADD COLUMN sku_no DEFAULT 'SJ';
        ALTER TABLE product_sku ADD COLUMN status DEFAULT 'active';
        ALTER TABLE product_sku ADD COLUMN is_listed DEFAULT 1;
        ALTER TABLE product_sku ADD COLUMN is_sellable DEFAULT 1;
    """)

    def query(sql, args):
        db.execute(sql.replace("JSON_ARRAYAGG", "json_group_array"), args)
        return db.fetchall()

    db.query = query
    monkeypatch.setattr(model_proof.model_render, "read", lambda db: dict(current={}, revision=1))
    yield db
    db.conn.close()


def read(store):
    item, = model_proof.catalog(store, workspace=True)["items"]
    return item


def save(store, **changes):
    item = read(store)
    identity = {k: item[k] for k in ("assetId", "sha256", "spuId", "revision")}
    model_proof.workbench(store, 3, dict(identity, **changes))
    return read(store)


def mapped(ids, inset=4, basis="full"):
    boards = [[280, 205] for _ in ids]
    faces, sheets, refs = [], [], []
    for name in ids:
        cut = dict(kind="rect", box=[inset, 0, 280-inset, 205], radius=4, points=[], holes=[[20,20,10,10]])
        faces.append(dict(id=name, target=dict(label=name, binding=dict(auto=name), pose="closed"),
                          outline=studio_design.rectangle(inset, 0, 280, 205), cut=cut,
                          holes=[studio_design.rectangle(20, 20, 30, 30)]))
        sheets.append(dict(id=name, size=[280, 205]))
        refs.append(dict(face=name, sheet=name, matrix=[1, 0, 0, 1, 0, 0]))
    return dict(mode="mapped", boards=boards, margins=[0]*4,
                layout=dict(version=3, boardBasis=basis, surfaces=faces, sheets=sheets, placements=refs))


def test_saved_geometry_removals_and_same_second_changes(store):
    with patch.object(model_proof, "datetime") as clock:
        clock.now.return_value = datetime(2026, 2, 1)
        first = save(store, enabled=True, **mapped(["front", "back"]))
        assert first["layout"]["surfaces"][0]["holes"][0][0] == [20, 20]
        assert first["layout"]["boardBasis"] == "full"
        second = save(store, **mapped(["front", "back"], 5))
        third = save(store, **mapped(["front"], 5, "trimmed"))
        assert third["layout"]["boardBasis"] == "trimmed"
        assert third["layout"]["clearedSurfaceIds"] == ["back"]
        assert third["layout"]["placements"][0]["sheet"] == "front"
        assert third == read(store)
        bag = studio_design.default_bag([280, 205, 46])
        bag["strap"].update(width=22, length=450)
        fourth = save(store, bag=bag)
        assert fourth["bag"]["strap"]["length"] == 450
        assert fourth["layout"]["clearedSurfaceIds"] == ["back"]
        bag["strap"]["length"] = 470
        fifth = save(store, bag=bag)
        series = [first, second, third, fourth, fifth]
        assert len({i["designRevision"] for i in series}) == 5
        dates = [datetime.fromisoformat(i["designUpdatedAt"]) for i in series]
        assert dates == sorted(set(dates))
        published, = model_proof.catalog(store)["items"]
        assert "_studio" not in published and "designRevision" not in published
        assert published["bag"] == bag
        assert save(store, **mapped(["front", "back"]))["layout"]["clearedSurfaceIds"] == []


def test_defaults_and_legacy(store):
    item = read(store)
    assert item["layout"]["surfaces"][0]["outline"] == [[2,2],[278,2],[278,203],[2,203]]
    assert item["layout"]["boardBasis"] == "full"
    assert item["bag"] == dict(version=1, unit="mm", strapRuleVersion=1,
        dimensions=dict(width=295, height=235, depth=56), extra=dict(width=15, height=30, depth=10),
        margins=[50]*4, outline=[[50,50],[245,50],[245,185],[50,185]],
        finish=dict(mode="cover", roughness=.79, metalness=0),
        strap=dict(type="inside", width=20, length=416, spacing=145.73, color="#442808", metal="#000000"))
    model_proof.settings(store, 3, dict(model_proof.state(dict(id=3, sha256="a"*64, spu_id=9)),
                              enabled=True, boards=[[274,199]]*2))
    legacy = read(store)["layout"]
    assert legacy["boardBasis"] == "trimmed"
    assert legacy["surfaces"][0]["outline"][0] == [0,0]


def test_unknown_geometry_and_dimension_updates(store):
    before = read(store)
    store.conn.execute("UPDATE product_spu SET length_mm=320,updated_at='2026-01-02 00:00:00'")
    changed = read(store)
    assert changed["designRevision"] != before["designRevision"]
    assert changed["designUpdatedAt"] > before["designUpdatedAt"]
    store.conn.execute("UPDATE product_spu SET length_mm=NULL")
    missing = read(store)
    assert "layout" not in missing and "bag" not in missing
    assert missing["defaultInsetMm"] == 2


def test_replacement_history_includes_tombstones_only_for_same_spu(store):
    before = read(store)
    store.conn.executescript("""
        UPDATE product_model_asset SET deleted_at='2026-01-02';
        INSERT INTO product_model_asset(id,sha256,materials_json,origin_spu_id) VALUES
          (4,'other','[]',10),(5,'new','[]',9);
        UPDATE product_model_binding SET model_asset_id=5;
    """)
    after = read(store)
    assert before["templateId"] == after["templateId"] == "spu:9"
    assert after["previousAssetIds"] == [3]
    assert after["legacyKeys"] == ["5","3"]
    assert after["designRevision"] != before["designRevision"]


@pytest.mark.parametrize("size,length", [((145,120,50),253), ((195,150,60),296),
                                         ((315,250,90),441), ((475,370,110),567)])
def test_admin_default_strap_vectors(size, length):
    assert studio_design.default_length(*size) == length


def test_flat_boards_survive_model_attachment_and_clear(store):
    from src.services.business import flat_design
    store.conn.execute("DELETE FROM product_model_binding")
    faces = [dict(id="front", name="正面", width=281.25, height=205, bleed=3),
             dict(id="inner1", name="小盒", width=90, height=60)]
    flat_design.save(store, 9, dict(revision=0, faces=faces), 7)
    flat = read(store)
    assert flat["model_url"] == flat["url"] == "" and flat["assetId"] is None
    assert flat["legacyKeys"] == [] and flat["templateId"] == "spu:9"
    assert flat["boards"] == [[281.25, 205], [90, 60]]
    assert flat["margins"] == [2]*4 and flat["defaultInsetMm"] == 2
    assert "bleed" not in str(flat).lower()
    assert flat["layout"]["surfaces"][1]["cut"]["box"] == [1.5, 1.5, 87, 57]
    assert not model_proof.catalog(store)["items"]
    store.conn.execute("INSERT INTO product_model_binding VALUES(3,9,NULL,NULL)")
    store.conn.execute("UPDATE product_model_asset SET url='new.glb'")
    bound = read(store)
    assert bound["layout"] == flat["layout"] and bound["model_url"] == "new.glb"
    assert bound["templateId"] == flat["templateId"] and bound["designRevision"] != flat["designRevision"]
    with pytest.raises(ValueError, match="已更新"):
        flat_design.save(store, 9, dict(revision=0, faces=[]), 7)
    flat_design.save(store, 9, dict(revision=1, faces=[]), 7)
    assert "designFaces" not in read(store)
    store.conn.execute("DELETE FROM product_model_binding")
    assert read(store)["designFaces"][0]["width"] == 280


@pytest.mark.parametrize("label", ["3小盒", "三小盒", "6小盒", "六小盒", "10小盒", "十小盒", "半斤", "二三两"])
def test_small_box_by_title(store, label):
    store.conn.execute("UPDATE product_spu SET title=?", ("【大吉】" + label,))
    assert "designFaces" not in read(store)
    store.conn.execute("DELETE FROM product_model_binding")
    item = read(store)
    ids = [face["id"] for face in item["designFaces"]]
    if "小盒" not in label:
        assert ids == ["front", "back", "bagFront", "bagBack"]
        return
    assert ids == ["front", "back", "inner1", "bagFront", "bagBack"]
    assert item["designFaces"][2] == dict(id="inner1", name="小盒正面", width=64, height=150)
    assert item["layout"]["surfaces"][2]["cut"]["box"] == [1.5, 1.5, 61, 147]
    assert item["margins"] == [2]*4
    assert "bleed" not in str(item).lower()


def test_small_box_by_spec_and_override(store):
    from src.services.business import flat_design
    store.conn.execute("DELETE FROM product_model_binding")
    store.conn.execute("UPDATE product_sku SET color='红色三小盒'")
    assert read(store)["designFaces"][2]["id"] == "inner1"
    store.conn.execute("UPDATE product_sku SET color='红色'")
    store.conn.execute("UPDATE product_spu SET size_label='六小盒'")
    assert read(store)["designFaces"][2]["id"] == "inner1"
    custom = [dict(id="front", name="正面", width=80, height=40),
              dict(id="bagSide", name="提袋侧面", width=56, height=235)]
    flat_design.save(store, 9, dict(revision=0, faces=custom), 7)
    assert read(store)["designFaces"] == custom


def test_automatic_flat_without_depth(store):
    store.conn.execute("DELETE FROM product_model_binding")
    store.conn.execute("UPDATE product_spu SET length_mm=360,width_mm=230,height_mm=NULL")
    item = read(store)
    assert [f["id"] for f in item["designFaces"]] == ["front", "back", "bagFront", "bagBack"]
    assert item["boards"] == [[360, 230]]*2 + [[375, 260]]*2
    assert item["layout"]["surfaces"][0]["cut"]["box"] == [2, 2, 356, 226]
    assert "bleed" not in str(item).lower()
    store.conn.execute("UPDATE product_spu SET width_mm=NULL")
    assert not model_proof.catalog(store, workspace=True)["items"]


def test_product_info_tracks_dimensions_until_custom_save():
    from unittest.mock import Mock
    from src.engine.native_db import NativeDBClient

    db = Mock(spec=NativeDBClient)
    db.resolve_sku_id.return_value = 20
    db.product_model_for_spu.return_value = None
    db._row_to_product.side_effect = dict

    def detail(length, saved=None):
        db.query.side_effect = [
            [dict(spu_id=9, product_type="gift_box", title="【喜悦】三小盒")],
            [dict(setting_value=saved)] if saved else [],
            [dict(length_mm=length, width_mm=230, height_mm=None)], [],
        ]
        return NativeDBClient.product_info(db, 20)

    product = detail(360)
    assert product["dimensions_mm"] == [360, 230]
    assert product["flat_design"]["automatic"]
    assert product["flat_design"]["faces"][0]["width"] == 360
    assert product["flat_design"]["faces"][2]["id"] == "inner1"
    assert detail(370)["flat_design"]["faces"][0]["width"] == 370
    assert detail(None)["flat_design"] is None
    saved = '{"revision":2,"faces":[{"id":"inner1","name":"小盒","width":60,"height":80}]}'
    assert detail(360, saved)["flat_design"]["faces"][0]["id"] == "inner1"
    db.product_model_for_spu.return_value = {"id": 1}
    db.product_model_config_for_spu.return_value = None
    assert detail(360)["flat_design"] is None


def test_flat_face_validation():
    from src.services.business.flat_design import normalize
    face = dict(id="front", name="正面", width=80, height=40)
    for bad in [[face, face], [dict(face, width=.99)], [dict(face, height=True)], [dict(face, id="../x")]]:
        with pytest.raises(ValueError):
            normalize(bad)


def test_product_design_status_priority(store):
    import json
    from src.engine.native_db import NativeDBClient
    from src.services.business import flat_design
    store.conn.create_function("JSON_LENGTH", 2, lambda raw, path: len(json.loads(raw)["faces"]))
    projection = NativeDBClient._product_select_sql(None).split("CASE WHEN EXISTS", 1)[1].split(" AS design_status", 1)[0]

    def status():
        return store.conn.execute("SELECT CASE WHEN EXISTS"+projection+" FROM product_spu sp").fetchone()[0]

    assert status() == "3D"
    store.conn.execute("DELETE FROM product_model_binding")
    assert status() == "仅2D"
    store.conn.execute("UPDATE product_spu SET width_mm=NULL")
    assert status() == "未配置"
    flat_design.save(store, 9, dict(revision=0, faces=[dict(id="front", name="正面", width=100, height=40)]), 7)
    assert status() == "仅2D"
    store.conn.execute("INSERT INTO product_model_binding VALUES(3,9,NULL,NULL)")
    assert status() == "3D"


def test_legacy_bleed_is_not_projected_or_rewritten(store):
    store.conn.execute("""UPDATE system_setting SET setting_value=json_set(setting_value,
                       '$.bleed',3,'$.bleedMm',3)""")
    assert "bleed" not in str(read(store)).lower()
    assert "bleedMm" in store.conn.execute("SELECT setting_value FROM system_setting").fetchone()[0]


def test_sku_palette_tracks_flat_and_model_without_freezing_faces(store):
    import json
    from src.services.business import flat_design
    config = dict(sku_colors={"6": "#223344"}, samples={"6": {"closed": {"target": "#772233"}}})
    store.conn.execute("UPDATE product_model_binding SET model_config=?", (json.dumps(config),))
    assert read(store)["skuColors"] == {"6": "#772233"}
    del config["samples"]
    store.conn.execute("UPDATE product_model_binding SET model_config=?", (json.dumps(config),))
    assert read(store)["skuColors"] == {"6": "#223344"}
    draft = dict(revision=0, faces=[], sku_colors={"new_0": "#ccaa33"})
    flat_design.save(store, 9, draft, 7, {"new_0": "6"})
    assert read(store)["skuColors"] == {"6": "#CCAA33"}
    store.conn.execute("DELETE FROM product_model_binding")
    assert read(store)["skuColors"] == {"6": "#CCAA33"}
    flat_design.save(store, 9, dict(revision=1, faces=[dict(id="front", name="面", width=20, height=30)]), 7)
    assert read(store)["skuColors"] == {"6": "#CCAA33"}
    with pytest.raises(ValueError):
        flat_design.save(store, 9, dict(revision=2, faces=[], sku_colors={"6": "red"}), 7)


def test_sample_one_product_preview_then_apply(store, tmp_path):
    from PIL import Image
    from src.services.business.sku_color_sampler import sample_product

    store.conn.executescript("""
        DELETE FROM product_model_binding;
        ALTER TABLE product_sku ADD COLUMN main_image_url;
        UPDATE product_sku SET color='深红', main_image_url='local';
        INSERT INTO product_sku(id,spu_id,color,main_image_url) VALUES(7,9,'咖色','missing');
    """)
    image = Image.new("RGB", (100, 100), "white")
    image.paste("#921231", (12, 12, 88, 88))
    image.save(tmp_path/"box.png")
    photos = {"local": tmp_path/"box.png"}
    result = sample_product(store, 9, local=photos)
    assert result[0][2:] == ("#921231", "通过", "预览")
    assert result[1][-1].startswith("跳过")
    assert read(store)["skuColors"] == {}
    sample_product(store, 9, local=photos, apply=True, only_flat=True)
    assert read(store)["skuColors"] == {"6": "#921231"}
    assert sample_product(store, 9, local={}, apply=True)[0][-1] == "保留"
    assert store.conn.execute("SELECT COUNT(*) FROM system_setting_log").fetchone()[0] == 1


def test_gift_task_color_report_and_inline_save(store):
    import json
    from src.services.business import gift_colors, gift_import

    store.conn.create_function("JSON_LENGTH", 2, lambda *_: 0)
    store.conn.create_function("DATE_FORMAT", 2, lambda *_: "tomorrow")
    store.conn.create_function("NOW", 0, lambda: 1)
    store.conn.executescript("""
        DELETE FROM product_model_binding;
        ALTER TABLE product_sku ADD COLUMN main_image_url;
        UPDATE product_sku SET color='黑色',main_image_url='a';
        INSERT INTO product_sku(id,spu_id,color,main_image_url) VALUES(7,9,'红色','b'),(8,9,'蓝色','c');
        CREATE TABLE gift_import_task(id,owner_id,status,revision,spu_id,data,error,expires_at,created_at,batch_order);
    """)
    report = gift_colors.observations([("6","黑色","#121212","通过","写入"),
        ("7","红色","#993344","未通过","待人工确认"),("8","蓝色","-","未校验","跳过 ValueError")],
        [6,7,8], ["a","b","c"])
    store.conn.execute("INSERT INTO gift_import_task VALUES('t',42,'published',3,9,?,NULL,2,0,0)",
                       (json.dumps(dict(color_report=report)),))
    store.conn.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES('flat_design_v1_9',?)",
                       (json.dumps(dict(revision=1,faces=[],sku_colors={"6":"#121212"})),))
    store.conn.commit()

    def read_colors():
        return gift_import.listing(store,42)["tasks"][0]["color_summary"]

    assert gift_import.listing(store,43)["tasks"] == []
    s = read_colors()
    assert s["auto_count"] == 1 and not s["pending"]
    red, blue = s["missing_color_skus"]
    assert red == dict(skuId="7",colorName="红色",imageUrl="b",candidateHex="#993344",reason="色相待确认")
    assert blue["candidateHex"] is None and blue["reason"] == "提取失败"
    item = dict(id="t",revision=3,colorRevision=1,colors={"7":dict(red,value="#993344")})
    body = dict(action="colors",items=[item])
    with pytest.raises(LookupError):
        gift_import.change(store,43,body)
    gift_import.change(store,42,body)
    assert read_colors()["missing_color_skus"] == [blue]
    with pytest.raises(ValueError):
        gift_import.change(store,42,body)
    item.update(colorRevision=2,colors={"8":dict(blue,value="#1122EE",imageUrl="wrong")})
    with pytest.raises(ValueError):
        gift_import.change(store,42,body)
    item["colors"]["8"]["imageUrl"] = "c"
    gift_import.change(store,42,body)
    assert read_colors() == dict(total=3,auto_count=1,missing_color_skus=[],pending=False,revision=3)
    assert read(store)["skuColors"] == {"6":"#121212","7":"#993344","8":"#1122EE"}


@pytest.mark.parametrize("kind", ["bag", "bubble_bag"])
def test_pouch_catalog_isolation(store, kind):
    import json
    store.conn.execute("UPDATE product_spu SET product_type=?", (kind,))
    store.conn.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES('flat_design_v1_9',?)",
                       (json.dumps({"faces": [{}]}),))
    assert model_proof.catalog(store, workspace=True)["items"] == []
    store.conn.execute("UPDATE product_model_asset SET materials_json=?",
                       (json.dumps(dict(model_family="pouch", materials=[])),))
    item = read(store)
    assert item["modelFamily"] == "pouch" and item["sealStyle"] == "center_seal" and item["defaultInsetMm"] == 0
    assert item["boards"] == [[w, 150] for w in [55, 22.5, 27.5, 25, 25]]
    assert [f["id"] for f in item["designFaces"]] == ["front", "backLeft", "backRight", "left", "right"]
    assert "bag" not in item and item["margins"] == [0]*4
    store.conn.execute("UPDATE product_model_asset SET materials_json=?",
                       (json.dumps(dict(model_family="pouch", seal_style="side_seal", materials=[])),))
    side_item = read(store)
    assert side_item["modelFamily"] == "pouch" and side_item["sealStyle"] == "side_seal"
    assert side_item["boards"] == [[w, 150] for w in [55, 39, 11, 25, 25]]
    assert side_item["pouchConfig"]["sealStyle"] == "side_seal"
    store.conn.execute("DELETE FROM product_model_binding")
    assert model_proof.catalog(store, workspace=True)["items"] == []


def test_calibrated_materials_stay_independent_of_photo_palette(store):
    import json
    config = dict(version=2, material_indices=[0, 2], sku_colors={"6": "#A3251A"},
                  material_colors={"6": {"2": "#303537"}}, lining=dict(indices=[1], color="#584236"),
                  samples={"6": {"closed": {"target": "#B11415"}}})
    store.conn.execute("UPDATE product_model_binding SET model_config=?", (json.dumps(config),))
    item = read(store)
    assert item["skuColors"] == {"6": "#B11415"}
    assert item["config"]["sku_colors"] == {"6": "#A3251A"}
    assert item["config"]["material_colors"] == {"6": {"1": "#584236", "2": "#303537"}}
