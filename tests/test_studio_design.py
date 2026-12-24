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
        ALTER TABLE product_spu ADD COLUMN product_type DEFAULT 'gift_box';
        ALTER TABLE product_spu ADD COLUMN length_mm DEFAULT 280;
        ALTER TABLE product_spu ADD COLUMN width_mm DEFAULT 205;
        ALTER TABLE product_spu ADD COLUMN height_mm DEFAULT 46;
        ALTER TABLE product_spu ADD COLUMN updated_at DEFAULT '2026-01-01 00:00:00';
        ALTER TABLE product_sku ADD COLUMN sku_no DEFAULT 'SJ';
        ALTER TABLE product_sku ADD COLUMN status DEFAULT 'active';
        ALTER TABLE product_sku ADD COLUMN is_listed DEFAULT 1;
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
    assert item["layout"]["surfaces"][0]["outline"] == [[3,3],[277,3],[277,202],[3,202]]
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
    assert missing["defaultInsetMm"] == 3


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
