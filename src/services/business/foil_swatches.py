"""Shared foil finishes. Archives validate snapshots without consulting the live palette."""
import sqlite3
from pathlib import Path
from threading import Lock

from pymysql.err import IntegrityError

from src.core.foil import validate_finish

MIGRATION = Path(__file__).resolve().parents[3] / "database/schema/028_foil_swatches.sql"
COLUMNS = dict(code="code", name="name", baseHex="base_hex", metalness="metalness", roughness="roughness",
               clearcoat="clearcoat", holoIntensity="holo_intensity", enabled="enabled", sortOrder="sort_order")
_lock = Lock()


def initialize(db):
    ddl, seeds = MIGRATION.read_text(encoding="utf8").strip().rstrip(";").split(";")
    sqlite = isinstance(getattr(db, "conn", None), sqlite3.Connection)
    if sqlite:
        ddl = ddl.split(" ENGINE=")[0].replace(" ON UPDATE CURRENT_TIMESTAMP", "")
        ddl = ddl.split("CHECK (code REGEXP")[0] + """CHECK (length(code) BETWEEN 1 AND 64
            AND code GLOB '[a-z]*' AND code NOT GLOB '*[^a-z0-9_]*'),
            CHECK (length(base_hex)=7 AND base_hex LIKE '#%' AND substr(base_hex,2) NOT GLOB '*[^0-9a-fA-F]*'))"""
        seeds = seeds.split("ON DUPLICATE KEY")[0] + "ON CONFLICT(code) DO NOTHING"
    with (db.conn if sqlite else db.transaction()) as cur:
        cur.execute(ddl)
        cur.execute(seeds)


def ensure(db):
    with _lock:
        if getattr(db, "_foil_initialized", False) is not True:
            initialize(db)
            db._foil_initialized = True


def swatches(db, *, all_rows=False):
    ensure(db)
    where = "" if all_rows else " WHERE enabled=1"
    rows = db.query("SELECT " + ",".join(COLUMNS.values()) + " FROM foil_swatch" + where +
                    " ORDER BY sort_order,code")
    return [{k: bool(row[col]) if k == "enabled" else row[col] for k, col in COLUMNS.items()} for row in rows]


def save(db, item, code=None):
    if not isinstance(item, dict) or (code is not None and item.get("code", code) != code):
        raise ValueError("请检查色卡数据，编码不可更改")
    toggle = code is not None and item.keys() == {"enabled"}
    if type(item.get("enabled")) is not bool:
        raise ValueError("启用状态无效")
    if not toggle:
        if item.keys() != COLUMNS.keys() or type(item["sortOrder"]) is not int or not -2**31 <= item["sortOrder"] < 2**31:
            raise ValueError("请检查色卡字段与排序整数")
        validate_finish(item)
    ensure(db)
    if code is None:
        try:
            with db.transaction() as cur:
                cur.execute("INSERT INTO foil_swatch (" + ",".join(COLUMNS.values()) + ") VALUES (" +
                            ",".join(["%s"] * len(COLUMNS)) + ")", tuple(item[k] for k in COLUMNS))
        except (IntegrityError, sqlite3.IntegrityError) as exc:
            raise ValueError("金种编码已存在") from exc
    else:
        if not db.query("SELECT code FROM foil_swatch WHERE code=%s", (code,)):
            raise ValueError("金种不存在")
        fields = [k for k in COLUMNS if k != "code" and k in item]
        changes = ",".join(COLUMNS[k]+"=%s" for k in fields)
        with db.transaction() as cur:
            cur.execute(f"UPDATE foil_swatch SET {changes}, updated_at=CURRENT_TIMESTAMP WHERE code=%s",
                        tuple(item[k] for k in fields) + (code,))
