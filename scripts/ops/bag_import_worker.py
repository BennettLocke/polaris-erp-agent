"""Run the durable, serial bag draft renderer and explicit publication queue."""
import argparse
from pathlib import Path
import signal
import sys
import time

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from dotenv import load_dotenv
load_dotenv(Path(__file__).resolve().parents[2] / ".env")

from src.services.business.bag_import import get_bag_import_service
from src.core.features import feature_enabled
from src.utils import get_logger


def main():
    argparse.ArgumentParser(description=__doc__).parse_args()
    logger = get_logger("sjagent.bag_import_worker")
    running = True

    def stop(*_args):
        nonlocal running
        running = False

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    service = get_bag_import_service()
    last_cleanup = 0
    while running:
        try:
            if not feature_enabled("bag_upload"):
                time.sleep(2)
                continue
            worked = service.process_one()
            if time.monotonic() - last_cleanup > 60:
                service.cleanup_expired()
                last_cleanup = time.monotonic()
            if not worked:
                time.sleep(2)
        except Exception:
            logger.exception("泡袋队列暂时不可用，将稍后重试")
            time.sleep(5)


if __name__ == "__main__":
    main()
