"""Run the migration through the normal proof persistence path, entirely in memory."""
import json

import pytest

from scripts.ops import backfill_default_design_margins as backfill
from src.services.business import flat_design, model_proof, packaging_v3, studio_design
from tests.test_studio_design import store  # noqa: F401


def seed(store, margin=1.5, **fields):
    item = model_proof.state(dict(id=3, spu_id=9, sha256="a"*64))
    bag = studio_design.default_bag([75, 70, 15])
    bag["margins"] = [1.5]*4
    item.update(boards=[[280, 205]]*2, margins=[margin]*4, bag=bag)
    item.update(fields)
    store.conn.execute("UPDATE system_setting SET setting_value=?", (json.dumps(item),))
    return item


def saved(store):
    return json.loads(store.conn.execute("SELECT setting_value FROM system_setting").fetchone()[0])


@pytest.mark.parametrize("margin", [0, 1.5, 15])
def test_preview_apply_and_repeat(store, capsys, margin):
    before = seed(store, margin)
    assert backfill.run(store)["命中"] == 1
    assert saved(store) == before
    report = capsys.readouterr().out
    assert "dry-run" in report and "提袋" in report and "→" in report
    assert backfill.run(store, True)["命中"] == 1
    after = saved(store)
    assert after["revision"] == 1 and not after["enabled"]
    assert [s["cut"]["box"] for s in after["layout"]["surfaces"]] == [[2, 2, 276, 201]]*2
    assert after["bag"]["margins"] == [49.5, 44.5]*2
    assert backfill.run(store, True)["命中"] == 0
    assert saved(store) == after
    assert store.conn.execute("SELECT COUNT(*) FROM system_setting_log").fetchone()[0] == 1


@pytest.mark.parametrize("kind", ["box", "bag", "bubble_bag", "pouch", "mapped"])
def test_skip_entire_record(store, kind):
    item = seed(store)
    if kind == "box":
        item["margins"][2] = 1.51
    elif kind == "bag":
        item["bag"]["margins"][0] = 0
    elif kind == "bubble_bag":
        store.conn.execute("UPDATE product_spu SET product_type='bubble_bag'")
    elif kind == "pouch":
        meta = dict(packageType="pouch", paperFinish=dict(skuMaterials=[], liningMaterials=[]), designAreas=[])
        store.conn.execute("UPDATE product_model_asset SET materials_json=?",
                           (json.dumps(dict(materials=[], packaging=meta)),))
    else:
        item["layout"] = studio_design.layout_fields(item, None, [])
        item["margins"] = [0]*4
        item["layout"]["surfaces"][1]["cut"]["box"][2] -= 1
    store.conn.execute("UPDATE system_setting SET setting_value=?", (json.dumps(item),))
    assert not backfill.run(store, True)["命中"]
    assert saved(store) == item


@pytest.mark.parametrize("old", [0, 15])
def test_v3_front_back_inner_and_old_layout(store, old):
    areas = [dict(id=key, widthMm=w, heightMm=h) for key, w, h in
             (("front", 300, 220), ("back", 24.5, 220), ("inner1", 20, 50))]
    asset = dict(id=3, sha256="a"*64, packageType="box", auto_design_regions=areas)
    proof = packaging_v3.proof(asset, 9)
    expected = [[2, 2, 296, 216], [2, 2, 20.5, 216], [1.5, 1.5, 17, 47]]
    assert [s["cut"]["box"] for s in proof["layout"]["surfaces"]] == expected
    proof["bag"] = studio_design.default_bag([300, 220, 40])
    for face, (w, h) in zip(proof["layout"]["surfaces"], proof["boards"]):
        x, y, *_ = face["cut"]["box"] = flat_design.inset_rectangle(w, h, old)
        face["outline"] = studio_design.rectangle(x, y, w-x, h-y)
    store.conn.execute("UPDATE system_setting SET setting_value=?", (json.dumps(proof),))
    assert backfill.run(store, True)["命中"] == 1
    assert saved(store)["bag"]["margins"] == [50]*4
    assert [s["cut"]["box"] for s in saved(store)["layout"]["surfaces"]] == expected
    assert not backfill.run(store, True)["命中"]


def test_flat_faces_and_small_bag_are_safe():
    item = {}
    draft = flat_design.resolve(dict(product_type="gift_box", length_mm=23.01, width_mm=100))
    flat_design.project(item, draft, studio_design.rectangle)
    assert [s["cut"]["box"][2:] for s in item["layout"]["surfaces"]] == [[19.01, 96]]*2 + [[1, 30]]*2
    bag = studio_design.default_bag([23.01, 70, 15])
    assert model_proof.validate_bag(bag) == bag
    assert bag["margins"] == [49.5, 18.505]*2


def test_apply_requires_full_explicit_flag():
    assert not backfill.parse_args([]).apply
    assert not backfill.parse_args(["--dry-run"]).apply
    assert backfill.parse_args(["--apply"]).apply
    for argv in (["--a"], ["--apply", "--dry-run"]):
        with pytest.raises(SystemExit):
            backfill.parse_args(argv)


def test_only_bag_and_no_saved_boards(store):
    before = seed(store, boards=[], margins=[0]*4)
    assert backfill.run(store, True)["命中"] == 1
    after = saved(store)
    assert after["boards"] == [] and "layout" not in after
    assert after["bag"] == dict(before["bag"], margins=[49.5, 44.5]*2)
    assert not backfill.run(store, True)["命中"]


def test_tiny_flat_faces_can_be_saved():
    face = dict(id="front", name="正面", width=1, height=2)
    assert flat_design.normalize([face]) == [face]
    assert flat_design.inset_rectangle(1, 2) == [0, .5, 1, 1]


@pytest.mark.parametrize("old", [0, 1.5, 3])
def test_refresh_bag_independently(store, old):
    bag = studio_design.default_bag([300, 220, 40])
    seed(store, boards=[], margins=[0]*4, bag=dict(bag, margins=[old]*4))
    assert backfill.run(store, True)["命中"] == 1
    assert saved(store)["bag"]["margins"] == [50]*4
    assert not backfill.run(store, True)["命中"]


@pytest.mark.parametrize("custom", ["holes", "outline", "polygon", "mixed", "custom"])
def test_skip_custom_surface_and_bag(store, custom):
    item = seed(store, 15, boards=[[280, 205]])
    layout = studio_design.layout_fields(item, None, [])
    face = layout["surfaces"][0]
    if custom == "holes":
        face["cut"]["holes"] = [[30, 30, 4, 4]]
    elif custom == "outline":
        face["outline"][0][0] += .001
    elif custom == "polygon":
        face["cut"]["kind"] = "polygon"
    elif custom == "mixed":
        face["cut"]["box"][2] -= .001
    else:
        face["cut"]["box"] = [3, 3, 274, 199]
        face["outline"] = studio_design.rectangle(3, 3, 277, 202)
    before = seed(store, 0, boards=item["boards"], layout=layout)
    assert backfill.run(store, True)["手调或非旧默认"] == 1
    assert saved(store) == before


def test_skip_mixed_front_and_back_defaults(store):
    item = seed(store, 15)
    layout = studio_design.layout_fields(item, None, [])
    before = seed(store, 0, layout=layout)
    assert backfill.run(store, True)["手调或非旧默认"] == 1
    assert saved(store) == before
