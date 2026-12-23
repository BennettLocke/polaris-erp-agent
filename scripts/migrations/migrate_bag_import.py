"""Add the isolated bag-import draft tables without rewriting existing products."""
from pathlib import Path
import sys

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from dotenv import load_dotenv
from scripts.ops.deploy_database_schema import ROOT, connect, core_db_config, split_sql


def migrate(cursor):
    for statement in split_sql((ROOT / "database/schema/006_bag_import.sql").read_text(encoding="utf-8")):
        cursor.execute(statement)
    cursor.execute("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='bag_import_item' AND COLUMN_NAME='cleaned_at'")
    if not cursor.fetchone():
        cursor.execute("ALTER TABLE bag_import_item ADD COLUMN cleaned_at DATETIME NULL")


def main():
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("host", "port", "database", "user", "password"):
        parser.add_argument("--" + name)
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")
    config = core_db_config(args)
    connection = connect(config, config["database"])
    try:
        with connection.cursor() as cursor:
            migrate(cursor)
        connection.commit()
        print("bag-import draft tables ready; existing products unchanged")
    finally:
        connection.close()


if __name__ == "__main__":
    main()
