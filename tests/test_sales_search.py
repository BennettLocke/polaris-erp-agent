"""Exercise the actual card queries, not just the keyword parser."""
import sqlite3
import unittest
from unittest.mock import patch

from src.engine.native_db import NativeDBClient


class SalesSearchTests(unittest.TestCase):
    def setUp(self):
        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        self.conn = conn
        conn.row_factory = sqlite3.Row
        conn.executescript("""
            CREATE TABLE auth_user(id, display_name, username);
            CREATE TABLE warehouse(id, name);
            CREATE TABLE product_sku(id, main_image_url);
            CREATE TABLE sales_order(id,sales_no,customer_name_snapshot,customer_id,status,pay_status,
                sales_at,created_by_user_id,canceled_by_user_id,deleted_by_user_id);
            CREATE TABLE sales_order_item(sales_order_id,line_no,title_snapshot,color_snapshot,
                sku_no_snapshot,quantity DEFAULT 1,sku_id,warehouse_id);
            INSERT INTO sales_order VALUES
            (1,'SO123','锦华',1,'active','paid','2026-12-12',1,NULL,NULL),
            (2,'SO234','锦华',1,'active','unpaid','2026-12-13',1,NULL,NULL),
            (3,'SO345','老客户',2,'active','paid','2026-11-14',1,NULL,NULL),
            (4,'SO456','锦华',1,'deleted','paid','2026-12-15',1,NULL,NULL);
            INSERT INTO sales_order_item(sales_order_id,line_no,title_snapshot,color_snapshot,sku_no_snapshot) VALUES
            (1,1,'【喜悦】三小盒','红色','A1'),
            (1,2,'【喜悦】半斤','黄色','B1'),
            (2,1,'【喜悦】二三两','咖色','C1'),
            (2,2,'【喜悦】十小盒','黑色','C2'),
            (2,3,'【喜悦】三小盒','黄色','SJ1959'),
            (3,1,'【喜悦】 3小盒','黄色','D1'),
            (3,2,'【喜悦】六小盒','蓝色','D2'),
            (3,3,'【喜悦】一斤盒','白色','D3'),
            (4,1,'【喜悦】三小盒','黄色','E1');
        """)
        self.db = object.__new__(NativeDBClient)
        self.db._ensure_operator_columns = self.db._ensure_sales_delete_columns = lambda: None
        self.db.query = lambda sql, args: [dict(row) for row in conn.execute(sql.replace("%s","?"), args)]

    def test_processing_history_without_catalog_rows(self):
        self.conn.executescript("""
            ALTER TABLE sales_order_item ADD COLUMN note;
            ALTER TABLE sales_order_item ADD COLUMN price_source;
            UPDATE sales_order_item SET title_snapshot='厂里烫金泡袋',sku_id=788,
                sku_no_snapshot='SJ1510' WHERE sales_order_id=1 AND line_no=1;
            UPDATE sales_order_item SET title_snapshot='包茶 · 按斤计价',sku_id=0,
                sku_no_snapshot='',quantity=2.5,price_source='making',note='分装',color_snapshot=NULL
                WHERE sales_order_id=1 AND line_no=2;
        """)
        cards, total = self.db.sales_cards("包茶")
        assert total == 1
        old, tea = cards[0]["products"]
        assert old["title"] == "厂里烫金泡袋"
        assert tea["spec"] == "分装" and tea["quantity"] == "2.5"

    def test_color_on_same_line(self):
        for q in ["喜悦3小盒黄", "黄色喜悦三小盒", "喜悦黄色3小盒", "喜悦 三小盒 黄色", "3小盒黄色", "【喜悦】（３小盒）黄"]:
            with self.subTest(q=q):
                cards,total = self.db.sales_cards(q)
                self.assertEqual(total,2)
                self.assertEqual([r["id"] for r in cards],[2,3])
                self.assertEqual([p.get("search_hit",False) for p in cards[0]["products"]],[False,False,True])

    def test_aliases_and_customer(self):
        for term in ["2两", "3两", "三两", "二两", "二三两"]:
            self.assertEqual(self.db.sales_cards("喜悦"+term+"咖")[1],1)
        for term in ["锦华 喜悦3小盒 黄色","锦华 喜悦 半斤 红色","喜悦6小盒蓝","喜悦10小盒黑","喜悦1斤","SJ1959","SO234"]:
            self.assertEqual(self.db.sales_cards(term)[1],0 if "半斤" in term else 1,term)
        self.assertEqual(self.db.sales_cards("锦华")[1],2)
        self.assertEqual(self.db.sales_cards("喜悦黄")[1],3)
        self.assertEqual(self.db.sales_cards("喜悦3小盒")[1],3)
        self.assertEqual(self.db.sales_cards("喜悦3小盒%")[1],0)

    def test_filters_and_count_before_page(self):
        q = "喜悦3小盒黄色"
        page,total = self.db.sales_cards(q,page_size=1,page=2)
        self.assertEqual((total,page[0]["id"]),(2,3))
        for kwargs,expected in [({"status_filter":"deleted"},4),({"customer_id":2},3),
                                ({"pay_status":"unpaid"},2),({"date_to":"2026-11-30"},3)]:
            cards,total = self.db.sales_cards(q,**kwargs)
            self.assertEqual((total,cards[0]["id"]),(1,expected))
        self.assertEqual(self.db.sales_cards("")[1],3)

    def test_raw_query_reaches_sales_service(self):
        from src.channels import http_api as api
        keyword = "百鑫 喜悦3小盒 黄"
        with api.app.test_request_context("/api/sales/cards", query_string={"keyword":keyword}), \
             patch.object(api,"_db_sales_cards",return_value=([],0)) as cards:
            api.sales_cards()
            self.assertEqual(cards.call_args.args[0],keyword)
