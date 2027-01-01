import json
from pathlib import Path
import sqlite3
import subprocess
import sys

import pytest

from scripts.migrations.rename_long_bag_to_cm import migrate
from src.engine.bag_names import normalized_alias, sync_bag_aliases
from src.engine.native_db import NativeDBClient


@pytest.fixture
def catalog(tmp_path):
    db = sqlite3.connect(tmp_path / "catalog.db")
    db.row_factory = sqlite3.Row
    db.executescript("""
        CREATE TABLE product_spu(id INTEGER PRIMARY KEY,title TEXT,size_label TEXT,series TEXT,
            deleted_at TEXT,updated_at TEXT);
        CREATE TABLE product_sku(id INTEGER PRIMARY KEY,spu_id INTEGER,sku_no TEXT,color TEXT,
            search_text TEXT,bag_type TEXT,deleted_at TEXT,status TEXT,is_listed INTEGER,updated_at TEXT);
        CREATE TABLE bag_import_item(code TEXT,status TEXT,data_json TEXT);
        CREATE TABLE product_alias(id INTEGER PRIMARY KEY,target_type TEXT,target_id INTEGER,alias TEXT,
            normalized_alias TEXT,alias_type TEXT,weight INTEGER,is_enabled INTEGER,source TEXT,
            created_at TEXT,updated_at TEXT, UNIQUE(target_type,target_id,normalized_alias,alias_type));
        CREATE TABLE system_setting(setting_key TEXT PRIMARY KEY,setting_value TEXT,updated_at TEXT);
        INSERT INTO system_setting VALUES ('product_basic','{"bag_types":["长泡袋","短泡袋","自定义"],"keep":1}',NULL),
            ('making_pouch_templates_v1','["长泡袋"]',NULL);
        CREATE TABLE sales_order_item(title_snapshot TEXT);
        CREATE TABLE stock_document_item(title_snapshot TEXT);
        CREATE TABLE order_design_snapshot(title TEXT);
        CREATE TABLE migration_product_ref(external_key TEXT);
        INSERT INTO sales_order_item VALUES ('长泡袋');
        INSERT INTO stock_document_item VALUES ('长泡袋');
        INSERT INTO order_design_snapshot VALUES ('长泡袋');
        INSERT INTO migration_product_ref VALUES ('长泡袋');
        INSERT INTO product_alias VALUES (1,'sku',101,'长泡袋','长泡袋','spoken_name',90,0,'migration',NULL,NULL);
    """)
    cases = [
        ("SJ01079", "长泡袋", "长泡袋"), ("SJ01013", "长款泡袋", None),
        ("SJ0897", "15CM泡袋", ""), ("SJ00320", "长泡袋", "红茶袋"),
        ("SJ00321", "长泡袋", "红茶袋"), ("SJ1942", "长泡袋", "长泡袋"),
        ("SJ1943", "长泡袋", "长泡袋"), ("SJ0401", "短泡袋", "短泡袋"),
        ("SJ0402", "宽版泡袋", "宽版"),
    ] + [(f"SJ{i}", "长泡袋", "长泡袋") for i in range(1992, 2002)]
    for i, (code, suffix, kind) in enumerate(cases, 1):
        size = "奇兰-" + suffix
        title = f"【{code}】{size}"
        db.execute("INSERT INTO product_spu VALUES(?,?,?,?,?,NULL)",
                   (i, title, size if i != 3 else None, code, "deleted" if i == 6 else None))
        db.execute("INSERT INTO product_sku VALUES(?,?,?,'',?,?,?,?,?,NULL)",
                   (100+i, i, code, title+" 其他词", kind, "deleted" if i == 7 else None,
                    "inactive" if i == 2 else "active", int(code in ("SJ1994", "SJ1996"))))
        data = {"spu_id": i, "dimensions_mm": {"width": 55, "height": 160}}
        db.execute("INSERT INTO bag_import_item VALUES(?,?,?)",
                   (code, "committed" if i >= 10 or i == 6 else "expired", json.dumps(data)))
    db.commit()
    yield db
    db.close()


def cli(tmp_path, *args):
    script = Path(__file__).resolve().parents[1] / "scripts/migrations/rename_long_bag_to_cm.py"
    return json.loads(subprocess.check_output([sys.executable, script, "--sqlite", tmp_path / "catalog.db", *args]))


def protected(db):
    return [tuple(row) for sql in (
        "SELECT * FROM sales_order_item", "SELECT * FROM stock_document_item",
        "SELECT * FROM migration_product_ref", "SELECT * FROM order_design_snapshot",
        "SELECT * FROM product_sku WHERE spu_id BETWEEN 4 AND 9",
        "SELECT * FROM product_spu WHERE id BETWEEN 4 AND 9",
        "SELECT * FROM system_setting WHERE setting_key='making_pouch_templates_v1'",
        "SELECT * FROM bag_import_item",
    ) for row in db.execute(sql)]


def search(db, word):
    where, args = NativeDBClient()._sku_where(word)
    rows = db.execute("SELECT s.sku_no FROM product_sku s JOIN product_spu sp ON sp.id=s.spu_id WHERE "
                      + where.replace("%s", "?"), args)
    return {row[0] for row in rows}


def test_cli_dry_run_apply_search_and_rerun(catalog, tmp_path):
    db = catalog
    before = list(db.iterdump())
    frozen = protected(db)
    preview = cli(tmp_path)
    assert preview["mode"] == "dry-run"
    assert list(db.iterdump()) == before
    assert preview["counts"]["15cm泡袋"]["product_spu"] == 3
    assert preview["counts"]["16cm泡袋"]["product_sku"] == 10
    assert preview["fields"]["product_sku.bag_type"] == 11
    assert preview["skipped"]["红茶袋"] == ["SJ00320", "SJ00321"]
    assert preview["skipped"]["已软删"] == ["SJ1942", "SJ1943"]
    assert preview["preserved_bag_types"]["空值"] == ["SJ01013", "SJ0897"]
    snapshot = tmp_path / "backup.json"
    result = cli(tmp_path, "--apply", "--snapshot", snapshot)
    assert result["counts"] == preview["counts"]
    assert len(json.loads(snapshot.read_text())) == result["total"]
    assert frozen == protected(db)
    assert json.loads(db.execute("SELECT setting_value FROM system_setting WHERE setting_key='product_basic'").fetchone()[0]) == {
        "keep": 1, "bag_types": ["15cm泡袋", "短泡袋", "自定义", "16cm泡袋"]}
    regular = {"SJ01079", "SJ01013", "SJ0897"}
    tall = {f"SJ{i}" for i in range(1992, 2002)}
    assert set(result["tall_codes"]) == tall
    for row in db.execute("SELECT p.title,p.size_label,s.* FROM product_spu p JOIN product_sku s ON s.spu_id=p.id"):
        code = row["sku_no"]
        if code not in regular | tall:
            continue
        label = "16cm泡袋" if code in tall else "15cm泡袋"
        assert row["title"] == f"【{code}】奇兰-{label}"
        assert row["size_label"] == "奇兰-" + label
        assert row["search_text"] == row["title"] + " 其他词"
        assert row["bag_type"] == {"SJ01013": None, "SJ0897": ""}.get(code, label)
        aliases = list(db.execute("SELECT alias,normalized_alias FROM product_alias WHERE target_id=? AND is_enabled=1",
                                  (row["id"],)))
        assert all(normalized_alias(name) == key for name, key in aliases)
        names = {name for name, _ in aliases}
        assert len(aliases) == len({key for _, key in aliases})
        if code in tall:
            assert {"长泡袋", "16厘米", "16CM"} <= names
            assert not any("15cm" in name.lower() or "15厘米" in name for name in names)
        else:
            assert {"长泡袋", "长款泡袋", "15厘米", "15CM"} <= names
    assert search(db, "长泡袋") == regular | tall | {"SJ00320", "SJ00321"}
    for term in ("15cm泡袋", "15厘米", "长款泡袋"):
        assert search(db, term) == regular
    for term in ("16cm泡袋", "奇兰16厘米"):
        assert search(db, term) == tall
    after = list(db.iterdump())
    assert cli(tmp_path, "--apply")["total"] == 0
    assert list(db.iterdump()) == after


def test_error_rolls_back_every_table(catalog):
    catalog.execute("""CREATE TRIGGER fail BEFORE UPDATE ON system_setting
                       BEGIN SELECT RAISE(ABORT,'test failure'); END""")
    before = list(catalog.iterdump())
    with pytest.raises(sqlite3.IntegrityError):
        migrate(catalog, apply=True)
    assert list(catalog.iterdump()) == before


def test_conflicting_import_aborts(catalog):
    catalog.execute("UPDATE bag_import_item SET code='SJ9999' WHERE code='SJ1994'")
    catalog.commit()
    with pytest.raises(ValueError, match="SJ1994"):
        migrate(catalog, apply=True)


def test_missing_audited_height_cannot_fall_back_to_15(catalog):
    catalog.execute("DELETE FROM bag_import_item WHERE code='SJ1994'")
    catalog.commit()
    with pytest.raises(ValueError, match="SJ1994"):
        migrate(catalog, apply=True)


def test_upload_aliases_follow_height_change(catalog):
    class Cursor:
        def execute(self, sql, args):
            self.rows = catalog.execute(sql.replace("%s", "?").replace(" FOR UPDATE", ""), args)

        def fetchall(self):
            return self.rows.fetchall()

    for cm in ("15", "16", "16", "17", "15.5", "15"):
        label = cm + "cm泡袋"
        sync_bag_aliases(Cursor(), 101, "【SJ01079】奇兰-" + label, label)
        assert "SJ01079" in search(catalog, "长泡袋")
        for variant in ("15", "16", "17", "15.5"):
            assert ("SJ01079" in search(catalog, variant + "厘米")) == (cm == variant)
