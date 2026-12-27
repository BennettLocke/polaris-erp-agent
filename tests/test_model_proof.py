import unittest
from unittest.mock import patch, MagicMock
from src.channels import http_api
from src.services.business import model_proof as proof


class TestModelProof(unittest.TestCase):
    def setUp(self):
        self.state = proof.state(dict(id=3, spu_id=7, sha256='c'*64))
        self.body = dict(self.state, enabled=True, boards=[[280,205]]*2+[[64,150]]*3, margins=[0,6.8,6.8,6.8])
        self.client = http_api.app.test_client()

    def test_off_by_default_and_after_rebinding(self):
        self.assertFalse(self.state["enabled"])
        self.assertEqual(proof.validate(self.state, self.body), self.body)
        for attr in ("spuId", "assetId", "sha256", "revision"):
            with self.assertRaises(proof.model_render.Conflict):
                proof.validate(self.state, dict(self.body, **{attr:99}))
        row = dict(id=3, spu_id=71, sha256='c'*64, setting_value=self.body)
        self.assertFalse(proof.state(row)["enabled"])

    def test_bag_is_optional_versioned_and_validated_even_when_disabled(self):
        bag = dict(version=1, dimensions=dict(width=295, height=235, depth=56),
                   extra=dict(width=15, height=30, depth=10), margins=[50]*4,
                   finish=dict(mode="cover", roughness=.79, metalness=0),
                   strap=dict(type="inside", width=22, length=450, color="#442808", metal="#000000"))
        saved = proof.validate(self.state, dict(self.body, bag=bag))
        self.assertEqual(saved["bag"], bag)
        self.assertEqual(proof.validate(saved, self.body)["bag"], bag)
        small = dict(bag, dimensions=dict(width=145, height=120, depth=50),
                     strap=dict(bag["strap"], width=20, length=240))
        self.assertEqual(proof.validate_bag(small), small)
        for change in [dict(strap=dict(bag["strap"], length=239)), dict(strap=dict(bag["strap"], length=721)),
                       dict(margins=[50,150,50,150]),dict(margins=[-1,0,0,0]),dict(view="bag"),
                       dict(strap=dict(bag["strap"], metal="red")),dict(version=True),
                       dict(extra=dict(bag["extra"], depth=80)),dict(dimensions=dict(bag["dimensions"],height=float("nan"))),
                       dict(finish=dict(bag["finish"], mode="custom"))]:
            with self.assertRaisesRegex(ValueError, "提袋"):
                proof.validate(saved, dict(self.body, enabled=False, bag=dict(bag, **change)))

    def test_no_overlap_or_mixed_shapes(self):
        for changes in [dict(boards=[]), dict(boards=self.body["boards"]+[[65,150]]),
                        dict(margins=[0,140,0,141]), dict(margins=[0,0,0,-1]),
                        dict(margins=[0,0,0,float("nan")]), dict(enabled=1)]:
            with self.assertRaises(ValueError):
                proof.validate(self.state, dict(self.body, **changes))

    def test_workbench_layout_and_atomic_binding(self):
        ids = ['front', 'back']
        ring = [[0,0],[280,0],[280,205],[0,205]]
        cut = dict(kind="rect", box=[0,0,280,205], points=[], holes=[], radius=4)
        layout = dict(version=2,
                      sheets=[dict(id=i, size=[280,205]) for i in ids],
                      placements=[dict(face=i,sheet=i,matrix=[1,0,0,1,0,0]) for i in ids],
                      surfaces=[dict(id=i,outline=ring,holes=[],cut=cut) for i in ids])
        body = dict(self.body, boards=self.body["boards"][:2], layout=layout, visible=False, margins=[0]*4)
        db, cur = MagicMock(), MagicMock()
        cur.fetchone.side_effect = [dict(id=3,spu_id=7,sha256="c"*64),None]
        saved=proof.settings(db,3,dict(body,spuId=0),12,cursor=cur,spu_id=7)
        self.assertFalse(saved["visible"])
        self.assertTrue(saved["enabled"])
        self.assertEqual(saved["spuId"],7)
        db.transaction.assert_not_called()
        self.assertIn("system_setting_log",cur.execute.call_args.args[0])
        with self.assertRaises(ValueError):
            proof.validate(self.state,dict(body,visible=0))
        for bad in [dict(placements=[]), dict(surfaces=[]), dict(version=3)]:
            with self.assertRaises(ValueError):
                proof.validate(self.state,dict(body,layout=dict(layout,**bad)))
        for invalid in [dict(holes=[ring]),dict(outline=[[0,0],[300,0],[1,1]]),
                        dict(outline=[[0,0],[50,40],[50,0],[0,40]]),dict(id='wrong')]:
            with self.assertRaises(ValueError):
                proof.validate(self.state,dict(body,layout=dict(layout,surfaces=[
                    dict(layout["surfaces"][0],**invalid),layout["surfaces"][1]])))

    def test_mapped_dual_lid_and_shared_sheet(self):
        from copy import deepcopy
        dims = [220, 100]
        ring = [[220, 100], [220, 0], [0, 0], [0, 100]]
        cut = dict(kind="auto", box=[0, 0, *dims], radius=4, points=[], holes=[])
        faces = [dict(id=f"panel{i}", cut=cut, outline=ring, holes=[],
                      target=dict(binding=dict(mesh=0, triangle=tri, turn=0), pose="closed", label=label))
                 for i, (tri, label) in enumerate([(16, "上盖"), (5, "下盖")], 1)]
        sheets = [dict(id=f["id"], size=dims) for f in faces]
        refs = [dict(face=f["id"], sheet=f["id"], matrix=[1, 0, 0, 1, 0, 0]) for f in faces]
        layout = dict(version=3, surfaces=faces, sheets=sheets, placements=refs)
        body = dict(self.body, boards=[dims, dims], layout=layout, mode="mapped", margins=[0]*4)
        self.assertEqual(proof.validate(self.state, body), body)
        refs[1]["sheet"] = "panel1"
        sheets.pop()
        self.assertEqual(proof.validate(self.state, body), body)
        for name, change in [
            ("duplicate", lambda m: m["surfaces"][1]["target"]["binding"].update(triangle=16)),
            ("bad orientation", lambda m: m["surfaces"][0]["target"]["binding"].update(turn=4)),
            ("unbound", lambda m: m["placements"][1].update(sheet="panel8")),
            ("stretch", lambda m: m["placements"][0].update(matrix=[2,0,0,2,0,0])),
            ("duplicate name", lambda m: m["surfaces"][1]["target"].update(label="上盖")),
            ("different mask", lambda m: m["surfaces"][1].update(outline=[[1,1],[220,1],[220,100]])),
        ]:
            bad = deepcopy(layout)
            change(bad)
            with self.subTest(name=name), self.assertRaises(ValueError):
                proof.validate(self.state, dict(body, layout=bad))

    def test_old_plugins_never_receive_mapped_templates(self):
        url = "/api/product/models/proof-library"
        items = [{}, {"layout":{"version":2}}, {"layout":{"version":3}}]
        with patch.object(http_api, "_current_web_user", return_value={"id":7,"role":"staff"}), \
             patch.object(proof, "catalog", side_effect=lambda db: {"items":items}):
            for version in (1, 2, 3):
                response = self.client.get(url+"?layout="+str(version))
                self.assertEqual(response.get_json()["data"]["items"], items[:version])

    def test_workspace_includes_bound_unpublished_box_only_for_staff_editor(self):
        db = MagicMock()
        db.transaction.return_value.__enter__.return_value.fetchone.return_value = None
        row = dict(id=17, spu_id=31, sha256="a"*64, title="盒型", url="test.glb",
                   byte_size=123, materials_json="[]", model_config=None)
        db.query.side_effect = [[row], [row], [], [dict(id=9, spu_id=31, sku_no="SJ1", color="红")]]
        with patch.object(proof.model_render, "read", return_value=dict(current={}, revision=1)):
            self.assertEqual(proof.catalog(db)["items"], [])
            item, = proof.catalog(db, workspace=True)["items"]
            self.assertEqual(item["assetId"], 17)
            self.assertFalse(item["enabled"])

    def test_catalog_refresh_checks_access_and_tracks_palette(self):
        url = "/api/product/models/proof-library?layout=3"
        data = {"items": [{"assetId": 2, "config": {"sku_colors": {"7": "#112233"}}}]}
        with patch.object(http_api, "_current_web_user", return_value={"id":7,"role":"staff"}), \
             patch.object(proof, "catalog", return_value=data):
            first = self.client.get(url)
            headers = {"If-None-Match": first.headers["ETag"]}
            self.assertEqual(self.client.get(url, headers=headers).status_code, 304)
            data["items"][0]["config"]["sku_colors"]["7"] = "#AABBCC"
            changed = self.client.get(url, headers=headers)
            self.assertEqual(changed.status_code, 200)
            self.assertNotEqual(changed.headers["ETag"], first.headers["ETag"])
        with patch.object(http_api, "_current_web_user", return_value=None):
            self.assertEqual(self.client.get(url, headers=headers).status_code, 401)

    def test_roles(self):
        url = "/api/product/models/proof-library"
        with patch.object(http_api, "_current_web_user", return_value=None):
            self.assertEqual(self.client.get(url).status_code, 401)
        with patch.object(http_api, "_current_web_user", return_value={"id":7,"role":"customer"}):
            self.assertEqual(self.client.get(url).status_code, 403)
        with patch.object(http_api, "_current_web_user", return_value={"id":7,"role":"staff"}), \
             patch.object(proof, "catalog", return_value={"items":[]}), \
             patch.object(http_api, "_has_permission", return_value=False):
            self.assertEqual(self.client.get(url).get_json()["data"]["items"], [])
            self.assertEqual(self.client.post("/api/product/models/3/proof",json=self.body).status_code,403)

    def test_setting_audit_and_stale_update(self):
        db = MagicMock()
        cur = db.transaction.return_value.__enter__.return_value
        cur.fetchone.side_effect = [{"id":3,"spu_id":7,"sha256":"c"*64}, None]
        with patch.object(http_api, "_current_web_user", return_value={"id":7}), \
             patch.object(http_api, "_has_permission", return_value=True), \
             patch("src.channels.http_api.product_models.get_product_service") as service:
            service.return_value.db = db
            url = "/api/product/models/3/proof"
            result = self.client.post(url,json=self.body)
            self.assertEqual(result.get_json()["data"]["revision"],1)
            self.assertIn("system_setting_log",cur.execute.call_args.args[0])
            cur.fetchone.side_effect = [{"id":3,"spu_id":7,"sha256":"c"*64},
                                       {"setting_value":result.get_json()["data"]}]
            self.assertEqual(self.client.post(url,json=self.body).status_code,409)
