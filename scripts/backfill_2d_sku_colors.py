"""Preview one gift box by default. Explicit --apply is required for writes."""
import argparse
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if __package__ in (None, ""):
    sys.path.insert(0, str(ROOT))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument("--spu-id", type=int)
    scope.add_argument("--all-2d", action="store_true")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    args = parser.parse_args(argv)
    if args.spu_id is not None and args.spu_id <= 0:
        parser.error("请指定有效的商品 ID")
    if args.apply and not (args.spu_id or args.all_2d):
        parser.error("写入时必须指定 --spu-id 或 --all-2d")
    from dotenv import load_dotenv
    load_dotenv(ROOT / ".env")
    from src.engine.native_db import get_native_db_client
    from src.services.business.sku_color_sampler import sample_product

    db = get_native_db_client()
    sql = """SELECT sp.id,sp.title FROM product_spu sp
        LEFT JOIN system_setting fd ON fd.setting_key=CONCAT('flat_design_v1_',sp.id)
        WHERE sp.deleted_at IS NULL AND sp.product_type='gift_box'
        AND ((sp.length_mm>0 AND sp.width_mm>0) OR JSON_LENGTH(fd.setting_value,'$.faces')>0)
        AND NOT EXISTS (SELECT 1 FROM product_model_binding b JOIN product_model_asset a
            ON a.id=b.model_asset_id AND a.deleted_at IS NULL WHERE b.spu_id=sp.id)"""
    if args.spu_id:
        sql += " AND sp.id=%s"
    sql += " ORDER BY sp.id" + ("" if args.all_2d else " LIMIT 1")
    rows = db.query(sql, (args.spu_id,) if args.spu_id else ())
    print("写入" if args.apply else "仅预览", len(rows), "款仅 2D 礼盒")
    failures = 0
    for row in rows:
        print("SPU", row["id"], row["title"])
        try:
            for key, name, value, check, status in sample_product(db, row["id"], apply=args.apply, only_flat=True):
                print(f"  SKU {key} {name}  {value}  色相 {check}  {status}")
        except Exception as exc:
            failures += 1
            print("  未完成", type(exc).__name__)
    return int(bool(failures or not rows))


if __name__ == "__main__":
    raise SystemExit(main())
