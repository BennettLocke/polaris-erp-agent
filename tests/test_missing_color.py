import json
import re
import sqlite3
from io import BytesIO

from PIL import Image

from src.engine.native_db import NativeDBClient


def test_missing_color_scope():
    db = sqlite3.connect(":memory:")
    db.create_function("CONCAT", -1, lambda *args: "".join(map(str, args)))
    db.create_function("JSON_UNQUOTE", 1, lambda v: v)
    db.create_function("JSON_LENGTH", 2, lambda v, _: len(json.loads(v or "{}").get("faces", [])))
    db.create_function("REGEXP", 2, lambda pattern, v: bool(re.fullmatch(pattern, v)))
    db.executescript("""
        CREATE TABLE product_spu(id,product_type,length_mm,width_mm,deleted_at);
        CREATE TABLE product_sku(id,spu_id,status,is_listed,deleted_at);
        CREATE TABLE system_setting(setting_key,setting_value);
        CREATE TABLE product_model_binding(spu_id,model_asset_id);
        CREATE TABLE product_model_asset(id,deleted_at);
        INSERT INTO product_spu VALUES(1,'gift_box',120,90,NULL);
        INSERT INTO product_sku VALUES(2,1,'active',1,NULL),(3,1,'active',0,NULL),
          (4,1,'inactive',1,NULL),(5,1,'active',1,1);
    """)
    where, args = NativeDBClient._sku_where(NativeDBClient.__new__(NativeDBClient), quality="missing_color")

    def pending():
        return db.execute("SELECT DISTINCT sp.id FROM product_spu sp JOIN product_sku s ON s.spu_id=sp.id WHERE "
                          + where, args).fetchall()

    assert pending() == [(1,)]
    db.execute("INSERT INTO system_setting VALUES('flat_design_v1_1',?)", (json.dumps({"sku_colors":{"2":"#112233"}}),))
    assert pending() == []
    db.execute("UPDATE product_sku SET is_listed=1 WHERE id=3")
    assert pending() == [(1,)]
    db.execute("UPDATE product_spu SET length_mm=NULL")
    assert pending() == []
    db.execute("UPDATE system_setting SET setting_value=?", (json.dumps({"faces":[{}]}),))
    assert pending() == [(1,)]
    for kind in ("bag", "bubble_bag"):
        db.execute("UPDATE product_spu SET product_type=?", (kind,))
        assert pending() == []
    db.execute("UPDATE product_spu SET product_type='gift_box'")
    db.executescript("INSERT INTO product_model_binding VALUES(1,8); INSERT INTO product_model_asset VALUES(8,NULL);")
    assert pending() == []
    db.execute("UPDATE product_model_asset SET deleted_at=1")
    assert pending() == [(1,)]


def test_photo_fallback(monkeypatch):
    from src.channels import http_api
    from src.services.business import sku_color_sampler
    with http_api.app.test_request_context(json={"url":"http://localhost/private"}):
        assert http_api.product_sample_photo()[1] == 422
    data = BytesIO()
    Image.new("RGB", (1000, 800), "#691832").save(data, "PNG")
    monkeypatch.setattr(sku_color_sampler, "download", lambda url: data)
    with http_api.app.test_request_context(json={"url":"https://img.513sjbz.com/a.png"}):
        response = http_api.product_sample_photo()
        assert response.mimetype == "image/png"
        assert Image.open(BytesIO(response.data)).size == (960, 768)
