"""List missing active screen-print jobs. Only --apply writes to the database."""
import argparse
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if __package__ in (None, ""):
    sys.path.insert(0, str(ROOT))


def main(argv=None, db=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    if db is None:
        from dotenv import load_dotenv
        load_dotenv(ROOT / ".env")
        from src.engine.native_db import get_native_db_client
        db = get_native_db_client()

    rows = db.query("""SELECT w.id, w.workflow_no FROM workflow_order w
        WHERE w.deleted_at IS NULL AND w.status NOT IN ('canceled','deleted','completed')
        AND w.is_delivered=0 AND w.is_screen_print=1
        AND NOT EXISTS (SELECT 1 FROM bag_print_workorders b WHERE b.source_workflow_order_id=w.id)
        ORDER BY w.id""")
    print("apply" if args.apply else "dry-run", "待补数量", len(rows))
    for row in rows:
        print(row["id"], row["workflow_no"])
    if not args.apply:
        return

    from src.services.business.bag_print import sync_from_workflow_order
    created = 0
    for row in rows:
        if sync_from_workflow_order(db, row["id"], 0, backfill=True):
            created += 1
    print("已补", created, "跳过", len(rows) - created)


if __name__ == "__main__":
    main()
