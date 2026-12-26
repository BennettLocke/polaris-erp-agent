import json
import os
import sqlite3
import struct
from contextlib import nullcontext
from pathlib import Path

import pytest

from src.channels import http_api
from src.engine.native_db import NativeDBClient
from src.services.business import flat_design, pouch, product_models
from src.services.business.products import ProductService


def _build_pouch_glb(back_left=22.5, back_right=27.5, overrides=None):
    pos = struct.pack("<9f", 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0)
    idx = struct.pack("<3H", 0, 1, 2) + b"\x00\x00"
    blob = pos + idx
    guides = [
        ("front", "正面设计区域", 55),
        ("backLeft", "背面左侧设计区域", back_left),
        ("backRight", "背面右侧设计区域", back_right),
        ("left", "左侧风琴面设计区域", 25),
        ("right", "右侧风琴面设计区域", 25),
    ]
    nodes = [{"name": f"外膜{i}", "mesh": i} for i in range(6)]
    for key, name, width in guides:
        extras = dict(guideOnly=True, regionKey=key, width_mm=width, height_mm=150, margin_mm=0, bleed_mm=0)
        if overrides and key in overrides:
            extras.update(overrides[key])
        nodes.append({"name": name, "mesh": 6, "extras": extras})
    doc = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "buffers": [{"byteLength": len(blob)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(pos)},
            {"buffer": 0, "byteOffset": len(pos), "byteLength": 6},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
             "min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 0.0]},
            {"bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR",
             "min": [0], "max": [2]},
        ],
        "materials": [{"name": f"mat_{i}"} for i in range(7)],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "material": i}]} for i in range(7)],
        "nodes": nodes,
    }
    raw_json = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    raw_json += b" " * ((4 - len(raw_json) % 4) % 4)
    total = 12 + 8 + len(raw_json) + 8 + len(blob)
    return (struct.pack("<3I", 0x46546C67, 2, total)
            + struct.pack("<2I", len(raw_json), 0x4E4F534A) + raw_json
            + struct.pack("<2I", len(blob), 0x004E4942) + blob)


def test_blank_category_save_and_filter(monkeypatch):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.create_function("JSON_CONTAINS", 2, lambda raw, value: json.loads(value) in json.loads(raw))
    conn.executescript("""
        CREATE TABLE product_category(id,code,name,product_type);
        INSERT INTO product_category VALUES(9,'bag_blank','空白泡袋','bag');
        CREATE TABLE product_spu(id INTEGER PRIMARY KEY,title,product_type,default_category_id,default_supplier_id,
            case_pack_qty,purchase_policy,source,created_at,updated_at,available_colors,deleted_at);
        CREATE TABLE product_model_binding(spu_id,model_asset_id,model_config);
        CREATE TABLE product_sku(id INTEGER PRIMARY KEY,spu_id,sku_no,primary_category_id,category_ids,color,
            bag_type,unit_id,retail_price,min_price,max_price,cost_price,status,is_stock_item,purchase_policy,
            main_image_url,detail_image_urls,content_html,search_text,source,created_at,updated_at,deleted_at);
    """)

    class Cursor:
        def execute(self, sql, args):
            self.cursor = conn.execute(sql.replace("%s", "?").replace(" FOR UPDATE", ""), args)
            self.lastrowid = self.cursor.lastrowid

        def fetchone(self):
            row = self.cursor.fetchone()
            return dict(row) if row else None

    db = object.__new__(NativeDBClient)
    db.cursor = db.transaction = lambda: nullcontext(Cursor())
    db.product_sku_number_lock = lambda _: nullcontext()
    db._ensure_number_sequence_tables = lambda: None
    db._next_sku_no = lambda *a, **kw: "SJ106"
    db._default_is_stock_item_for_product = lambda *a: 1
    db._replace_product_media = lambda *a, **kw: None
    db.resolve_sku_id = lambda sku_id, **kw: sku_id
    monkeypatch.setattr(http_api, "get_product_service", lambda: ProductService(db))
    body = dict(title="V5", product_type="other", product_category_id=[9])
    for edit in ({}, {"id": 1, "base": {"1": {"spec": "红"}}}):
        with http_api.app.test_request_context("/api/product/save", method="POST", json={**body, **edit}):
            assert http_api.product_save_api().get_json()["code"] == 0
        assert conn.execute("SELECT product_type FROM product_spu").fetchone()[0] == "bag"
        where, args = db._sku_where(product_type="bag,bubble_bag", category_id=9)
        sql = "SELECT sp.id FROM product_spu sp JOIN product_sku s ON s.spu_id=sp.id WHERE " + where
        assert [r[0] for r in conn.execute(sql.replace("%s", "?"), args)] == [1]
    with pytest.raises(ValueError, match="泡袋"):
        db.save_product(dict(body, flat_design={"faces": []}))
    conn.close()


@pytest.mark.parametrize("kind", ["bag", "bubble_bag"])
def test_no_legacy_bag_faces(kind):
    assert flat_design.resolve(dict(product_type=kind, length_mm=55, width_mm=150), {"faces":[{}]}) is None


@pytest.mark.parametrize("seal_style,widths", [
    ("center_seal", [55, 22.5, 27.5, 25, 25]),
    ("side_seal", [55, 39, 11, 25, 25]),
])
def test_pouch_identify_and_pack_unpack(seal_style, widths):
    glb = _build_pouch_glb(widths[1], widths[2])
    data = product_models.validate_model_bytes(glb)
    assert data["animation_count"] == 0 and data["modelFamily"] == "pouch"
    assert data["sealStyle"] == seal_style
    assert data["linkedMaterialIndices"] == list(range(6))
    assert [r["widthMm"] for r in data["designRegions"]] == widths
    assert all(r["heightMm"] == 150 and r["insetMm"] == r["bleedMm"] == 0 for r in data["designRegions"])

    packed = pouch.pack(data["materials"], data)
    assert packed["model_family"] == "pouch"
    assert packed["seal_style"] == seal_style
    assert [r["widthMm"] for r in packed["design_regions"]] == widths
    materials, family = pouch.unpack(packed)
    assert materials == data["materials"]
    assert family["modelFamily"] == "pouch" and family["sealStyle"] == seal_style
    assert [r["widthMm"] for r in family["designRegions"]] == widths


def test_pouch_unpack_legacy_and_side_seal_fallback():
    mats = [{"index": 0, "name": "film"}]
    # Legacy center-seal envelope without seal_style or design_regions
    unpacked_mats, legacy = pouch.unpack({"model_family": "pouch", "materials": mats})
    assert unpacked_mats == mats
    assert legacy["modelFamily"] == "pouch" and legacy["sealStyle"] == "center_seal"
    assert [r["widthMm"] for r in legacy["designRegions"]] == [55, 22.5, 27.5, 25, 25]

    # Side-seal envelope with seal_style only (no design_regions)
    _, side = pouch.unpack({"model_family": "pouch", "seal_style": "side_seal", "materials": mats})
    assert side["sealStyle"] == "side_seal"
    assert [r["widthMm"] for r in side["designRegions"]] == [55, 39, 11, 25, 25]

    # Non-pouch gift box list
    _, box = pouch.unpack(mats)
    assert box == {"modelFamily": "gift_box"}


@pytest.mark.parametrize("back_left,back_right,overrides,match", [
    (39, 27.5, None, "背面右侧"),
    (22.5, 11, None, "背面右侧"),
    (30, 20, None, "背面左侧"),
    (39, 11, {"front": {"width_mm": 54}}, "正面"),
    (39, 11, {"backLeft": {"margin_mm": 1}}, "背面左侧"),
    (39, 11, {"backRight": {"bleed_mm": 2}}, "背面右侧"),
])
def test_pouch_rejects_invalid_specs(back_left, back_right, overrides, match):
    glb = _build_pouch_glb(back_left, back_right, overrides=overrides)
    with pytest.raises(ValueError, match=match):
        product_models.validate_model_bytes(glb)


@pytest.mark.skipif(not os.getenv("POUCH_GLB"), reason="Set POUCH_GLB to the V5 reference file")
def test_pouch_v5():
    path = Path(os.environ["POUCH_GLB"])
    data = product_models.validate_model_file(path)
    assert data["sha256"] == "741de8da521bda187321362330298d89e102cea3e9688078316dc4317ce23e89"
    assert data["animation_count"] == 0 and data["modelFamily"] == "pouch"
    assert data["sealStyle"] == "center_seal"
    assert data["linkedMaterialIndices"] == list(range(6))
    assert [r["widthMm"] for r in data["designRegions"]] == [55, 22.5, 27.5, 25, 25]
    assert all(r["heightMm"] == 150 and r["insetMm"] == r["bleedMm"] == 0 for r in data["designRegions"])
    doc, _ = product_models._parse_glb(path.read_bytes())
    doc["nodes"][1]["extras"]["width_mm"] = 54
    with pytest.raises(ValueError, match="正面"):
        pouch.identify(doc)
