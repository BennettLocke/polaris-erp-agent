"""Exercise real queues using isolated SQLite DDL; no production DB or hardware."""
from contextlib import contextmanager
from pathlib import Path
import re
import sqlite3
import uuid

import pytest
from src.services.business import print_terminals as pt, price_labels as pl


class Cursor(sqlite3.Cursor):
    def execute(self, sql, args=()):
        return super().execute(sql.replace("%s","?").replace(" FOR UPDATE",""),args)


class Sandbox:
    def __init__(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = lambda cur,row:dict(zip([c[0] for c in cur.description],row))
        for name in ("018_price_labels.sql","021_print_terminals.sql","022_label_preferences.sql"):
            sql=(Path(__file__).parents[1]/"database/schema"/name).read_text(encoding="utf8")
            sql=re.sub(r",\s*(?:UNIQUE )?KEY [^\n;]+(?=\n\))","",sql)
            sql=re.sub(r",\s*UNIQUE KEY uq_label_line[^;]*?\n\)","\n)",sql)
            sql=re.sub("BIGINT (?:PRIMARY KEY AUTO_INCREMENT|AUTO_INCREMENT PRIMARY KEY)","INTEGER PRIMARY KEY",sql)
            sql=sql.replace("INSERT IGNORE","INSERT OR IGNORE").replace("NOW()","CURRENT_TIMESTAMP")
            self.conn.executescript(sql.replace(" ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",""))
        self.conn.executescript("""
        CREATE TABLE auth_user(id INTEGER PRIMARY KEY,display_name TEXT);
        INSERT INTO auth_user VALUES(7,'worker');
        CREATE TABLE sales_order(id INTEGER PRIMARY KEY, sales_no TEXT, status TEXT, print_status TEXT,
                                updated_at TEXT,customer_name_snapshot TEXT);
        INSERT INTO sales_order(id,sales_no,status) VALUES(5,'TEST','active');
        CREATE TABLE print_job(id INTEGER PRIMARY KEY,job_no TEXT,document_type TEXT,document_id INTEGER,
          template_id INTEGER,status TEXT,print_url TEXT,copies INTEGER,created_by_user_id INTEGER,
          created_at TEXT,updated_at TEXT,printed_at TEXT,printed_by_user_id INTEGER);
        """)

    @contextmanager
    def transaction(self):
        with self.conn:
            yield self.conn.cursor(factory=Cursor)

    def query(self, sql, args=()):
        with self.transaction() as c:
            return c.execute(sql,args).fetchall()


@pytest.fixture()
def db():
    return Sandbox()


def linked(db, name):
    code=pt.manage(db,7,dict(action="create",name=name))["code"]
    item=pt.pair(db,dict(code=code,machine=name))
    pt.poll(db,item["token"],dict(sales="Sales",label="USB"))
    with pytest.raises(PermissionError):
        pt.pair(db,dict(code=code,machine=name))
    return item


def test_expired(db, monkeypatch):
    code=pt.manage(db,7,dict(action="create",name="gone"))["code"]
    future=pt.clock()+601
    monkeypatch.setattr(pt,"clock",lambda:future)
    with pytest.raises(PermissionError):
        pt.pair(db,dict(machine="late",code=code))


def test_sales_isolation(db,monkeypatch):
    import logging
    monkeypatch.setattr("src.utils.get_logger",logging.getLogger)
    from src.engine.native_db import NativeDBClient
    db._ensure_print_tables=lambda:None
    db._operator_user_id=lambda x:x
    db._default_sales_print_template=lambda:dict(id=1,copies=1)
    db._ledger_no=lambda _:str(uuid.uuid4())
    def create(tid=None):
        return NativeDBClient.create_sales_print_task(db,5,operator_user_id=7,terminal_id=tid)["data"]["id"]
    a=linked(db,"Office")
    b=linked(db,"Warehouse")
    original=create()
    assert "task" not in pt.poll(db,b["token"],dict(sales="Sales",label="USB"))
    pt.manage(db,7,dict(action="defaults",label=b["id"],sales=b["id"],revision=0))
    second=create()
    third=create(1)
    queue=NativeDBClient.sales_print_task_list(db)["data"]["list"]
    assert [j["id"] for j in queue]==[original,third]
    assert NativeDBClient.sales_print_task_done(db,second)["code"]==404
    assert "task" not in pt.poll(db,a["token"],dict(sales="Sales",label="USB"))
    task=pt.poll(db,b["token"],dict(sales="Sales",label="USB"))["task"]
    assert task["sale"]==5
    assert "task" not in pt.poll(db,b["token"],dict(sales="Sales",label="USB"))
    receipt=dict(id=task["id"],claim=task["claim"],state="sent")
    with pytest.raises(ValueError):
        pt.poll(db,a["token"],receipt)
    for _ in range(2):
        assert pt.poll(db,b["token"],receipt)["accepted"]
    assert db.query("SELECT status FROM print_job WHERE id=%s",(second,))[0]["status"]=="printed"
    assert db.query("SELECT print_status FROM sales_order")[0]["print_status"]=="pending"


def test_label_routing(db,monkeypatch):
    a=linked(db,"A")
    b=linked(db,"B")
    pt.manage(db,7,dict(action="defaults",label=b["id"],sales=1,revision=0))
    secret=pl.configure(db,7,dict(pair=True,revision=0))["token"]
    pl.agent(db,secret,dict(ready=True,device="USB"))
    sku=dict(id=25,unit="套",price="12",title="测试")
    monkeypatch.setattr(pl,"catalog",lambda *args:[sku])
    monkeypatch.setattr(pl.layout,"render",lambda *_:b"image")
    body=dict(items=[dict(sku=sku,count=2)],key=str(uuid.uuid4()),device="USB",template=pl.layout.DEFAULT,revision=1)
    for _ in range(2):
        pl.submit(db,7,"worker",body)
    assert len(db.query("SELECT * FROM price_label_line"))==1
    assert not pl.agent(db,secret,dict(ready=True,device="USB"))
    assert "task" not in pt.poll(db,a["token"],dict(label="USB"))
    assert "task" not in pt.poll(db,b["token"],dict(label="Other"))
    task=pt.poll(db,b["token"],dict(label="USB"))["task"]
    assert task["copies"]==2
    receipt=dict(id=task["id"],claim=task["claim"],state="sent")
    pt.poll(db,b["token"],receipt)
    assert pl.history(db)[0]["lines"][0]["state"]=="sent"
    batch=pl.submit(db,7,"worker",dict(body,key=str(uuid.uuid4())))["id"]
    pl.cancel(db,batch,7,False)
    assert "task" not in pt.poll(db,b["token"],dict(label="USB"))
    pl.submit(db,7,"worker",dict(body,key=str(uuid.uuid4()),terminal_id=1))
    assert pl.agent(db,secret,dict(ready=True,device="USB"))["copies"]==2


def test_revoke_and_timeout(db,monkeypatch):
    a=linked(db,"B")
    pt.manage(db,7,dict(action="test",id=a["id"],kind="label"))
    with pytest.raises(ValueError):
        pt.manage(db,7,dict(action="revoke",id=a["id"]))
    task=pt.poll(db,a["token"],dict(label="USB"))["task"]
    assert task["calibration"]
    future=pt.clock()+181
    monkeypatch.setattr(pt,"clock",lambda:future)
    assert pt.manage(db,7,dict(action="settings"))["jobs"][0]["state"]=="unknown"
    assert "task" not in pt.poll(db,a["token"],dict(label="USB"))
    pt.manage(db,7,dict(action="revoke",id=a["id"]))
    with pytest.raises(PermissionError):
        pt.poll(db,a["token"],dict(label="USB"))


def add_batch(db,monkeypatch,terminal,groups):
    rows=[dict(id=i,spu=group,title="商品",unit="套",price="15") for i,group in enumerate(groups,1)]
    monkeypatch.setattr(pl,"catalog",lambda *args:rows)
    monkeypatch.setattr(pl.layout,"render",lambda t,item:bytes([item["id"]]))
    body=dict(key=str(uuid.uuid4()),device="USB",template=pl.layout.DEFAULT,terminal_id=terminal["id"],
              revision=0,items=[dict(sku=s,count=1+(s["id"]==3)) for s in rows])
    return pl.submit(db,7,"worker",body)["id"]


def test_grouped_delivery(db,monkeypatch):
    a=linked(db,"labels")
    b=linked(db,"other")
    batch=add_batch(db,monkeypatch,a,[1]*8+[2]*5+[3]*4)
    add_batch(db,monkeypatch,a,[1,1])
    for expected in (8,5,4,2):
        task=pt.poll(db,a["token"],dict(label="USB",label_protocol=2))["task"]
        assert len(task["pages"])==expected
        if expected==8:
            assert [p["copies"] for p in task["pages"]]==[1,1,2,1,1,1,1,1]
            assert [p["image"] for p in task["pages"]]==[pl.png(bytes([i])) for i in range(1,9)]
        receipt=dict(claim=task["claim"],id=task["id"],state="sent",message="OK")
        with pytest.raises(ValueError):
            pt.poll(db,b["token"],receipt)
        for _ in range(2):
            assert pt.poll(db,a["token"],receipt)["accepted"]
    assert not pt.poll(db,a["token"],dict(label="USB",label_protocol=2)).get("task")
    assert all(l["state"]=="sent" for l in pl.history(db,batch)[0]["lines"])
    assert len(db.query("SELECT DISTINCT claim_id FROM print_dispatch"))==4
    jobs = pt.manage(db,7,dict(action="settings"))["jobs"]
    assert len(jobs)==4 and not any("claim_id" in job for job in jobs)
    with db.transaction() as c:
        assert pl.preferred_terminal(c,7)==a["id"] and pl.preferred_terminal(c,8) is None
    pl.remember_terminal(db,7,b["id"])
    with db.transaction() as c:
        assert pl.preferred_terminal(c,7)==b["id"] and pl.preferred_terminal(c,8) is None
        assert pt.preferences(c)["sales_id"]==1


def test_legacy_and_unknown(db,monkeypatch):
    a=linked(db,"labels")
    batch=add_batch(db,monkeypatch,a,[1,1,1])
    old=pt.poll(db,a["token"],dict(label="USB"))["task"]
    assert "pages" not in old and old["image"]
    new=pt.poll(db,a["token"],dict(label="USB",label_protocol=2))["task"]
    assert len(new["pages"])==2
    pt.poll(db,a["token"],dict(claim=new["claim"],id=new["id"],state="unknown"))
    assert [l["state"] for l in pl.history(db,batch)[0]["lines"]]==["sending","unknown","unknown"]
    assert "task" not in pt.poll(db,a["token"],dict(label="USB",label_protocol=2))
    pt.poll(db,a["token"],dict(claim=new["claim"],id=new["id"],state="sent"))
    assert [l["state"] for l in pl.history(db,batch)[0]["lines"]]==["sending","sent","sent"]
