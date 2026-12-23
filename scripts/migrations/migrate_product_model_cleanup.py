"""Explicit additive product model cleanup migration (MySQL 5.7+)."""
from __future__ import annotations

import argparse
from pathlib import Path
import sys

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.ops.deploy_database_schema import ROOT, connect, core_db_config
from dotenv import load_dotenv


def migrate(cursor) -> bool:
    cursor.execute("""
        SELECT DATA_TYPE, IS_NULLABLE
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='product_model_asset'
          AND COLUMN_NAME='storage_deleted_at'
    """)
    column = cursor.fetchone()
    if column:
        if column["DATA_TYPE"].lower() != "datetime" or column["IS_NULLABLE"] != "YES":
            raise ValueError("Existing storage_deleted_at column is incompatible; no data was rewritten")
        return False
    cursor.execute("ALTER TABLE product_model_asset ADD COLUMN storage_deleted_at DATETIME NULL")
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("host", "port", "database", "user", "password"):
        parser.add_argument("--" + name)
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")
    cfg = core_db_config(args)
    connection = connect(cfg, cfg["database"])
    try:
        with connection.cursor() as cursor:
            changed = migrate(cursor)
        connection.commit()
        print("storage_deleted_at column added" if changed else "storage_deleted_at column already present; unchanged")
    finally:
        connection.close()


if __name__ == "__main__":
    main()
