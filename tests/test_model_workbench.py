"""Exercise the actual HTTP, template and palette paths without a live product."""
from contextlib import contextmanager
import json
from datetime import datetime
import sqlite3
import unittest
from unittest.mock import patch

from src.channels import http_api
from src.engine.native_db import NativeDBClient
from src.services.business import model_proof


class ModelStore:
    _save_product_model_config = NativeDBClient._save_product_model_config
    _product_model_asset_dict = staticmethod(NativeDBClient._product_model_asset_dict)

    def __init__(self, state, config, materials, keys):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript("""
            CREATE TABLE product_model_asset(id,sha256,byte_size,url,materials_json,deleted_at);
            CREATE TABLE product_spu(id,title,status,deleted_at);
            CREATE TABLE product_model_binding(model_asset_id,spu_id,model_config,updated_at);
            CREATE TABLE product_sku(id,spu_id,color,deleted_at);
            CREATE TABLE system_setting(setting_key PRIMARY KEY,setting_value,note,updated_by_user_id,created_at,updated_at);
            CREATE TABLE system_setting_log(setting_key,old_value,new_value,changed_by_user_id,created_at);
        """)
        asset, spu = state["assetId"], state["spuId"]
        self.conn.execute("INSERT INTO product_model_asset VALUES(?,?,0,'',?,NULL)",
                          (asset, state["sha256"], json.dumps(materials)))
        self.conn.execute("INSERT INTO product_spu VALUES(?,'test','active',NULL)", (spu,))
        self.conn.execute("INSERT INTO product_model_binding VALUES(?,?,?,NULL)", (asset, spu, json.dumps(config)))
        self.conn.executemany("INSERT INTO product_sku VALUES(?,?,'',NULL)", [(k, spu) for k in keys])
        self.conn.execute("INSERT INTO system_setting(setting_key,setting_value) VALUES(?,?)",
                          (model_proof.PREFIX + str(asset), json.dumps(state)))
        self.conn.commit()

    @contextmanager
    def transaction(self):
        with self.conn:
            yield self

    def execute(self, sql, args):
        sql = sql.replace("%s", "?").replace(" FOR UPDATE", "")
        if "ON DUPLICATE KEY" in sql:
            sql = sql.split("ON DUPLICATE KEY")[0].replace("INSERT INTO", "INSERT OR REPLACE INTO")
        self.cursor = self.conn.execute(sql, tuple(str(x) if isinstance(x, datetime) else x for x in args))

    def fetchone(self):
        row = self.cursor.fetchone()
        return dict(row) if row else None

    def fetchall(self):
        return [dict(row) for row in self.cursor.fetchall()]


class WorkbenchTest(unittest.TestCase):
    url = "/api/product/models/3/workbench"

    def setUp(self):
        self.client = http_api.app.test_client()
        self.identity = dict(assetId=3, revision=2, sha256="a"*64, spuId=9)
        self.state = dict(self.identity, enabled=False, visible=True, margins=[0]*4, boards=[], mode="shared")
        self.config = dict(asset_id=3, sku_colors={"6": "#000000"}, version=2, material_indices=[1],
                           default_sku_key="6", default_pose="open", camera_direction=None)
        self.store = ModelStore(self.state, self.config, [{"index": 1}], [6])
        self.addCleanup(self.store.conn.close)
        self.enterContext(patch.object(http_api, "_current_web_user", return_value={"id": 7}))
        self.enterContext(patch.object(http_api, "_has_permission", return_value=True))
        service = self.enterContext(patch("src.channels.http_api.product_models.get_product_service"))
        service.return_value.db = self.store
        self.palette = dict(config=dict(self.config, sku_colors={"6": "#abcd00"}),
                            previousConfig=self.config, skuKeys=["6"])
        self.bag = dict(version=1, dimensions=dict(width=295, height=235, depth=56),
                        extra=dict(width=15, height=30, depth=10), margins=[48]*4,
                        finish=dict(mode="cover", roughness=.79, metalness=0),
                        strap=dict(type="inside", width=22, length=450, color="#442808", metal="#000000"))

    def save(self, **changes):
        return self.client.post(self.url, json={**self.identity, **changes})

    def read(self):
        response = self.client.get(self.url)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        return response.get_json()["data"]

    def test_saving_confirmed_sample_roundtrips_with_calibration(self):
        closed = dict(state="confirmed", image="f06d1eab", center=[475, 514], radius=87,
                      target="#ABCDEF", seen="#AABBCC", value="#ABCD00", lighting="0343cfa7", material=1)
        self.palette["config"]["samples"] = {"6": {"closed": closed}}
        self.assertEqual(self.save(**self.palette).status_code, 200)
        self.assertEqual(self.read()["config"]["samples"]["6"]["closed"], closed)

    def test_lining_save_reopen_and_reset_keeps_the_sku_palette(self):
        self.store.conn.execute("UPDATE product_model_asset SET materials_json=?",
                                (json.dumps([{"index": 1}, {"index": 4, "name": "内托"}]),))
        adjusted = dict(self.config, lining=dict(indices=[4], color="#BB9955"))
        self.assertEqual(self.save(**dict(self.palette, config=adjusted)).status_code, 200)
        snapshot = self.read()
        self.assertEqual(snapshot["config"], adjusted)
        self.assertEqual(self.save(revision=snapshot["proof"]["revision"], config=self.config,
                                   previousConfig=adjusted, skuKeys=["6"]).status_code, 200)
        self.assertEqual(self.read()["config"], self.config)

    def test_save_bag_only_while_proof_disabled(self):
        result = self.save(bag=self.bag)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(self.read(), dict(proof=dict(self.state, bag=self.bag, revision=3),
                                           config=self.config, skuKeys=["6"], skuColors={"6": "#000000"}))
        self.assertEqual(self.save(visible=False).status_code, 409)
        self.assertEqual(self.save(revision=3, visible=False).status_code, 200)
        self.assertEqual(self.read()["proof"]["bag"], self.bag)

    def test_atomic_and_stale_colors(self):
        self.assertEqual(self.save(**self.palette, bag={"version": 2}).status_code, 400)
        self.assertEqual(self.read()["config"], self.config)
        self.assertEqual(self.save(**self.palette, bag=self.bag).status_code, 200)
        self.assertEqual(self.read()["config"]["sku_colors"]["6"], "#ABCD00")
        self.assertEqual(self.save(**self.palette, revision=3, visible=False).status_code, 409)
        self.assertTrue(self.read()["proof"]["visible"])

    def test_color_only_and_scope_guards(self):
        self.assertEqual(self.save(**dict(self.palette, skuKeys=[])).status_code, 409)
        self.assertEqual(self.save(**self.palette).status_code, 200)
        self.assertEqual(self.read()["proof"], self.state)
        for payload in (dict(price=1), dict(layout={}), dict(visible=1), dict(config=None), {}):
            self.assertEqual(self.save(**payload).status_code, 400)
        self.assertEqual(self.save(spuId=0, visible=False).status_code, 409)
        with patch.object(http_api, "_has_permission", return_value=False):
            self.assertEqual(self.save(visible=False).status_code, 403)
            self.assertEqual(self.client.get(self.url).status_code, 403)

    def test_lost_palette_write_rolls_back_bag(self):
        with patch.object(self.store, "_save_product_model_config", return_value=self.palette["config"]):
            self.assertEqual(self.save(**self.palette, bag=self.bag).status_code, 400)
        self.assertEqual(self.read()["proof"], self.state)
