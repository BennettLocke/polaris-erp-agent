"""Run from the same account and environment as the web application."""
import argparse
from pathlib import Path
import sys

from dotenv import load_dotenv


def main():
    argparse.ArgumentParser(description=__doc__).parse_args()
    root = Path(__file__).resolve().parents[2]
    sys.path.insert(0, str(root))
    load_dotenv(root / ".env")
    from src.engine.native_db import get_native_db_client
    from src.services.business.design_cases import DesignCases, reap_sources

    reap_sources()
    pending = DesignCases(get_native_db_client()).sweep()
    print(f"Pending case image deletions: {pending}")
    return int(bool(pending))


if __name__ == "__main__":
    sys.exit(main())
