"""Preview or atomically rename legacy rock-tea bags in sjagent_core."""
import argparse
from collections import Counter, defaultdict
from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3
import sys

import pymysql

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from src.engine.bag_names import INSERT_ALIAS, alias_changes, bag_aliases
from src.engine.native_db import NativeDBClient

OLD = re.compile(r"长款?泡袋|(?<![\d.])15CM泡袋")
PROTECTED = {"红茶袋", "短泡袋", "宽版", "宽版泡袋"}
DEFAULT = "15cm泡袋"
TALL = "16cm泡袋"
AUDITED_TALL = {f"SJ{i}" for i in range(1992, 2002)}


def connection(sqlite, apply):
    if sqlite:
        db = sqlite3.connect(Path(sqlite).resolve().as_uri() + ("?mode=rw" if apply else "?mode=ro"), uri=True)
        db.row_factory = sqlite3.Row
        return db
    config = NativeDBClient().db_config.copy()
    if config.pop("name") != "sjagent_core":
        raise ValueError("仅允许 sjagent_core")
    return pymysql.connect(**config, database="sjagent_core", cursorclass=pymysql.cursors.DictCursor,
                           autocommit=False)


def plan(select):
    sizes = defaultdict(set)
    for item in select("SELECT code,data_json FROM bag_import_item WHERE status='committed'"):
        data = json.loads(item["data_json"])
        dims = data.get("dimensions_mm")
        if data.get("spu_id") and dims:
            sizes[int(data["spu_id"])].add((item["code"], dims["width"], dims["height"]))

    changes = []
    skipped = defaultdict(list)
    preserved = defaultdict(list)
    groups = defaultdict(list)
    rows = select("""SELECT p.id AS spu_id,p.title,p.size_label,p.series,p.deleted_at AS spu_deleted,
                     s.id,s.sku_no,s.bag_type,s.search_text,s.deleted_at,s.color
                     FROM product_spu p JOIN product_sku s ON s.spu_id=p.id
                     WHERE p.title LIKE %s OR p.title LIKE %s OR p.title LIKE %s
                     OR p.title LIKE %s OR p.title LIKE %s ORDER BY p.id,s.id""",
                  ("%长泡袋%", "%长款泡袋%", "%15CM泡袋%", "%宽版泡袋%", "%短泡袋%"))
    for row in rows:
        groups[row["spu_id"]].append(row)
    for spu_id, siblings in groups.items():
        active = []
        for row in siblings:
            if row["spu_deleted"] is not None or row["deleted_at"] is not None:
                skipped["已软删"].append(row["sku_no"])
            else:
                active.append(row)
        if not active:
            continue
        row = active[0]
        code, title, kind = row["sku_no"], row["title"], row["bag_type"]
        if len(active) > 1:
            skipped["多规格需复核"].extend(s["sku_no"] for s in active)
            continue
        if kind in PROTECTED or "宽版泡袋" in title or "短泡袋" in title:
            conflict = kind == "红茶袋" and OLD.search(title)
            skipped["红茶袋" if conflict else "宽版或短泡袋"].append(code)
            continue
        if not OLD.search(title):
            continue
        evidence = sizes[spu_id]
        if evidence == {(code, 55, 160)}:
            label = TALL
        elif not evidence or evidence == {(code, 55, 150)}:
            label = DEFAULT
        else:
            raise ValueError(f"{code} 导入尺寸或编号冲突，请先复核 {evidence}")
        if code in AUDITED_TALL and label != TALL:
            raise ValueError(f"{code} 缺少已核对的 55×160 导入证据")
        new_title = OLD.sub(label, title)
        size = row["size_label"] or ""
        new_size = OLD.sub(label, size) if OLD.search(size) else re.sub(r"^【[^】]+】", "", new_title)
        if len(new_size) > 80 or len(new_title) > 160:
            raise ValueError(f"{code} 规格或标题超过字段长度")
        search = row["search_text"] or ""
        new_search = OLD.sub(label, search) if OLD.search(search) else f"{new_title} {search}".strip()
        new_kind = kind
        if OLD.fullmatch(kind or "") or kind in (DEFAULT, TALL):
            new_kind = label
        else:
            preserved[str(kind) if kind else "空值"].append(code)

        def change(table, pk, before, after):
            if before != after:
                changes.append(dict(table=table, pk=pk, group=label, code=code, before=before, after=after))

        change("product_spu", spu_id, dict(title=title, size_label=row["size_label"]),
               dict(title=new_title, size_label=new_size))
        change("product_sku", row["id"], dict(search_text=row["search_text"], bag_type=kind),
               dict(search_text=new_search, bag_type=new_kind))
        existing = select("SELECT * FROM product_alias WHERE target_type='sku' AND target_id=%s", (row["id"],))
        spoken = "".join(filter(None, (row["series"], size, row["color"]))) if size else ""
        names = [title, re.sub(r"^【[^】]+】", "", title), spoken, *bag_aliases(new_title, label)]
        for alias, key, prior in alias_changes(existing, filter(None, names)):
            if label == TALL and re.search(r"15(?:cm|厘米)", key):
                continue
            if prior:
                change("product_alias", prior["id"], {"is_enabled": 0}, {"is_enabled": 1})
            else:
                change("product_alias", None, None, dict(target_id=row["id"], alias=alias, normalized_alias=key))

    for row in select("SELECT setting_value FROM system_setting WHERE setting_key='product_basic'"):
        raw = row["setting_value"]
        setting = json.loads(raw)
        types = setting.get("bag_types")
        if types is None:
            continue  # Runtime defaults already include both labels.
        if not isinstance(types, list) or not all(isinstance(t, str) for t in types):
            raise ValueError("product_basic.bag_types 格式错误")
        updated = list(dict.fromkeys([DEFAULT if OLD.fullmatch(t) else t for t in types] + [DEFAULT, TALL]))
        if updated != types:
            setting["bag_types"] = updated
            changes.append(dict(table="system_setting", pk="product_basic", group="配置", code=None,
                                before=dict(setting_value=raw),
                                after=dict(setting_value=json.dumps(setting, ensure_ascii=False))))
    return changes, skipped, preserved


def migrate(db, apply=False, snapshot=None):
    local = isinstance(db, sqlite3.Connection)
    with closing(db.cursor()) as cursor:
        def execute(sql, params=()):
            cursor.execute(sql.replace("%s", "?") if local else sql, params)

        def select(sql, params=()):
            execute(sql + (" FOR UPDATE" if apply and not local else ""), params)
            return [dict(row) for row in cursor.fetchall()]

        try:
            if local:
                execute("BEGIN IMMEDIATE" if apply else "BEGIN")
            else:
                execute("START TRANSACTION" if apply else "START TRANSACTION READ ONLY")
            changes, skipped, preserved = plan(select)
            counts = defaultdict(Counter)
            samples = defaultdict(list)
            fields = Counter()
            for item in changes:
                group, table = item["group"], item["table"]
                counts[group][table] += 1
                for field, value in item["after"].items():
                    if (item["before"] or {}).get(field) != value:
                        fields[f"{table}.{field}"] += 1
                if len(samples[group]) < 2 and table != "system_setting":
                    samples[group].append(item)
            if snapshot:
                with os.fdopen(os.open(snapshot, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
                    json.dump(changes, f, ensure_ascii=False, indent=2, default=str)
            if apply:
                for item in changes:
                    table, pk, after = item["table"], item["pk"], item["after"]
                    if pk is None:
                        execute(INSERT_ALIAS, (after["target_id"], after["alias"], after["normalized_alias"]))
                    else:
                        key = "setting_key" if table == "system_setting" else "id"
                        fields = ",".join(f"{field}=%s" for field in after)
                        guard = " AND deleted_at IS NULL" if table in ("product_sku", "product_spu") else ""
                        execute(f"UPDATE {table} SET {fields},updated_at=CURRENT_TIMESTAMP WHERE {key}=%s{guard}",
                                (*after.values(), pk))
                    if cursor.rowcount != 1:
                        raise RuntimeError(f"{table} {pk} 更新行数异常")
                db.commit()
            else:
                db.rollback()
            return dict(mode="apply" if apply else "dry-run", total=len(changes), counts=counts, fields=fields,
                        skipped=skipped, preserved_bag_types=preserved, samples=samples,
                        tall_codes=[i["code"] for i in changes if i["table"] == "product_spu" and i["group"] == TALL])
        except Exception:
            db.rollback()
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--dry-run", action="store_true")
    parser.add_argument("--sqlite", help="Existing local test database, otherwise use SJAGENT_CORE_DB_*")
    parser.add_argument("--snapshot", help="New private JSON file with before/after values")
    args = parser.parse_args()
    with closing(connection(args.sqlite, args.apply)) as db:
        print(json.dumps(migrate(db, args.apply, args.snapshot), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
