"""Retry only explicitly tombstoned, unbound, previously owned product GLB objects."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=100, help="Maximum tombstones per run (1-1000)")
    args = parser.parse_args(argv)
    if not 1 <= args.limit <= 1000:
        parser.error("--limit must be between 1 and 1000")
    from dotenv import load_dotenv
    from src.engine.native_db import get_native_db_client
    from src.services.business.product_model_cleanup import retry_product_model_cleanup

    load_dotenv(Path(__file__).resolve().parents[1] / ".env")
    try:
        result = retry_product_model_cleanup(get_native_db_client(), args.limit)
    except Exception:
        print(json.dumps({"status": "pending", "warning": "Model cleanup could not load candidates; retry required"}))
        return 1
    print(json.dumps(result, ensure_ascii=True))
    return 1 if result["status"] == "pending" else 0


if __name__ == "__main__":
    raise SystemExit(main())
