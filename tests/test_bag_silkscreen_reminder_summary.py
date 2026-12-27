import json
from datetime import datetime
from unittest.mock import patch

import pytest

from src.channels import http_api as http
from src.services.business import bag_print as bag
from tests.test_bag_print import Store


PATH = "/api/workflow/orders/bag-silkscreen-reminder-summary"
TOKEN = {"X-SJ-Agent-Token": "read-test"}
START = "2026-12-23 08:30:00"
END = "2026-12-24 08:30:00"
ARGS = dict(slot="morning", morning_time="08:30", as_of=END.replace(" ", "T"))


@pytest.fixture
def api(monkeypatch):
    db = Store()
    db.db.executescript("""
        CREATE TABLE workflow_order(id INTEGER PRIMARY KEY, color_snapshot TEXT);
        INSERT INTO workflow_order VALUES (1, '红'), (2, ' 墨绿 '), (3, NULL);
    """)
    monkeypatch.setenv("SJAGENT_AGENT_READ_TOKEN", "read-test")
    monkeypatch.setattr(http, "_native_db", lambda: db)
    monkeypatch.setattr(http, "_current_web_user", lambda: None)
    yield http.app.test_client(), db
    db.db.close()


def create(db, at="2026-11-01 00:00:00", color="", source=None):
    values = bag.validate(dict(customer_name="茶庄", bag_spec="礼盒", qty=20, color_name=color))
    with db.transaction() as cur:
        return bag._persist(cur, None, dict(values, source_workflow_order_id=source), [], "create", 1, at)


def advance(db, oid, action, at):
    revision = bag.public(db.query("SELECT * FROM bag_print_workorders WHERE id=%s", (oid,))[0])["revision"]
    with patch.object(bag, "datetime") as clock:
        clock.now.return_value = datetime.fromisoformat(at)
        bag.change(db, oid, dict(action=action, revision=revision), 1, "advance")


def fetch(client, **params):
    response = client.get(PATH, query_string={**ARGS, **params}, headers=TOKEN)
    assert response.status_code == 200
    return response.json["reminder"]


def test_cycle_withdraw_replay_and_one_step(api):
    client, db = api
    for at in (START, "2026-12-23 23:59:59", "2026-12-24 00:00:00", END):
        advance(db, create(db), "complete", at)
    advance(db, 3, "withdraw", END)
    advance(db, 4, "withdraw", END)
    advance(db, 4, "complete", END)
    advance(db, 2, "withdraw", "2026-12-24 08:30:01")
    advance(db, create(db), "start", START)
    advance(db, create(db), "cancel", START)
    create(db, "2026-12-24 08:30:01")
    result = fetch(client)
    assert result["cycle_made"] == 2
    assert result["unmade_total"] == 2
    assert [item["id"] for item in result["unmade_items"]] == [3, 5]
    assert fetch(client, as_of="2026-12-24 08:30:01")["cycle_made"] == 1


def test_colors_quantities_and_oldest_first(api):
    client, db = api
    create(db, color="蓝", source=1)
    create(db, color="  ", source=2)
    create(db, source=3)
    create(db, at="2025-01-01 00:00:00")
    db.db.execute("UPDATE bag_print_workorders SET qty=10.25 WHERE id=1")
    db.db.execute("UPDATE bag_print_workorders SET qty='3.50套' WHERE id=2")
    for _ in range(16):
        create(db)
    result = fetch(client, scope="bag_only")
    assert result["unmade_total"] == 20
    items = result["unmade_items"]
    assert [i["id"] for i in items] == [4, 1, 2, 3, *range(5, 16)]
    assert items[1] == dict(id=1, customer_name="茶庄", goods_name="礼盒", color="蓝", quantity="10.25")
    assert items[2]["quantity"] == "3.50套"
    assert [i["color"] for i in items[:4]] == ["", "蓝", "墨绿", ""]


@pytest.mark.parametrize("slot,hour,start", [
    ("morning", "08", START), ("evening", "18", END),
    ("night", "22", END), ("night", "01", START),
])
def test_empty_and_slots(api, slot, hour, start):
    client, _ = api
    at = f"2026-12-24 {hour}:30:00"
    assert fetch(client, slot=slot, as_of=at) == dict(
        slot=slot, cycle_start=start, as_of=at, cycle_made=0, unmade_total=0, unmade_items=[])


def test_read_auth(api, monkeypatch):
    client, _ = api
    for headers in ({}, {"X-SJ-Agent-Token": "wrong"}):
        assert client.get(PATH, headers=headers).status_code == 401
    response = client.get(PATH, headers={"Authorization": "Bearer read-test"}, query_string=ARGS)
    assert response.json == dict(ok=True, scope="bag_only", date="2026-12-24",
                                 generated_at=response.json["generated_at"], reminder=fetch(client))
    assert client.get("/api/bag-print-orders", headers=TOKEN).status_code == 401
    assert client.post(PATH, headers=TOKEN).status_code == 405
    monkeypatch.delenv("SJAGENT_AGENT_READ_TOKEN")
    assert client.get(PATH, headers=TOKEN).status_code == 401


@pytest.mark.parametrize("key,value", [
    ("slot", "noon"), ("morning_time", "24:00"), ("scope", "all"), ("scope", "uv_only"),
    ("as_of", "2026-02-30T08:30:00"), ("date", "2026-12-23"),
])
def test_invalid_args(api, key, value):
    client, _ = api
    response = client.get(PATH, headers=TOKEN, query_string={**ARGS, key: value})
    assert response.status_code == 400
    assert response.json == dict(ok=False, error=f"invalid_{key}")


def test_sync_does_not_recount_done_or_revive_canceled_without_sync(api):
    client, db = api
    old = create(db)
    advance(db, old, "complete", START)
    reopened = create(db)
    advance(db, reopened, "cancel", START)
    with db.transaction() as cur:
        for oid, state in [(old, "done"), (reopened, "waiting")]:
            events = db.query("SELECT events_json FROM bag_print_workorders WHERE id=%s", (oid,))[0]
            bag._persist(cur, oid, {"status": state}, json.loads(events["events_json"]), "source_sync", 1, END)
    assert fetch(client, as_of="2026-12-24 08:29:59")["unmade_total"] == 0
    result = fetch(client)
    assert result["cycle_made"] == 0
    assert [item["id"] for item in result["unmade_items"]] == [reopened]
