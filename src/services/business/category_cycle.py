"""Shared, on-demand category order. No visitor data is used to select a page."""
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
import hashlib
import json
import re

from src.engine.native_db import _first_image, _normalize_public_image_url


BEIJING = timezone(timedelta(hours=8))


def current_slot(now=None):
    local = (now or datetime.now(timezone.utc)).astimezone(BEIJING)
    return (local.toordinal() - 1) * 4 + sum(local.hour >= h for h in (9, 12, 17))


def scheduled_digit(slot):
    week, index = divmod(slot, 28)
    day, phase = divmod(index, 7)
    if phase in (2, 5):
        return None
    return (week * 3 + day * 5 + phase - (phase > 2) - (phase > 5)) % 10


def rank(codes, history, views, slot):
    # A round ends only when every listed member of that digit has led once.
    groups = defaultdict(list)
    for spu, code in codes.items():
        digit = int(code[-1]) if code and code[-1] in "0123456789" else spu % 10
        groups[digit].append(spu)
    if not groups:
        return []
    def score(spu):
        count, last = history.get(spu, (0, -1))
        return count, views.get(spu, 0), last, codes[spu], spu

    queues = {}
    for digit, members in groups.items():
        least = min(score(s)[0] for s in members)
        waiting = [s for s in members if score(s)[0] == least]
        if len(waiting) > 1:
            previous = max(members, key=lambda s: score(s)[2])
            if score(previous)[2] >= 0 and previous in waiting:
                waiting.remove(previous)
        leader = min(waiting, key=score)
        queues[digit] = deque([leader] + sorted((s for s in members if s != leader), key=score))

    def compensation(digit):
        members = groups[digit]
        return (sum(history.get(s, (0, -1))[0] for s in members) / len(members),
                sum(views.get(s, 0) for s in members) / len(members),
                history.get(queues[digit][0], (0, -1))[1], -len(members), digit)

    start = scheduled_digit(slot)
    if start not in groups:
        start = min(groups, key=compensation)
    digits = sorted(groups, key=lambda d: (d - start) % 10)
    result = []
    while len(result) < len(codes):
        for d in digits:
            if queues[d]:
                result.append(queues[d].popleft())
    return result


def enabled(db):
    row = db.query("SELECT enabled FROM mini_category_cycle_config WHERE id=1")
    return bool(row and row[0]["enabled"])


def eligible(db, category):
    where, args = db._sku_where(status=0, category_id=category, listed_only=True)
    return [int(row["id"]) for row in db.query(
        f"SELECT DISTINCT sp.id FROM product_sku s JOIN product_spu sp ON sp.id=s.spu_id WHERE {where}", args)]


def card_codes(db, ids):
    # Same primary variant as grouped_products_by_ids, including SPU cover priority.
    rows = db.query(f"""
        SELECT s.spu_id,s.sku_no,s.main_image_url,s.detail_image_urls,
               (SELECT pm.url FROM product_media pm
                WHERE pm.spu_id=s.spu_id AND pm.sku_id IS NULL AND pm.media_type='main_image'
                  AND pm.is_active=1 ORDER BY pm.sort_order,pm.id DESC LIMIT 1) AS cover
        FROM product_sku s WHERE s.spu_id IN ({','.join(['%s'] * len(ids))})
          AND s.status='active' AND s.is_listed=1 AND s.deleted_at IS NULL
        ORDER BY s.spu_id,s.color,s.id""", ids)
    codes, covered = {}, set()
    for row in rows:
        spu = int(row["spu_id"])
        if spu in covered:
            continue
        code = str(row["sku_no"] or "").strip()
        codes.setdefault(spu, code)
        if (_normalize_public_image_url(row["cover"]) or
                _normalize_public_image_url(row["main_image_url"] or _first_image(row["detail_image_urls"]))):
            codes[spu] = code
            covered.add(spu)
    return codes


def snapshot(db, category, slot):
    rows = db.query("SELECT order_json FROM mini_category_cycle WHERE category_id=%s AND slot=%s",
                    (category, slot))
    return json.loads(rows[0]["order_json"]) if rows else []


def generate(db, category, ids, slot):
    history = {int(row["first_spu"]): (int(row["n"]), int(row["last_slot"])) for row in db.query(
        """SELECT first_spu,COUNT(*) n,MAX(slot) last_slot FROM mini_category_cycle
           WHERE category_id=%s AND slot<%s GROUP BY first_spu""", (category, slot))}
    views = {int(row["spu_id"]): int(row["points"]) for row in db.query(
        """SELECT spu_id,SUM(seen + top_six + 2 * top_one) points FROM mini_category_view
           WHERE category_id=%s AND slot>=%s AND slot<%s GROUP BY spu_id""", (category, slot - 120, slot))}
    order = rank(card_codes(db, ids), history, views, slot)
    if not order:
        return []
    # Concurrent first requests must all read the same winning insert.
    db.execute("""INSERT IGNORE INTO mini_category_cycle (category_id,slot,order_json,first_spu)
                  VALUES (%s,%s,%s,%s)""", (category, slot, json.dumps(order), order[0]))
    db.execute("DELETE FROM mini_category_view WHERE slot<%s LIMIT 2000", (slot - 120,))
    return snapshot(db, category, slot)


def category_page(db, category, page, size, pinned, cursor):
    if not enabled(db) or not db.query(
            """SELECT id FROM product_category WHERE id=%s AND is_enabled=1
               AND product_type IN ('gift_box','bag')""", (category,)):
        return None
    local = datetime.now(BEIJING)
    now = current_slot(local)
    until = local.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(hours=(9, 12, 17, 24)[now % 4])
    ids = eligible(db, category)
    slot = pinned if page > 1 and now - 4 <= pinned <= now else now
    order = snapshot(db, category, slot)
    if not order and slot != now:
        slot, order = now, snapshot(db, category, now)
    if not order and ids:
        order = generate(db, category, ids, slot)
    live = set(ids)
    if slot == now and order and live.difference(order):
        # Newly listed products join at the end without shifting active cursors.
        with db.transaction() as cur:
            cur.execute("SELECT order_json FROM mini_category_cycle WHERE category_id=%s AND slot=%s FOR UPDATE",
                        (category, slot))
            order = json.loads(cur.fetchone()["order_json"])
            order.extend(sorted(live.difference(order)))
            cur.execute("UPDATE mini_category_cycle SET order_json=%s WHERE category_id=%s AND slot=%s",
                        (json.dumps(order), category, slot))
    valid = [(i, spu) for i, spu in enumerate(order) if spu in live]
    offset = (page - 1) * size
    if page > 1 and pinned == slot and cursor > 0:
        offset = sum(i < cursor for i, _ in valid)
    batch = valid[offset:offset + size]
    items, total = db.grouped_products_by_ids([s for _, s in batch], len(valid))
    positions = {s: i for i, s in batch}
    for item in items:
        item["cycle_position"] = positions[int(item["spu_id"])]
    return items, total, {"cycle_ttl": max(1, int((until - local).total_seconds())), "cycle_slot": slot, "cycle_cursor": batch[-1][0]+1 if batch else 0,
                          "cycle_more": offset + size < total}


def record(db, category, slot, visitor, events):
    if (not isinstance(visitor, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{12,64}", visitor)
            or not isinstance(events, list) or not 1 <= len(events) <= 40
            or not current_slot() - 4 <= slot <= current_slot()):
        return False
    order = snapshot(db, category, slot)
    rows = []
    digest = hashlib.sha256(f"{category}:{slot}:{visitor}".encode()).digest()[:16]
    for event in events:
        if not isinstance(event, dict):
            return False
        index = event.get("position")
        if type(index) is not int or not 0 <= index < len(order):
            return False
        seen, click = int(event.get("seen") is True), int(event.get("click") is True)
        if not (seen or click):
            return False
        rows.append((category, slot, order[index], digest, seen, seen * (index < 6), seen * (index == 0), click))
    with db.transaction() as cur:
        cur.executemany("""INSERT INTO mini_category_view
           (category_id,slot,spu_id,visitor,seen,top_six,top_one,clicked)
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
           ON DUPLICATE KEY UPDATE seen=GREATEST(seen,VALUES(seen)),top_six=GREATEST(top_six,VALUES(top_six)),
           top_one=GREATEST(top_one,VALUES(top_one)),clicked=GREATEST(clicked,VALUES(clicked))""", sorted(rows))
    return True
