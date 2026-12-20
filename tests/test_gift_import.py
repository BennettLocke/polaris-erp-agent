import io
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image

from src.services.business import gift_import as g, gift_vision as v
from src.services.business.gift_worker import payload


class GiftTest(unittest.TestCase):
    def test_series_and_palette_variants(self):
        def run(last_series, last_palette):
            labels = [("喜悦 - XIYUE",["红色","黄色"]),("喜悦",["黄","红"]),(last_series,last_palette)]
            data = dict(photos=[dict(i=i,sha=str(i)) for i in range(3)],
                        settings=g.normalize_settings(dict(series="喜悦")))
            def read(buf,prompt):
                name,palette = labels[int(buf)]
                return {"系列":name,"全部颜色":palette,"状态":"合盖","款式":"半斤",
                        "尺寸":"35x22.3x7.2cm","装箱":"24套/件"}
            with tempfile.TemporaryDirectory() as root,patch.object(v,"ask",read):
                directory = Path(root)
                for i in range(3):
                    (directory/f"{i}.view").write_text(str(i))
                v.recognize(data,directory,[],lambda _:None)
            self.assertEqual(data["form"]["title"],"【喜悦】半斤")
            self.assertEqual(set(data["palette"]),{"红色","黄色"})
            self.assertIn("开盒图与颜色表未一一对应",data["notes"])
            return [n for n in data["notes"] if "系列" in n or n.startswith("颜色表")]

        for palette in (["红色/黄色"],"黄／红",["黄、红色"],"红色，黄色"):
            self.assertEqual(run("喜悦-XIYUE",palette),[])
        for series in ("喜悦-典藏","喜悦2","墨香","喜悦-OTHER"):
            self.assertTrue(any("系列" in n for n in run(series,["红色/黄色"])))
        for palette in (["红色"],"红色/蓝色","红色/黄色/蓝色"):
            self.assertIn("颜色表缺失或不一致",run("喜悦",palette))

    def test_case_pack_labels(self):
        for label in ("24套/件","24 套／件","装箱：1件24套","每件24个","一件装24套","24套/箱"):
            self.assertEqual(v.case_pack(label),24,label)
        for label in ("24","2件24套","24套","12套/件或24套/件","0套/件"):
            self.assertIsNone(v.case_pack(label),label)
        self.assertFalse(g.normalize_settings({"series":"喜悦"})["one_case"])

    def test_manual_series(self):
        for value in ("喜悦", " 【喜悦】 ", "【【喜悦】】"):
            settings = g.normalize_settings(dict(series=value, prices={"1":99}))
            self.assertEqual(settings["series"], "喜悦")
            self.assertNotIn("prices", settings)
        for value in (None, " ", "【】", "喜悦】半斤", "【喜悦】【开物】", "<>"):
            with self.assertRaisesRegex(ValueError,"系列"):
                g.normalize_settings(dict(series=value))

    def test_only_one_gift_per_task(self):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream,"w") as z:
            z.writestr("半斤/1.jpg", b"abc")
            z.writestr("三两/1.jpg", b"xyz")
        with tempfile.TemporaryDirectory() as root,patch.object(g,"ROOT",Path(root)):
            with self.assertRaisesRegex(ValueError,"一款"):
                g.create(None,1,[SimpleNamespace(filename="test.zip",stream=stream)],[],
                         dict(series="喜悦"),"sample-request")
            self.assertEqual(list(Path(root).iterdir()),[])

    def test_dimension_units(self):
        self.assertEqual(v.dimensions("35 × 22.3 × 7.2 cm"), (350,223,72))
        self.assertEqual(v.dimensions("350x223x72毫米"), (350,223,72))
        self.assertIsNone(v.dimensions("350x223x72"))
        self.assertFalse(v.valid_box({"状态":"合盖","框":[0,0,1000,1000]}))

    def test_zip_and_order(self):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream,"w") as z:
            z.writestr("礼盒/10.png", b"abc")
            z.writestr("礼盒/2.jpg", b"xyz")
        files = [SimpleNamespace(filename="test.zip",stream=stream)]
        self.assertEqual(sorted([p for p,_ in g.inputs(files,[])],key=g.natural),["礼盒/2.jpg","礼盒/10.png"])

    def test_review_and_publish(self):
        cats = [dict(id=1,name="半斤礼盒")]
        photos = [dict(i=i,w=300,h=500,sha=str(i)) for i in [1,2]]
        data = dict(photos=photos,settings=g.normalize_settings(
            dict(series="【手填】",one_case=True,price=28,cover="黄色",prices={"1":99},supplier=7,cost_price="15.50")))
        def ask(buf,prompt):
            if prompt==v.CHECK:
                return {"完整开盒":True,"文字残留":False,"视觉色":"黄色"}
            return {"系列":"喜悦 - XIYUE" if buf==b"2" else "喜悦","款式":"半斤","装箱":"24套/件","尺寸":"35x22x7 cm","状态":"打开",
                    "全部颜色":["红","黄"] if buf==b"2" else ["红色/黄色"],"颜色":"黄" if buf==b"2" else "红","框":[10,200,980,760]}
        with tempfile.TemporaryDirectory() as root,patch.object(v,"ask",ask),patch.object(v,"lid",lambda _: "红色"):
            d = Path(root)
            for i in ("1","2"):
                Image.new("RGB",(300,500)).save(d/i,"JPEG")
                (d/(i+".view")).write_bytes(i.encode())
            v.recognize(data,d,cats,lambda _:None)
        self.assertFalse(data["notes"])
        g.validate(data,cats)
        f = data["form"]
        self.assertEqual(f["rows"][0]["i"],2)
        self.assertEqual([r["cost_price"] for r in f["rows"]],[15.5,15.5])
        f["rows"][1]["cost_price"]="16.25"
        g.validate(data,cats)
        saved = payload(f,1,["yellow.jpg","red.jpg"],["1.jpg","2.jpg"])
        self.assertEqual(saved["default_supplier_id"],7)
        self.assertEqual([s["unit"]["new_0"]["cost_price"] for s in saved["base"].values()],[15.5,16.25])
        self.assertEqual(saved["title"],"【手填】半斤")
        self.assertEqual([r["price"] for r in f["rows"]],[28,28])
        self.assertEqual(saved["base"]["new_0"]["images"],saved["main_images"][0])
        self.assertEqual(saved["dimensions_mm"],[350,220,70])
        self.assertEqual(saved["purchase_policy"],"one_case")
        self.assertEqual(saved["simple_desc"],"规格24套/件")
        self.assertEqual([s["min_purchase_qty"] for s in saved["base"].values()],[24,24])
        for change,expected in [({"pack":36},36),({"one_case":False},1)]:
            result=payload({**f,**change},1,["1","2"],[])
            self.assertEqual(result["base"]["new_0"]["min_purchase_qty"],expected)
            self.assertEqual(result["purchase_policy"],"one_case" if expected==36 else "order_qty")
        legacy={**f,"minimum":6}
        legacy.pop("one_case")
        self.assertEqual(payload(legacy,1,["1","2"],[])["base"]["new_0"]["min_purchase_qty"],6)
        for change in ({"pack":0},{"one_case":"false"}):
            with self.assertRaises(ValueError):
                g.validate({**data,"form":{**f,**change}},cats)
        for invalid in (dict(rect=[0,0,301]),dict(color="红色"),dict(price=0),dict(i=1)):
            old=f["rows"][0]
            f["rows"][0]={**old,**invalid}
            with self.assertRaises(ValueError):
                g.validate(data,cats)
            f["rows"][0]=old
